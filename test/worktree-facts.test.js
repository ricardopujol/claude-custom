'use strict';
/**
 * host/worktree-facts.js: the git and disk facts W-PR2's model decides on, and the spike removal. Fakes first; then ONE real-git test
 * on a scratch repo this test makes in the temp folder (never a real worktree: every path below is under tmpDir()).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpDir } = require('./tmp-dir');
const facts = require('../host/worktree-facts');
const { readWorktreeFacts, listProjectWorktrees, briefName, makeGit } = facts;

test('briefName: CURRENT-<branch, / -> ->.md (the /handoff convention)', () => {
  assert.strictEqual(briefName('feat/home-open-cleanup'), 'CURRENT-feat-home-open-cleanup.md');
  assert.strictEqual(briefName('spike/a/b'), 'CURRENT-spike-a-b.md');
});

test('readWorktreeFacts: each fact from its own source; a failed read is null, never false or 0', async () => {
  const run = async (args) => {
    if (args[0] === 'status') return ' M a.js\n?? b.txt\n';
    if (args[0] === 'log') return '1795000000\n';
    throw new Error('unexpected');
  };
  const f = await readWorktreeFacts({ path: 'C:\\p\\feat-x', branch: 'feat/x', dev: 'C:\\p\\dev' }, {
    run, exists: (p) => p === path.join('C:\\p\\dev', 'documentation', 'handoffs', 'CURRENT-feat-x.md'), marker: () => ({ branch: 'feat/x' }),
  });
  assert.deepStrictEqual(f, { marker: true, brief: true, dirty: 2, lastCommitAt: 1795000000 * 1000, createdAt: null });
  const failing = await readWorktreeFacts({ path: 'C:\\p\\feat-x', branch: 'feat/x', dev: 'C:\\p\\dev' }, {
    run: async () => { throw new Error('git'); }, exists: () => { throw new Error('EPERM'); }, marker: () => { throw new Error('x'); },
  });
  assert.deepStrictEqual(failing, { marker: null, brief: null, dirty: null, lastCommitAt: null, createdAt: null });
  const odd = await readWorktreeFacts({ path: 'C:\\p\\feat-x', branch: 'feat/x', dev: 'C:\\p\\dev' }, {
    run: async (args) => (args[0] === 'log' ? 'not a time' : ''), exists: () => false, marker: () => null,
  });
  assert.deepStrictEqual(odd, { marker: false, brief: false, dirty: 0, lastCommitAt: null, createdAt: null });
});

test('listProjectWorktrees: dev first, then the siblings, each with its lock and prune flags; a git failure is null', async () => {
  const porcelain = [
    'worktree C:/p/dev', 'HEAD 1', 'branch refs/heads/develop', '',
    'worktree C:/p/feat-x', 'HEAD 2', 'branch refs/heads/feat/x', 'locked busy', '',
    'worktree C:/p/spike-y', 'HEAD 3', 'branch refs/heads/spike/y', 'prunable gitdir file points to non-existent location', '',
    'worktree C:/elsewhere/z', 'HEAD 4', 'branch refs/heads/z', '',
  ].join('\n');
  const rows = await listProjectWorktrees('C:\\p', { run: async () => porcelain });
  assert.deepStrictEqual(rows.map((r) => [path.basename(r.path), r.branch, r.isDev, r.locked, r.prunable]),
    [['dev', 'develop', true, false, false], ['feat-x', 'feat/x', false, true, false], ['spike-y', 'spike/y', false, false, true]]);
  assert.strictEqual(await listProjectWorktrees('C:\\p', { run: async () => { throw new Error('git'); } }), null);
});

test('real git, on a scratch repo: the facts of a worktree', async () => {
  const root = tmpDir('cc-wt-facts-');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe', windowsHide: true, encoding: 'utf8' });
  const dev = path.join(root, 'proj', 'dev');
  fs.mkdirSync(dev, { recursive: true });
  git(dev, 'init', '-q', '-b', 'develop');
  git(dev, 'commit', '-q', '--allow-empty', '-m', 'init');
  const spike = path.join(root, 'proj', 'spike-y');
  git(dev, 'worktree', 'add', '-q', spike, '-b', 'spike/y');
  const run = makeGit();
  const rows = await listProjectWorktrees(path.join(root, 'proj'), { run });
  assert.deepStrictEqual(rows.map((r) => r.branch), ['develop', 'spike/y']);
  const f = await readWorktreeFacts({ path: spike, branch: 'spike/y', dev }, { run });
  assert.strictEqual(f.marker, false);
  assert.strictEqual(f.brief, false);
  assert.strictEqual(f.dirty, 0);
  assert.ok(f.lastCommitAt > 0);
  fs.writeFileSync(path.join(spike, 'notes.txt'), 'unsaved');
  assert.strictEqual((await readWorktreeFacts({ path: spike, branch: 'spike/y', dev }, { run })).dirty, 1);
});

test('PR #270 Dexter 6 B: createdAt is when the worktree was made (its .git file\'s birth); a stat that fails is null', async () => {
  const run = async (args) => (args[0] === 'log' ? '1795000000\n' : '');
  const base = { path: 'C:\\p\\spike-x', branch: 'spike/x', dev: 'C:\\p\\dev' };
  const f = await readWorktreeFacts(base, { run, exists: () => false, marker: () => null, stat: (p) => { assert.strictEqual(p, path.join('C:\\p\\spike-x', '.git')); return { birthtimeMs: 1794000000000 }; } });
  assert.strictEqual(f.createdAt, 1794000000000);
  const failed = await readWorktreeFacts(base, { run, exists: () => false, marker: () => null, stat: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } });
  assert.strictEqual(failed.createdAt, null);
  const zero = await readWorktreeFacts(base, { run, exists: () => false, marker: () => null, stat: () => ({ birthtimeMs: 0 }) });
  assert.strictEqual(zero.createdAt, null, 'a 0 is no time');
});

test('PR #270 Dexter 1-3: this module removes nothing (no plain git worktree remove); a spike goes through host/remove-idle-spike.ps1', () => {
  assert.strictEqual(facts.removeSpikeWorktree, undefined);
  assert.doesNotMatch(fs.readFileSync(require.resolve('../host/worktree-facts'), 'utf8'), /'worktree', 'remove'/);
});
