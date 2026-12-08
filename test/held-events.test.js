'use strict';
// An event that fires while no window is attached (a milestone, a quota warning) is held and handed to the next WINDOW that
// attaches (El Gordo 6: the two copies in host.js are one module now). Behaviour is the one host.js had before the merge.
const test = require('node:test');
const assert = require('node:assert');
const { createHeldEvents } = require('../host/held-events');

const OPEN = 1;
const CLOSED = 3;
function socket({ state = OPEN, throwOn = () => false } = {}) {
  const sent = [];
  return {
    OPEN, readyState: state, sent,
    send(text) { if (throwOn(JSON.parse(text))) throw new Error('send failed'); sent.push(JSON.parse(text)); },
  };
}
function setup({ listening = false } = {}) {
  const broadcast = [];
  const state = { listening };
  const held = createHeldEvents({
    kinds: ['milestone', 'quotaWarning'],
    listening: () => state.listening,
    broadcast: (m) => broadcast.push(m),
  });
  return { held, broadcast, state };
}

test('with a window listening, the event is broadcast and nothing is held', () => {
  const { held, broadcast } = setup({ listening: true });
  held.holdOrBroadcast('milestone', { type: 'milestone', n: 1 });
  assert.deepStrictEqual(broadcast, [{ type: 'milestone', n: 1 }]);
  const ws = socket();
  held.deliverTo(ws, { oneShot: false });
  assert.deepStrictEqual(ws.sent, []);
});

test('with no window listening, the event is held and the next window gets it, once', () => {
  const { held, broadcast } = setup();
  held.holdOrBroadcast('milestone', { type: 'milestone', n: 1 });
  assert.deepStrictEqual(broadcast, []);
  const first = socket();
  held.deliverTo(first, { oneShot: false });
  assert.deepStrictEqual(first.sent, [{ type: 'milestone', n: 1 }]);
  const second = socket();
  held.deliverTo(second, { oneShot: false });
  assert.deepStrictEqual(second.sent, [], 'cleared after a successful send');
});

test('a newer event of the same kind replaces the held one', () => {
  const { held } = setup();
  held.holdOrBroadcast('milestone', { type: 'milestone', n: 1 });
  held.holdOrBroadcast('milestone', { type: 'milestone', n: 2 });
  const ws = socket();
  held.deliverTo(ws, { oneShot: false });
  assert.deepStrictEqual(ws.sent, [{ type: 'milestone', n: 2 }]);
});

test('a broadcast while listening leaves an older held event of that kind held', () => {
  const { held, state } = setup();
  held.holdOrBroadcast('milestone', { type: 'milestone', n: 1 });
  state.listening = true;
  held.holdOrBroadcast('milestone', { type: 'milestone', n: 2 });
  const ws = socket();
  held.deliverTo(ws, { oneShot: false });
  assert.deepStrictEqual(ws.sent, [{ type: 'milestone', n: 1 }]);
});

test('the milestone goes before the quota warning, whichever was held first', () => {
  const { held } = setup();
  held.holdOrBroadcast('quotaWarning', { type: 'quotaWarning' });
  held.holdOrBroadcast('milestone', { type: 'milestone' });
  const ws = socket();
  held.deliverTo(ws, { oneShot: false });
  assert.deepStrictEqual(ws.sent.map(m => m.type), ['milestone', 'quotaWarning']);
});

test('a one-shot control client is never handed a held event (PR #93 Dexter F8)', () => {
  const { held } = setup();
  held.holdOrBroadcast('milestone', { type: 'milestone' });
  const control = socket();
  held.deliverTo(control, { oneShot: true });
  assert.deepStrictEqual(control.sent, []);
  const win = socket();
  held.deliverTo(win, { oneShot: false });
  assert.deepStrictEqual(win.sent, [{ type: 'milestone' }]);
});

test('a socket that is not open is never sent to, and the event stays held', () => {
  const { held } = setup();
  held.holdOrBroadcast('milestone', { type: 'milestone' });
  const closed = socket({ state: CLOSED });
  held.deliverTo(closed, { oneShot: false });
  assert.deepStrictEqual(closed.sent, []);
  const win = socket();
  held.deliverTo(win, { oneShot: false });
  assert.deepStrictEqual(win.sent, [{ type: 'milestone' }]);
});

test('a send that throws keeps that event held, and the other kind is still tried', () => {
  const { held } = setup();
  held.holdOrBroadcast('milestone', { type: 'milestone' });
  held.holdOrBroadcast('quotaWarning', { type: 'quotaWarning' });
  const flaky = socket({ throwOn: (m) => m.type === 'milestone' });
  assert.doesNotThrow(() => held.deliverTo(flaky, { oneShot: false }));
  assert.deepStrictEqual(flaky.sent, [{ type: 'quotaWarning' }]);
  const next = socket();
  held.deliverTo(next, { oneShot: false });
  assert.deepStrictEqual(next.sent, [{ type: 'milestone' }], 'only the one whose send threw is still held');
});

test('an unknown kind is a programming error, never silently dropped', () => {
  const { held } = setup();
  assert.throws(() => held.holdOrBroadcast('nope', { type: 'nope' }), /nope/);
});
