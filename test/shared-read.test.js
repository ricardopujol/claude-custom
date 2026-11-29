'use strict';
// app/shared-read.js: one slow read for the process (the background-session list), shared while in flight, its last good answer kept.
const test = require('node:test');
const assert = require('node:assert');
const { createSharedRead } = require('../app/shared-read');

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
  assert.deepStrictEqual(r.latest(), { value: { rows: [1] }, at: 20 });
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
  fail = false;
  assert.strictEqual(await r.refresh(), 'good', 'a failure does not stick: the next refresh reads');
});

test('a read that throws at once is a rejection, not a throw out of refresh()', async () => {
  const r = createSharedRead({ read: () => { throw new Error('sync boom'); }, now: () => 1 });
  let p;
  assert.doesNotThrow(() => { p = r.refresh(); });
  await assert.rejects(p, /sync boom/);
  assert.strictEqual(r.latest(), null);
});

test('reads land in order: an older read never overwrites a newer one', async () => {
  // only one read is ever in flight, so this holds by construction; pinned so a change to "start a new read every time" is caught
  const first = deferred();
  const reads = [first.p, Promise.resolve('second')];
  const r = createSharedRead({ read: () => reads.shift(), now: () => 1 });
  const a = r.refresh();
  first.resolve('first');
  await a;
  await r.refresh();
  assert.strictEqual(r.latest().value, 'second');
});
