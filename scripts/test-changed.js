'use strict';
/**
 * The iterate loop (BACKLOG #218): run only the tests that the work on this branch touches, under the heavy lock.
 *
 *   npm run test:changed                 tests for what changed since develop (committed, staged, unstaged, untracked)
 *   npm run test:changed -- main         ... since another base
 *   npm run test:file -- test/a.test.js  the named files only
 *
 * Which tests: every changed test/*.test.js, plus, for each changed source file (app/, host/, verify/, scripts/, bin/), every
 * test whose name starts with that file's name (host/proc-start.js -> test/proc-start.test.js, test/proc-start-kills.test.js).
 * A guess by name, so it can miss a test that loads the module under another name: the full `npm test` still runs once
 * before the PR. With nothing selected it says so and exits 0.
 *
 * The run itself is `node --test --test-concurrency=2 <files>` through scripts/with-heavy-lock.js, so the lock rules and
 * the NOT RUN exit 75 are the same as `npm test`'s.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'host', 'verify', 'scripts', 'bin'];

function git(args, cwd = ROOT) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

// Repo-relative paths, forward slashes, of every file changed against `base`: the branch's commits, the index, the work tree
// and untracked files.
function changedFiles(base = 'develop', run = git) {
  const lines = [
    run(['diff', '--name-only', `${base}...HEAD`]),
    run(['diff', '--name-only', 'HEAD']),
    run(['ls-files', '--others', '--exclude-standard']),
  ].join('\n').split(/\r?\n/).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
  return [...new Set(lines)];
}

// PURE: the test files to run, sorted, from the changed paths and the list of test file names in test/.
function selectTests(changed, testNames) {
  const out = new Set();
  const tests = testNames.filter(n => n.endsWith('.test.js'));
  for (const file of changed) {
    const parts = file.split('/');
    if (parts[0] === 'test') {
      if (parts.length === 2 && file.endsWith('.test.js') && tests.includes(parts[1])) out.add(file);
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

function run(files, { log = console.error } = {}) {
  if (!files.length) { log('[test-changed] no test matches the changed files: nothing to run (the full `npm test` still runs before the PR)'); return Promise.resolve(0); }
  log(`[test-changed] ${files.length} file(s): ${files.join(' ')}`);
  const args = [path.join(ROOT, 'scripts', 'with-heavy-lock.js'), process.execPath, '--test', '--test-concurrency=2', ...files];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
    child.on('error', (err) => { log(`[test-changed] could not start: ${err && err.message}`); resolve(1); });
    child.on('exit', (code) => resolve(code === null ? 1 : code));
  });
}

module.exports = { changedFiles, selectTests };

if (require.main === module) {
  const argv = process.argv.slice(2);
  let files;
  if (argv[0] === '--files') {
    files = argv.slice(1);
  } else {
    const testNames = fs.readdirSync(path.join(ROOT, 'test'));
    files = selectTests(changedFiles(argv[0] || 'develop'), testNames);
  }
  run(files).then((code) => { process.exitCode = code; });
}
