'use strict';
/**
 * app/home-leave-hold.js: O1's hold on its own (PR #269 Miguel Y2), with a fake clock and fake timers. The controller's tests
 * (test/home-controller.test.js) cover it with the cards.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createLeaveHold } = require('../app/home-leave-hold');

function rig(over = {}) {
  const s = { time: 1000, reads: 0, timers: [], canRead: true };
  const h = createLeaveHold({
    now: () => s.time, later: (ms, fn) => s.timers.push([ms, fn]), read: () => { s.reads++; }, canRead: () => s.canRead,
    holdMs: 10_000, maxMs: 60_000, ...over,
  });
  return { h, s };
}
const set = (...k) => new Set(k);

test('a key whose window went is held from that build; one that never had a window is not', () => {
  const { h } = rig();
  h.saw(set('a', 'b'));
  h.saw(set('a'));
  assert.deepStrictEqual(h.keys(), ['b']);
  h.saw(set('a', 'c'));
  h.saw(set('a'));
  assert.deepStrictEqual(h.keys(), ['b', 'c']);
});

test('saw with hold: false records the windows and holds nothing (Home not open)', () => {
  const { h } = rig();
  h.saw(set('a', 'b'), { hold: false });
  h.saw(set('a'), { hold: false });
  assert.deepStrictEqual(h.keys(), []);
});

test('settle lets go a key that is live again, or whose project a later read lists no host of', () => {
  const { h, s } = rig();
  h.saw(set('a', 'b', 'c'));
  h.saw(set());
  h.settle({ live: set('a'), running: set('b', 'c'), readFrom: s.time + 1 });
  assert.deepStrictEqual(h.keys(), ['b', 'c'], 'a is live');
  h.settle({ live: set(), running: set('c'), readFrom: s.time + 1 });
  assert.deepStrictEqual(h.keys(), ['c'], 'b: no running host');
  h.settle({ live: set(), running: set(), readFrom: s.time });
  assert.deepStrictEqual(h.keys(), ['c'], 'a read that started with the close does not count');
  h.settle({ live: set(), running: null, readFrom: s.time + 5 });
  assert.deepStrictEqual(h.keys(), ['c'], 'a read that did not say which hosts run lets nothing go');
});

test('queue: one read holdMs later while anything is held; none when it cannot read; forget drops a key', () => {
  const { h, s } = rig();
  h.queue();
  assert.strictEqual(s.timers.length, 0, 'nothing held');
  h.saw(set('a'));
  h.saw(set());
  h.queue();
  h.queue();
  assert.deepStrictEqual(s.timers.map(([ms]) => ms), [10_000]);
  s.canRead = false;
  s.timers.shift()[1]();
  assert.strictEqual(s.reads, 0);
  h.queue();
  s.canRead = true;
  s.timers.shift()[1]();
  assert.strictEqual(s.reads, 1);
  h.forget('a');
  assert.strictEqual(h.size(), 0);
});
