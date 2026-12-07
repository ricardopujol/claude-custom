'use strict';
/**
 * The iterate loop (BACKLOG #218): run only the tests that the work on this branch touches, under the heavy lock.
 *
 *   npm run test:changed                 tests for what changed since develop (committed, staged, unstaged, untracked)
 *   npm run test:changed -- main         ... since another base
 *   npm run test:file -- test/a.test.js  the named files only
 *
 * Which tests: every changed test/*.test.js; for a changed helper in test/ (tmp-dir.js), every test that requires it; and,
 * for each changed source file (app/, host/, verify/, scripts/, bin/), every test whose name starts with that file's name
 * (host/proc-start.js -> test/proc-start.test.js, test/proc-start-kills.test.js). A guess by name, so it can miss a test
 * that loads the module under another name: the full `npm test` still runs once before the PR. With nothing selected it
 * says so and exits 0.
 *
 * A base git does not know, or any git call that fails, is an error (exit 2), never an empty change list: a failed read
 * must not look like "nothing changed" (PR #277 Miguel M1).
 *
 * The run itself is `node --test --test-concurrency=2 <files>` through scripts/with-heavy-lock.js, so the lock rules, its
 * up-to-20-minute wait and the NOT RUN exit 75 are the same as `npm test`'s; the run's exit code passes through.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn: realSpawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'host', 'verify', 'scripts', 'bin'];
const USAGE = 'usage: npm run test:changed [-- <base>]   |   npm run test:file -- <test file> [<test file> ...]';

class GitError extends Error {}

// git's output, or null when it failed (not run, non-zero exit).
function defaultGit(args, cwd = ROOT) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}

// Repo-relative paths, forward slashes, of every file changed against `base`: the branch's commits, the index, the work tree
// and untracked files. NUL-separated (-z), so a path git would quote (non-ASCII, PR #277 L4) comes back as it is. Throws a
// GitError when the base is unknown or any git call fails.
function changedFiles(base = 'develop', run = defaultGit) {
  if (run(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]) === null) throw new GitError(`base '${base}' not found`);
  const outs = [
    ['diff', '--name-only', '-z', `${base}...HEAD`],
    ['diff', '--name-only', '-z', 'HEAD'],
    ['ls-files', '-z', '--others', '--exclude-standard'],
  ].map((args) => {
    const out = run(args);
    if (typeof out !== 'string') throw new GitError(`git failed: git ${args.join(' ')}`);
    return out;
  });
  const names = outs.join('\0').split('\0').map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
  return [...new Set(names)];
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// PURE but for `readTest` (a test file's text, by name; only asked about when a helper changed): the test files to run, sorted.
function selectTests(changed, testNames, readTest = () => '') {
  const out = new Set();
  const tests = testNames.filter(n => n.endsWith('.test.js'));
  for (const file of changed) {
    const parts = file.split('/');
    if (parts[0] === 'test') {
      if (parts.length !== 2) continue;
      if (file.endsWith('.test.js')) { if (tests.includes(parts[1])) out.add(file); continue; }
      if (!/\.(c|m)?js$/.test(file)) continue;
      // A helper (PR #277 L2): the tests that require it, as './tmp-dir' or './tmp-dir.js'.
      const stem = parts[1].replace(/\.(c|m)?js$/, '');
      const re = new RegExp(`require\\(\\s*['"]\\./${escapeRe(stem)}(\\.(c|m)?js)?['"]\\s*\\)`);
      for (const t of tests) { if (re.test(readTest(t))) out.add(`test/${t}`); }
      continue;
    }
    if (!SOURCE_DIRS.includes(parts[0]) || !/\.(c|m)?js$/.test(file)) continue;
    const stem = parts[parts.length - 1].replace(/\.(c|m)?js$/, '').toLowerCase();
    for (const t of tests) {
      const name = t.toLowerCase();
      if (name === `${stem}.test.js` || name.startsWith(`${stem}-`)) out.add(`test/${t}`);
    }
  }
  return [...out].sort();
}

function run(files, { spawn = realSpawn, log = console.error } = {}) {
  log(`[test-changed] ${files.length} file(s): ${files.join(' ')}`);
  const args = [path.join(ROOT, 'scripts', 'with-heavy-lock.js'), process.execPath, '--test', '--test-concurrency=2', ...files];
  return new Promise((resolve) => {
    let child;
    try { child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit' }); } catch (err) {
      log(`[test-changed] could not start: ${err && err.message}`); return resolve(1);
    }
    child.on('error', (err) => { log(`[test-changed] could not start: ${err && err.message}`); resolve(1); });
    child.on('exit', (code) => resolve(Number.isInteger(code) ? code : 1));
  });
}

async function main(argv, {
  git = defaultGit, spawn = realSpawn, log = console.error,
  testNames = null, readTest = (name) => fs.readFileSync(path.join(ROOT, 'test', name), 'utf8'),
} = {}) {
  if (argv[0] === '--files') {
    const files = argv.slice(1);
    if (!files.length) { log(USAGE); return 2; }
    return run(files, { spawn, log });
  }
  let changed;
  try { changed = changedFiles(argv[0] || 'develop', git); } catch (err) {
    if (!(err instanceof GitError)) throw err;
    log(`[test-changed] ${err.message}: nothing was run`);
    log(USAGE);
    return 2;
  }
  const names = testNames || fs.readdirSync(path.join(ROOT, 'test'));
  const files = selectTests(changed, names, readTest);
  if (!files.length) {
    log('[test-changed] no test matches the changed files: nothing to run (the full `npm test` still runs before the PR)');
    return 0;
  }
  return run(files, { spawn, log });
}

module.exports = { changedFiles, selectTests, main, GitError };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
