'use strict';
/**
 * PR #269 Miguel R2 (= Dexter 2 + 6): O1's hold is capped by a monotonic clock from the close, whatever the reads do, and it stops
 * when Home closes or hides. Tests 1 and 2 are Miguel's scratch probes (miguel-o1-hold.test.js), made regression tests.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createHomeController, LEAVE_HOLD_MS, LEAVE_HOLD_MAX_MS } = require('../app/home-controller');

const keyOf = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').toLowerCase() : null);
const labelOf = (root) => String(root).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const projectOf = (p) => { const m = /^(C:\\[a-z]+)/i.exec(p); return m ? { root: m[1] } : null; };
const flush = () => new Promise((r) => setImmediate(r));
const win = (root) => ({ root, label: labelOf(root), tabs: 1, needs: 0, lanes: [] });

function rig(over = {}) {
  const s = { time: 1000, windows: [], fail: false, reads: 0, pushes: 0, visible: true };
  const timers = [];
  const c = createHomeController({
    record: { readFresh: () => ({ projects: [{ root: 'C:\\a', lastOpened: 1 }, { root: 'C:\\b', lastOpened: 1 }], pins: [], removed: [] }), pin() {}, remove() {} },
    readRecents: async () => [],
    windows: () => s.windows,
    windowless: async () => {
      s.reads++;
      if (s.fail) throw new Error('powershell timed out');
      return { windowless: [], running: [{ cwd: 'C:\\b\\dev' }], told: true };
    },
    projectOf, exists: () => true, keyOf, labelOf,
    push: () => { s.pushes++; },
    effects: {}, now: () => s.time, clock: () => s.time, log: () => {},
    defer: (fn) => fn(), later: (ms, fn) => timers.push(fn),
    ...over,
  });
  const tick = async () => { s.time += LEAVE_HOLD_MS; for (const fn of timers.splice(0)) fn(); for (let i = 0; i < 6; i++) await flush(); };
  return { c, s, timers, tick };
}
const openKeys = (p) => p.cards.filter((x) => x.section === 'open').map((x) => x.key);

async function holdB(t) {
  await t.c.refresh({ force: true });
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  t.s.time += 1;
  t.s.windows = [win('C:\\a')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.c.sync()), ['c:\\a', 'c:\\b'], 'b is held');
}

test('Miguel R2-1: reads that keep failing still let the held card go by LEAVE_HOLD_MAX_MS, and the reads stop', async () => {
  const t = rig();
  await holdB(t);
  t.s.fail = true;
  for (let i = 0; i < 30; i++) await t.tick();      // 300 s
  const p = t.c.sync();
  assert.deepStrictEqual(openKeys(p), ['c:\\a'], 'b is let go by the 60 s cap');
  assert.strictEqual(t.timers.length, 0, 'nothing held: no timer queued');
  assert.ok(t.s.reads <= 1 + LEAVE_HOLD_MAX_MS / LEAVE_HOLD_MS, `reads ${t.s.reads}`);
});

test('Miguel R2-2: after Home closed, the hold timer reads nothing, pushes nothing and holds nothing', async () => {
  const t = rig();
  await holdB(t);
  t.c.closed();
  const reads = t.s.reads;
  const pushes = t.s.pushes;
  await t.tick();
  assert.strictEqual(t.s.reads - reads, 0, 'no powershell while Home is closed');
  assert.strictEqual(t.s.pushes - pushes, 0, 'no push');
  assert.strictEqual(t.timers.length, 0, 'no timer queued again');
});

test('R2: a refresh in flight when Home closes holds nothing new when it lands', async () => {
  let land = null;
  const t = rig({ windowless: () => new Promise((r) => { land = r; }) });
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  const r = t.c.refresh({ force: true });
  t.c.closed();
  t.s.windows = [win('C:\\a')];                       // b's window closes while Home is closed
  await flush();
  land({ windowless: [], running: [{ cwd: 'C:\\b\\dev' }], told: true });
  await r;
  for (let i = 0; i < 4; i++) await flush();
  assert.strictEqual(t.timers.length, 0, 'no hold, no timer');
});

test('Dexter 2: while Home is hidden (visible() false) the timer reads nothing and the hold stops', async () => {
  const t = rig({ visible: () => t.s.visible });
  await holdB(t);
  t.s.visible = false;
  const reads = t.s.reads;
  await t.tick();
  assert.strictEqual(t.s.reads, reads, 'no read while hidden');
  assert.strictEqual(t.timers.length, 0, 'the hold stopped');
  t.s.visible = true;
  assert.deepStrictEqual(openKeys(t.c.sync()), ['c:\\a'], 'nothing is held any more (the same limit as track(): Y3)');
});

test('Miguel G-R2-3: with now() handed in and no clock, the hold never falls back to that wall clock (performance.now)', async () => {
  const t = rig({ clock: undefined });
  await holdB(t);
  t.s.time += LEAVE_HOLD_MAX_MS * 10;               // the wall clock jumps; the monotonic one barely moves
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.c.sync()), ['c:\\a', 'c:\\b'], 'still held: the cap is not on now()');
});

test('Dexter 6: the cap is on a monotonic clock: the wall clock moving back 30 minutes does not stretch the hold', async () => {
  let mono = 0;
  const t = rig({ clock: () => mono });
  const tick = async () => { mono += LEAVE_HOLD_MS; await t.tick(); };
  await holdB(t);
  t.s.time -= 1_800_000;
  for (let i = 0; i < LEAVE_HOLD_MAX_MS / LEAVE_HOLD_MS; i++) await tick();
  assert.deepStrictEqual(openKeys(t.c.sync()), ['c:\\a'], 'let go at 60 s of monotonic time');
  assert.strictEqual(t.timers.length, 0);
});
