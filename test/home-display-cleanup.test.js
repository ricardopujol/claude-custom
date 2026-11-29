'use strict';
/**
 * W-PR2 on Home's page (app/home-display.js): a card's cleanup lines (Removed, blocked) and the idle spike offer with Remove / Keep.
 * The page decides nothing: it draws main's lines and sends the clicks.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const D = require('../app/home-display');

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const card = (over = {}) => ({
  key: 'c:\\p', root: 'C:\\p', label: 'p', pinned: false, state: 'closed', section: 'other', tabs: null, needs: 0, sessions: null,
  lastUsed: NOW - 60_000, lanes: [], actions: ['open', 'pin', 'show-in-explorer', 'remove'], cleanup: null, ...over,
});
const payload = (cards) => ({ cards, summary: { open: 0, needs: 0, total: cards.length, shown: cards.length }, filter: '', empty: null, now: NOW });
const lines = (over = {}) => ({ removed: [], blocked: [], spikes: [], ...over });
const spike = { branch: 'spike/z', path: 'C:\\p\\spike-z', idleDays: 17, text: 'Remove spike/z? (idle 17 days)' };

function livePage(answer = () => ({ ok: true })) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'home.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const page = { dom, acts: [], onModel: null };
  dom.window.eval(fs.readFileSync(path.join(__dirname, '..', 'app', 'home-display.js'), 'utf8'));
  dom.window.home = { onModel: (fn) => { page.onModel = fn; }, act: (m) => { page.acts.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(answer(m)); } };
  dom.window.homeDisplay.start(dom.window.document, dom.window.home);
  return page;
}
const settle = () => new Promise((r) => setImmediate(r));

test('the Removed and blocked lines are drawn on the card, escaped, one per line', () => {
  const html = D.cardsHtml(payload([card({ cleanup: lines({ removed: ['Removed feat/x: merged, nothing unsaved.'], blocked: ['feat/<y> is merged but has 1 unsaved file.'] }) })]));
  assert.match(html, /<div class="cleanup">/);
  assert.match(html, /<div class="cleanup-line removed">Removed feat\/x: merged, nothing unsaved\.<\/div>/);
  assert.match(html, /<div class="cleanup-line blocked">feat\/&lt;y&gt; is merged but has 1 unsaved file\.<\/div>/);
  assert.doesNotMatch(D.cardsHtml(payload([card()])), /class="cleanup"/, 'no lines: no block');
  assert.doesNotMatch(D.cardsHtml(payload([card({ cleanup: lines() })])), /class="cleanup"/, 'empty lines: no block');
});

test('an idle spike: its question, then Remove and Keep, each naming the spike by its path', () => {
  const html = D.cardsHtml(payload([card({ cleanup: lines({ spikes: [spike] }) })]));
  assert.match(html, /<span class="spike-question">Remove spike\/z\? \(idle 17 days\)<\/span>/);
  assert.match(html, /<button data-act="spike-remove" data-lane="C:\\p\\spike-z" class="danger">Remove<\/button>/);
  assert.match(html, /<button data-act="spike-keep" data-lane="C:\\p\\spike-z">Keep<\/button>/);
});

test('Miguel Y2: while a Remove or Keep runs for a spike, its question shows with no buttons (one action at a time)', () => {
  const html = D.cardsHtml(payload([card({ cleanup: lines({ spikes: [{ ...spike, pending: true }] }) })]));
  assert.match(html, /<span class="spike-question">Remove spike\/z\? \(idle 17 days\)<\/span>/);
  assert.doesNotMatch(html, /data-act="spike-(remove|keep)"/);
});

test('Miguel G7: a cleanup block new to a card whose New lane form is open goes where a fresh render puts it: before the form', () => {
  const p = livePage();
  const doc = p.dom.window.document;
  const withLane = (over) => card({ actions: ['open', 'new-lane'], ...over });
  p.onModel(payload([withLane()]));
  doc.querySelector('[data-act="new-lane"]').click();
  p.onModel(payload([withLane({ cleanup: lines({ blocked: ['feat/y is merged but has 1 unsaved file.'] }) })]));
  const node = doc.querySelector('.card');
  const order = [...node.children].map((n) => n.className);
  assert.ok(order.indexOf('cleanup') >= 0 && order.indexOf('cleanup') < order.indexOf('lane-form'), JSON.stringify(order));
});

test('clickTarget names the spike\'s path for Remove and Keep', () => {
  const dom = new JSDOM(`<div id="cards">${D.cardsHtml(payload([card({ cleanup: lines({ spikes: [spike] }) })]))}</div>`);
  const doc = dom.window.document;
  assert.deepStrictEqual(D.clickTarget(doc.querySelector('[data-act="spike-remove"]')), { action: 'spike-remove', key: 'c:\\p', lane: 'C:\\p\\spike-z' });
  assert.deepStrictEqual(D.clickTarget(doc.querySelector('[data-act="spike-keep"]')), { action: 'spike-keep', key: 'c:\\p', lane: 'C:\\p\\spike-z' });
});

test('the page: Remove and Keep ask main; a refusal is said on the card, word for word', async () => {
  const p = livePage((m) => (m.action === 'spike-remove' ? { ok: false, error: 'spike/z has 1 unsaved file' } : { ok: true }));
  const doc = p.dom.window.document;
  p.onModel(payload([card({ cleanup: lines({ spikes: [spike] }) })]));
  doc.querySelector('[data-act="spike-remove"]').click();
  await settle();
  assert.deepStrictEqual(p.acts.pop(), { action: 'spike-remove', key: 'c:\\p', lane: 'C:\\p\\spike-z' });
  // found by its attribute's value, not a CSS selector (a selector reads the key's backslash as an escape)
  const node = [...doc.querySelectorAll('.card')].find((n) => n.getAttribute('data-key') === 'c:\\p');
  assert.strictEqual(node.querySelector('.card-note').textContent, 'spike/z was not removed: spike/z has 1 unsaved file.');
  doc.querySelector('[data-act="spike-keep"]').click();
  await settle();
  assert.deepStrictEqual(p.acts.pop(), { action: 'spike-keep', key: 'c:\\p', lane: 'C:\\p\\spike-z' });
});
