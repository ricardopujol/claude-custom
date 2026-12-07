'use strict';
/**
 * app/main.js's half of Claude's panel (BACKLOG #71): source assertions, because main.js needs Electron. The panel logic
 * is tested in test/canvas-views.test.js; verify/probe-canvas-sandbox.js runs the same module in a real window, and
 * verify/probe-canvas-panel.js drives the whole thing in the real app.
 *
 * Repo-scanning, so deliberately NOT in Stryker's command.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mainProcessSource, bodyAt } = require('./main-source');

const MAIN = mainProcessSource();
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
const CODE = strip(MAIN);

test('the process-wide resolver rule is set before the app is ready (a switch set later does nothing)', () => {
  const at = CODE.indexOf("app.commandLine.appendSwitch('host-resolver-rules', HOST_RESOLVER_RULES);");
  assert.ok(at !== -1);
  assert.ok(at < CODE.indexOf('app.whenReady()'));
  assert.match(CODE, /HOST_RESOLVER_RULES[^;]*\} = require\('\.\/canvas-views'\);/);
});

test('every tab-page channel is gated on the sender being a tab view', () => {
  for (const ch of ['canvas:bounds', 'canvas:cover', 'canvas:hosts', 'canvas:set-shelf', 'canvas:hide']) {
    const m = new RegExp(`ipcMain\\.on\\('${ch}', \\(e(?:, [a-z]+)?\\) => \\{ if \\(isTabView\\(e\\.sender\\)\\)`).exec(CODE);
    assert.ok(m, `${ch} must check isTabView(e.sender)`);
  }
  assert.match(CODE, /ipcMain\.handle\('canvas:show', \(e, req\) => \(isTabView\(e\.sender\) && req && typeof req === 'object'/);
});

test('the panel page talks only on the two channels registerCanvasIpc owns', () => {
  assert.match(CODE, /registerCanvasIpc\(ipcMain, panelDispatch\(\(s\) => registry\.panelOwner\(s\)\)\);/, 'routed to the window that owns the panel, never "the" window');
  assert.doesNotMatch(CODE, /ipcMain\.(on|handle)\('canvas:(fetch|send)'/, 'main.js must not answer the panel by hand');
});

test('only the tab that was asked about a host can answer', () => {
  const at = CODE.indexOf("ipcMain.on('canvas:host-answer'");
  assert.ok(at !== -1);
  const block = CODE.slice(at, CODE.indexOf('\n  });', at));
  assert.match(block, /pending\.owner !== e\.sender\) return;/);
  assert.match(block, /a\.answer === 'allow' \? 'allow' : 'deny'/);
});

test('a host question that nobody answers ends as a deny, not a hang', () => {
  assert.match(CODE, /setTimeout\(\(\) => \{ canvasAsks\.delete\(id\); resolve\('deny'\); \}, CANVAS_ASK_TIMEOUT_MS\);/);
});

test("a tab's panel follows its tab: destroyed with it, hidden when it is not selected, moved when it is laid out again", () => {
  const destroyAt = CODE.indexOf('function destroyTabView(');
  assert.ok(destroyAt !== -1, 'destroyTabView exists');
  const destroy = bodyAt(CODE, destroyAt);   // the old end anchor was a comment the strip removes (-1: the slice ran to EOF)
  assert.match(destroy, /canvasViews\.destroyFor\(view\.webContents\);/);
  const sel = CODE.slice(CODE.indexOf('function applySelection('), CODE.indexOf('function applySelection(') + 900);
  // `shows` is the selected tab, unless the branch form's issue list is open and the strip page draws over the view (#119 A6)
  assert.match(sel, /const shows = tab\.key === snapshot\.selectedKey && !pickerOpen;/);
  assert.match(sel, /canvasViews\.setOwnerVisible\(tab\.view\.webContents, shows\);/);
  const lay = CODE.slice(CODE.indexOf('function layoutView('), CODE.indexOf('function setFocusMode('));
  assert.match(lay, /canvasViews\.relayout\(view\.webContents\);/);
});

test("the panel's views are made from main with its own preload, never the app's", () => {
  assert.match(CODE, /preloadPath: path\.join\(__dirname, 'canvas-panel-preload\.js'\)/);
});

test('the tab preload and main agree on every canvas channel, in both directions', () => {
  const pre = strip(fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8'));
  const sent = [...pre.matchAll(/ipcRenderer\.(?:send|invoke)\('(canvas:[a-z-]+)'/g)].map(m => m[1]).sort();
  const handled = [...CODE.matchAll(/ipcMain\.(?:on|handle)\('(canvas:[a-z-]+)'/g)].map(m => m[1]).sort();
  assert.deepStrictEqual(sent, handled);
  const heard = [...pre.matchAll(/ipcRenderer\.on\('(canvas:[a-z-]+)'/g)].map(m => m[1]).sort();
  const pushed = [...CODE.matchAll(/owner\.send\('(canvas:[a-z-]+)'/g)].map(m => m[1]).sort();
  assert.deepStrictEqual(heard, pushed);
});

test('an address the panel asks to open goes to the real browser through openInBrowser, so only http(s) ever leaves the app', () => {
  assert.match(CODE, /openUrl: \(url\) => openInBrowser\(url, "Claude's panel"\),/);
});


test("a panel made for a tab asks main whether that tab is the selected one, so it never starts visible over another tab (PR #122 Dexter F4)", () => {
  // El Gordo 12: one childViewHost, spread into both Claude's panel and the Preview
  const host = CODE.slice(CODE.indexOf('const childViewHost = {'), CODE.indexOf('const canvasViews = createCanvasViews({'));
  assert.match(host, /isOwnerVisible: \(owner\) => \{ const sel = selectedView\(\); return !!sel && sel\.webContents === owner; \},/);
  assert.match(CODE, /const canvasViews = createCanvasViews\(\{[^}]*\.\.\.childViewHost,/);
  assert.match(CODE, /const previewViews = createPreviewViews\(\{[^}]*\.\.\.childViewHost,/);
});

test("the broker's transport is its own pinned one, never the engine's: main must not hand it net.fetch, session.fetch or the global fetch (PR #122 Dexter F6 / F10)", () => {
  const block = CODE.slice(CODE.indexOf('const canvasViews = createCanvasViews({'), CODE.indexOf('function destroyTabView('));
  assert.doesNotMatch(block, /fetchImpl/, "main takes the broker's pinned transport (app/canvas-fetch.js)");
  assert.deepStrictEqual([...block.matchAll(/resolveHost: (\w+)/g)].map(m => m[1]), ['canvasProbeResolve'], "the only resolver main may pass is the probe seam's, which is undefined in a normal run");
  assert.doesNotMatch(CODE, /\bnet\.fetch\b|\bsession\.fetch\b|\bdefaultSession\.fetch\b/, 'Chromium networking resolves for itself, under host-resolver-rules, and cannot be pinned');
  const views = strip(fs.readFileSync(path.join(__dirname, '..', 'app', 'canvas-views.js'), 'utf8'));
  const fetchSrc = strip(fs.readFileSync(path.join(__dirname, '..', 'app', 'canvas-fetch.js'), 'utf8'));
  assert.doesNotMatch(views, /fetchImpl\s*=\s*fetch\b/);
  assert.match(fetchSrc, /fetchImpl = createPinnedFetch\(\)/);
});

test("the probe's name map exists only behind the probe driver's port AND token, and never marks anything it did not map as vouched (PR #122 Dexter F10)", () => {
  const at = CODE.indexOf('const CANVAS_PROBE_HOSTS = (() => {');
  assert.ok(at !== -1);
  // The probe seam stays in main (an app-wide constant); the window is handed it as `canvasProbeResolve`, pinned just above. The slice ends
  // at the next main-only function, so it can't swallow the window's text.
  const seam = CODE.slice(at, CODE.indexOf('function previewProbeProxy('));
  assert.ok(seam.length > 0 && seam.length < 2500, 'the slice is the seam alone');
  assert.match(seam, /if \(!PROBE_PORT \|\| !PROBE_TOKEN\) return null;/);
  assert.match(seam, /CANVAS_PROBE_HOSTS === null \? undefined/);
  assert.match(seam, /typeof CANVAS_PROBE_HOSTS\[name\] === 'string' \? \[\{ address: CANVAS_PROBE_HOSTS\[name\], family: 4, trusted: true \}\] : require\('dns'\)\.promises\.lookup\(name, \{ all: true \}\)/);
});

test('host/canvas-store.js depends on no app/ module: the origin rule lives on the host side, and the panel and the host apply ONE rule (PR #122 Miguel G8)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'host', 'canvas-store.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"]\.\.\/app\//);
  assert.match(src, /require\('\.\/canvas-origin'\)/);
  assert.strictEqual(require('../app/canvas-csp').hostOrigin, require('../host/canvas-origin').hostOrigin);
});

test("the panel's MCP switch is answered only to a tab view, only writes a real boolean, and reads and writes the folder the host reads (#71 question 8)", () => {
  assert.match(CODE, /ipcMain\.handle\('canvas:settings-get', \(e\) => \(isTabView\(e\.sender\) \? readMcpSetting\(uiStore\.dir\) : null\)\);/);
  assert.match(CODE, /ipcMain\.handle\('canvas:settings-set', \(e, on\) => \(isTabView\(e\.sender\) && typeof on === 'boolean' \? writeMcpSetting\(uiStore\.dir, on\) : null\)\);/);
  // Unset in real use, the store is the .harness/state folder the host reads; only a probe seam (uiStateDir) moves it.
  assert.match(CODE, /const UI_STATE_DIR = readSeams\(process\.env\)\.uiStateDir \|\| path\.join\(__dirname, '\.\.', '\.harness', 'state'\);/);
  assert.match(CODE, /const uiStore = createStore\(\{ dir: UI_STATE_DIR \}\);/);
  const host = fs.readFileSync(path.join(__dirname, '..', 'host', 'host.js'), 'utf8');
  assert.match(host, /canvasMcpEnabled\(\{ env: process\.env, stateDir: path\.join\(HARNESS_DIR, 'state'\) \}\)/, 'the host reads the same folder');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8');
  assert.match(pre, /settingsSet: \(on\) => ipcRenderer\.invoke\('canvas:settings-set', on\)/, 'the page sends what it has; main refuses a non-boolean');
});
