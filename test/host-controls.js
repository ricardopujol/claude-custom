'use strict';
// The control types host/host.js REGISTERS (host/control-registry.js), read from its source: host.js is the live
// process and cannot be required. Every registration is a top-level `controls.register('<type>', ...)` line with a
// string literal, which test/control-registry.test.js enforces, so this scan sees every one.
//
// For the per-feature tests that used to ask host/control.js's CONTROL_TYPES: `CONTROL_TYPES.has('x')` now means
// "host.js registers a handler for x", and `parseControlFrame` / `handleFrame` classify by that set.
const fs = require('fs');
const path = require('path');
const control = require('../host/control');

const HOST_SRC = fs.readFileSync(path.join(__dirname, '..', 'host', 'host.js'), 'utf8').replace(/\r\n/g, '\n');
const REGISTER_LINE = /^controls\.register\('([^'\n]+)',/gm;

const registered = [...HOST_SRC.matchAll(REGISTER_LINE)].map((m) => m[1]);
const CONTROL_TYPES = new Set(registered);
const isControlType = (type) => CONTROL_TYPES.has(type);

// One handler's source, from its `controls.register('<type>', ` line to its closing `});`. A type that is not
// registered, or a slice that would run past one handler, FAILS rather than returning the rest of host.js.
function controlHandler(type) {
  const at = HOST_SRC.indexOf(`\ncontrols.register('${type}', `);
  if (at === -1) throw new Error(`host.js must register ${type}`);
  const end = HOST_SRC.indexOf('\n});\n', at + 1);
  if (end === -1) throw new Error(`the ${type} handler must close`);
  const body = HOST_SRC.slice(at + 1, end + 4);
  if (body.includes('\ncontrols.register(')) throw new Error(`the ${type} slice is more than one handler`);
  return body;
}

module.exports = {
  HOST_SRC,
  controlHandler,
  REGISTERED_IN_ORDER: Object.freeze(registered),
  CONTROL_TYPES,
  isControlType,
  parseControlFrame: (text) => control.parseControlFrame(text, isControlType),
  handleFrame: (text, dispatch, writeInput) => control.handleFrame(text, dispatch, writeInput, isControlType),
};
