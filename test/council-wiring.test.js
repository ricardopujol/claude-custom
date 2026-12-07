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

test('host.js answers `council` on the asking socket, async, before it could fall through', () => {
  const at = HOST_SRC.indexOf("msg.type === 'council')");
  assert.ok(at !== -1, 'dispatchControl must handle council');
  const branch = HOST_SRC.slice(at, HOST_SRC.indexOf('if (msg.type ===', at + 10));
  assert.match(branch, /sendCouncil\(\(frame\) => sendControl\(ws, frame\)\)/);
  assert.match(branch, /return;/);
});

// PR #279 Miguel F2: one run's answers travel only when its row opens.
test('host.js answers `council-run` with ONE run from the cache, on the asking socket', () => {
  assert.ok(CONTROL_TYPES.has('council-run'));
  const at = HOST_SRC.indexOf("msg.type === 'council-run'");
  assert.ok(at !== -1, 'dispatchControl must handle council-run');
  const branch = HOST_SRC.slice(at, HOST_SRC.indexOf('if (msg.type ===', at + 10));
  assert.match(branch, /councilRuns\.readRun\(msg\.key\)/);
  assert.match(branch, /sendControl\(ws, \{ type: 'council-run', \.\.\.d \}\)/);
  assert.match(branch, /return;/);
});

test('host.js reads the council async (F2), finds the seats file as the skill does (F6), and watches both', () => {
  assert.match(HOST_SRC, /runsDir\(process\.env, os\.homedir\(\)\)/);
  assert.match(HOST_SRC, /createRunsCache\(\{ dir: COUNCIL_RUNS_DIR \}\)/);
  assert.match(HOST_SRC, /resolveSeatsFile\(\{ env: process\.env, home: os\.homedir\(\), claudeJsonText \}\)/);
  const now = HOST_SRC.slice(HOST_SRC.indexOf('async function councilNow('));
  assert.doesNotMatch(now.slice(0, now.indexOf('\n}')), /Sync\(/, 'no synchronous read on the host loop');
  const m = /watchDir\(\{\s*dir: COUNCIL_RUNS_DIR,/.exec(HOST_SRC);
  assert.ok(m, 'a watchDir on the runs folder');
  const block = HOST_SRC.slice(m.index, HOST_SRC.indexOf('});', m.index));
  assert.doesNotMatch(block, /create:\s*true/, 'the folder belongs to the /council skill: watching must never create it');
  assert.match(block, /sendCouncil\(broadcastControl\)/);
  assert.match(HOST_SRC, /dir: path\.dirname\(where\.file\)/);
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

// PR #279 Miguel F3: a catalogue reply must not repaint the council (that folded open seats and reset an answer's scroll),
// and nothing in the council section is drawn with innerHTML.
test('F3: the `models` reply updates only the catalogue title; the council is painted by key, never with innerHTML', () => {
  const at = RENDERER.indexOf("if (msg.type === 'models') {");
  const branch = RENDERER.slice(at, RENDERER.indexOf("if (msg.type === 'council')", at));
  assert.doesNotMatch(branch, /renderCouncil\(\)/);
  assert.match(branch, /renderCatalogueTitle\(\)/);
  const start = RENDERER.indexOf('// --- the council (#225 part 2');
  const end = RENDERER.indexOf('function showCouncilStatus(', start);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(RENDERER.slice(start, end), /innerHTML/);
  assert.match(RENDERER.slice(start, end), /D\.paintRuns\(runs, councilInfo, Date\.now\(\), \{ doc: document, onOpen: requestCouncilRun \}\)/);
});

test('F2: a `council-run` reply fills the row that asked', () => {
  const at = RENDERER.indexOf("msg.type === 'council-run'");
  assert.ok(at > 0);
  assert.match(RENDERER.slice(at, at + 400), /councilDisplay\.fillRun\(runs, msg, document\)/);
  assert.match(RENDERER, /ws\.send\(JSON\.stringify\(\{ type: 'council-run', key \}\)\)/);
});
