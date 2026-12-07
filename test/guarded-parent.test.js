'use strict';
/**
 * verify/lib/guarded-parent.js: what probe-top-bar-live's plain-node parent does when its Electron child ends (PR #284 r1).
 *   Miguel Y3: a child killed by a signal (code null) or a restore that failed was exit 0, "green".
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./tmp-dir');
const { settleAfterChild, RESTORE_FAILED_EXIT } = require('../verify/lib/guarded-parent');

const okGuard = (changed = []) => ({ restore: () => changed });
const failingGuard = () => ({ restore: () => { throw new Error('settings restore failed for 1 file(s): X (EPERM)'); } });

function settle(over = {}) {
  const lines = [];
  const dir = tmpDir('cc-guarded-parent-');
  const user = path.join(dir, 'settings.json');
  fs.writeFileSync(user, '{"model":"opus"}');
  const code = settleAfterChild({ code: 0, signal: null, guard: okGuard(), userSettings: user, log: (m) => lines.push(m), ...over });
  return { code, lines };
}

test('Y3: a clean child and a clean restore pass the child\'s code through', () => {
  assert.strictEqual(settle().code, 0);
  assert.strictEqual(settle({ code: 1 }).code, 1);
});

test('Y3: a child killed by a signal (code null) is never exit 0', () => {
  assert.strictEqual(settle({ code: null, signal: 'SIGTERM' }).code, 1);
  assert.strictEqual(settle({ code: null, signal: null }).code, 1);
});

test('Y3: a restore that failed is a non-zero exit, even when the child passed, and the failure is printed', () => {
  const r = settle({ guard: failingGuard() });
  assert.strictEqual(r.code, RESTORE_FAILED_EXIT);
  assert.notStrictEqual(RESTORE_FAILED_EXIT, 0);
  assert.match(r.lines.join('\n'), /restore FAILED[\s\S]*EPERM/);
});

test('Y3: a user settings file that does not parse after the run is exit 1', () => {
  const dir = tmpDir('cc-guarded-parent-');
  const user = path.join(dir, 'settings.json');
  fs.writeFileSync(user, '{ half');
  assert.strictEqual(settle({ userSettings: user }).code, 1);
});

test('Y3: probe-top-bar-live opens the durable guard before it spawns Electron, and exits with settleAfterChild\'s code', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'verify', 'probe-top-bar-live.js'), 'utf8');
  const open = src.indexOf('openDurableSettingsGuard(');
  assert.ok(open !== -1 && open < src.indexOf('spawnElectron('), 'the guard is open before the child is spawned');
  assert.ok(src.indexOf('installExitRestore()') < src.indexOf('spawnElectron('));
  assert.match(src, /process\.exit\(settleAfterChild\(\{/);
  assert.doesNotMatch(src, /process\.exit\(code \?\? 0\)/, 'no "a signal death is 0" left');
});
