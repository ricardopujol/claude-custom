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
const { readWorktreeFacts, listProjectWorktrees, briefName, briefState, makeGit } = facts;

test('briefName: CURRENT-<slug>.md, the remover\'s slug (Get-WorktreeDirName: \\ / : * ? " < > | and spaces -> -) (PR #270 Dexter 7 C)', () => {
  assert.strictEqual(briefName('feat/home-open-cleanup'), 'CURRENT-feat-home-open-cleanup.md');
  assert.strictEqual(briefName('spike/a/b'), 'CURRENT-spike-a-b.md');
  assert.strictEqual(briefName('feat/a|b'), 'CURRENT-feat-a-b.md');
  assert.strictEqual(briefName('feat/a  b:c'), 'CURRENT-feat-a-b-c.md');
});

// The remover's three places (Worktree.ps1 Get-LiveBrief), and a stat that fails with anything but "not there" is unknown
const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
const eacces = () => Object.assign(new Error('EACCES'), { code: 'EACCES' });
const fileAt = (want) => (q) => { if (want.includes(q)) return { isFile: () => true }; throw enoent(); };
const dirent = (name, dir = true) => ({ name, isDirectory: () => dir });
const W = { wt: 'C:\\p\\feat-x', dev: 'C:\\p\\dev', branch: 'feat/x' };

test('Dexter 7 B: a brief in the worktree\'s own documentation\\handoffs counts', () => {
  const at = path.join(W.wt, 'documentation', 'handoffs', 'CURRENT-feat-x.md');
  assert.strictEqual(briefState(W, { stat: fileAt([at]), readdir: () => [dirent('documentation')], tempDir: 'C:\\T' }), true);
});

test('Dexter 7 B: dev\'s documentation folder, whatever its case; with none, %TEMP%\\CURRENT-<project>-<slug>.md', () => {
  const inDev = path.join(W.dev, 'Documentation', 'handoffs', 'CURRENT-feat-x.md');
  assert.strictEqual(briefState(W, { stat: fileAt([inDev]), readdir: () => [dirent('Documentation')], tempDir: 'C:\\T' }), true);
  const inTemp = path.join('C:\\T', 'CURRENT-p-feat-x.md');
  assert.strictEqual(briefState(W, { stat: fileAt([inTemp]), readdir: () => [dirent('src')], tempDir: 'C:\\T' }), true);
  assert.strictEqual(briefState(W, { stat: fileAt([inTemp]), readdir: () => [dirent('Documentation')], tempDir: 'C:\\T' }), true,
    'with a docs folder in dev, %TEMP% is still looked at (host/lane-brief.js, PR #276 Dexter F3: the remover cannot see a hidden docs folder): a brief there keeps the worktree');
  assert.strictEqual(briefState(W, { stat: fileAt([]), readdir: () => [dirent('documentation', false)], tempDir: 'C:\\T' }), false, 'a FILE named documentation is no docs folder');
});

test('Dexter N2: a dev\\documentation that is a JUNCTION (a link, not a folder, in the listing) is followed: its brief counts', () => {
  const link = { name: 'Documentation', isDirectory: () => false, isSymbolicLink: () => true };
  const inDev = path.join(W.dev, 'Documentation', 'handoffs', 'CURRENT-feat-x.md');
  const stat = (q) => {
    if (q === path.join(W.dev, 'Documentation')) return { isFile: () => false, isDirectory: () => true };
    if (q === inDev) return { isFile: () => true, isDirectory: () => false };
    throw enoent();
  };
  assert.strictEqual(briefState(W, { stat, readdir: () => [link], tempDir: 'C:\\T' }), true);
  const broken = (q) => { if (q === path.join(W.dev, 'Documentation')) throw eacces(); throw enoent(); };
  assert.strictEqual(briefState(W, { stat: broken, readdir: () => [link], tempDir: 'C:\\T' }), null, 'a link that cannot be followed: unknown');
});

test('Dexter 7 A: a stat or a listing that fails with anything but "not there" is unknown (null), never "archived"', () => {
  assert.strictEqual(briefState(W, { stat: () => { throw eacces(); }, readdir: () => [dirent('documentation')], tempDir: 'C:\\T' }), null);
  assert.strictEqual(briefState(W, { stat: fileAt([]), readdir: () => { throw eacces(); }, tempDir: 'C:\\T' }), null);
  assert.strictEqual(briefState(W, { stat: fileAt([]), readdir: () => [], tempDir: 'C:\\T' }), false, 'nothing anywhere: archived');
  assert.strictEqual(briefState(W, { stat: fileAt([]), readdir: () => { throw enoent(); }, tempDir: 'C:\\T' }), null,
    'a dev that is not there is "not known" too, as host/lane-brief.js says (one rule for the menu and the cleanup)');
});

test('PR #270 merge: briefState IS host/lane-brief.js hasLiveBrief (one brief rule for the Lanes menu and the cleanup)', () => {
  const laneBrief = require('../host/lane-brief');
  const seen = [];
  const orig = laneBrief.hasLiveBrief;
  laneBrief.hasLiveBrief = (args) => { seen.push(args); return 'from-lane-brief'; };
  try {
    assert.strictEqual(briefState(W, { stat: fileAt([]), readdir: () => [], tempDir: 'C:\\T' }), 'from-lane-brief');
  } finally { laneBrief.hasLiveBrief = orig; }
  assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual([seen[0].dev, seen[0].branch, seen[0].worktree, seen[0].tempDir], [W.dev, W.branch, W.wt, 'C:\\T']);
  const found = path.join(W.wt, 'documentation', 'handoffs', 'CURRENT-feat-x.md');
  assert.strictEqual(briefState(W, { stat: (q) => { if (q === found) return { isFile: () => true }; throw eacces(); }, readdir: () => [dirent('documentation')], tempDir: 'C:\\T' }), true,
    'one place that has it is enough');
});

test('readWorktreeFacts: each fact from its own source; a failed read is null, never false or 0', async () => {
  const run = async (args) => {
    if (args[0] === 'status') return ' M a.js\n?? b.txt\n';
    if (args[0] === 'log') return '1795000000\n';
    throw new Error('unexpected');
  };
  const f = await readWorktreeFacts({ path: 'C:\\p\\feat-x', branch: 'feat/x', dev: 'C:\\p\\dev' }, {
    run, briefOf: () => true, marker: () => ({ branch: 'feat/x' }),
  });
  assert.deepStrictEqual(f, { marker: true, brief: true, dirty: 2, lastCommitAt: 1795000000 * 1000, createdAt: null });
  const failing = await readWorktreeFacts({ path: 'C:\\p\\feat-x', branch: 'feat/x', dev: 'C:\\p\\dev' }, {
    run: async () => { throw new Error('git'); }, briefOf: () => { throw new Error('EPERM'); }, marker: () => { throw new Error('x'); },
  });
  assert.deepStrictEqual(failing, { marker: null, brief: null, dirty: null, lastCommitAt: null, createdAt: null });
  const odd = await readWorktreeFacts({ path: 'C:\\p\\feat-x', branch: 'feat/x', dev: 'C:\\p\\dev' }, {
    run: async (args) => (args[0] === 'log' ? 'not a time' : ''), briefOf: () => false, marker: () => null,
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
  const f = await readWorktreeFacts(base, { run, briefOf: () => false, marker: () => null, stat: (p) => { assert.strictEqual(p, path.join('C:\\p\\spike-x', '.git')); return { birthtimeMs: 1794000000000 }; } });
  assert.strictEqual(f.createdAt, 1794000000000);
  const failed = await readWorktreeFacts(base, { run, briefOf: () => false, marker: () => null, stat: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } });
  assert.strictEqual(failed.createdAt, null);
  const zero = await readWorktreeFacts(base, { run, briefOf: () => false, marker: () => null, stat: () => ({ birthtimeMs: 0 }) });
  assert.strictEqual(zero.createdAt, null, 'a 0 is no time');
});

test('Dexter 10 A: strictKeyOf: the real path\'s key; a part not made yet climbs; any OTHER realpath error is null, never the spelling', () => {
  const real = (map) => (p) => { if (map[p] instanceof Error) throw map[p]; if (map[p]) return map[p]; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  const { strictKeyOf } = facts;
  const map = { 'C:\\Users\\ricar\\p': 'C:\\Users\\Ricardo Pujol\\p', 'C:\\Users\\ricar\\busy': Object.assign(new Error('EPERM'), { code: 'EPERM' }) };
  assert.strictEqual(strictKeyOf('C:\\Users\\ricar\\p', { realpath: real(map) }), 'c:\\users\\ricardo pujol\\p');
  assert.strictEqual(strictKeyOf('C:\\Users\\ricar\\p\\new\\sub', { realpath: real(map) }), 'c:\\users\\ricardo pujol\\p\\new\\sub');
  assert.strictEqual(strictKeyOf('C:\\Users\\ricar\\busy', { realpath: real(map) }), null);
  assert.strictEqual(strictKeyOf('', { realpath: real(map) }), null);
});

test('Dexter 10: on this machine both spellings of the user folder give ONE strict key (skipped without the junction)', { skip: !fs.existsSync('C:\\Users\\ricar') || !fs.existsSync('C:\\Users\\Ricardo Pujol') ? 'no C:\\Users\\ricar junction here' : false }, () => {
  const { strictKeyOf } = facts;
  const a = strictKeyOf('C:\\Users\\ricar\\VibeCode');
  const b = strictKeyOf('C:\\Users\\Ricardo Pujol\\VibeCode');
  assert.ok(a && a === b, `${a} vs ${b}`);
});

test('PR #270 Dexter 1-3: this module removes nothing (no plain git worktree remove); a spike goes through host/remove-idle-spike.ps1', () => {
  assert.strictEqual(facts.removeSpikeWorktree, undefined);
  assert.doesNotMatch(fs.readFileSync(require.resolve('../host/worktree-facts'), 'utf8'), /'worktree', 'remove'/);
});
