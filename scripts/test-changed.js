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
// A base that starts with "-" is refused before git is asked anything, so no option can reach it; rev-parse runs first and
// every call ends its options (--end-of-options, or -- before the paths) (PR #277 Dexter 3).
function changedFiles(base = 'develop', run = defaultGit) {
  if (typeof base !== 'string' || !base || base.startsWith('-')) throw new GitError(`'${base}' is not a base (a branch or commit)`);
  if (run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`]) === null) throw new GitError(`base '${base}' not found`);
  const outs = [
    ['diff', '--name-only', '-z', `${base}...HEAD`, '--'],
    ['diff', '--name-only', '-z', 'HEAD', '--'],
    ['ls-files', '-z', '--others', '--exclude-standard', '--'],
  ].map((args) => {
    const out = run(args);
    if (typeof out !== 'string') throw new GitError(`git failed: git ${args.join(' ')}`);
    return out;
  });
  const names = outs.join('\0').split('\0').map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
  return [...new Set(names)];
}

const JS = /\.(c|m)?js$/;

// Every test/ file, recursively, as a path relative to test/ with forward slashes: the same set the `test/**` glob of
// `npm test` sees (PR #277 Dexter 4).
function listTests(dir = path.join(ROOT, 'test')) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath || e.path, e.name)).replace(/\\/g, '/'))
    .sort();
}

// The relative requires in a test's text, each resolved from the test's own folder, without the extension: 'sub/tmp-dir'.
function requiredHelpers(testName, text) {
  const out = new Set();
  const re = /require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.add(path.posix.normalize(path.posix.join(path.posix.dirname(testName), m[1])).replace(JS, ''));
  }
  return out;
}

// PURE but for `readTest` (a test file's text, by its name relative to test/; only asked when a helper changed): the test
// files to run, sorted. `testNames` are relative to test/, subfolders included.
function selectTests(changed, testNames, readTest = () => '') {
  const out = new Set();
  const tests = testNames.filter(n => n.endsWith('.test.js'));
  for (const file of changed) {
    const parts = file.split('/');
    if (parts[0] === 'test') {
      const rel = parts.slice(1).join('/');
      if (file.endsWith('.test.js')) { if (tests.includes(rel)) out.add(file); continue; }
      if (!JS.test(file)) continue;
      // A helper (PR #277 L2): the tests whose require leads to it, from their own folder.
      const helper = rel.replace(JS, '');
      for (const t of tests) { if (requiredHelpers(t, readTest(t)).has(helper)) out.add(`test/${t}`); }
      continue;
    }
    if (!SOURCE_DIRS.includes(parts[0]) || !JS.test(file)) continue;
    const stem = parts[parts.length - 1].replace(JS, '').toLowerCase();
    for (const t of tests) {
      const name = path.posix.basename(t).toLowerCase();
      if (name === `${stem}.test.js` || name.startsWith(`${stem}-`)) out.add(`test/${t}`);
    }
  }
  return [...out].sort();
}

// A *.test.js inside this checkout's test/ folder (relative to the checkout, or absolute; either slash).
function isTestFile(f) {
  if (typeof f !== 'string' || !f.endsWith('.test.js')) return false;
  const rel = path.relative(path.join(ROOT, 'test'), path.resolve(ROOT, f));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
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
    // Only *.test.js under test/ (PR #277 Dexter 2): `node --test host/proc-start.js` loads the module, finds no test and
    // exits 0, a green run that tested nothing.
    const notTests = files.filter(f => !isTestFile(f));
    if (notTests.length) {
      log(`[test-changed] not a test file (a *.test.js under test/): ${notTests.join(' ')}: nothing was run`);
      log(USAGE);
      return 2;
    }
    return run(files, { spawn, log });
  }
  let changed;
  try { changed = changedFiles(argv[0] || 'develop', git); } catch (err) {
    if (!(err instanceof GitError)) throw err;
    log(`[test-changed] ${err.message}: nothing was run`);
    log(USAGE);
    return 2;
  }
  const names = testNames || listTests();
  const files = selectTests(changed, names, readTest);
  if (!files.length) {
    log('[test-changed] no test matches the changed files: nothing to run (the full `npm test` still runs before the PR)');
    return 0;
  }
  return run(files, { spawn, log });
}

module.exports = { changedFiles, selectTests, listTests, main, GitError };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
