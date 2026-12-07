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
  durableSnapshot(file);                 // the killed run: snapshot taken ...
  fs.unlinkSync(file);                   // ... the file removed, then TerminateProcess: no restore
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
  durableSnapshot(file);
  fs.writeFileSync(file, 'the killed run wrote this');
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
