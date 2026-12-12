'use strict';
// Two halves, kept apart so a unit test never reads source text (PR #281 Miguel M1):
//
// - THE CLASSIFIER: CONTROL_TYPES, isControlType, parseControlFrame and handleFrame classify by the oracle
//   (test/control-types-oracle.js), a module. test/control-registry-oracle.test.js proves host.js registers exactly
//   the oracle's types, so `CONTROL_TYPES.has('x')` still means "host.js registers a handler for x".
// - THE SCAN: HOST_SRC, REGISTERED_IN_ORDER and controlHandler read host/host.js's source (host.js is the live process
//   and cannot be required). They are for the oracle test and the *-wiring tests only, and host.js is read on first
//   use of one of them, never at require time. Every registration is a top-level `controls.register('<type>', ...)`
//   line with a string literal, which the oracle test enforces, so the scan sees every one.
const fs = require('fs');
const path = require('path');
const control = require('../host/control');
const ORACLE = require('./control-types-oracle');

const CONTROL_TYPES = new Set(ORACLE);
const isControlType = (type) => CONTROL_TYPES.has(type);

const HOST_PATH = path.join(__dirname, '..', 'host', 'host.js');
const REGISTER_LINE = /^controls\.register\('([^'\n]+)',/gm;

let hostSrc = null;
function readHostSrc() {
  if (hostSrc === null) hostSrc = fs.readFileSync(HOST_PATH, 'utf8').replace(/\r\n/g, '\n');
  return hostSrc;
}

let registered = null;
function registeredInOrder() {
  if (registered === null) registered = Object.freeze([...readHostSrc().matchAll(REGISTER_LINE)].map((m) => m[1]));
  return registered;
}

// One handler's source in `src`: a single-line registration (`controls.register('x', fn);`) is that line; one that
// opens a block runs from its line to its closing `});`. A type that is not registered, a line that does neither, or a
// slice that would run past one handler, FAILS rather than returning the rest of the file.
function controlHandlerIn(src, type) {
  const at = src.indexOf(`\ncontrols.register('${type}', `);
  if (at === -1) throw new Error(`host.js must register ${type}`);
  const lineEnd = src.indexOf('\n', at + 1);
  const line = src.slice(at + 1, lineEnd === -1 ? src.length : lineEnd);
  if (line.endsWith(');')) return line;
  if (!line.endsWith('{')) throw new Error(`the ${type} registration must be one line or open a block`);
  const end = src.indexOf('\n});\n', at + 1);
  if (end === -1) throw new Error(`the ${type} handler must close`);
  const body = src.slice(at + 1, end + 4);
  if (body.includes('\ncontrols.register(')) throw new Error(`the ${type} slice is more than one handler`);
  return body;
}

module.exports = {
  CONTROL_TYPES,
  isControlType,
  parseControlFrame: (text) => control.parseControlFrame(text, isControlType),
  handleFrame: (text, dispatch, writeInput) => control.handleFrame(text, dispatch, writeInput, isControlType),
  controlHandlerIn,
  controlHandler: (type) => controlHandlerIn(readHostSrc(), type),
};
Object.defineProperty(module.exports, 'HOST_SRC', { enumerable: true, get: readHostSrc });
Object.defineProperty(module.exports, 'REGISTERED_IN_ORDER', { enumerable: true, get: registeredInOrder });
