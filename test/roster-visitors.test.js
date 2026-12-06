'use strict';
/**
 * #205 (PR #275 Miguel Y1): a lane's roster shows the agents another session sent into it (visitor cards). The roster repaints
 * when a visitor's "N min" changes. That repaint must PATCH the visitor card in place (app/roster-morph.js), like an own card,
 * never swap the whole roster: a swap moves keyboard focus off "Jump to develop" and drops a press that straddles it.
 *
 * Runs the real pieces renderer.js setRosterHtml chains, in jsdom: occupancyDisplay.visitorsHtml (the markup),
 * agentStateDisplay.rosterKeyOf + rosterPatch (swap or patch), rosterMorph.patchCards (the patch).
 */
const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const D = require('../app/occupancy-display');
const { agentStateDisplay: S } = require('../app/agent-state-display');
const { patchCards } = require('../app/roster-morph');

const { document } = new JSDOM('<!doctype html><body></body>').window;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MIN = 60_000;
const NOW = 10_000_000;
const claim = (over = {}) => ({
  agentId: 'a1', agent: 'electron-pro', worktree: 'C:/p/feat-x', also: [], fromBranch: 'develop', fromRoot: 'C:/p/dev',
  sessionId: 'HUB', firstAt: NOW - 4 * MIN, lastAt: NOW - 1000, ...over,
});
const NO_MEDIA = { observer: null, unloadVideo: () => {}, applyFaceVideo: () => {} };

/** What renderer.js setRosterHtml does with a new roster markup: patch the cards in place when it can, else swap them all. */
function paint(host, html) {
  const stage = document.createElement('div');
  stage.innerHTML = html;
  const fresh = [...stage.childNodes];
  const freshHtml = fresh.map(n => (n.nodeType === 1 ? n.outerHTML : n.textContent));
  const old = [...host.childNodes];
  const patch = S.rosterPatch(old.map(n => ({ key: S.rosterKeyOf(n), html: n.__painted })), fresh.map((n, i) => ({ key: S.rosterKeyOf(n), html: freshHtml[i] })));
  if (patch.full) { host.replaceChildren(...fresh); fresh.forEach((n, i) => { n.__painted = freshHtml[i]; }); return 'full'; }
  const live = patchCards(old, fresh, patch.replace, NO_MEDIA);
  patch.replace.forEach((i, k) => { live[k].__painted = freshHtml[i]; });
  return 'patch';
}
const visitorsAt = (now, here = [claim()]) => D.visitorsHtml(D.visitorCards(here, { session: 'LANE', now }), esc);

test('Y1: a builder lane with no agents of its own: the visitor\'s minute tick patches its card, and focus stays on Jump', () => {
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  paint(host, visitorsAt(NOW));
  const jump = host.querySelector('.agent-visitor-jump');
  jump.focus();
  assert.strictEqual(document.activeElement, jump);
  assert.strictEqual(paint(host, visitorsAt(NOW + MIN)), 'patch');
  assert.match(host.querySelector('.agent-visitor .state').textContent, /5 min/);
  assert.strictEqual(document.activeElement, jump, 'the same Jump node still has focus');
});

test('Y1: a lead line (no match, asleep, the hidden-match note) is keyed too, so it never forces a swap under a visitor', () => {
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  const lead = (t) => `<div class="empty">${t}</div>`;
  paint(host, lead('No agent matches “x”.') + visitorsAt(NOW));
  const jump = host.querySelector('.agent-visitor-jump');
  jump.focus();
  assert.strictEqual(paint(host, lead('No agent matches “xy”.') + visitorsAt(NOW + MIN)), 'patch');
  assert.strictEqual(document.activeElement, jump);
});

test('visitorsHtml: one `.agent-visitor` per card (never an `.agent`: its log, medals and hide belong to its own session), text escaped', () => {
  const host = document.createElement('div');
  host.innerHTML = D.visitorsHtml(D.visitorCards([claim({ agent: '<b>x</b>' }), claim({ agentId: 'r', role: 'reader', fromRoot: null })], { session: 'LANE', now: NOW }), esc);
  const cards = [...host.children];
  assert.deepStrictEqual(cards.map(c => c.className), ['agent-visitor', 'agent-visitor reading']);
  assert.strictEqual(host.querySelector('.agent'), null);
  assert.strictEqual(cards[0].querySelector('.name-big').textContent, '<b>x</b>');
  assert.strictEqual(cards[0].querySelector('.agent-visitor-jump').dataset.whereRoot, 'C:/p/dev');
  assert.match(cards[1].querySelector('.state').textContent, /^reading here/);
  assert.strictEqual(cards[1].querySelector('.agent-visitor-jump'), null, 'no launcher: no Jump, never a guessed one');
  assert.strictEqual(D.visitorsHtml([], esc), '');
});

test('rosterKeyOf: an own card by name and instance, a visitor by its agent id, a lead line by one key; anything else none', () => {
  const el = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.firstChild; };
  assert.strictEqual(S.rosterKeyOf(el('<div class="agent" data-agent="x" data-instance="2"></div>')), 'x|2');
  assert.strictEqual(S.rosterKeyOf(el('<div class="agent" data-agent="x"></div>')), 'x|');
  assert.strictEqual(S.rosterKeyOf(el('<div class="agent-visitor" data-visitor="a1"></div>')), 'visitor|a1');
  assert.strictEqual(S.rosterKeyOf(el('<div class="empty">No agents yet.</div>')), 'lead|');
  assert.strictEqual(S.rosterKeyOf(el('<span>x</span>')), null);
  assert.strictEqual(S.rosterKeyOf(document.createTextNode('x')), null);
  assert.strictEqual(S.rosterKeyOf(null), null);
});
