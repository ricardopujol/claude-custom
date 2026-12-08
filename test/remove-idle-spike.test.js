'use strict';
/**
 * host/remove-idle-spike.ps1 (PR #270 Dexter 1-3, 5, Miguel B1): an idle spike's folder is removed only with the worktree skill's own
 * guards. REAL PowerShell and REAL git, on scratch repos this test makes under tmpDir(): never a real worktree. It dot-sources the
 * skill's installed Worktree.ps1 (the one Jiandu uses), so it is skipped when that is not installed.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn, spawnSync } = require('child_process');
const { tmpDir } = require('./tmp-dir');
const { scriptsDir } = require('../host/worktree-ops');

const SCRIPT = path.join(__dirname, '..', 'host', 'remove-idle-spike.ps1');
const SKILL = scriptsDir(process.env);
const skip = fs.existsSync(path.join(SKILL, 'Worktree.ps1')) ? false : `the worktree skill is not installed (${SKILL})`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe', windowsHide: true, encoding: 'utf8' });

function project(ignore = 'node_modules/\ndocumentation/\nnotes.txt\n') {
  const root = tmpDir('cc-spike-rm-');
  const container = path.join(root, 'proj');
  const dev = path.join(container, 'dev');
  fs.mkdirSync(dev, { recursive: true });
  git(dev, 'init', '-q', '-b', 'develop');
  fs.writeFileSync(path.join(dev, '.gitignore'), ignore);
  git(dev, 'add', '.gitignore');
  git(dev, 'commit', '-q', '-m', 'init');
  const spike = path.join(container, 'spike-x');
  git(dev, 'worktree', 'add', '-q', spike, '-b', 'spike/x');
  git(spike, 'commit', '-q', '--allow-empty', '-m', 'spike work');
  return { root, container, dev, spike };
}
function run(p, branch = 'spike/x', extra = []) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', SCRIPT, `-Path:${p}`, `-Branch:${branch}`, `-ScriptsDir:${SKILL}`, ...extra],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const branchThere = (dev, b) => git(dev, 'branch', '--list', b).trim() !== '';

test('real PowerShell: a clean, quiet spike is removed; its branch stays', { skip }, () => {
  const p = project();
  const r = run(p.spike);
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.out, /^removed: /);
  assert.ok(!fs.existsSync(p.spike));
  assert.ok(branchThere(p.dev, 'spike/x'), 'its commits are not lost');
});

test('real PowerShell (Dexter 1): a junction in the spike into a "dev" folder is unlinked first: its target survives', { skip }, () => {
  const p = project();
  const target = path.join(p.dev, 'node_modules');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'dev\'s own copy');
  execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(p.spike, 'node_modules'), target], { stdio: 'pipe', windowsHide: true });
  const r = run(p.spike);
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(!fs.existsSync(p.spike));
  assert.strictEqual(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'dev\'s own copy');
});

test('real PowerShell (Dexter 2): a gitignored notes file or documentation folder blocks; nothing is removed', { skip }, () => {
  const p = project();
  fs.writeFileSync(path.join(p.spike, 'notes.txt'), 'my notes');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2);
  assert.match(r.err, /holds gitignored files that removing it would delete \(notes\.txt\)/);
  assert.ok(fs.existsSync(path.join(p.spike, 'notes.txt')));
  const q = project();
  fs.mkdirSync(path.join(q.spike, 'documentation'));
  fs.writeFileSync(path.join(q.spike, 'documentation', 'plan.md'), '# plan');
  assert.strictEqual(run(q.spike).code, 2);
  assert.ok(fs.existsSync(path.join(q.spike, 'documentation', 'plan.md')));
});

test('real PowerShell (Dexter 2): another worktree inside the spike blocks', { skip }, () => {
  const p = project();
  git(p.dev, 'worktree', 'add', '-q', path.join(p.spike, 'inner'), '-b', 'feat/inner');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2);
  assert.match(r.err, /another worktree inside it|unsaved file/);
  assert.ok(fs.existsSync(path.join(p.spike, 'inner')));
});

test('real PowerShell (Dexter 3, Miguel B1): a folder in use (a process working in it) blocks; every file stays', { skip }, async () => {
  const p = project();
  fs.writeFileSync(path.join(p.spike, 'a.txt'), 'tracked');
  git(p.spike, 'add', 'a.txt');
  git(p.spike, 'commit', '-q', '-m', 'a');
  const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: p.spike, stdio: 'ignore', windowsHide: true });
  try {
    await new Promise((r) => setTimeout(r, 500));
    const r = run(p.spike);
    assert.strictEqual(r.code, 2, r.err);
    assert.match(r.err, /is in use/);
    assert.ok(fs.existsSync(path.join(p.spike, 'a.txt')), 'no file was deleted');
  } finally {
    holder.kill();          // kill-ok(held-handle): this test's own child
  }
});

test('real PowerShell (Dexter 5): a detached HEAD with new commits, or another branch, blocks', { skip }, () => {
  const p = project();
  git(p.spike, 'checkout', '-q', '--detach');
  git(p.spike, 'commit', '-q', '--allow-empty', '-m', 'on no branch');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2);
  assert.match(r.err, /^it is on a detached HEAD now$/);
  assert.ok(fs.existsSync(p.spike));
  const q = project();
  git(q.spike, 'checkout', '-q', '-b', 'feat/real');
  assert.match(run(q.spike).err, /^it is on feat\/real now$/);
});

test('real PowerShell: dev, a non-spike branch, and the remover\'s own folder are refused; a folder already gone is "already removed"', { skip }, () => {
  const p = project();
  assert.strictEqual(run(p.dev, 'spike/x').code, 2, 'dev');
  assert.strictEqual(run(p.spike, 'feat/x').code, 2, 'not spike/*');
  assert.match(run(p.spike, 'spike/x', [`-CurrentPath:${path.join(p.spike, 'sub')}`]).err, /is the folder this remover runs in/);
  assert.ok(fs.existsSync(p.spike));
  const gone = run(path.join(p.container, 'spike-gone'));
  assert.strictEqual(gone.code, 0);
  assert.match(gone.out, /^already removed: /);
});

// ---- PR #270 Q11 (Miguel N1): what can be made again does not block ----------------------------------------------------------------

const Q11_IGNORE = 'node_modules/\n.venv/\n.harness/\ndocumentation/\nnode_modules_backup\n';
function setup(dev, text) {
  fs.mkdirSync(path.join(dev, '.claude-custom'), { recursive: true });
  fs.writeFileSync(path.join(dev, '.claude-custom', 'worktree-setup.json'), text);
  // dev's own copy of what setup copies (Dexter Q11-3: a spike's copy goes only while it is the same as dev's)
  fs.mkdirSync(path.join(dev, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(dev, '.harness', 'hook-helper.exe'), 'copied by worktree-setup.json');
}
function remakeable(spike, { harness = true } = {}) {
  fs.mkdirSync(path.join(spike, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(spike, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;');
  fs.mkdirSync(path.join(spike, '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(spike, '.venv', 'pyvenv.cfg'), 'home = x');
  if (harness) {
    fs.mkdirSync(path.join(spike, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(spike, '.harness', 'hook-helper.exe'), 'copied by worktree-setup.json');
  }
}
const SETUP = JSON.stringify({ copy: ['.harness/hook-helper.exe'], run: ['npm ci'] });

test('real PowerShell (Q11): a spike with a real node_modules, a .venv and the copied .harness item is removed; its branch stays', { skip }, () => {
  const p = project(Q11_IGNORE);
  setup(p.dev, SETUP);
  remakeable(p.spike);
  const r = run(p.spike);
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(!fs.existsSync(p.spike));
  assert.ok(branchThere(p.dev, 'spike/x'));
});

test('real PowerShell (Q11): an ignored documentation\notes.md still blocks, beside what can be made again', { skip }, () => {
  const p = project(Q11_IGNORE);
  setup(p.dev, SETUP);
  remakeable(p.spike);
  fs.mkdirSync(path.join(p.spike, 'documentation'));
  fs.writeFileSync(path.join(p.spike, 'documentation', 'notes.md'), '# notes');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2, r.err);
  assert.match(r.err, /^it holds gitignored files that removing it would delete \(documentation\/\)$/);
  assert.strictEqual(fs.readFileSync(path.join(p.spike, 'documentation', 'notes.md'), 'utf8'), '# notes');
});

test('real PowerShell (Q11): names that only look alike block: node_modules_backup, a nested node_modules, another file in .harness', { skip }, () => {
  const a = project(Q11_IGNORE);
  setup(a.dev, SETUP);
  remakeable(a.spike);
  fs.writeFileSync(path.join(a.spike, 'node_modules_backup'), 'my backup');
  assert.match(run(a.spike).err, /\(node_modules_backup\)/);
  assert.ok(fs.existsSync(path.join(a.spike, 'node_modules_backup')));
  const b = project(Q11_IGNORE);
  setup(b.dev, SETUP);
  fs.mkdirSync(path.join(b.spike, 'sub', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(b.spike, 'sub', 'node_modules', 'x.js'), 'x');
  assert.strictEqual(run(b.spike).code, 2, 'only a top-level node_modules is allowed');
  assert.ok(fs.existsSync(path.join(b.spike, 'sub', 'node_modules', 'x.js')));
  const c = project(Q11_IGNORE);
  setup(c.dev, SETUP);
  remakeable(c.spike);
  fs.mkdirSync(path.join(c.spike, '.harness', 'hosts'));
  fs.writeFileSync(path.join(c.spike, '.harness', 'hosts', '7787.json'), '{}');
  assert.match(run(c.spike).err, /\(\.harness\/\)/, 'a .harness with more than the copied item');
  assert.ok(fs.existsSync(path.join(c.spike, '.harness', 'hosts', '7787.json')));
});

test('real PowerShell (Q11): a worktree-setup.json that cannot be read allows node_modules and .venv only', { skip }, () => {
  const p = project(Q11_IGNORE);
  setup(p.dev, '{ not json');
  remakeable(p.spike);
  assert.match(run(p.spike).err, /\(\.harness\/\)/);
  assert.ok(fs.existsSync(path.join(p.spike, '.harness', 'hook-helper.exe')));
  const q = project(Q11_IGNORE);
  remakeable(q.spike, { harness: false });          // no worktree-setup.json at all
  const r = run(q.spike);
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(!fs.existsSync(q.spike));
});

test('real PowerShell (G3, Miguel N4): a refusal is the reason only: no branch, no full path, no "removed"', { skip }, () => {
  const p = project();
  fs.writeFileSync(path.join(p.spike, 'notes.txt'), 'my notes');
  fs.writeFileSync(path.join(p.spike, 'draft.md'), 'untracked');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2);
  assert.strictEqual(r.err, 'it has 1 unsaved file');
  const q = project();
  git(q.spike, 'checkout', '-q', '-b', 'feat/real');
  assert.strictEqual(run(q.spike).err, 'it is on feat/real now');
  for (const e of [r.err, run(q.spike, 'feat/x').err, run(q.dev).err]) {
    assert.ok(!e.includes(q.root) && !e.includes(p.root) && !/removed|spike\/x/i.test(e), e);
  }
});

// ---- PR #270 Dexter Q11 review ----------------------------------------------------------------------------------------------------

test('real PowerShell (Dexter Q11-1): a git repository with an edit inside .venv or node_modules blocks; the edit stays', { skip }, () => {
  for (const where of [['.venv', 'src', 'pkg'], ['node_modules', 'x']]) {
    const p = project(Q11_IGNORE);
    setup(p.dev, SETUP);
    remakeable(p.spike);
    const clone = path.join(p.spike, ...where);
    fs.mkdirSync(clone, { recursive: true });
    git(clone, 'init', '-q');
    fs.writeFileSync(path.join(clone, 'module.py'), 'my edit, never committed');
    const r = run(p.spike);
    assert.strictEqual(r.code, 2, `${path.join(...where)}: ${r.err}`);
    assert.strictEqual(r.err, `it has a repository inside ${where[0]} (${path.join(...where, '.git')})`);
    assert.strictEqual(fs.readFileSync(path.join(clone, 'module.py'), 'utf8'), 'my edit, never committed');
  }
  const w = project(Q11_IGNORE);                    // a .git FILE (a worktree of another repo) counts too
  fs.mkdirSync(path.join(w.spike, 'node_modules', 'y'), { recursive: true });
  fs.writeFileSync(path.join(w.spike, 'node_modules', 'y', '.git'), 'gitdir: C:/elsewhere/.git/worktrees/y');
  const wr = run(w.spike);
  assert.strictEqual(wr.code, 2, wr.err);        // Dexter Q11 r2 L1: refused, not only worded
  assert.match(wr.err, /^it has a repository inside node_modules /);
  assert.ok(fs.existsSync(path.join(w.spike, 'node_modules', 'y', '.git')));
});

const RULES = path.join(__dirname, '..', 'host', 'remove-idle-spike-rules.ps1');
const Q11_MORE = `${Q11_IGNORE}.env\n*.pem\n`;
/** A project whose dev commits `tracked` (relative path -> text) before the spike is made. */
function projectWith(ignore, tracked) {
  const p = project(ignore);
  for (const [rel, text] of Object.entries(tracked)) {
    fs.mkdirSync(path.dirname(path.join(p.dev, rel)), { recursive: true });
    fs.writeFileSync(path.join(p.dev, rel), text);
    git(p.dev, 'add', rel);
  }
  git(p.dev, 'commit', '-q', '-m', 'tracked');
  git(p.spike, 'merge', '-q', '--no-edit', 'develop');
  return p;
}
/** Get-CopiedItems on a dev, called alone (it reads only). */
function copiedItems(dev) {
  const cmd = `. '${path.join(SKILL, 'Worktree.ps1')}'; . '${RULES}'; @(Get-CopiedItems '${dev}') -join '|'`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  assert.strictEqual(r.status, 0, r.stderr);
  return (r.stdout || '').trim();
}

test('real PowerShell (Dexter Q11-2): a manifest setup would refuse grants nothing: "/documentation", "copy" as a string, a non-string item', { skip }, () => {
  for (const manifest of [{ copy: ['/documentation'] }, { copy: ['\\documentation'] }, { copy: 'documentation' }, { copy: ['documentation', 5] }, { copy: ['documentation'], extra: 1 }]) {
    const p = project(Q11_MORE);
    setup(p.dev, JSON.stringify(manifest));
    fs.mkdirSync(path.join(p.dev, 'documentation'));
    fs.writeFileSync(path.join(p.dev, 'documentation', 'notes.md'), '# notes');
    fs.mkdirSync(path.join(p.spike, 'documentation'));
    fs.writeFileSync(path.join(p.spike, 'documentation', 'notes.md'), '# notes');
    const r = run(p.spike);
    assert.strictEqual(r.code, 2, `${JSON.stringify(manifest)}: ${r.err}`);
    assert.strictEqual(fs.readFileSync(path.join(p.spike, 'documentation', 'notes.md'), 'utf8'), '# notes');
  }
  for (const manifest of [{ copy: '.env' }, { copy: ['.env', 5] }]) {
    const p = project(Q11_MORE);
    setup(p.dev, JSON.stringify(manifest));
    fs.writeFileSync(path.join(p.dev, '.env'), 'A=1');
    fs.writeFileSync(path.join(p.spike, '.env'), 'A=1');
    assert.match(run(p.spike).err, /\(\.env\)/, JSON.stringify(manifest));
    assert.ok(fs.existsSync(path.join(p.spike, '.env')));
  }
  const ok = project(Q11_MORE);
  setup(ok.dev, JSON.stringify({ copy: ['certs/', 'a\\b'], run: [] }));
  assert.strictEqual(copiedItems(ok.dev), 'certs|a/b', 'a valid manifest: a folder\'s trailing slash and backslashes are fine');
});

test('real PowerShell (Dexter Q11-5): an item with an empty, "." or ".." segment is dropped', { skip }, () => {
  const p = project(Q11_IGNORE);
  setup(p.dev, JSON.stringify({ copy: ['a//b', 'a/./b', 'a/../b', 'ok/x'] }));
  assert.strictEqual(copiedItems(p.dev), 'ok/x');
});

test('real PowerShell (Dexter Q11-4): a file git lists on its own inside a copied folder does not block', { skip }, () => {
  const p = projectWith(Q11_MORE, { 'certs/README.md': 'tracked' });
  setup(p.dev, JSON.stringify({ copy: ['certs'] }));
  fs.writeFileSync(path.join(p.dev, 'certs', 'a.pem'), 'KEY');
  fs.writeFileSync(path.join(p.spike, 'certs', 'a.pem'), 'KEY');
  const r = run(p.spike);
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(!fs.existsSync(p.spike));
});

test('real PowerShell (Dexter Q11-6): names compare ordinally: "node_modules" + a soft hyphen is another name and blocks', { skip }, () => {
  const p = project('node_modules*\n');
  git(p.dev, 'config', 'core.quotePath', 'false');
  const lookAlike = path.join(p.spike, 'node_modules­');
  fs.mkdirSync(lookAlike);
  fs.writeFileSync(path.join(lookAlike, 'mine.txt'), 'a person\'s files');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2, r.err);
  assert.strictEqual(fs.readFileSync(path.join(lookAlike, 'mine.txt'), 'utf8'), 'a person\'s files');
});

test('real PowerShell (Dexter Q11-3, Q13): a copied item goes only while it is the same as dev\'s, and dev has it', { skip }, () => {
  const edited = project(Q11_MORE);
  setup(edited.dev, JSON.stringify({ copy: ['.env'] }));
  fs.writeFileSync(path.join(edited.dev, '.env'), 'A=1\n');
  fs.writeFileSync(path.join(edited.spike, '.env'), 'A=1\nB=2\n');
  const r = run(edited.spike);
  assert.strictEqual(r.code, 2, r.err);
  assert.strictEqual(r.err, 'it has a changed .env');
  assert.strictEqual(fs.readFileSync(path.join(edited.spike, '.env'), 'utf8'), 'A=1\nB=2\n');

  const lost = project(Q11_IGNORE);
  setup(lost.dev, SETUP);
  fs.rmSync(path.join(lost.dev, '.harness', 'hook-helper.exe'));
  remakeable(lost.spike);
  assert.strictEqual(run(lost.spike).err, 'dev has no .harness/hook-helper.exe');
  assert.ok(fs.existsSync(path.join(lost.spike, '.harness', 'hook-helper.exe')), 'the only copy left stays');

  const folder = project(Q11_IGNORE);                 // a copied FOLDER compares every file in it
  setup(folder.dev, JSON.stringify({ copy: ['.harness'] }));
  remakeable(folder.spike);
  fs.writeFileSync(path.join(folder.spike, '.harness', 'hook-helper.exe'), 'rebuilt in the spike');
  assert.strictEqual(run(folder.spike).err, 'it has a changed .harness/hook-helper.exe');

  const same = project(Q11_MORE);
  setup(same.dev, JSON.stringify({ copy: ['.env', '.harness'] }));
  fs.writeFileSync(path.join(same.dev, '.env'), 'A=1\n');
  fs.writeFileSync(path.join(same.spike, '.env'), 'A=1\n');
  remakeable(same.spike);
  const ok = run(same.spike);
  assert.strictEqual(ok.code, 0, ok.err);
  assert.ok(!fs.existsSync(same.spike), 'identical copies are removed');
});

test('real PowerShell (Dexter Q11 r2 M2): a non-ASCII folder (config\\café, a clone + notes) inside a copied config blocks; both stay', { skip }, () => {
  const p = projectWith('config/*\n!config/README.md\n', { 'config/README.md': 'tracked' });
  setup(p.dev, JSON.stringify({ copy: ['config'] }));
  const cafe = path.join(p.spike, 'config', 'café');
  fs.mkdirSync(cafe, { recursive: true });
  git(cafe, 'init', '-q');
  fs.writeFileSync(path.join(cafe, 'notes.md'), 'my notes');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2, r.err);
  assert.strictEqual(fs.readFileSync(path.join(cafe, 'notes.md'), 'utf8'), 'my notes');
  assert.ok(fs.existsSync(path.join(cafe, '.git')));
});

test('real PowerShell (Dexter Q11 r2 M1): another VCS checkout (.hg, .svn, .bzr, _darcs; folder or file) inside .venv blocks; the edit stays', { skip }, () => {
  for (const [name, asFile] of [['.hg', false], ['.svn', false], ['.bzr', true], ['_darcs', false]]) {
    const p = project(Q11_IGNORE);
    const pkg = path.join(p.spike, '.venv', 'src', 'pkg');
    fs.mkdirSync(pkg, { recursive: true });
    if (asFile) fs.writeFileSync(path.join(pkg, name), 'x');
    else fs.mkdirSync(path.join(pkg, name));
    fs.writeFileSync(path.join(pkg, 'module.py'), 'my edit');
    const r = run(p.spike);
    assert.strictEqual(r.code, 2, `${name}: ${r.err}`);
    assert.strictEqual(r.err, `it has a repository inside .venv (${path.join('.venv', 'src', 'pkg', name)})`);
    assert.strictEqual(fs.readFileSync(path.join(pkg, 'module.py'), 'utf8'), 'my edit');
  }
});

test('real PowerShell (Dexter Q11 r2 L1): a junction inside .venv is skipped, never followed: a .git behind it does not block, and it stays', { skip }, () => {
  const p = project(Q11_IGNORE);
  const target = path.join(p.root, 'outside-pkg');   // a scratch folder of this test, outside the spike
  fs.mkdirSync(target);
  git(target, 'init', '-q');
  fs.writeFileSync(path.join(target, 'module.py'), 'kept');
  fs.mkdirSync(path.join(p.spike, '.venv', 'lib'), { recursive: true });
  execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(p.spike, '.venv', 'lib', 'j'), target], { stdio: 'pipe', windowsHide: true });
  const r = run(p.spike);
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(!fs.existsSync(p.spike));
  assert.ok(fs.existsSync(path.join(target, '.git')) && fs.readFileSync(path.join(target, 'module.py'), 'utf8') === 'kept', 'the link\'s target stays');
});

test('real PowerShell (Dexter Q11 r2 L1): a .git that is itself a junction still blocks', { skip }, () => {
  const p = project(Q11_IGNORE);
  const realGit = path.join(p.root, 'real-git');
  fs.mkdirSync(realGit);
  const pkg = path.join(p.spike, '.venv', 'src', 'pkg');
  fs.mkdirSync(pkg, { recursive: true });
  execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(pkg, '.git'), realGit], { stdio: 'pipe', windowsHide: true });
  fs.writeFileSync(path.join(pkg, 'module.py'), 'my edit');
  const r = run(p.spike);
  assert.strictEqual(r.code, 2, r.err);
  assert.match(r.err, /^it has a repository inside \.venv /);
  assert.ok(fs.existsSync(path.join(pkg, 'module.py')));
});

test('real PowerShell (Dexter Q11 r2 L1): a folder inside .venv that cannot be listed blocks (not known to be free of a repository)', { skip }, () => {
  const p = project(Q11_IGNORE);
  const locked = path.join(p.spike, '.venv', 'src', 'locked');
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(locked, 'module.py'), 'x');
  // deny "list folder" to Everyone on this scratch folder only; the finally gives it back so the temp folder can be cleaned
  execFileSync('icacls.exe', [locked, '/deny', '*S-1-1-0:(RD)'], { stdio: 'pipe', windowsHide: true });
  try {
    const r = run(p.spike);
    assert.strictEqual(r.code, 2, r.err);
    assert.strictEqual(r.err, `it has a folder that cannot be read inside .venv (${path.join('.venv', 'src', 'locked')})`, 'the walk\'s own branch');
  } finally {
    execFileSync('icacls.exe', [locked, '/remove:d', '*S-1-1-0'], { stdio: 'pipe', windowsHide: true });
  }
  assert.ok(fs.existsSync(path.join(locked, 'module.py')));
});
