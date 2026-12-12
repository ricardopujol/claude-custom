'use strict';
/**
 * PR #269 Miguel R1 (= Dexter 4): a card whose New lane form is open keeps its element, its focus and its caret when it moves from Open
 * now to Other projects, the common path once a held card is let go. An IME composition in progress at that very moment is cut (a DOM
 * move; Miguel G-R2-2: the stated limit). Miguel's scratch probe (miguel-o1-form.test.js), made a regression test, plus Dexter's focus
 * check, plus the caret restore seen through a spy (jsdom keeps selectionStart across a move, so only the call shows it: G-R2-1).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const card = (over = {}) => ({ key: 'c:\\p\\viral', root: 'C:\\p\\viral', label: 'viral', pinned: false, state: 'closed', tabs: null, needs: 0, sessions: null,
  lastUsed: NOW - 5 * 60_000, lanes: [], actions: ['open', 'pin', 'show-in-explorer', 'remove'], ...over });
const payload = (cards, over = {}) => ({ cards, summary: { open: 0, needs: 0, total: cards.length, shown: cards.length }, filter: '', empty: null, now: NOW, ...over });
function livePage() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'home.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const page = { dom, onModel: null };
  dom.window.eval(fs.readFileSync(path.join(__dirname, '..', 'app', 'home-display.js'), 'utf8'));
  dom.window.home = { onModel: (fn) => { page.onModel = fn; }, act: () => Promise.resolve({ ok: true }) };
  dom.window.homeDisplay.start(dom.window.document, dom.window.home);
  return page;
}
const live = (key, over = {}) => card({ key, root: `C:\\${key}`, label: key, state: 'open', section: 'open', tabs: 1, actions: ['go-to', 'close-window', 'pin', 'show-in-explorer', 'new-lane'], ...over });
const quiet = (key, over = {}) => card({ key, root: `C:\\${key}`, label: key, section: 'other', actions: ['open', 'new-lane'], ...over });

test('Miguel R1: Open now -> Other projects keeps the form element, its focus and its caret', () => {
  const p = livePage();
  const doc = p.dom.window.document;
  p.onModel(payload([live('c1'), live('c3'), quiet('c2')]));
  doc.querySelector('[data-key="c1"] [data-act="new-lane"]').click();
  const input = doc.querySelector('[data-key="c1"] input[data-field="name"]');
  input.value = 'xyz';
  input.dispatchEvent(new p.dom.window.Event('input', { bubbles: true }));
  input.focus();
  input.setSelectionRange(2, 2);
  p.onModel(payload([live('c3'), quiet('c1'), quiet('c2')]));
  const after = doc.querySelector('[data-key="c1"] input[data-field="name"]');
  assert.ok(after, 'a form is drawn');
  assert.strictEqual(after, input, 'the same element');
  assert.strictEqual(doc.activeElement, input, 'still focused');
  assert.strictEqual(input.selectionStart, 2, 'the caret stays');
  assert.ok(doc.querySelector('[data-section="other"] [data-key="c1"]'), 'in Other projects now');
  assert.strictEqual(doc.querySelectorAll('[data-key="c1"]').length, 1, 'shown once');
  assert.deepStrictEqual([...doc.querySelectorAll('[data-section="other"] .card')].map((n) => n.getAttribute('data-key')), ['c1', 'c2']);
});

test('Miguel G-R2-1: after a move between sections the caret is put back (seen through a spy on setSelectionRange)', () => {
  const p = livePage();
  const doc = p.dom.window.document;
  p.onModel(payload([live('c1'), quiet('c2')]));
  doc.querySelector('[data-key="c1"] [data-act="new-lane"]').click();
  const input = doc.querySelector('[data-key="c1"] input[data-field="name"]');
  input.value = 'abcd';
  input.dispatchEvent(new p.dom.window.Event('input', { bubbles: true }));
  input.focus();
  input.setSelectionRange(1, 3);
  const calls = [];
  const real = input.setSelectionRange.bind(input);
  input.setSelectionRange = (a, b, d) => { calls.push([a, b]); return real(a, b, d); };
  p.onModel(payload([quiet('c1'), quiet('c2')]));
  assert.deepStrictEqual(calls, [[1, 3]], 'the caret the field had before the move');
  assert.strictEqual(doc.activeElement, input);
});
