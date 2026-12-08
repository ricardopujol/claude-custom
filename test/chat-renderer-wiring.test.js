'use strict';
/**
 * The renderer's half of the chat view (BACKLOG #157): source assertions in the style of test/host-bar-wiring.test.js, because
 * renderer.js can't be loaded by a unit test, plus the one thing no unit test of a single module can see: the trap in
 * CLAUDE.md ("anything loaded as a plain <script> shares ONE global scope"). The new scripts are run here, in order, in ONE
 * vm context with the scripts that precede them, the way the page loads them.
 */
const test = require('node:test');
const { rendererSource } = require('./renderer-source');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'app');
const read = (f) => fs.readFileSync(path.join(APP, f), 'utf8');
const HTML = read('renderer.html');
const RENDERER = rendererSource();
const SCRIPTS = ['paste-action.js', 'chat-blocks.js', 'chat-view-state.js', 'chat-display.js'];

test('the page loads the chat scripts after paste-action.js and before renderer.js', () => {
  const at = (f) => HTML.indexOf(`<script src="./${f}"></script>`);
  for (const f of SCRIPTS) assert.ok(at(f) !== -1, f);
  assert.ok(at('paste-action.js') < at('chat-blocks.js') && at('chat-blocks.js') < at('chat-view-state.js') && at('chat-view-state.js') < at('chat-display.js'));
  assert.ok(at('chat-display.js') < at('renderer.js'));
});

test('run together as plain scripts in one global scope, they declare nothing global but their own names', () => {
  const ctx = vm.createContext({});
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const before = new Set(Object.getOwnPropertyNames(ctx));
  for (const f of SCRIPTS) vm.runInContext(read(f), ctx, { filename: f });
  const added = Object.getOwnPropertyNames(ctx).filter(k => !before.has(k)).sort();
  // what paste-action.js defines on its own is not this feature's business: a new export there must not fail this test (PR #226 Miguel S6)
  const alone = vm.createContext({});
  alone.window = alone;
  alone.globalThis = alone;
  const aloneBefore = new Set(Object.getOwnPropertyNames(alone));
  vm.runInContext(read('paste-action.js'), alone, { filename: 'paste-action.js' });
  const pasteOwn = Object.getOwnPropertyNames(alone).filter(k => !aloneBefore.has(k));
  assert.deepStrictEqual(added.filter(k => !pasteOwn.includes(k)), ['chatBlocks', 'chatDisplay', 'chatViewState']);
  // top-level const/let would not show as properties: they would collide in the page, so the files must be wrapped
  for (const f of SCRIPTS.slice(1)) assert.match(read(f).replace(/^(?:\s*\/\/.*\n|\s*\/\*[\s\S]*?\*\/\s*|'use strict';\s*)*/, ''), /^\(function \(root\) \{/, `${f} is an IIFE`);
  // and the view-state module finds paste-action's pasteFrame through that shared scope, as in the page
  const plan = ctx.chatViewState.planChatSend('a\nb', { bracketed: true });
  assert.strictEqual(JSON.parse(plan[0].frame).data, '\x1b[200~a\rb\x1b[201~');
});

test('the page holds every element the renderer wires', () => {
  for (const id of ['chat-btn', 'chat-view', 'chat-log', 'chat-working', 'chat-flip', 'chat-form', 'chat-input', 'chat-show-tools']) {
    assert.match(HTML, new RegExp(`id="${id}"`), id);
  }
  assert.match(HTML, /<div id="chat-view"[^>]*\bhidden\b/, 'hidden until the switch is on');
  assert.match(HTML, /<textarea id="chat-input"/, 'a textarea: model text never goes near it as HTML, and Shift+Enter is a new line');
});

test('the chat sits over the terminal, below the banners and the lock overlay, and never changes the terminal\'s size', () => {
  const css = HTML.slice(HTML.indexOf('#chat-view {'), HTML.indexOf('#chat-view {') + 300);
  assert.match(css, /position: absolute; inset: 0; z-index: 14;/);
  assert.match(HTML, /#lock-overlay \{\s*position: absolute; inset: 0; z-index: 20;/);
  assert.doesNotMatch(RENDERER.slice(RENDERER.indexOf('function chatRefreshView()'), RENDERER.indexOf('function chatToggle()')), /fit\.fit|sendResize|display = 'none'/);
});

test('the chat view shows the project\'s own background, and the terminal under it is not seen (#171)', () => {
  // Over a picture, a video or a plain colour the chat is see-through, like the terminal (body.has-bg #termwrap), so #bg and its darkness
  // veil show the same in both views. With no background at all it keeps the terminal's own fill.
  assert.match(HTML, /body\.has-bg #chat-view \{ background: transparent; \}/);
  // The terminal keeps running, keeps its size and keeps the keyboard's focus path (the send's read-back reads xterm's buffer, never its pixels):
  // only its pixels go, and only while the chat is the one shown.
  assert.match(HTML, /body\.chat-on #term \{ opacity: 0; \}/);
  assert.doesNotMatch(HTML, /body\.chat-on #term \{[^}]*(display|visibility|width|height)/, 'no rule that would resize, detach or unfocus it');
});

test('Ctrl+wheel over the chat zooms its conversation, never the page or the terminal; Ctrl+0 resets; the zoom is the fonts record\'s (#172)', () => {
  const at = RENDERER.indexOf('// #172: Ctrl+wheel');
  assert.ok(at !== -1, 'the chat zoom block exists');
  const block = RENDERER.slice(at, RENDERER.indexOf('// #172 end'));
  // the wheel: on the chat view only, Ctrl only, cancelled so Chromium never zooms the page, not passive (or preventDefault is ignored)
  assert.match(block, /chatViewEl\.addEventListener\('wheel', \(e\) => \{\s+if \(!e\.ctrlKey\) return;\s+e\.preventDefault\(\);/);
  assert.match(block, /\}, \{ passive: false \}\);/);
  // F10: one step per 100 px of travel (fonts-display wheelZoomSteps), not per event
  assert.match(block, /fontsDisplay\.wheelZoomSteps\(chatWheel, e\.deltaY, e\.deltaMode, e\.timeStamp\)/);
  assert.match(block, /fontsDisplay\.nextChatZoom\(chatZoomSaver\.current\(\), r\.steps\)/);
  // F13: Ctrl+0 resets wherever the keyboard is in the page, but only while the chat is the display shown
  assert.match(block, /document\.addEventListener\('keydown', \(e\) => \{\s+if \(!chatShown \|\| !chatViewState\.isChatZoomResetKey\(e\)\) return;\s+e\.preventDefault\(\);/);
  assert.doesNotMatch(block, /chatViewEl\.addEventListener\('keydown'/);
  // F12: saved through the saver (a run saved once it settles, kept until the record loads), flushed when the page goes away
  assert.match(RENDERER, /const chatZoomSaver = fontsDisplay\.createChatZoomSaver\(\{ save: \(z\) => setFontSettings\(\{ chatZoom: z \}\)/);
  assert.match(block, /window\.addEventListener\('pagehide', \(\) => chatZoomSaver\.flush\(\)\)/);
  // F11: a zoom step keeps a reader who was at the bottom there
  assert.match(block, /chatUi\.keepBottom\(/);
  // it never reaches the terminal's font or geometry
  assert.doesNotMatch(block, /term\.options|fit\.fit|sendResize/);
  // the zoom is the CSS variable the conversation reads, and a saved record (this window's or another's) goes through the saver
  assert.match(HTML, /#chat-log \{[^}]*zoom: var\(--chat-zoom, 1\);/);
  const take = RENDERER.slice(RENDERER.indexOf('function takeFontSettings('), RENDERER.indexOf('const fontSetting = window.settingReader.create({'));
  assert.match(take, /applyChatZoom\(chatZoomSaver\.record\(fontSettings\.chatZoom\)\)/);
});

test('the host\'s conversation reaches the page in hello and on every change', () => {
  assert.match(RENDERER, /chatApply\(msg\.chat\);\s+\/\/ BACKLOG #157/);
  assert.match(RENDERER, /if \(msg\.type === 'chat'\) \{\s+chatApply\(msg\.chat\);\s+return;\s+\}/);
});

test('everything that can change which display shows repaints it', () => {
  const turn = RENDERER.slice(RENDERER.indexOf("if (msg.type === 'turn') {"), RENDERER.indexOf("if (msg.type === 'chat') {"));
  assert.match(turn, /chatRefreshView\(\);/);
  const prog = RENDERER.slice(RENDERER.indexOf('function applyProgramStatus('), RENDERER.indexOf('function applyProgramStatus(') + 900);
  assert.match(prog, /chatRefreshView\(\);/);
  assert.match(RENDERER, /sessionTurn = null; paintBar\(\); reportTabStatus\(\); chatRefreshView\(\);/);
});

test('the switch is remembered per tab folder and hidden on a plain shell tab', () => {
  assert.match(RENDERER, /chatViewState\.readWanted\(chatStore, CWD\)/);
  assert.match(RENDERER, /chatViewState\.writeWanted\(chatStore, CWD, chatWanted\)/);
  assert.match(RENDERER, /chatBtn\.hidden = shell;/);
  assert.match(RENDERER, /wanted: chatWanted && !shell/);
});

test('the type box is runChatSend: text through userInput (the occupancy confirm), with the CLI\'s own bracketed-paste mode, read back before Enter', () => {
  const fn = RENDERER.slice(RENDERER.indexOf('function chatSend('), RENDERER.indexOf('// Repaints which display shows.'));
  assert.match(fn, /chatViewState\.runChatSend\(text, \{/);
  assert.match(fn, /bracketed: \(\) => term\.modes\.bracketedPasteMode/);
  assert.match(fn, /type: \(frame\) => userInput\(frame\)/);
  assert.match(fn, /sync: \(\) => new Promise\(\(resolve\) => term\.write\(''/, 'every read waits for the screen to be parsed');
  assert.match(fn, /inputState, commandTyped, boxText, boxHoldsLine/);
  assert.match(fn, /hostKind === 'shell'/);
  assert.doesNotMatch(fn, /\\r|'\\x0d'/, 'the page never writes an Enter itself: the sequence does, after the read-back');
});

test('Ctrl+Shift+H is decided in the terminal\'s key handler AND a document listener, and is in the shortcuts table', () => {
  const handler = RENDERER.slice(RENDERER.indexOf('term.attachCustomKeyEventHandler('), RENDERER.indexOf('term.attachCustomKeyEventHandler(') + 800);
  assert.match(handler, /chatViewState\.isChatKey\(e\)\) \{ e\.preventDefault\(\); if \(!e\.repeat\) chatToggle\(\); return false; \}/);
  assert.match(RENDERER, /document\.addEventListener\('keydown', \(e\) => \{\s+if \(e\.defaultPrevented \|\| !chatViewState\.isChatKey\(e\)\) return;/);
  const table = read('shortcut-table.js');
  assert.match(table, /'Hide tool lines[^']*', \['Ctrl', 'Shift', 'H'\], 'isChatKey\(e\)'/);
});

test('links and copies go through the bridge the page already has', () => {
  assert.match(RENDERER, /copy: \(text\) => \(window\.harness && window\.harness\.writeClipboard \? window\.harness\.writeClipboard\(text\)/);
  assert.match(RENDERER, /window\.harness\.openExternal\(href\)/);
});

test('a throwing repaint falls back to the terminal and runs after the bar, status and Map (PR #226 Miguel I7)', () => {
  const fn = RENDERER.slice(RENDERER.indexOf('function chatRefreshView()'), RENDERER.indexOf('function chatPaint()'));
  assert.match(fn, /try \{ chatPaint\(\); \} catch/);
  assert.match(fn, /root\.hidden = true/);
  const turn = RENDERER.slice(RENDERER.indexOf("if (msg.type === 'turn') {"), RENDERER.indexOf("if (msg.type === 'chat') {"));
  assert.match(turn, /chatRefreshView\(\);/, 'the chat repaints in the turn handler, and cannot throw out of it');
});

test('the screen is read for a dialog or picker, and the occupancy question is asked about before typing (PR #226 Dexter 5, 6)', () => {
  const paint = RENDERER.slice(RENDERER.indexOf('function chatPaint()'), RENDERER.indexOf('function chatToggle()'));
  assert.match(paint, /inputState\(screenLines\(\), \{ vim: vimSeen \}\)/);
  assert.match(paint, /viewFor\(\{ wanted: chatWanted && !shell, turn: sessionTurn, blocked, screen \}\)/);
  assert.match(RENDERER, /term\.onWriteParsed\(\(\) => \{\s+if \(!chatWanted \|\| chatScreenTimer !== null\) return;/);
  assert.match(RENDERER, /holds: \(\) => !!occupancy\.confirm && occupancy\.confirm\.wouldHold\(\)/);
  assert.match(RENDERER, /term\.textarea\.addEventListener\('focus', \(\) => \{ if \(chatShown\) chatUi\.focusInput\(\); \}\)/, 'program typing cannot leave the keys in the hidden terminal');
});

test('a long path in inline code wraps inside its bubble instead of overflowing it (PR #226 Miguel I4)', () => {
  assert.match(HTML, /\.chat-inline \{ white-space: normal; \}/);
  assert.match(HTML, /\.chat-code \{ overflow-wrap: anywhere; \}/);
  assert.doesNotMatch(HTML, /\.chat-inline \{ white-space: nowrap; \}/);
});

test('both buttons name the shortcut in their tooltips (Ricardo, live)', () => {
  assert.match(HTML, /id="chat-btn"[^>]*title="Hide tool lines \(Ctrl\+Shift\+H\)"/);
  assert.match(HTML, /id="chat-show-tools" title="Show tool lines \(Ctrl\+Shift\+H\)"/);
});
