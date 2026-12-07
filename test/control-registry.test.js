'use strict';
// Vladimir P5 (SECURITY BOUNDARY): the allowed control types are DERIVED from the registered handlers
// (host/control-registry.js), so a type can never be allowed without a handler or handled without being allowed.
// Before this, host/control.js's CONTROL_TYPES and host.js's dispatch if-chain were two lists, and a type on one and
// not the other typed verbatim JSON into a live session -- twice (#24's `drop`, #29's `bugvault`).
const test = require('node:test');
const assert = require('node:assert');
const { createControlRegistry } = require('../host/control-registry');
const control = require('../host/control');
const ORACLE = require('./control-types-oracle');
const { HOST_SRC, REGISTERED_IN_ORDER } = require('./host-controls');

// --- the registry ---------------------------------------------------------------------------------------------------

test('a registered type is a control type, and dispatch hands its handler the message and the context', () => {
  const r = createControlRegistry();
  const calls = [];
  r.register('ping', (msg, ctx) => calls.push([msg, ctx]));
  assert.strictEqual(r.isControlType('ping'), true);
  const msg = { type: 'ping', n: 1 };
  const ctx = { ws: {} };
  r.dispatch(msg, ctx);
  assert.deepStrictEqual(calls, [[msg, ctx]]);
  assert.strictEqual(calls[0][1], ctx);
});

test('an unregistered type is not a control type, and dispatching one throws rather than doing nothing', () => {
  const r = createControlRegistry();
  r.register('ping', () => {});
  for (const t of ['pong', '', undefined, null, 1, {}, 'constructor', '__proto__', 'hasOwnProperty', 'toString']) {
    assert.strictEqual(r.isControlType(t), false, String(t));
  }
  assert.throws(() => r.dispatch({ type: 'pong' }, {}), /pong/);
});

test('a duplicate registration throws, and the first handler stays', () => {
  const r = createControlRegistry();
  const seen = [];
  r.register('ping', () => seen.push('first'));
  assert.throws(() => r.register('ping', () => seen.push('second')), /ping/);
  r.dispatch({ type: 'ping' }, {});
  assert.deepStrictEqual(seen, ['first']);
});

test('a type must be a non-empty string and a handler must be a function', () => {
  const r = createControlRegistry();
  for (const bad of ['', undefined, null, 1, {}, ['x']]) assert.throws(() => r.register(bad, () => {}), TypeError, String(bad));
  for (const bad of [undefined, null, 'fn', {}]) assert.throws(() => r.register('x', bad), TypeError, String(bad));
  assert.deepStrictEqual(r.types(), [], 'a refused registration allows nothing');
});

test('types() lists every registered type in registration order, and is a copy', () => {
  const r = createControlRegistry();
  r.register('b', () => {});
  r.register('a', () => {});
  const t = r.types();
  assert.deepStrictEqual(t, ['b', 'a']);
  t.push('c');
  assert.strictEqual(r.isControlType('c'), false);
});

// --- the registry behind handleFrame: the boundary itself --------------------------------------------------------------

function registryOf(types, handler = () => {}) {
  const r = createControlRegistry();
  for (const t of types) r.register(t, handler);
  return r;
}
function frame(r, text) {
  const written = [];
  const dispatched = [];
  const result = control.handleFrame(text, (msg) => { dispatched.push(msg); r.dispatch(msg, {}); }, (t) => written.push(t), r.isControlType);
  return { result, written, dispatched };
}

test('every registered type is allowed: dispatched, never written to the pty, even when its handler throws', () => {
  const ok = registryOf(ORACLE);
  const boom = registryOf(ORACLE, () => { throw new Error('boom'); });
  for (const type of ORACLE) {
    const text = JSON.stringify({ type, x: 1 });
    const a = frame(ok, text);
    assert.strictEqual(a.result.handled, true, type);
    assert.deepStrictEqual(a.written, [], type);
    assert.deepStrictEqual(a.dispatched, [{ type, x: 1 }], type);
    const b = frame(boom, text);
    assert.strictEqual(b.result.handled, true, type);
    assert.ok(b.result.error, type);
    assert.deepStrictEqual(b.written, [], `${type}: a throwing handler never reaches the pty`);
  }
});

test('an unregistered type is refused as control: never dispatched, and handled as literal input exactly as before', () => {
  // "Refused" is what it was before this PR: the classifier says "not ours", so the text is the person's own input
  // (a pasted JSON Schema or service-account key starts {"type":...}). No handler ever sees it.
  const r = registryOf(ORACLE);
  for (const text of ['{"type":"not-a-control"}', '{"type":"service_account","project_id":"x"}', '{"type":"toString"}',
    '{"type":"__proto__"}', '{"type":1}', '{"type":null}', '{"foo":"bar"}', '{not json', ' {"type":"health"}', 'ls\r']) {
    const { result, written, dispatched } = frame(r, text);
    assert.strictEqual(result.handled, false, text);
    assert.deepStrictEqual(dispatched, [], `${text}: never dispatched`);
    assert.deepStrictEqual(written, [text], `${text}: literal input, as before`);
  }
});

test('handleFrame and parseControlFrame refuse to run without a classifier (never a silent default list)', () => {
  assert.throws(() => control.parseControlFrame('{"type":"health"}'), TypeError);
  const written = [];
  assert.throws(() => control.handleFrame('{"type":"health"}', () => {}, (t) => written.push(t)), TypeError);
  assert.deepStrictEqual(written, [], 'nothing typed on the way to the throw');
});

test('host/control.js no longer holds a list of its own', () => {
  assert.strictEqual(control.CONTROL_TYPES, undefined);
});

// --- THE ORACLE: host.js registers exactly the old literal list ----------------------------------------------------------

test('ORACLE: host.js registers exactly the types the old CONTROL_TYPES listed, in the same order (the hello keeps it)', () => {
  assert.deepStrictEqual([...REGISTERED_IN_ORDER], [...ORACLE]);
});

test('ORACLE: the scan sees every registration -- each is a top-level line with a string-literal type', () => {
  const code = HOST_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
  const all = (code.match(/\bcontrols\.register\(/g) || []).length;
  assert.strictEqual(all, REGISTERED_IN_ORDER.length, 'a register call the scan cannot read (indented, computed type, in a loop)');
  assert.strictEqual(new Set(REGISTERED_IN_ORDER).size, REGISTERED_IN_ORDER.length, 'no duplicate (the registry would throw at boot)');
});

test('ORACLE: host.js builds one registry, classifies frames by it and tells the hello its types', () => {
  assert.strictEqual((HOST_SRC.match(/createControlRegistry\(\)/g) || []).length, 1);
  assert.match(HOST_SRC, /const controls = createControlRegistry\(\);/);
  assert.match(HOST_SRC, /controls: controls\.types\(\),/);
  assert.match(HOST_SRC, /handleFrame\(text, \(msg\) => controls\.dispatch\(msg, ctx\), \(t\) => \{ if \(term\) inputGate\.input\(t\); \}, controls\.isControlType\)/);
  assert.doesNotMatch(HOST_SRC, /\bCONTROL_TYPES\b/, 'no second list in host.js');
  assert.doesNotMatch(HOST_SRC, /function dispatchControl\(/, 'the if-chain is gone');
});

test('ORACLE: the delegated controls\' own type lists are all registered', () => {
  const { CANVAS_TYPES } = require('../host/canvas-control');
  const { WAND_TYPES } = require('../host/wand-control');
  const { CONTROL_TYPE: SCHEDULES_TYPE } = require('../host/schedules-control');
  for (const t of [...CANVAS_TYPES, ...WAND_TYPES, SCHEDULES_TYPE, 'loadout-equip', 'loadout-unequip']) {
    assert.ok(REGISTERED_IN_ORDER.includes(t), t);
  }
});
