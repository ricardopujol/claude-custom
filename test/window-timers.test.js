'use strict';
/** A window's timers and crash guard (single-instance PR 2, step 7): poll cleared on dispose, one-shots too, a throw costs a tick. */
const test = require('node:test');
const assert = require('node:assert');
const { createWindowTimers } = require('../app/window-timers');

function rig() {
  const logs = [];
  const timers = createWindowTimers({ label: 'Proj', log: (m) => logs.push(m) });
  return { timers, logs };
}

test('the poll ticks every interval while active; after dispose() it is inactive and no tick follows', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { timers } = rig();
  let ticks = 0;
  assert.strictEqual(timers.pollActive(), false);
  assert.strictEqual(timers.startPoll(3000, () => { ticks += 1; }), true);
  assert.strictEqual(timers.pollActive(), true);
  t.mock.timers.tick(9000);
  assert.strictEqual(ticks, 3);
  timers.dispose();
  assert.strictEqual(timers.pollActive(), false);
  t.mock.timers.tick(30000);
  assert.strictEqual(ticks, 3, 'no tick after dispose');
});

test('dispose() is idempotent, and nothing can be started after it', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { timers } = rig();
  timers.startPoll(10, () => {});
  timers.dispose();
  assert.doesNotThrow(() => timers.dispose());
  assert.strictEqual(timers.startPoll(10, () => {}), false);
  assert.strictEqual(timers.later('x', 10, () => {}), null);
  assert.strictEqual(timers.pollActive(), false);
});

test('a second startPoll is ignored: one poll per window', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { timers } = rig();
  let ticks = 0;
  assert.strictEqual(timers.startPoll(1000, () => { ticks += 1; }), true);
  assert.strictEqual(timers.startPoll(1000, () => { ticks += 100; }), false);
  t.mock.timers.tick(1000);
  assert.strictEqual(ticks, 1);
  timers.dispose();
});

test('a one-shot runs once; a pending one-shot is cleared by dispose()', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { timers } = rig();
  const ran = [];
  timers.later('a', 20_000, () => ran.push('a'));
  timers.later('b', 40_000, () => ran.push('b'));
  t.mock.timers.tick(20_000);
  assert.deepStrictEqual(ran, ['a']);
  timers.dispose();
  t.mock.timers.tick(60_000);
  assert.deepStrictEqual(ran, ['a'], 'the pending b never ran');
});

test('guard() logs the label and what failed, returns, and does not rethrow (sync throw and rejected promise)', async () => {
  const { timers, logs } = rig();
  const g = timers.guard('poll', () => { throw new Error('boom'); });
  assert.doesNotThrow(() => g());
  assert.match(logs[0], /^\[Proj\] poll failed: /);
  assert.match(logs[0], /boom/);
  const h = timers.guard('issues', () => Promise.reject(new Error('later')));
  await h();
  await new Promise((r) => setImmediate(r));
  assert.match(logs[1], /^\[Proj\] issues failed: .*later/);
  assert.strictEqual(timers.guard('ok', () => 7)(), 7, 'a passing call still answers');
});

test('a tick that throws costs one tick, not the poll: the next interval still runs', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { timers, logs } = rig();
  let n = 0;
  timers.startPoll(100, () => { n += 1; if (n === 1) throw new Error('first'); });
  t.mock.timers.tick(300);
  assert.strictEqual(n, 3);
  assert.strictEqual(logs.length, 1);
  timers.dispose();
});

// (the "needs no Electron" source assertion lives in test/source-contracts.test.js: this file is in the mutation command)

test('a poll tick that RETURNS a rejected promise is logged with the window\'s label (PR #256 Dexter 4)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { timers, logs } = rig();
  timers.startPoll(100, () => Promise.reject(new Error('poll rejected')));
  t.mock.timers.tick(100);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(logs.length, 1);
  assert.match(logs[0], /^\[Proj\] poll failed: .*poll rejected/);
  timers.dispose();
});

// ---- BACKLOG #231 (Mortimer 2026-11-27 survivors 7, 8, 9) ----------------------------------------------------------------------------

function fakeClock() {
  const fired = [];
  const cleared = [];
  let n = 0;
  return {
    fired, cleared,
    setTimeoutFn: (fn) => { const t = { id: ++n, fn, unref() { this.unrefs = (this.unrefs || 0) + 1; } }; fired.push(t); return t; },
    clearTimeoutFn: (t) => cleared.push(['timeout', t]),
    setIntervalFn: () => ({ interval: true }),
    clearIntervalFn: (t) => cleared.push(['interval', t]),
  };
}

test('#231 survivor 7: a one-shot that fired leaves pending, so dispose() does not clear it', () => {
  const c = fakeClock();
  const timers = createWindowTimers({ label: 'P', ...c });
  let ran = 0;
  const t = timers.later('x', 5, () => { ran += 1; });
  t.fn();
  assert.strictEqual(ran, 1);
  timers.dispose();
  assert.deepStrictEqual(c.cleared, [], 'nothing to clear: the one-shot already fired and there is no poll');
});

test('#231 survivor 8: a one-shot is unref\'d once; a timer with no unref (a number) is fine', () => {
  const c = fakeClock();
  const t = createWindowTimers({ label: 'P', ...c }).later('x', 5, () => {});
  assert.strictEqual(t.unrefs, 1);
  const bare = createWindowTimers({ label: 'P', setTimeoutFn: () => 7, clearTimeoutFn: () => {} });
  assert.doesNotThrow(() => bare.later('x', 5, () => {}));
});

test('#231 survivor 9: dispose() with no poll never calls clearInterval; with a poll it clears that one, once', () => {
  const c = fakeClock();
  createWindowTimers({ label: 'P', ...c }).dispose();
  assert.deepStrictEqual(c.cleared, []);
  const d = fakeClock();
  const timers = createWindowTimers({ label: 'P', ...d });
  timers.startPoll(1000, () => {});
  timers.dispose();
  timers.dispose();
  assert.deepStrictEqual(d.cleared, [['interval', { interval: true }]]);
});
