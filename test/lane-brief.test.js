'use strict';
/**
 * host/lane-brief.js: does a lane's branch still have a handoff brief (BACKLOG #210 A)? The same places the worktree remover
 * looks (~/.claude/skills/worktree/scripts/Worktree.ps1 Get-LiveBrief), so the Lanes menu hides exactly the merged lanes the
 * remover would take, and keeps the ones it would keep.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { briefCandidates, hasLiveBrief, briefSlug, listDirsWith, isFileWith } = require('../host/lane-brief');
const { tmpDir } = require('./tmp-dir');

const DEV = path.join('C:', 'p', 'proj', 'dev');
const WT = path.join('C:', 'p', 'proj', 'feat-x');
const TEMP = path.join('C:', 'tmp');

test('briefSlug: the remover\'s own rule, every run of \\ / : * ? " < > | or whitespace is one dash', () => {
  assert.strictEqual(briefSlug('feat/pre-v2-small-picks'), 'feat-pre-v2-small-picks');
  assert.strictEqual(briefSlug('fix/a//b c'), 'fix-a-b-c');
  assert.strictEqual(briefSlug('a\\b:c*d?e"f<g>h|i'), 'a-b-c-d-e-f-g-h-i');
});

test('briefCandidates: the worktree\'s own handoffs, then dev\'s documentation\\handoffs when dev has documentation, then %TEMP% too', () => {
  const dirs = (p) => p === DEV ? ['documentation', 'app'] : [];
  // PR #276 Dexter F3: the remover's Get-ChildItem skips a HIDDEN documentation folder and then looks in %TEMP%; Node cannot see
  // the hidden attribute, so both places are looked at. "No brief" then means no brief in either, which the remover agrees with.
  assert.deepStrictEqual(briefCandidates({ dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs: dirs }), [
    path.join(WT, 'documentation', 'handoffs', 'CURRENT-feat-x.md'),
    path.join(DEV, 'documentation', 'handoffs', 'CURRENT-feat-x.md'),
    path.join(TEMP, 'CURRENT-proj-feat-x.md'),
  ]);
});

test('PR #276 Dexter F3: a brief file that cannot be checked (not "missing", e.g. EACCES) makes the answer "not known", not false', () => {
  const args = { dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs: () => ['documentation'] };
  assert.strictEqual(hasLiveBrief({ ...args, isFile: (p) => (p.startsWith(TEMP) ? null : false) }), null);
  assert.strictEqual(hasLiveBrief({ ...args, isFile: (p) => (p.startsWith(TEMP) ? null : p.startsWith(WT)) }), true, 'a brief found elsewhere still wins');
});

test('PR #276 Dexter F3 on the real disk: dev\\documentation as a JUNCTION is followed (the remover finds the brief there)', () => {
  const fs = require('fs');
  const root = tmpDir('cc-lane-brief-');
  const dev = path.join(root, 'proj', 'dev');
  const target = path.join(root, 'synced-docs');
  fs.mkdirSync(path.join(target, 'handoffs'), { recursive: true });
  fs.mkdirSync(dev, { recursive: true });
  fs.symlinkSync(target, path.join(dev, 'documentation'), 'junction');
  fs.writeFileSync(path.join(target, 'handoffs', 'CURRENT-feat-j.md'), '# brief');
  assert.strictEqual(hasLiveBrief({ dev, branch: 'feat/j', tempDir: path.join(root, 'temp') }), true);
  assert.strictEqual(hasLiveBrief({ dev, branch: 'feat/none', tempDir: path.join(root, 'temp') }), false);
});

test('briefCandidates: the documentation folder is matched case-insensitively and spelled as it is on disk', () => {
  const dirs = () => ['Documentation'];
  assert.strictEqual(briefCandidates({ dev: DEV, branch: 'feat/x', tempDir: TEMP, listDirs: dirs })[0],
    path.join(DEV, 'Documentation', 'handoffs', 'CURRENT-feat-x.md'));
});

test('briefCandidates: a project without documentation looks in %TEMP% as CURRENT-<project>-<slug>.md', () => {
  assert.deepStrictEqual(briefCandidates({ dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs: () => [] }), [
    path.join(WT, 'documentation', 'handoffs', 'CURRENT-feat-x.md'),
    path.join(TEMP, 'CURRENT-proj-feat-x.md'),
  ]);
});

test('hasLiveBrief: true when any candidate is a file, false when none is', () => {
  const dirs = () => ['documentation'];
  const at = (hit) => (p) => p === hit;
  const args = { dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs: dirs };
  assert.strictEqual(hasLiveBrief({ ...args, isFile: at(path.join(DEV, 'documentation', 'handoffs', 'CURRENT-feat-x.md')) }), true);
  assert.strictEqual(hasLiveBrief({ ...args, isFile: at(path.join(WT, 'documentation', 'handoffs', 'CURRENT-feat-x.md')) }), true);
  assert.strictEqual(hasLiveBrief({ ...args, isFile: () => false }), false);
});

test('hasLiveBrief: no dev or no branch is "not known" (null), never a confident "no brief"', () => {
  assert.strictEqual(hasLiveBrief({ dev: '', branch: 'feat/x', isFile: () => false, listDirs: () => [] }), null);
  assert.strictEqual(hasLiveBrief({ dev: DEV, branch: null, isFile: () => false, listDirs: () => [] }), null);
  assert.strictEqual(hasLiveBrief({ dev: DEV, branch: '   ', isFile: () => false, listDirs: () => [] }), null);
});

test('PR #270 merge: listDirsWith follows a documentation LINK; a link that cannot be followed (not "missing") makes it throw, so the answer is "not known"', () => {
  const eacces = () => Object.assign(new Error('EACCES'), { code: 'EACCES' });
  const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  const link = { name: 'Documentation', isDirectory: () => false, isSymbolicLink: () => true };
  const file = { name: 'documentation', isDirectory: () => false, isSymbolicLink: () => false };
  const readdir = () => [link];
  assert.deepStrictEqual(listDirsWith({ readdir, stat: () => ({ isDirectory: () => true }) })(DEV), ['Documentation']);
  assert.deepStrictEqual(listDirsWith({ readdir, stat: () => { throw enoent(); } })(DEV), [], 'a dangling link is no folder');
  assert.throws(() => listDirsWith({ readdir, stat: () => { throw eacces(); } })(DEV));
  assert.deepStrictEqual(listDirsWith({ readdir: () => [file], stat: () => { throw eacces(); } })(DEV), [], 'a FILE named documentation is no folder');
  const args = { dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, isFile: () => false };
  assert.strictEqual(hasLiveBrief({ ...args, listDirs: listDirsWith({ readdir, stat: () => { throw eacces(); } }) }), null);
});

test('PR #270 tail Dexter F1: an UNRELATED link in dev that cannot be followed (dev\\cache, EACCES) changes no answer', () => {
  const eacces = () => Object.assign(new Error('EACCES'), { code: 'EACCES' });
  const docs = { name: 'documentation', isDirectory: () => true, isSymbolicLink: () => false };
  const cache = { name: 'cache', isDirectory: () => false, isSymbolicLink: () => true };
  const listDirs = listDirsWith({ readdir: () => [docs, cache], stat: (p) => { if (p === path.join(DEV, 'cache')) throw eacces(); return { isDirectory: () => true }; } });
  assert.deepStrictEqual(listDirs(DEV), ['documentation']);
  const wtBrief = path.join(WT, 'documentation', 'handoffs', 'CURRENT-feat-x.md');
  const args = { dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs };
  assert.strictEqual(hasLiveBrief({ ...args, isFile: (p) => p === wtBrief }), true, 'the worktree brief wins');
  assert.strictEqual(hasLiveBrief({ ...args, isFile: () => false }), false, 'no brief anywhere is still a confident no');
});

test('PR #270 tail Dexter F1: a brief in the worktree (or %TEMP%) still wins when dev cannot be read; none found is "not known"', () => {
  const wtBrief = path.join(WT, 'documentation', 'handoffs', 'CURRENT-feat-x.md');
  const args = { dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs: () => { throw new Error('EACCES'); } };
  assert.strictEqual(hasLiveBrief({ ...args, isFile: (p) => p === wtBrief }), true);
  assert.strictEqual(hasLiveBrief({ ...args, isFile: (p) => p.startsWith(TEMP) }), true);
  assert.strictEqual(hasLiveBrief({ ...args, isFile: () => false }), null);
});

test('PR #270 merge: isFileWith answers false only for "not there"; any other stat failure is null', () => {
  const code = (c) => () => { throw Object.assign(new Error(c), { code: c }); };
  assert.strictEqual(isFileWith(() => ({ isFile: () => true }))('x'), true);
  assert.strictEqual(isFileWith(() => ({ isFile: () => false }))('x'), false);
  assert.strictEqual(isFileWith(code('ENOENT'))('x'), false);
  assert.strictEqual(isFileWith(code('ENOTDIR'))('x'), false);
  assert.strictEqual(isFileWith(code('EACCES'))('x'), null);
  assert.strictEqual(isFileWith(() => { throw null; })('x'), null);
});

test('hasLiveBrief: a dev folder that cannot be listed is "not known" (null), so the lane stays listed', () => {
  assert.strictEqual(hasLiveBrief({ dev: DEV, branch: 'feat/x', isFile: () => false, listDirs: () => { throw new Error('EACCES'); } }), null);
});

test('hasLiveBrief on the real disk: a temp project with and without a brief', () => {
  const fs = require('fs');
  const root = tmpDir('cc-lane-brief-');                  // cleans itself up (test/tmp-dir.js)
  const dev = path.join(root, 'proj', 'dev');
  fs.mkdirSync(path.join(dev, 'documentation', 'handoffs'), { recursive: true });
  assert.strictEqual(hasLiveBrief({ dev, branch: 'feat/y', tempDir: root }), false);
  fs.writeFileSync(path.join(dev, 'documentation', 'handoffs', 'CURRENT-feat-y.md'), '# brief');
  assert.strictEqual(hasLiveBrief({ dev, branch: 'feat/y', tempDir: root }), true);
});
