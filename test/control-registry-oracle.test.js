'use strict';
// THE ORACLE half of Vladimir P5 (split out of test/control-registry.test.js, PR #281 Miguel M2): host/host.js registers
// exactly the types in test/control-types-oracle.js. These tests read host.js's SOURCE, so this file is in
// test/stryker-config.test.js's REPO_SCANNING list and never in Stryker's command; the pure registry tests are.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ORACLE = require('./control-types-oracle');
const { HOST_SRC, REGISTERED_IN_ORDER, controlHandler, controlHandlerIn } = require('./host-controls');

test('ORACLE: host.js registers exactly the oracle\'s types, in the same order (the hello keeps it)', () => {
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

// --- test/host-controls.js itself ---------------------------------------------------------------------------------------

test('the classifier reads no source: requiring host-controls and classifying never opens host.js (PR #281 Miguel M1)', () => {
  const key = require.resolve('./host-controls');
  const cached = require.cache[key];
  delete require.cache[key];
  const realRead = fs.readFileSync;
  const hostReads = [];
  fs.readFileSync = function (p, ...rest) {
    if (path.basename(String(p)) === 'host.js') hostReads.push(String(p));
    return realRead.call(this, p, ...rest);
  };
  try {
    const fresh = require('./host-controls');
    assert.deepStrictEqual([...fresh.CONTROL_TYPES], [...ORACLE]);
    assert.strictEqual(fresh.isControlType('health'), true);
    assert.strictEqual(fresh.parseControlFrame('{"type":"health"}').type, 'health');
    assert.strictEqual(fresh.parseControlFrame('{"type":"not-a-control"}'), null);
    assert.deepStrictEqual(hostReads, [], 'the classifier must not read host.js');
    // Positive control: the scan half does read it, once, on first use.
    assert.ok(fresh.HOST_SRC.includes('controls.register('));
    assert.ok(fresh.REGISTERED_IN_ORDER.length > 0);
    assert.strictEqual(hostReads.length, 1, 'the scan reads host.js on first use, and only once');
  } finally {
    fs.readFileSync = realRead;
    require.cache[key] = cached;
  }
});

test('controlHandler: a single-line registration is that one line, even when it is the last one (PR #281 Miguel L1)', () => {
  const src = [
    "'use strict';",
    "controls.register('a', (msg) => {",
    '  one();',
    '});',
    "controls.register('b', named);",
    "controls.register('c', () => {});",
    '',
    "wss.on('connection', (ws) => {",
    '  two();',
    '});',
    '',
  ].join('\n');
  assert.strictEqual(controlHandlerIn(src, 'a'), "controls.register('a', (msg) => {\n  one();\n});");
  assert.strictEqual(controlHandlerIn(src, 'b'), "controls.register('b', named);");
  assert.strictEqual(controlHandlerIn(src, 'c'), "controls.register('c', () => {});", 'not the wss body after it');
  assert.throws(() => controlHandlerIn(src, 'd'), /must register d/);
  // The real host.js: its last registration is single-line, and so are the shared-handler ones.
  assert.strictEqual(controlHandler('program-status'), "controls.register('program-status', () => {});");
  assert.strictEqual(controlHandler('loadout-equip'), "controls.register('loadout-equip', loadoutHandler);");
});

test('controlHandler: a registration line that neither closes nor opens a block FAILS rather than guessing its end', () => {
  const src = "\ncontrols.register('e', (msg) =>\n  go(msg));\n\nwss.on('connection', (ws) => {\n  two();\n});\n";
  assert.throws(() => controlHandlerIn(src, 'e'), /e registration/);
});
