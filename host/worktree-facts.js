'use strict';
/**
 * The facts W-PR2 decides on (app/worktree-cleanup-model.js), read from git and the disk, and the one removal it makes itself (an idle
 * spike's folder). Design: documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md W1-W5.
 *
 *   listProjectWorktrees(container, { run }) -> [{ path, branch, isDev, locked, prunable }] | null
 *       `git -C <dev> worktree list --porcelain` through host/worktree-list.js: dev, then each direct sibling; null when git failed
 *   readWorktreeFacts({ path, branch, dev }, { run, exists, marker }) -> { marker, brief, dirty, lastCommitAt }
 *       marker        the claude-merged.json marker is valid for this branch (host/merged-marker.js)
 *       brief         the branch's CURRENT-<slug>.md is still in one of the remover's three places (briefState; W3: a kept
 *                     brief means more work; null when a place could not be read)
 *       dirty         uncommitted + untracked files (`git status --porcelain --untracked-files=all`, host/close-safety.js's args)
 *       lastCommitAt  the last commit's time, ms
 *       createdAt     when the worktree was made (its .git file's birth time), ms (PR #270 Dexter 6 B)
 *     A read that failed is null, never false or 0 (the model reads null as "not finished" or "blocked").
 *
 * Reads never take an optional lock (GIT_OPTIONAL_LOCKS=0, as host/close-safety.js), so a read cannot make a commit fail.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { parsePorcelain, tabWorktrees } = require('./worktree-list');
const { readMergedMarker } = require('./merged-marker');
const { STATUS_ARGS } = require('./close-safety');
const { samePath } = require('./project-layout');

const READ_TIMEOUT_MS = 10_000;

/** A git runner: (args, cwd) -> stdout; rejects with git's stderr on the error. `timeout` 0 is none (a removal). */
function makeGit({ exec = execFile, timeout = READ_TIMEOUT_MS } = {}) {
  return (args, cwd) => new Promise((resolve, reject) => {
    exec('git', args, {
      cwd, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    }, (err, stdout, stderr) => {
      if (err) { err.stderr = typeof stderr === 'string' ? stderr : ''; reject(err); } else resolve(stdout);
    });
  });
}

// The remover's slug (Worktree.ps1 Get-WorktreeDirName: \ / : * ? " < > | and white space -> -): PR #270 Dexter 7 C
const briefSlug = (branch) => String(branch).replace(/[\\/:*?"<>|\s]+/g, '-');
const briefName = (branch) => `CURRENT-${briefSlug(branch)}.md`;
const NOT_THERE = new Set(['ENOENT', 'ENOTDIR']);

/**
 * Is the branch's handoff brief still there? (PR #270 Dexter 7) The remover's three places (Worktree.ps1 Get-LiveBrief): the
 * worktree's own documentation\handoffs; dev's documentation folder (matched by name, any case) \handoffs; or, when dev has none,
 * %TEMP%\CURRENT-<project>-<slug>.md. true when one holds it; null when a place could not be read (a stat or a listing that failed
 * with anything but "not there": never "archived" on an error); else false.
 */
function briefState({ wt, dev, branch } = {}, { stat = fs.statSync, readdir = (d) => fs.readdirSync(d, { withFileTypes: true }), tempDir = require('os').tmpdir() } = {}) {
  const name = briefName(branch);
  const places = [path.join(wt, 'documentation', 'handoffs', name)];
  let unknown = false;
  let docs = null;
  try {
    const d = readdir(dev).find((e) => e && typeof e.name === 'string' && e.name.toLowerCase() === 'documentation');
    if (d && d.isDirectory()) docs = d.name;
    else if (d && typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) {
      // PR #270 Dexter N2: a junction or symlink (a vault or sync link) is followed, as the remover's Get-ChildItem -Directory does; a
      // link that cannot be followed makes the brief unknown
      try { if (stat(path.join(dev, d.name)).isDirectory()) docs = d.name; } catch (err) { if (!err || !NOT_THERE.has(err.code)) unknown = true; }
    }
  } catch (err) {
    if (!err || !NOT_THERE.has(err.code)) unknown = true;
  }
  if (docs) places.push(path.join(dev, docs, 'handoffs', name));
  else if (!unknown) places.push(path.join(tempDir, `CURRENT-${path.basename(path.dirname(dev))}-${briefSlug(branch)}.md`));
  for (const q of places) {
    try {
      const st = stat(q);
      if (st && typeof st.isFile === 'function' ? st.isFile() : !!st) return true;
    } catch (err) {
      if (!err || !NOT_THERE.has(err.code)) unknown = true;
    }
  }
  return unknown ? null : false;
}

async function listProjectWorktrees(container, { run = makeGit() } = {}) {
  const dev = path.join(container, 'dev');
  let text;
  try { text = await run(['worktree', 'list', '--porcelain'], dev); } catch { return null; }
  const entries = parsePorcelain(text);
  return tabWorktrees(entries, container).map((t) => {
    const e = entries.find((x) => samePath(x.path, t.path)) || {};
    return { path: t.path, branch: t.branch, isDev: t.isDev, locked: e.locked === true, prunable: e.prunable === true };
  });
}

async function readWorktreeFacts({ path: wt, branch, dev } = {}, { run = makeGit(), briefOf = briefState, marker = readMergedMarker, stat = fs.statSync } = {}) {
  // readMergedMarker answers null for "not merged" and for a marker it cannot trust: both are "not finished" (false). A reader that
  // THREW is a failed read (null).
  let markerFact;
  try { markerFact = marker(wt, branch) !== null; } catch { markerFact = null; }
  let briefThere;
  try { briefThere = briefOf({ wt, dev, branch }); } catch { briefThere = null; }
  const [dirty, lastCommitAt] = await Promise.all([
    run(STATUS_ARGS, wt).then((out) => (typeof out === 'string' ? out.split(/\r?\n/).filter((l) => l.length > 0).length : null), () => null),
    run(['log', '-1', '--format=%ct'], wt).then((out) => {
      const s = typeof out === 'string' ? out.trim() : '';
      return /^\d+$/.test(s) && Number(s) > 0 ? Number(s) * 1000 : null;
    }, () => null),
  ]);
  // PR #270 Dexter 6 B: when the worktree was made (its .git file's birth), so a spike made today on an old base is not idle
  let createdAt = null;
  try { const b = stat(path.join(wt, '.git')).birthtimeMs; createdAt = typeof b === 'number' && Number.isFinite(b) && b > 0 ? b : null; } catch { createdAt = null; }
  return { marker: markerFact, brief: typeof briefThere === 'boolean' ? briefThere : null, dirty, lastCommitAt, createdAt };
}

// PR #270 Dexter 1-3, Miguel B1: an idle spike is never removed with a plain `git worktree remove` here; it goes through the skill's
// guards (host/remove-idle-spike.ps1, host/worktree-ops.js removeSpike).
/**
 * A STRICT real-path key for matching a session's folder to a worktree (PR #270 Dexter 10 A): realpath, climbing to the nearest
 * existing parent only when a part is not there yet (ENOENT, ENOTDIR), lower case, no trailing separator. Any other realpath error
 * (EPERM, EBUSY during a rename probe or a virus scan) is null, never the spelling: host/real-path.js falls back to the spelling, and
 * then the junction spelling C:\Users\ricar and the real C:\Users\Ricardo Pujol would read as two folders, so "no session".
 */
function strictKeyOf(p, { realpath = (q) => fs.realpathSync.native(q) } = {}) {
  if (typeof p !== 'string' || p === '') return null;
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      const real = realpath(cur);
      if (typeof real !== 'string' || real === '') return null;
      return (rest.length ? path.join(real, ...rest.reverse()) : real).replace(/[\\/]+$/, '').toLowerCase();
    } catch (err) {
      if (!err || !NOT_THERE.has(err.code)) return null;
      const up = path.dirname(cur);
      if (up === cur) return null;
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}

module.exports = { readWorktreeFacts, listProjectWorktrees, briefName, briefState, strictKeyOf, makeGit, READ_TIMEOUT_MS };
