'use strict';
/**
 * The facts W-PR2 decides on (app/worktree-cleanup-model.js), read from git and the disk, and the one removal it makes itself (an idle
 * spike's folder). Design: documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md W1-W5.
 *
 *   listProjectWorktrees(container, { run }) -> [{ path, branch, isDev, locked, prunable }] | null
 *       `git -C <dev> worktree list --porcelain` through host/worktree-list.js: dev, then each direct sibling; null when git failed
 *   readWorktreeFacts({ path, branch, dev }, { run, exists, marker }) -> { marker, brief, dirty, lastCommitAt }
 *       marker        the claude-merged.json marker is valid for this branch (host/merged-marker.js)
 *       brief         dev\documentation\handoffs\CURRENT-<branch, / -> ->.md is still there (W3: a kept brief means more work)
 *       dirty         uncommitted + untracked files (`git status --porcelain --untracked-files=all`, host/close-safety.js's args)
 *       lastCommitAt  the last commit's time, ms
 *     A read that failed is null, never false or 0 (the model reads null as "not finished" or "blocked").
 *   removeSpikeWorktree({ dev, path }, { run }) -> { ok } | { ok: false, error }
 *       `git worktree remove <path>` from dev, WITHOUT --force: git itself refuses a folder with modified or untracked files. The
 *       branch stays (its commits are not lost). Never dev. Its runner has NO timeout: a removal is never killed half way.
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

const briefName = (branch) => `CURRENT-${String(branch).replace(/\//g, '-')}.md`;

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

async function readWorktreeFacts({ path: wt, branch, dev } = {}, { run = makeGit(), exists = fs.existsSync, marker = readMergedMarker } = {}) {
  // readMergedMarker answers null for "not merged" and for a marker it cannot trust: both are "not finished" (false). A reader that
  // THREW is a failed read (null).
  let markerFact;
  try { markerFact = marker(wt, branch) !== null; } catch { markerFact = null; }
  let briefThere;
  try { briefThere = exists(path.join(dev, 'documentation', 'handoffs', briefName(branch))); } catch { briefThere = null; }
  const [dirty, lastCommitAt] = await Promise.all([
    run(STATUS_ARGS, wt).then((out) => (typeof out === 'string' ? out.split(/\r?\n/).filter((l) => l.length > 0).length : null), () => null),
    run(['log', '-1', '--format=%ct'], wt).then((out) => {
      const s = typeof out === 'string' ? out.trim() : '';
      return /^\d+$/.test(s) && Number(s) > 0 ? Number(s) * 1000 : null;
    }, () => null),
  ]);
  return { marker: markerFact, brief: typeof briefThere === 'boolean' ? briefThere : null, dirty, lastCommitAt };
}

async function removeSpikeWorktree({ dev, path: wt } = {}, { run = makeGit({ timeout: 0 }) } = {}) {
  if (typeof dev !== 'string' || !dev || typeof wt !== 'string' || !wt) return { ok: false, error: 'no worktree to remove' };
  if (samePath(dev, wt) || /[\\/]dev[\\/]?$/i.test(wt)) return { ok: false, error: 'dev is never removed' };
  try {
    await run(['worktree', 'remove', wt], dev);
    return { ok: true };
  } catch (err) {
    const line = String((err && err.stderr) || (err && err.message) || err).trim().split(/\r?\n/).filter(Boolean).pop() || 'git worktree remove failed';
    return { ok: false, error: line };
  }
}

module.exports = { readWorktreeFacts, listProjectWorktrees, removeSpikeWorktree, briefName, makeGit, READ_TIMEOUT_MS };
