'use strict';
/**
 * verify/lib/file-snapshot.js durableSnapshot (#197, PR #242 r2 Miguel Y1): a HARD kill of a probe (TerminateProcess, a tool
 * timeout) skips every exit handler, so a snapshot held only in memory is lost and the checkout's real file stays deleted; the
 * next run then snapshots the clobbered state as "original". The durable snapshot keeps a copy beside the file on disk until it
 * restores, and the next run puts any leftover copy back first.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./tmp-dir');
const { durableSnapshot, recoverLeftover, asideOf, absentOf } = require('../verify/lib/file-snapshot');

test('durableSnapshot: a copy lands beside the file BEFORE the caller removes it, and restore puts the bytes back and drops the copy', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-global.json');
  fs.writeFileSync(file, '{"a":1}');
  const snap = durableSnapshot(file);
  assert.strictEqual(fs.readFileSync(asideOf(file), 'utf8'), '{"a":1}');
  fs.unlinkSync(file);
  assert.strictEqual(snap.restore(), true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":1}');
  assert.strictEqual(fs.existsSync(asideOf(file)), false);
  assert.deepStrictEqual(fs.readdirSync(dir), ['layout-global.json'], 'no temp or marker file is left');
});

test('durableSnapshot of a missing file: a marker says "absent"; restore removes what the run wrote and the marker', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-tree.json');
  const snap = durableSnapshot(file);
  assert.strictEqual(fs.existsSync(absentOf(file)), true);
  fs.writeFileSync(file, 'written by the run');
  assert.strictEqual(snap.restore(), true);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('a hard kill (no restore ran): the next run\'s recoverLeftover puts the original back, so it is not snapshotted as clobbered', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-global.json');
  fs.writeFileSync(file, 'ORIGINAL');
  durableSnapshot(file).remove();        // the killed run: snapshot taken, the file removed, then TerminateProcess: no restore
  assert.strictEqual(recoverLeftover(file), 'restored');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
  assert.strictEqual(fs.existsSync(asideOf(file)), false);
  const next = durableSnapshot(file);    // the next run snapshots the REAL original
  fs.writeFileSync(file, 'clobbered');
  next.restore();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
});

test('recoverLeftover: an "absent" marker left by a killed run removes the file that run wrote; nothing left is "none"', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-tree.json');
  durableSnapshot(file).write(Buffer.from('the killed run wrote this'));
  assert.strictEqual(recoverLeftover(file), 'removed');
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  assert.strictEqual(recoverLeftover(file), 'none');
});

test('restore is idempotent and never throws (it runs from an exit handler)', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'x.json');
  fs.writeFileSync(file, 'X');
  const snap = durableSnapshot(file);
  assert.strictEqual(snap.restore(), true);
  assert.strictEqual(snap.restore(), true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'X');
});

// ---- PR #284 r1 (Dexter 5 / Miguel Y4, and B1's twin in snapshotFile): only ENOENT means "absent" ----
const { snapshotFile } = require('../verify/lib/file-snapshot');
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

test('Dexter 5: an EPERM at durableSnapshot time throws and writes no ".probe-absent" marker; the file stays', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'chrome-global.json');
  fs.writeFileSync(file, '{"theme":"A"}');
  const undo = failReadOnce(file, 'EPERM');
  try { assert.throws(() => durableSnapshot(file), /EPERM/); } finally { undo(); }
  assert.deepStrictEqual(fs.readdirSync(dir), ['chrome-global.json'], 'no marker, no copy');
  assert.strictEqual(recoverLeftover(file), 'none');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"theme":"A"}');
});

test('B1 twin: an EBUSY at snapshotFile time throws instead of recording "absent" (whose restore would delete the file)', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'loadout.json');
  fs.writeFileSync(file, 'BELT');
  const undo = failReadOnce(file, 'EBUSY');
  try { assert.throws(() => snapshotFile(file), /EBUSY/); } finally { undo(); }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'BELT');
});

// ---- PR #284 r2 (Miguel R2-1): recoverLeftover read its leftovers with fs.existsSync, which turns EPERM/EBUSY into false ----
// A leftover .probe-orig held by a scanner then read as "none", and the durableSnapshot that follows wrote the clobbered file over
// the only copy of the original. The stub makes the leftover unreadable the way Node's fs does: readFileSync throws the code, and
// existsSync (which swallows every error) says false. Only tmp files are touched.
function holdFile(target, code) {
  const realRead = fs.readFileSync;
  const realExists = fs.existsSync;
  const held = (p) => typeof p === 'string' && path.resolve(p) === path.resolve(target);
  fs.readFileSync = function stubbed(p, ...rest) {
    if (held(p)) throw Object.assign(new Error(`${code}: stubbed read of ${p}`), { code });
    return realRead.call(this, p, ...rest);
  };
  fs.existsSync = function stubbedExists(p) { return held(p) ? false : realExists.call(this, p); };
  return () => { fs.readFileSync = realRead; fs.existsSync = realExists; };
}

test('Miguel R2-1: an EPERM on a leftover .probe-orig throws; it is never "none", and the only copy of the original survives', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'chrome-global.json');
  fs.writeFileSync(file, 'ORIGINAL');
  const snap = durableSnapshot(file);
  snap.write(Buffer.from('PROBE'));   // then a hard kill: no restore
  const undo = holdFile(asideOf(file), 'EPERM');
  try { assert.throws(() => recoverLeftover(file), /EPERM/); } finally { undo(); }
  assert.strictEqual(fs.readFileSync(asideOf(file), 'utf8'), 'ORIGINAL', 'the copy is untouched');
  assert.strictEqual(recoverLeftover(file), 'restored', 'once the hold is gone, recovery puts the original back');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
});

test('Miguel R2-1: an EBUSY on a leftover .probe-absent marker throws instead of reading as "none"', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-global.json');
  const snap = durableSnapshot(file);
  snap.write(Buffer.from('PROBE'));   // then a hard kill: no restore
  const undo = holdFile(absentOf(file), 'EBUSY');
  try { assert.throws(() => recoverLeftover(file), /EBUSY/); } finally { undo(); }
  assert.ok(fs.existsSync(absentOf(file)), 'the marker is untouched');
  assert.strictEqual(recoverLeftover(file), 'removed');
  assert.strictEqual(fs.existsSync(file), false);
});

test('Miguel Y4: durableSnapshot of a file whose folder does not exist yet is "absent", not an ENOENT throw', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, '.harness', 'state', 'layout-global.json');
  const snap = durableSnapshot(file);
  assert.strictEqual(snap.existed, false);
  fs.writeFileSync(file, 'written by the run');
  assert.strictEqual(snap.restore(), true);
  assert.strictEqual(fs.existsSync(file), false);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), [], 'no marker or copy is left');
});

// ---- PR #284 r1 (Dexter 8 = Miguel Y7): recoverLeftover follows the settings guard's policy ----
// It wrote the killed run's original over whatever the file held, so a later user edit (theme B picked after the kill) was lost.
// The durable snapshot now records what the probe ITSELF wrote (write/remove/claim), and recovery puts the original back only
// when the file still holds exactly that; anything else is "refused" and nothing is touched.
test('Dexter 8: a user edit after the killed run is never written over: recoverLeftover refuses and keeps the copy', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'chrome-global.json');
  fs.writeFileSync(file, '{"statusInHeader":true,"theme":"A"}');
  const snap = durableSnapshot(file);
  snap.write(Buffer.from('{"statusInHeader":false,"theme":"A"}'));   // the probe's own edit, then the hard kill
  fs.writeFileSync(file, '{"statusInHeader":false,"theme":"B"}');     // the person picks theme B afterwards
  assert.strictEqual(recoverLeftover(file), 'refused');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"statusInHeader":false,"theme":"B"}');
  assert.strictEqual(fs.readFileSync(asideOf(file), 'utf8'), '{"statusInHeader":true,"theme":"A"}', 'the original is kept');
});

test('Dexter 8: the file still holding exactly what the probe wrote is put back', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'chrome-global.json');
  fs.writeFileSync(file, 'ORIGINAL');
  durableSnapshot(file).write(Buffer.from('PROBE'));
  assert.strictEqual(recoverLeftover(file), 'restored');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
  assert.deepStrictEqual(fs.readdirSync(dir), ['chrome-global.json'], 'no copy, marker or record is left');
});

test('Dexter 8: killed before the probe wrote anything: the file equals its original, the leftovers are dropped', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'x.json');
  fs.writeFileSync(file, 'ORIGINAL');
  durableSnapshot(file);
  assert.strictEqual(recoverLeftover(file), 'unchanged');
  assert.deepStrictEqual(fs.readdirSync(dir), ['x.json']);
});

test('Dexter 8: a file that was absent and that someone else created after the kill is not removed', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-tree.json');
  durableSnapshot(file).remove();
  fs.writeFileSync(file, 'the app, opened by the person later');
  assert.strictEqual(recoverLeftover(file), 'refused');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'the app, opened by the person later');
});

test('Dexter 8: claim() makes what is on disk now the run\'s own (an app the probe started wrote it)', () => {
  const dir = tmpDir('cc-durable-snap-');
  const file = path.join(dir, 'layout-global.json');
  fs.writeFileSync(file, 'ORIGINAL');
  const snap = durableSnapshot(file);
  snap.remove();
  fs.writeFileSync(file, 'written by the app this run started');
  snap.claim();
  assert.strictEqual(recoverLeftover(file), 'restored');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ORIGINAL');
});

test('Dexter 8 wiring: probe-quit-linger and probe-top-bar-live stop on a refused leftover and change their files only through the snapshot', () => {
  const read = (n) => fs.readFileSync(path.join(__dirname, '..', 'verify', n), 'utf8');
  const ql = read('probe-quit-linger.js');
  assert.match(ql, /recoverLeftover\(f\)[\s\S]{0,200}=== 'refused'[\s\S]{0,400}REFUSED[\s\S]{0,700}return 2;/);
  assert.doesNotMatch(ql, /fs\.unlinkSync\(f\)/, 'the layout files are removed through snap.remove(), which records it');
  assert.match(ql, /for \(const s of snaps\) s\.remove\(\);/);
  assert.match(ql, /for \(const s of snaps\) s\.claim\(\);/);
  const tb = read('probe-top-bar-live.js');
  assert.match(tb, /recoverLeftover\(CHROME_FILE\) === 'refused'/);
  assert.match(tb, /chromeSnap\.write\(/);
  assert.doesNotMatch(tb, /fs\.renameSync\(`\$\{CHROME_FILE\}/, 'no write to the chrome file around the snapshot');
});
