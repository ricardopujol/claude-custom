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
  const answers = { diff: 'host\\a.js\nhost/b.js\n', ls: 'test/new.test.js\n' };
  const calls = [];
  const run = (args) => { calls.push(args.join(' ')); return args[0] === 'ls-files' ? answers.ls : (args[2] === 'HEAD' ? 'host/b.js\n' : answers.diff); };
  assert.deepStrictEqual(changedFiles('main', run), ['host/a.js', 'host/b.js', 'test/new.test.js']);
  assert.ok(calls.includes('diff --name-only main...HEAD'), calls.join(' | '));
});
