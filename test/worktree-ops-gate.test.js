'use strict';
/**
 * host/worktree-ops.js's removal gate (PR #270 Miguel Y1, Dexter 8): ONE remover at a time in this process, whichever createOps made
 * it (the tab strip's merged-tab remover, Home's cleanup, the idle spike's remover), and none ever wedges the next: a removal still
 * running past its deadline is not killed, the next one waits for its real exit, and a removal that waited too long answers
 * "nothing was removed" without starting. Fake children only: no process starts here.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const { createOps, parseRemoveSpike } = require('../host/worktree-ops');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = 0;
  child.kill = () => { child.killed++; };
  return child;
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function spawner() {
  const calls = [];
  const spawn = (exe, args) => { const child = fakeChild(); calls.push({ args, child }); return child; };
  return { calls, spawn };
}
const finish = (child, code = 0, out = '') => { if (out) child.stdout.emit('data', Buffer.from(out)); child.emit('exit', code); child.emit('close', code); };
const opsWith = (s, over = {}) => createOps({ dir: 'C:\\scripts', spawn: s.spawn, exists: () => true, removeTimeoutMs: 40, gateWaitMs: 60, ...over });

test('two removals at once, from two createOps: the second starts only after the first child EXITS', async () => {
  const s = spawner();
  const a = opsWith(s).remove({ path: 'C:\\p\\feat-a' });
  const b = opsWith(s).remove({ path: 'C:\\p\\feat-b' });
  await tick();
  assert.strictEqual(s.calls.length, 1, 'only one remover runs');
  finish(s.calls[0].child, 0, 'removed: C:\\p\\feat-a\n');
  assert.deepStrictEqual(await a, { ok: true, already: false });
  await tick();
  assert.strictEqual(s.calls.length, 2);
  finish(s.calls[1].child, 0, 'removed: C:\\p\\feat-b\n');
  assert.deepStrictEqual(await b, { ok: true, already: false });
});

test('a remover past its deadline settles WITHOUT a kill; the next one waits for its real exit, then answers "nothing was removed" without starting; once it exits, removals run again', async () => {
  const s = spawner();
  const hung = await opsWith(s).remove({ path: 'C:\\p\\feat-a' });
  assert.strictEqual(hung.ok, false);
  assert.match(hung.error, /didn't finish in time; it may still be running/);
  assert.strictEqual(s.calls[0].child.killed, 0, 'never killed');
  const next = await opsWith(s).remove({ path: 'C:\\p\\feat-b' });
  // PR #270 Miguel N2: no promise of a retry that only Home's scan would make
  assert.deepStrictEqual(next, { ok: false, error: 'an earlier removal is still running, so nothing was removed.' });
  assert.strictEqual(s.calls.length, 1, 'the second remover never started beside the first');
  finish(s.calls[0].child, 0);
  await tick();
  const later = opsWith(s).remove({ path: 'C:\\p\\feat-c' });
  await tick();
  assert.strictEqual(s.calls.length, 2);
  finish(s.calls[1].child, 0, 'removed: C:\\p\\feat-c\n');
  assert.strictEqual((await later).ok, true);
});

test('Miguel N3: while a remover that TIMED OUT is still alive, a later removal answers "busy" at once, not after the full wait', async () => {
  const s = spawner();
  const slow = { removeTimeoutMs: 30, gateWaitMs: 5_000 };
  const hung = await opsWith(s, slow).remove({ path: 'C:\\p\\feat-a' });
  assert.match(hung.error, /didn't finish in time/);
  const t0 = Date.now();
  const next = await opsWith(s, slow).removeSpike({ path: 'C:\\p\\spike-x', branch: 'spike/x' });
  assert.ok(Date.now() - t0 < 1_000, `answered in ${Date.now() - t0} ms, not after the 5 s wait`);
  // PR #270 G3: for a spike, the reason only (the page adds "was not removed")
  assert.deepStrictEqual(next, { ok: false, error: 'an earlier removal is still running' });
  assert.strictEqual(s.calls.length, 1);
  finish(s.calls[0].child, 0);
  await tick();
  const later = opsWith(s, slow).remove({ path: 'C:\\p\\feat-c' });
  await tick();
  assert.strictEqual(s.calls.length, 2, 'once it exited, removals run again');
  finish(s.calls[1].child, 0, 'removed: x\n');
  assert.strictEqual((await later).ok, true);
});

test('Miguel N2: a spike remover that did not finish in time says only that (no promise that the card updates)', () => {
  const r = parseRemoveSpike({ code: null, stdout: '', stderr: '', timedOut: true, spawnError: null });
  assert.deepStrictEqual(r, { ok: false, error: "remove-idle-spike.ps1 didn't finish in time; it may still be running." });
});

test('removeSpike: host\\remove-idle-spike.ps1 with -Path, -Branch and -ScriptsDir, through the same gate', async () => {
  const s = spawner();
  const a = opsWith(s).remove({ path: 'C:\\p\\feat-a' });
  const b = opsWith(s).removeSpike({ path: 'C:\\p\\spike-x', branch: 'spike/x' });
  await tick();
  assert.strictEqual(s.calls.length, 1, 'the spike waits for the finished remover');
  finish(s.calls[0].child, 0, 'removed: x\n');
  await a;
  await tick();
  const args = s.calls[1].args;
  assert.strictEqual(path.basename(args[args.indexOf('-File') + 1]), 'remove-idle-spike.ps1');
  assert.ok(args.includes('-Path:C:\\p\\spike-x') && args.includes('-Branch:spike/x') && args.includes('-ScriptsDir:C:\\scripts'), JSON.stringify(args));
  finish(s.calls[1].child, 0, 'removed: C:\\p\\spike-x\n');
  assert.deepStrictEqual(await b, { ok: true, already: false });
});

test('parseRemoveSpike: removed, already removed, refused (exit 2, its words), failed, timed out', () => {
  const run = (over) => ({ code: 0, stdout: '', stderr: '', timedOut: false, spawnError: null, ...over });
  assert.deepStrictEqual(parseRemoveSpike(run({ stdout: 'removed: C:\\x\r\n' })), { ok: true, already: false });
  assert.deepStrictEqual(parseRemoveSpike(run({ stdout: 'already removed: C:\\x\r\n' })), { ok: true, already: true });
  assert.deepStrictEqual(parseRemoveSpike(run({ code: 2, stderr: 'C:\\x is in use (a session, a terminal or an open file). Nothing was removed.\r\n' })),
    { ok: false, refused: true, error: 'C:\\x is in use (a session, a terminal or an open file). Nothing was removed.' });
  assert.deepStrictEqual(parseRemoveSpike(run({ code: 1, stderr: 'git failed\n' })), { ok: false, error: 'git failed' });
  assert.deepStrictEqual(parseRemoveSpike(run({ code: 2 })), { ok: false, refused: true, error: 'the remover gave no reason' }, 'G3: never "not removed" twice');
  assert.match(parseRemoveSpike(run({ code: null, timedOut: true })).error, /didn't finish in time; it may still be running/);
});
