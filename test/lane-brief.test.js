'use strict';
/**
 * host/lane-brief.js: does a lane's branch still have a handoff brief (BACKLOG #210 A)? The same places the worktree remover
 * looks (~/.claude/skills/worktree/scripts/Worktree.ps1 Get-LiveBrief), so the Lanes menu hides exactly the merged lanes the
 * remover would take, and keeps the ones it would keep.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { briefCandidates, hasLiveBrief, briefSlug } = require('../host/lane-brief');

const DEV = path.join('C:', 'p', 'proj', 'dev');
const WT = path.join('C:', 'p', 'proj', 'feat-x');
const TEMP = path.join('C:', 'tmp');

test('briefSlug: the remover\'s own rule, every run of \\ / : * ? " < > | or whitespace is one dash', () => {
  assert.strictEqual(briefSlug('feat/pre-v2-small-picks'), 'feat-pre-v2-small-picks');
  assert.strictEqual(briefSlug('fix/a//b c'), 'fix-a-b-c');
  assert.strictEqual(briefSlug('a\\b:c*d?e"f<g>h|i'), 'a-b-c-d-e-f-g-h-i');
});

test('briefCandidates: the worktree\'s own handoffs, then dev\'s documentation\\handoffs when dev has documentation', () => {
  const dirs = (p) => p === DEV ? ['documentation', 'app'] : [];
  assert.deepStrictEqual(briefCandidates({ dev: DEV, branch: 'feat/x', worktree: WT, tempDir: TEMP, listDirs: dirs }), [
    path.join(WT, 'documentation', 'handoffs', 'CURRENT-feat-x.md'),
    path.join(DEV, 'documentation', 'handoffs', 'CURRENT-feat-x.md'),
  ]);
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

test('hasLiveBrief: a dev folder that cannot be listed is "not known" (null), so the lane stays listed', () => {
  assert.strictEqual(hasLiveBrief({ dev: DEV, branch: 'feat/x', isFile: () => false, listDirs: () => { throw new Error('EACCES'); } }), null);
});

test('hasLiveBrief on the real disk: a temp project with and without a brief', () => {
  const fs = require('fs');
  const os = require('os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lane-brief-'));
  try {
    const dev = path.join(root, 'proj', 'dev');
    fs.mkdirSync(path.join(dev, 'documentation', 'handoffs'), { recursive: true });
    assert.strictEqual(hasLiveBrief({ dev, branch: 'feat/y', tempDir: root }), false);
    fs.writeFileSync(path.join(dev, 'documentation', 'handoffs', 'CURRENT-feat-y.md'), '# brief');
    assert.strictEqual(hasLiveBrief({ dev, branch: 'feat/y', tempDir: root }), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
