'use strict';
/**
 * verify/lib/settings-guard.js -- Miguel's PR #67 M1: a probe's settings
 * restore must survive process.exit() (the hygiene SIGINT handler), not only a
 * `finally`. The 'exit' event fires for process.exit(), so the guard registers
 * its synchronous restore there.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { tmpDir } = require('./tmp-dir');
const { createSettingsGuard } = require('../verify/lib/settings-guard');

test('restore puts a modified file back byte for byte, removes a file that did not exist, and reports both', () => {
  const dir = tmpDir('cc-guard-');
  const existing = path.join(dir, 'settings.json');
  const absent = path.join(dir, 'settings.local.json');
  const untouched = path.join(dir, 'other.json');
  fs.writeFileSync(existing, Buffer.from('{"a":1}\r\n'));
  fs.writeFileSync(untouched, 'same');
  const guard = createSettingsGuard([existing, absent, untouched]);
  fs.writeFileSync(existing, '{"model":"sonnet[1m]"}');
  fs.writeFileSync(absent, 'created by /model');
  const changed = guard.restore();
  assert.deepStrictEqual(changed.sort(), [absent, existing].sort());
  assert.strictEqual(fs.readFileSync(existing).toString(), '{"a":1}\r\n');
  assert.ok(!fs.existsSync(absent));
  assert.strictEqual(fs.readFileSync(untouched, 'utf8'), 'same');
  assert.deepStrictEqual(guard.restore(), [], 'idempotent: a second restore has nothing to do');
});

test('installExitRestore is idempotent and uninstallable', () => {
  const before = process.listenerCount('exit');
  const guard = createSettingsGuard([]);
  guard.installExitRestore();
  guard.installExitRestore();
  assert.strictEqual(process.listenerCount('exit'), before + 1);
  guard.uninstallExitRestore();
  assert.strictEqual(process.listenerCount('exit'), before);
});

test('the restore runs when the process is killed by process.exit() -- the path a finally block cannot see', () => {
  const dir = tmpDir('cc-guard-exit-');
  const f = path.join(dir, 'settings.json');
  fs.writeFileSync(f, 'ORIGINAL');
  const script = `
    const fs = require('fs');
    const { createSettingsGuard } = require(${JSON.stringify(path.join(__dirname, '..', 'verify', 'lib', 'settings-guard'))});
    const guard = createSettingsGuard([${JSON.stringify(f)}]);
    guard.installExitRestore();
    try {
      fs.writeFileSync(${JSON.stringify(f)}, 'REWRITTEN BY /model');
      process.exit(130);          // what process-hygiene's SIGINT handler does
    } finally { /* never reached */ }
  `;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.strictEqual(r.status, 130);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'ORIGINAL');
});

test('probe-context-window.js installs the exit restore BEFORE it types /model or spawns claude', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'verify', 'probe-context-window.js'), 'utf8');
  const install = src.indexOf('installExitRestore()');
  assert.ok(install !== -1, 'the probe must install the exit restore');
  assert.ok(install < src.indexOf('pty.spawn('), 'before the child is spawned');
  assert.ok(install < src.indexOf("child.write('/model"), 'before /model is typed');
});

// ---- the durable guard (2026-12-06, probe-debt lane: probe-top-bar-live rewrites ~/.claude/settings.json) ----
const { openDurableSettingsGuard, stashFileOf, STASH_NAME } = require('../verify/lib/settings-guard');

test('durable: the originals are on disk while the run goes, and gone once restore put every file back', () => {
  const dir = tmpDir('cc-guard-');
  const stash = path.join(dir, 'stash');
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{"model":"opus"}');
  const opened = openDurableSettingsGuard([file], stash);
  assert.strictEqual(opened.refused, false);
  assert.ok(fs.existsSync(stashFileOf(stash)));
  fs.writeFileSync(file, '{"model":"sonnet[1m]"}');
  assert.deepStrictEqual(opened.guard.restore(), [file]);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"model":"opus"}');
  assert.ok(!fs.existsSync(stashFileOf(stash)), 'the stash goes once every file is back');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['settings.json', 'stash'], 'no temp file is left beside the settings');
});

test('durable: after a hard kill that left a file CHANGED, the next run is refused and the settings are not touched', () => {
  const dir = tmpDir('cc-guard-');
  const stash = path.join(dir, 'stash');
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{"model":"opus"}');
  assert.strictEqual(openDurableSettingsGuard([file], stash).refused, false);   // the run that is then killed: no restore
  fs.writeFileSync(file, '{"model":"sonnet"}');
  const next = openDurableSettingsGuard([file], stash);
  assert.strictEqual(next.refused, true);
  assert.match(next.why, /settings\.json/);
  assert.match(next.why, /settings-stash-\d+\.json/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"model":"sonnet"}', 'never written over: the user may have edited it since');
});

test('durable: a leftover stash whose files all equal their originals is dropped and the run goes on', () => {
  const dir = tmpDir('cc-guard-');
  const stash = path.join(dir, 'stash');
  const file = path.join(dir, 'settings.json');
  const absent = path.join(dir, 'settings.local.json');
  fs.writeFileSync(file, '{"model":"opus"}');
  openDurableSettingsGuard([file, absent], stash);                              // killed before anything was rewritten
  const next = openDurableSettingsGuard([file, absent], stash);
  assert.strictEqual(next.refused, false);
  next.guard.restore();
  assert.ok(!fs.existsSync(stashFileOf(stash)));
});

test('durable: a file that did not exist and was created by the run is removed by restore', () => {
  const dir = tmpDir('cc-guard-');
  const stash = path.join(dir, 'stash');
  const absent = path.join(dir, 'settings.local.json');
  const { guard } = openDurableSettingsGuard([absent], stash);
  fs.writeFileSync(absent, '{}');
  assert.deepStrictEqual(guard.restore(), [absent]);
  assert.ok(!fs.existsSync(absent));
});

test('durable: an unreadable stash refuses the run rather than guessing', () => {
  const dir = tmpDir('cc-guard-');
  const stash = path.join(dir, 'stash');
  fs.mkdirSync(stash);
  fs.writeFileSync(path.join(stash, STASH_NAME), '{ half');
  assert.strictEqual(openDurableSettingsGuard([path.join(dir, 'settings.json')], stash).refused, true);
});

// ---- PR #284 r1 (Miguel B1 = Dexter 1): only ENOENT means "absent" ----
// A transient EPERM/EBUSY at snapshot time (Syncthing, another session's /model, an antivirus) was read as "the file did not exist";
// restore then DELETED the real settings.json. Now any read error but ENOENT stops the guard before anything is changed.
function failReadOnce(target, code) {
  const real = fs.readFileSync;
  let armed = true;
  fs.readFileSync = function stubbed(p, ...rest) {
    if (armed && typeof p === 'string' && path.resolve(p) === path.resolve(target)) {
      armed = false;
      throw Object.assign(new Error(`${code}: stubbed read of ${p}`), { code });
    }
    return real.call(this, p, ...rest);
  };
  return () => { fs.readFileSync = real; };
}

for (const code of ['EPERM', 'EBUSY']) {
  test(`B1: an ${code} at snapshot time throws (createSettingsGuard) and the real file is never removed`, () => {
    const dir = tmpDir('cc-guard-');
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, '{"model":"opus"}');
    const undo = failReadOnce(file, code);
    try { assert.throws(() => createSettingsGuard([file]), new RegExp(code)); } finally { undo(); }
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"model":"opus"}');
  });

  test(`B1: an ${code} at snapshot time refuses the durable guard, writes no stash, and the file stays`, () => {
    const dir = tmpDir('cc-guard-');
    const stash = path.join(dir, 'stash');
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, '{"model":"opus"}');
    const undo = failReadOnce(file, code);
    let opened;
    try { opened = openDurableSettingsGuard([file], stash); } finally { undo(); }
    assert.strictEqual(opened.refused, true);
    assert.match(opened.why, new RegExp(code));
    assert.ok(!fs.existsSync(stash) || fs.readdirSync(stash).length === 0, 'no stash is written for a snapshot that failed');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"model":"opus"}');
  });
}

test('B1: a read error at restore time is never taken as "absent": nothing is removed, and the restore reports it', () => {
  const dir = tmpDir('cc-guard-');
  const absent = path.join(dir, 'settings.local.json');
  const guard = createSettingsGuard([absent]);
  fs.writeFileSync(absent, '{"model":"sonnet"}');
  const undo = failReadOnce(absent, 'EPERM');
  try { assert.throws(() => guard.restore(), /EPERM/); } finally { undo(); }
  assert.ok(fs.existsSync(absent), 'a file the guard could not read is left alone');
});

// ---- PR #284 r1 (Miguel Y1 = Dexter 7): one failed file must not stop the others ----
test('Y1: restore tries EVERY file; one error names every file that failed; the others are back', () => {
  const dir = tmpDir('cc-guard-');
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b.json');
  const c = path.join(dir, 'c.json');
  for (const [f, v] of [[a, 'A0'], [b, 'B0'], [c, 'C0']]) fs.writeFileSync(f, v);
  const guard = createSettingsGuard([a, b, c]);
  fs.unlinkSync(a); fs.mkdirSync(a);                 // a: can be neither read nor written back
  fs.writeFileSync(b, 'B1');
  fs.unlinkSync(c); fs.mkdirSync(c);                 // c: the same
  let err = null;
  try { guard.restore(); } catch (e) { err = e; }
  assert.ok(err, 'the restore reports the failure');
  assert.ok(err.message.includes(a) && err.message.includes(c), err.message);
  assert.ok(!err.message.includes(b), 'b was put back, so it is not named');
  assert.strictEqual(fs.readFileSync(b, 'utf8'), 'B0', 'the file after the failed one is restored in the same pass');
});

test('Y1: the durable guard keeps its stash when any file failed, and drops it once a later restore puts all back', () => {
  const dir = tmpDir('cc-guard-');
  const stash = path.join(dir, 'stash');
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b.json');
  fs.writeFileSync(a, 'A0'); fs.writeFileSync(b, 'B0');
  const { guard } = openDurableSettingsGuard([a, b], stash);
  fs.unlinkSync(a); fs.mkdirSync(a);
  fs.writeFileSync(b, 'B1');
  assert.throws(() => guard.restore(), (e) => e.message.includes(a));
  assert.strictEqual(fs.readFileSync(b, 'utf8'), 'B0');
  assert.strictEqual(fs.readdirSync(stash).length, 1, 'the stash is kept');
  fs.rmdirSync(a);
  guard.restore();
  assert.strictEqual(fs.readFileSync(a, 'utf8'), 'A0');
  assert.strictEqual(fs.readdirSync(stash).length, 0, 'dropped once every file is back');
});

// ---- PR #284 r1 (Miguel Y2 = Dexter 3): user-wide files get ONE user-wide stash place ----
const { userStashDir } = require('../verify/lib/settings-guard');

test('Y2: the default stash place is per user, not per checkout (LOCALAPPDATA, else the OS temp folder)', () => {
  assert.strictEqual(userStashDir({ LOCALAPPDATA: 'C:\L' }), path.join('C:\L', 'claude-custom', 'probe-stash'));
  assert.strictEqual(userStashDir({}), path.join(require('os').tmpdir(), 'claude-custom', 'probe-stash'));
});

test('Y2: probe-top-bar-live and probe-context-window use the user-wide stash, never a folder inside the checkout', () => {
  for (const name of ['probe-top-bar-live.js', 'probe-context-window.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'verify', name), 'utf8');
    assert.match(src, /openDurableSettingsGuard\(guarded\)/, `${name} opens the durable guard with the default (user-wide) stash`);
    assert.doesNotMatch(src, /openDurableSettingsGuard\(guarded, /, `${name} passes no checkout folder`);
  }
});

test('Y2: a run killed elsewhere (another checkout, another stash file in the shared place) is seen and refuses this run', () => {
  const dir = tmpDir('cc-guard-');
  const shared = path.join(dir, 'shared-stash');
  const home = path.join(dir, 'settings.json');
  fs.writeFileSync(home, '{"model":"opus"}');
  // The killed run in "worktree A": its stash, under its own (dead) pid, in the shared place.
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, 'settings-stash-999999991.json'),
    JSON.stringify({ pid: 999999991, at: 'then', files: [{ file: home, b64: Buffer.from('{"model":"opus"}').toString('base64') }] }));
  fs.writeFileSync(home, '{"model":"sonnet"}');                 // what its /model left
  const fromB = openDurableSettingsGuard([home], shared);       // "worktree B"
  assert.strictEqual(fromB.refused, true);
  assert.match(fromB.why, /settings-stash-999999991\.json/);
  assert.strictEqual(fs.readFileSync(home, 'utf8'), '{"model":"sonnet"}', 'nothing is written over');
});

test('Y2: a stash held by a LIVE other process refuses this run (two runs must not guard the same files at once)', () => {
  const dir = tmpDir('cc-guard-');
  const shared = path.join(dir, 'shared-stash');
  const home = path.join(dir, 'settings.json');
  fs.writeFileSync(home, '{"model":"opus"}');
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, `settings-stash-${process.ppid}.json`),
    JSON.stringify({ pid: process.ppid, at: 'now', files: [{ file: home, b64: Buffer.from('{"model":"opus"}').toString('base64') }] }));
  const r = openDurableSettingsGuard([home], shared);
  assert.strictEqual(r.refused, true);
  assert.match(r.why, new RegExp(`pid ${process.ppid}`));
});
