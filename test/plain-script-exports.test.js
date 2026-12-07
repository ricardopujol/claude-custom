'use strict';
/**
 * BACKLOG #231 R1 (Mortimer 2026-11-27): app/right-click-guard.js, app/chat-find.js and app/paste-action.js are loaded by the
 * renderer as plain <script> files, with no module system. Every other test `require`s them, so only their `module.exports`
 * branch ever ran: a mutant (or an edit) that broke the browser branch threw `module is not defined` or put the api on the wrong
 * object, and nothing saw it (CLAUDE.md, "Traps", the first one).
 *
 * Reads the files as text to run them in a vm, so it is repo-scanning and NOT in Stryker's command (test/stryker-config.test.js
 * REPO_SCANNING says so too).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'app', f), 'utf8');

// One shared context, as the page has one global scope: all three load into it, in turn, with no module and no require.
function loadAll() {
  const ctx = vm.createContext({});
  ctx.window = ctx;
  for (const f of ['right-click-guard.js', 'chat-find.js', 'paste-action.js']) vm.runInContext(read(f), ctx, { filename: f });
  return ctx;
}

test('#231 R1: loaded as plain scripts in one scope, each publishes its api on window and nothing throws', () => {
  let ctx;
  assert.doesNotThrow(() => { ctx = loadAll(); });
  assert.strictEqual(typeof ctx.createRightClickFilter, 'function');
  assert.strictEqual(typeof ctx.chatFind, 'object');
  assert.strictEqual(typeof ctx.chatFind.stepIndex, 'function');
  for (const name of ['pasteEventDecision', 'noUsablePathNote', 'pasteAction', 'fileEntries', 'isPasteKey', 'copyKeyAction',
    'selectionVisible', 'pasteFrame', 'pasteFailureNote']) {
    assert.strictEqual(typeof ctx[name], 'function', name);
  }
});

test('#231 R1: the published functions work as the required ones do', () => {
  const ctx = loadAll();
  assert.strictEqual(ctx.createRightClickFilter().drop('\x1b[<2;5;12M'), true);
  assert.strictEqual(ctx.chatFind.stepIndex({ index: 2, count: 3 }), 1);
  assert.strictEqual(ctx.pasteEventDecision({ fileCount: 2, inTerm: true }).act, 'files');
});

test('#231 R1: with no window, the api lands on the global object (a worker-like scope)', () => {
  const ctx = vm.createContext({});
  vm.runInContext(read('chat-find.js'), ctx);
  assert.strictEqual(typeof vm.runInContext('globalThis.chatFind && globalThis.chatFind.findMatches', ctx), 'function');
});

test('#231 R1: with a window object, the api lands on window, not on the global object', () => {
  for (const [file, name] of [['right-click-guard.js', 'createRightClickFilter'], ['chat-find.js', 'chatFind'], ['paste-action.js', 'pasteAction']]) {
    const win = {};
    const ctx = vm.createContext({ window: win });
    vm.runInContext(read(file), ctx);
    assert.ok(win[name], `${file}: ${name} is on window`);
    assert.strictEqual(vm.runInContext(`typeof globalThis.${name}`, ctx), 'undefined', `${file}: not on the global object`);
  }
});
