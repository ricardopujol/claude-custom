'use strict';
/**
 * #225 part 2: the council section's wiring. A frame of an unlisted control type is TYPED into the pty as JSON (it has
 * happened twice in this repo), so `council` must be listed and dispatched; the host answers on the asking socket and
 * re-sends to every window when the runs folder or the seats file changes; the page asks when the Models tab opens and
 * types the question through the panel path (typeCommand with submit), never a raw pty write.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseControlFrame, CONTROL_TYPES, handleFrame } = require('../host/control');

const ROOT = path.join(__dirname, '..');
const HOST_SRC = fs.readFileSync(path.join(ROOT, 'host', 'host.js'), 'utf8');
const RENDERER = fs.readFileSync(path.join(ROOT, 'app', 'renderer.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'app', 'renderer.html'), 'utf8');

test('the council frame is a known control type, never pty input', () => {
  assert.ok(CONTROL_TYPES.has('council'));
  assert.deepStrictEqual(parseControlFrame(JSON.stringify({ type: 'council' })), { type: 'council' });
  const typed = [];
  const r = handleFrame(JSON.stringify({ type: 'council' }), () => { throw new Error('boom'); }, (t) => typed.push(t));
  assert.strictEqual(r.handled, true);
  assert.deepStrictEqual(typed, []);
});

test('host.js answers `council` on the asking socket with councilFrame, before it could fall through', () => {
  const at = HOST_SRC.indexOf("msg.type === 'council'");
  assert.ok(at !== -1, 'dispatchControl must handle council');
  const branch = HOST_SRC.slice(at, HOST_SRC.indexOf('if (msg.type ===', at + 10));
  assert.match(branch, /sendControl\(ws, councilNow\(\)\)/);
  assert.match(branch, /return;/);
});

test('host.js watches the runs folder (never creating it) and the seats file, and tells every window', () => {
  assert.match(HOST_SRC, /runsDir\(process\.env, os\.homedir\(\)\)/);
  assert.match(HOST_SRC, /seatsFile\(process\.env, os\.homedir\(\)\)/);
  const m = /watchDir\(\{\s*dir: COUNCIL_RUNS_DIR,/.exec(HOST_SRC);
  assert.ok(m, 'a watchDir on the runs folder');
  const block = HOST_SRC.slice(m.index, HOST_SRC.indexOf('});', m.index));
  assert.doesNotMatch(block, /create:\s*true/, 'the folder belongs to the /council skill: watching must never create it');
  assert.match(block, /broadcastControl\(councilNow\(\)\)/);
  assert.match(HOST_SRC, /dir: path\.dirname\(COUNCIL_SEATS_FILE\)/);
});

test('the page asks for the council when the Models tab opens, and handles the reply', () => {
  assert.match(RENDERER, /if \(id === 'models'\) \{ requestModels\(false\); requestCouncil\(\); \}/);
  assert.match(RENDERER, /msg\.type === 'council'/);
});

test('"Ask all" types `/council <text>` through typeCommand with submit -- the panel path, so the gate decides Enter', () => {
  const at = RENDERER.indexOf('function councilAsk(');
  assert.ok(at !== -1);
  const end = /\r?\n\}\r?\n/.exec(RENDERER.slice(at));
  assert.ok(end, 'the function ends');
  const fn = RENDERER.slice(at, at + end.index);
  assert.match(fn, /window\.councilDisplay/);
  assert.match(fn, /\.askLine\(prompt\.value\)/);
  assert.match(fn, /typeCommand\(plan\.line, /);
  assert.match(fn, /\{ submit: true \}/);
  assert.doesNotMatch(fn, /type: 'input'/, 'never a raw pty write');
});

test('renderer.html loads council-display.js before renderer.js, and has the council parts', () => {
  const a = HTML.indexOf('<script src="./council-display.js"></script>');
  const b = HTML.indexOf('<script src="./renderer.js"></script>');
  assert.ok(a !== -1 && b !== -1 && a < b);
  for (const id of ['council-month', 'council-seats', 'council-prompt', 'council-send', 'council-worst', 'council-runs', 'model-catalogue']) {
    assert.match(HTML, new RegExp(`id="${id}"`), id);
  }
});
