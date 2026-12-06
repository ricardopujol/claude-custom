'use strict';
/**
 * Does a lane's branch still have a handoff brief? (BACKLOG #210 A: the Lanes menu hides a merged lane with none, and keeps one
 * with a brief as "merged, more work".)
 *
 * The SAME places, in the same order, as the worktree remover's Get-LiveBrief (~/.claude/skills/worktree/scripts/Worktree.ps1),
 * which keeps a merged worktree exactly when it finds one, so the menu hides what the remover would take:
 *   1. <worktree>\documentation\handoffs\CURRENT-<slug>.md
 *   2. <dev>\<documentation, any case>\handoffs\CURRENT-<slug>.md     when dev has a documentation folder, else
 *      %TEMP%\CURRENT-<project>-<slug>.md                             (<project>: dev's parent folder's name)
 * `<slug>` is Get-WorktreeDirName's: every run of \ / : * ? " < > | or whitespace becomes one dash.
 *
 * Reads the disk only through `isFile` and `listDirs` (injected in tests). An answer it cannot be sure of is null ("not known"),
 * never false: false hides a lane.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const briefSlug = (branch) => String(branch).replace(/[\\/:*?"<>|\s]+/g, '-');

const realIsFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const realListDirs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);

/** The paths to look at, in order. `listDirs(dev)` may throw; the caller decides what that means. */
function briefCandidates({ dev, branch, worktree = null, tempDir = os.tmpdir(), listDirs = realListDirs }) {
  const slug = briefSlug(branch);
  const out = [];
  if (typeof worktree === 'string' && worktree !== '') out.push(path.join(worktree, 'documentation', 'handoffs', `CURRENT-${slug}.md`));
  const docs = listDirs(dev).find(n => n.toLowerCase() === 'documentation');
  if (docs) out.push(path.join(dev, docs, 'handoffs', `CURRENT-${slug}.md`));
  else if (typeof tempDir === 'string' && tempDir !== '') out.push(path.join(tempDir, `CURRENT-${path.basename(path.dirname(dev))}-${slug}.md`));
  return out;
}

/** true (a brief is there), false (none of the places has one), or null (not known: no dev, no branch, dev unreadable). */
function hasLiveBrief({ dev, branch, worktree = null, tempDir = os.tmpdir(), isFile = realIsFile, listDirs = realListDirs } = {}) {
  if (typeof dev !== 'string' || dev === '' || typeof branch !== 'string' || branch.trim() === '') return null;
  let candidates;
  try { candidates = briefCandidates({ dev, branch, worktree, tempDir, listDirs }); } catch { return null; }
  return candidates.some(p => isFile(p) === true);
}

module.exports = { briefSlug, briefCandidates, hasLiveBrief };
