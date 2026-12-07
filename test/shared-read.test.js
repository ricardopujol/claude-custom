'use strict';
// host/shared-read.js: one slow read for the process (the background-session list), shared while in flight, its last good answer kept.
const test = require('node:test');
const assert = require('node:assert');
const { createSharedRead } = require('../host/shared-read');

function deferred() {
  let resolve; let reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}

test('nothing read yet: latest() is null', () => {
  const r = createSharedRead({ read: async () => 'x', now: () => 5 });
  assert.strictEqual(r.latest(), null);
});

test('a refresh resolves to the read, and latest() then holds it with the time it landed', async () => {
  let t = 10;
  const r = createSharedRead({ read: async () => { t = 20; return { rows: [1] }; }, now: () => t });
  assert.deepStrictEqual(await r.refresh(), { rows: [1] });
  assert.deepStrictEqual(r.latest(), { value: { rows: [1] }, at: 20, failed: false });
});

test('a refresh asked while one is in flight shares it: the read runs once', async () => {
  const d = deferred();
  let calls = 0;
  const r = createSharedRead({ read: () => { calls++; return d.p; }, now: () => 1 });
  const a = r.refresh();
  const b = r.refresh();
  assert.strictEqual(a, b);
  d.resolve('list');
  assert.deepStrictEqual(await Promise.all([a, b]), ['list', 'list']);
  assert.strictEqual(calls, 1);
});

test('once a read has landed, the next refresh reads again', async () => {
  let calls = 0;
  const r = createSharedRead({ read: async () => ++calls, now: () => 1 });
  await r.refresh();
  await r.refresh();
  assert.strictEqual(calls, 2);
  assert.strictEqual(r.latest().value, 2);
});

test('a failed read rejects its callers and keeps the last good answer', async () => {
  let fail = false;
  const r = createSharedRead({ read: async () => { if (fail) throw new Error('ps failed'); return 'good'; }, now: () => 1 });
  await r.refresh();
  fail = true;
  await assert.rejects(r.refresh(), /ps failed/);
  assert.strictEqual(r.latest().value, 'good');
  assert.strictEqual(r.latest().failed, true, 'and says the last read failed (the tray then waits for a new one: PR #267 Miguel Y2)');
  fail = false;
  assert.strictEqual(await r.refresh(), 'good', 'a failure does not stick: the next refresh reads');
  assert.strictEqual(r.latest().failed, false);
});

test('a read that throws at once is a rejection, not a throw out of refresh()', async () => {
  const r = createSharedRead({ read: () => { throw new Error('sync boom'); }, now: () => 1 });
  let p;
  assert.doesNotThrow(() => { p = r.refresh(); });
  await assert.rejects(p, /sync boom/);
  assert.strictEqual(r.latest(), null);
});

test('reads land in order: a refresh asked while a read runs is that read, so an older read never lands over a newer one', async () => {
  // PR #267 Dexter 3 / Miguel Y4: the asks OVERLAP. A refresh that started a new read every time would run the second read and land
  // it first, then the older one over it.
  const first = deferred();
  const second = deferred();
  const reads = [first.p, second.p];
  let calls = 0;
  const r = createSharedRead({ read: () => { calls++; return reads.shift(); }, now: () => 1 });
  const a = r.refresh();
  const b = r.refresh();
  second.resolve('second');
  await new Promise((res) => setImmediate(res));
  first.resolve('first');
  await Promise.all([a, b]);
  assert.strictEqual(a, b, 'the second ask is the read in flight');
  assert.strictEqual(calls, 1, 'one read');
  assert.strictEqual(r.latest().value, 'first', 'the only read that ran');
});

// PR #267 Dexter 1 / Miguel Y1: a refresh asked AFTER something happened (a Stop) must see a read that started after it.
test('refresh({ fresh: true }) during a read in flight never joins it: it runs a new read after it, and resolves to that one', async () => {
  const before = deferred();
  const reads = [before.p, Promise.resolve(['after the stop'])];
  let calls = 0;
  const r = createSharedRead({ read: () => { calls++; return reads.shift(); }, now: () => 1 });
  const old = r.refresh();                          // the tray's read, started before the stop
  const fresh = r.refresh({ fresh: true });         // Home's forced re-read, asked after the stop
  assert.notStrictEqual(fresh, old);
  before.resolve(['before the stop']);
  assert.deepStrictEqual(await old, ['before the stop']);
  assert.deepStrictEqual(await fresh, ['after the stop']);
  assert.strictEqual(calls, 2);
  assert.deepStrictEqual(r.latest().value, ['after the stop']);
});

test('refresh({ fresh: true }) with nothing in flight just reads; fresh asks made during one read share the one read after it', async () => {
  const d = deferred();
  const reads = [d.p, Promise.resolve('next')];
  let calls = 0;
  const r = createSharedRead({ read: () => { calls++; return reads.shift(); }, now: () => 1 });
  const first = r.refresh({ fresh: true });
  await new Promise((res) => setImmediate(res));
  assert.strictEqual(calls, 1, 'nothing in flight: it reads at once');
  const f1 = r.refresh({ fresh: true });
  const f2 = r.refresh({ fresh: true });
  d.resolve('first');
  assert.strictEqual(await first, 'first');
  assert.deepStrictEqual(await Promise.all([f1, f2]), ['next', 'next']);
  assert.strictEqual(calls, 2, 'the two fresh asks made during the first read share the one read after it');
});

test('a fresh refresh still runs when the read in flight fails', async () => {
  const d = deferred();
  const reads = [d.p, Promise.resolve('ok')];
  const r = createSharedRead({ read: () => reads.shift(), now: () => 1 });
  const old = r.refresh();
  const fresh = r.refresh({ fresh: true });
  d.reject(new Error('ps failed'));
  await assert.rejects(old, /ps failed/);
  assert.strictEqual(await fresh, 'ok');
});

// PR #267 Dexter 2: a session stopped from the tray's menu is gone from the next menu, even from a read that started before the stop.
test('forget(fn) changes the kept value now, and every read that started before it when it lands; a later read is left alone', async () => {
  const inFlight = deferred();
  const reads = [Promise.resolve(['x', 'y']), inFlight.p, Promise.resolve(['x', 'z'])];
  const r = createSharedRead({ read: () => reads.shift(), now: () => 1 });
  await r.refresh();
  const started = r.refresh();                      // started before the stop: it still saw x
  r.forget((l) => l.filter((v) => v !== 'x'));
  assert.deepStrictEqual(r.latest().value, ['y'], 'the kept value, now');
  inFlight.resolve(['x', 'y']);
  assert.deepStrictEqual(await started, ['y'], 'the read that started before forget() lands without x');
  assert.deepStrictEqual(r.latest().value, ['y']);
  assert.deepStrictEqual(await r.refresh(), ['x', 'z'], 'a read that started after forget() is the world as it is');
});

test('forget() with nothing kept yet is no error, and a forget fn that throws leaves the value as it was', async () => {
  const r = createSharedRead({ read: async () => ['x'], now: () => 1 });
  assert.doesNotThrow(() => r.forget(() => []));
  assert.strictEqual(r.latest(), null);
  await r.refresh();
  assert.deepStrictEqual(r.latest().value, ['x'], 'a forget() before the read started does not touch a read that started after it');
  r.forget(() => { throw new Error('bad'); });
  assert.deepStrictEqual(r.latest().value, ['x']);
});
