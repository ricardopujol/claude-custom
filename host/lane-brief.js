'use strict';
/**
 * Does a lane's branch still have a handoff brief? (BACKLOG #210 A: the Lanes menu hides a merged lane with none, and keeps one
 * with a brief as "merged, more work".)
 *
 * The SAME places, in the same order, as the worktree remover's Get-LiveBrief (~/.claude/skills/worktree/scripts/Worktree.ps1),
 * which keeps a merged worktree exactly when it finds one, so the menu hides what the remover would take:
 *   1. <worktree>\documentation\handoffs\CURRENT-<slug>.md
 *   2. <dev>\<documentation, any case>\handoffs\CURRENT-<slug>.md     when dev has a documentation folder (a junction counts:
 *                                                                    Get-ChildItem -Directory lists one), and
 *   3. %TEMP%\CURRENT-<project>-<slug>.md                             (<project>: dev's parent folder's name)
 * The remover looks at 3 only when it sees no documentation folder, and its Get-ChildItem (no -Force) does not see a HIDDEN one.
 * Node cannot read the hidden attribute, so 3 is always looked at too (PR #276 Dexter F3): "no brief" here then means none in any
 * place the remover could look, so the menu never hides a lane the remover keeps. (The other way, a brief only in a hidden
 * documentation folder, keeps the lane listed until the remover takes it: the safe side.)
 * `<slug>` is Get-WorktreeDirName's: every run of \ / : * ? " < > | or whitespace becomes one dash.
 *
 * The ONE brief rule: the Lanes menu and Home's worktree cleanup (host/worktree-facts.js briefState) both ask here.
 * Reads the disk only through `isFile` and `listDirs` (injected in tests). An answer it cannot be sure of is null ("not known"),
 * never false: false hides a lane. So is a file that cannot be checked for a reason other than "it is not there".
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const briefSlug = (branch) => String(branch).replace(/[\\/:*?"<>|\s]+/g, '-');

const notThere = (err) => !!err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');

// true / false, or null when the place cannot be checked (EACCES, EBUSY ...): only "not there" is a confident no.
const isFileWith = (stat) => (p) => {
  try { return stat(p).isFile() === true; } catch (err) { return notThere(err) ? false : null; }
};
// A junction or a link to a folder is a folder, as Get-ChildItem -Directory lists it (Dirent.isDirectory() says "link"): stat it.
// A dangling link is no folder. A `documentation` link that cannot be followed for another reason (EACCES ...) throws, so the
// answer is "not known" (PR #270 Dexter N2); any OTHER link that cannot be followed is skipped, since it cannot hold a brief
// (PR #270 tail Dexter F1: an unrelated dev\cache junction must not change the answer).
const isDocsName = (name) => typeof name === 'string' && name.toLowerCase() === 'documentation';
const listDirsWith = ({ readdir, stat }) => (dir) => readdir(dir).filter((d) => {
  if (d.isDirectory()) return true;
  if (typeof d.isSymbolicLink !== 'function' || !d.isSymbolicLink()) return false;
  try { return stat(path.join(dir, d.name)).isDirectory() === true; } catch (err) { if (notThere(err) || !isDocsName(d.name)) return false; throw err; }
}).map(d => d.name);

const realIsFile = isFileWith(fs.statSync);
const realListDirs = listDirsWith({ readdir: (d) => fs.readdirSync(d, { withFileTypes: true }), stat: fs.statSync });

/** The paths to look at, in order. `listDirs(dev)` may throw; the caller decides what that means. */
function briefCandidates({ dev, branch, worktree = null, tempDir = os.tmpdir(), listDirs = realListDirs }) {
  const slug = briefSlug(branch);
  const out = [];
  if (typeof worktree === 'string' && worktree !== '') out.push(path.join(worktree, 'documentation', 'handoffs', `CURRENT-${slug}.md`));
  const docs = listDirs(dev).find(n => n.toLowerCase() === 'documentation');
  if (docs) out.push(path.join(dev, docs, 'handoffs', `CURRENT-${slug}.md`));
  if (typeof tempDir === 'string' && tempDir !== '') out.push(path.join(tempDir, `CURRENT-${path.basename(path.dirname(dev))}-${slug}.md`));
  return out;
}

/** true (a brief is there), false (none of the places has one), or null (not known: no dev, no branch, dev unreadable). */
function hasLiveBrief({ dev, branch, worktree = null, tempDir = os.tmpdir(), isFile = realIsFile, listDirs = realListDirs } = {}) {
  if (typeof dev !== 'string' || dev === '' || typeof branch !== 'string' || branch.trim() === '') return null;
  let candidates;
  let devUnread = false;
  try { candidates = briefCandidates({ dev, branch, worktree, tempDir, listDirs }); } catch {
    // dev cannot be listed: its documentation place is not known, but a brief in another place still wins (PR #270 tail Dexter F1)
    devUnread = true;
    candidates = briefCandidates({ dev, branch, worktree, tempDir, listDirs: () => [] });
  }
  const found = candidates.map(p => isFile(p));
  if (found.includes(true)) return true;
  return !devUnread && found.every(x => x === false) ? false : null;
}

module.exports = { briefSlug, briefCandidates, hasLiveBrief, listDirsWith, isFileWith };
