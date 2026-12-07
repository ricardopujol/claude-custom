'use strict';
/**
 * The iterate loop's choice of tests (BACKLOG #218, scripts/test-changed.js): changed tests run, and a changed source file
 * brings the tests named after it. Nothing else.
 */
const test = require('node:test');
const assert = require('node:assert');
const { selectTests, changedFiles } = require('../scripts/test-changed');

const TESTS = ['proc-start.test.js', 'proc-start-kills.test.js', 'proc-starter.test.js', 'repo-guard.test.js', 'tmp-dir.js', 'launch-electron.test.js'];

test('a changed test file runs; a helper in test/ that is not a test does not', () => {
  assert.deepStrictEqual(selectTests(['test/repo-guard.test.js', 'test/tmp-dir.js'], TESTS), ['test/repo-guard.test.js']);
});

test('a changed source file brings its own tests and the "<name>-..." ones, not a longer name that only starts the same', () => {
  assert.deepStrictEqual(selectTests(['host/proc-start.js'], TESTS), ['test/proc-start-kills.test.js', 'test/proc-start.test.js']);
});

test('a source file under verify/lib counts by its own name; docs, json and other folders bring nothing', () => {
  assert.deepStrictEqual(selectTests(['verify/lib/launch-electron.js'], TESTS), ['test/launch-electron.test.js']);
  assert.deepStrictEqual(selectTests(['README.md', 'package.json', 'documentation/x.js', 'host/notes.md'], TESTS), []);
});

test('a test that was deleted is not run; duplicates collapse; the order is sorted', () => {
  assert.deepStrictEqual(selectTests(['test/gone.test.js', 'host/repo-guard.js', 'test/repo-guard.test.js'], TESTS), ['test/repo-guard.test.js']);
});

test('changedFiles joins the branch diff, the work tree and untracked files, with forward slashes and no repeats', () => {
  const g = fakeGit(okBase('main', 'host\\a.js\0host/b.js\0', 'host/b.js\0', 'test/new.test.js\0'));
  assert.deepStrictEqual(changedFiles('main', g.run), ['host/a.js', 'host/b.js', 'test/new.test.js']);
  assert.ok(g.calls.includes('diff --name-only -z main...HEAD --'), g.calls.join(' | '));
});

// ---- PR #277 Miguel M1, L2-L5 ----
const EventEmitter = require('node:events');
const { main } = require('../scripts/test-changed');

// A git that answers from a table: a key missing from it is a git failure (null), as the real one reports.
function fakeGit(table) {
  const calls = [];
  const run = (args) => { calls.push(args.join(' ')); const k = args.join(' '); return Object.prototype.hasOwnProperty.call(table, k) ? table[k] : null; };
  return { run, calls };
}
const okBase = (base, diff = '', head = '', untracked = '') => ({
  [`rev-parse --verify --quiet --end-of-options ${base}^{commit}`]: 'abc\n',
  [`diff --name-only -z ${base}...HEAD --`]: diff,
  'diff --name-only -z HEAD --': head,
  'ls-files -z --others --exclude-standard --': untracked,
});

function fakeSpawn(exitCode) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', exitCode));
    return child;
  };
  return { spawn, calls };
}

test('M1: a base git does not know is said, and exits 2: never "nothing to run"', async () => {
  const g = fakeGit({});
  const logs = [];
  const code = await main(['origin/develp'], { git: g.run, spawn: fakeSpawn(0).spawn, log: (s) => logs.push(s), testNames: TESTS });
  assert.strictEqual(code, 2);
  assert.match(logs.join('\n'), /base 'origin\/develp' not found/);
  assert.ok(!/nothing to run/.test(logs.join('\n')));
});

test('M1: a git failure after the base check is an error too (exit 2), not an empty change list', async () => {
  const t = okBase('develop');
  delete t['ls-files -z --others --exclude-standard --'];
  const logs = [];
  const code = await main([], { git: fakeGit(t).run, spawn: fakeSpawn(0).spawn, log: (s) => logs.push(s), testNames: TESTS });
  assert.strictEqual(code, 2);
  assert.match(logs.join('\n'), /git failed/);
});

test('L4: paths are read NUL-separated (-z), so a name with spaces or non-ASCII letters comes back as it is', () => {
  const g = fakeGit(okBase('develop', 'host/ä b.js\0test/proc-start.test.js\0', '', ''));
  assert.deepStrictEqual(changedFiles('develop', g.run), ['host/ä b.js', 'test/proc-start.test.js']);
  assert.ok(g.calls.every(c => c.startsWith('rev-parse') || c.includes('-z')), g.calls.join(' | '));
});

test('L2: a changed test helper selects the tests that require it', () => {
  const sources = { 'proc-start.test.js': "const { tmpDir } = require('./tmp-dir');", 'repo-guard.test.js': 'nothing here', 'launch-electron.test.js': 'require("./tmp-dir.js")' };
  assert.deepStrictEqual(selectTests(['test/tmp-dir.js'], TESTS, (n) => sources[n] || ''),
    ['test/launch-electron.test.js', 'test/proc-start.test.js']);
});

test('L3: test:file with no files prints a usage line and exits 2', async () => {
  const logs = [];
  const s = fakeSpawn(0);
  const code = await main(['--files'], { git: fakeGit({}).run, spawn: s.spawn, log: (x) => logs.push(x), testNames: TESTS });
  assert.strictEqual(code, 2);
  assert.match(logs.join('\n'), /usage/i);
  assert.strictEqual(s.calls.length, 0);
});

test('L5: --files runs exactly the named files under the heavy lock, and the run\'s exit code passes through (75 stays 75, null is 1)', async () => {
  for (const [exit, want] of [[0, 0], [1, 1], [75, 75], [null, 1]]) {
    const s = fakeSpawn(exit);
    const code = await main(['--files', 'test/a.test.js', 'test/b.test.js'], { git: fakeGit({}).run, spawn: s.spawn, log: () => {}, testNames: TESTS });
    assert.strictEqual(code, want, `exit ${exit}`);
    const [call] = s.calls;
    assert.strictEqual(call.cmd, process.execPath);
    assert.match(call.args[0], /with-heavy-lock\.js$/);
    assert.deepStrictEqual(call.args.slice(-4), ['--test', '--test-concurrency=2', 'test/a.test.js', 'test/b.test.js']);
  }
});

test('L5: with a good base, the changed files pick the tests and nothing else runs', async () => {
  const s = fakeSpawn(0);
  const code = await main([], { git: fakeGit(okBase('develop', 'host/proc-start.js\0')).run, spawn: s.spawn, log: () => {}, testNames: TESTS });
  assert.strictEqual(code, 0);
  assert.deepStrictEqual(s.calls[0].args.slice(-2), ['test/proc-start-kills.test.js', 'test/proc-start.test.js']);
});

// ---- PR #277 Dexter 2-4 ----
test('Dexter 2: test:file runs only *.test.js files under test/; a source file is refused (exit 2), nothing runs', async () => {
  for (const bad of [['host/proc-start.js'], ['test/tmp-dir.js'], ['test/a.test.js', 'README.md'], ['../other/test/x.test.js']]) {
    const s = fakeSpawn(0);
    const logs = [];
    const code = await main(['--files', ...bad], { git: fakeGit({}).run, spawn: s.spawn, log: (x) => logs.push(x), testNames: TESTS });
    assert.strictEqual(code, 2, bad.join(' '));
    assert.match(logs.join('\n'), /not a test file/);
    assert.strictEqual(s.calls.length, 0);
  }
  const s = fakeSpawn(0);
  const abs = require('path').join(__dirname, 'sub', 'x.test.js');
  assert.strictEqual(await main(['--files', 'test\\a.test.js', abs], { git: fakeGit({}).run, spawn: s.spawn, log: () => {}, testNames: TESTS }), 0);
  assert.deepStrictEqual(s.calls[0].args.slice(-2), ['test\\a.test.js', abs]);
});

test('Dexter 3: a base that starts with "-" is refused before git is asked anything', async () => {
  const g = fakeGit({});
  const logs = [];
  assert.strictEqual(await main(['--output=x'], { git: g.run, spawn: fakeSpawn(0).spawn, log: (x) => logs.push(x), testNames: TESTS }), 2);
  assert.deepStrictEqual(g.calls, []);
  assert.match(logs.join('\n'), /not a base/);
  assert.throws(() => changedFiles('-p', g.run), /not a base/);
  assert.deepStrictEqual(g.calls, []);
});

test('Dexter 3: rev-parse runs first and every git call ends its options (--end-of-options, or -- before paths)', () => {
  const t = {
    'rev-parse --verify --quiet --end-of-options develop^{commit}': 'abc\n',
    'diff --name-only -z develop...HEAD --': '',
    'diff --name-only -z HEAD --': '',
    'ls-files -z --others --exclude-standard --': '',
  };
  const g = fakeGit(t);
  assert.deepStrictEqual(changedFiles('develop', g.run), []);
  assert.deepStrictEqual(g.calls, Object.keys(t));
});

test('Dexter 4: tests in subfolders of test/ are selected, as the test/** glob of npm test runs them', () => {
  const names = ['proc-start.test.js', 'sub/proc-start-deep.test.js', 'sub/other.test.js'];
  assert.deepStrictEqual(selectTests(['host/proc-start.js'], names), ['test/proc-start.test.js', 'test/sub/proc-start-deep.test.js']);
  assert.deepStrictEqual(selectTests(['test/sub/other.test.js'], names), ['test/sub/other.test.js']);
  // A helper is matched by where the require leads, from the test's own folder.
  const src = { 'sub/other.test.js': "require('../tmp-dir')", 'proc-start.test.js': "require('./sub/tmp-dir')" };
  assert.deepStrictEqual(selectTests(['test/tmp-dir.js'], names, (n) => src[n] || ''), ['test/sub/other.test.js']);
});

test('Dexter 4: the default test list walks test/ recursively, with forward slashes', () => {
  const { listTests } = require('../scripts/test-changed');
  const names = listTests();
  assert.ok(names.includes('test-changed.test.js'));
  assert.ok(names.every(n => !n.includes('\\')), names.find(n => n.includes('\\')));
});
