'use strict';
// #225 part 2 (option A): the pure decisions behind the Models tab's council section -- the worst-case
// estimate, the typed /council line, the month line, a run row's cost and when, a seat's dot, and the HTML.
const test = require('node:test');
const assert = require('node:assert');
const D = require('../app/council-display');

const SEATS = [
  { id: 'openai/gpt-6.2-astra', label: 'GPT-6.2 Astra', provider: 'OpenAI', promptPerM: 8, completionPerM: 40, maxTokens: 8000 },
  { id: 'google/gemini-4-argon', label: 'Gemini 4 Argon', provider: 'Google', promptPerM: 4, completionPerM: 20, maxTokens: 8000 },
  { id: 'x-ai/grok-4.7', label: 'Grok 4.7', provider: 'xAI', promptPerM: 2, completionPerM: 6, maxTokens: 8000 },
];

test('worstCaseUsd: council-mcp rule -- (UTF-8 bytes + 64) in at the prompt price, max_tokens out, summed over seats', () => {
  // the README's figure: about $0.53 for a short prompt (the system role adds about $0.002)
  assert.strictEqual(D.usd(D.worstCaseUsd('hi', SEATS)), '$0.53');
  // bytes, not characters: 'é' is 2 bytes
  const one = [SEATS[0]];
  assert.ok(Math.abs(D.worstCaseUsd('é', one) - D.worstCaseUsd('ab', one)) < 1e-15);
});

// PR #279 Miguel F4: the /council skill ALWAYS sends this system role (council-plan.js DEFAULT_SYSTEM), and council-mcp's
// reservation counts its bytes (server.py estimate_micro). Copied here by value: a change in the skill must show up as a red test.
const SKILL_SYSTEM = 'You are one seat on an advisory council. Answer independently and concretely; say what you are unsure of.';

test('F4: the worst case counts the skill\'s system role, as council-mcp reserves it', () => {
  assert.strictEqual(D.SYSTEM_ROLE, SKILL_SYSTEM);
  const inTok = Buffer.byteLength(SKILL_SYSTEM, 'utf8') + 64;     // empty question
  const micro = inTok * 8 + 8000 * 40 + inTok * 4 + 8000 * 20 + inTok * 2 + 8000 * 6;
  assert.ok(Math.abs(D.worstCaseUsd('', SEATS) - micro / 1e6) < 1e-12);
  const q = 'Postgres or SQLite?';
  assert.ok(Math.abs(D.worstCaseUsd(q, [SEATS[0]]) - ((Buffer.byteLength(q) + inTok) * 8 + 8000 * 40) / 1e6) < 1e-12);
});

test('worstCaseUsd: an unpriced seat, or no seats, is UNKNOWN (null), never $0', () => {
  assert.strictEqual(D.worstCaseUsd('x', [{ ...SEATS[0], completionPerM: null }]), null);
  assert.strictEqual(D.worstCaseUsd('x', []), null);
  assert.strictEqual(D.worstCaseUsd('x', null), null);
});

test('usd: null says "cost unknown"; small amounts keep two significant figures', () => {
  assert.strictEqual(D.usd(null), 'cost unknown');
  assert.strictEqual(D.usd(undefined), 'cost unknown');
  assert.strictEqual(D.usd(0), '$0.00');
  assert.strictEqual(D.usd(12.345), '$12.35');
  assert.strictEqual(D.usd(0.42), '$0.42');
  assert.strictEqual(D.usd(0.0042), '$0.0042');
});

test('askLine: one line "/council <text>"; line breaks become spaces; empty or backslash-ended is refused', () => {
  assert.deepStrictEqual(D.askLine('  Postgres or\nSQLite?  '), { line: '/council Postgres or SQLite?', why: null, quoted: false });
  assert.strictEqual(D.askLine('   ').line, null);
  assert.match(D.askLine('   ').why, /empty/);
  assert.match(D.askLine('trailing \\').why, /backslash/);
  assert.match(D.askLine('a\u0007b').why, /control/);
  assert.match(D.askLine('a\u0085b').why, /control/, 'C1 too: the slash-command shape refuses it');
  // whatever askLine accepts, the typing path's slash-command shape accepts too
  const { planTyping } = require('../app/top-bar-display');
  for (const q of ['x', 'Postgres or\r\nSQLite?', 'é ü 漢字', 'a\u2028b', 'y'.repeat(D.ASK_MAX)]) {
    const line = D.askLine(q).line;
    assert.ok(line, q);
    assert.strictEqual(planTyping({ command: line, screen: 'ready', connected: true }).ok, true, q);
  }
  assert.match(D.askLine('x'.repeat(D.ASK_MAX + 1)).why, /longer/);
  assert.strictEqual(D.askLine(42).line, null);
});

test('F7: a question the skill would read as `runs ...` or as a .md path is quoted, so it stays a question', () => {
  assert.strictEqual(D.askLine('runs').line, '/council "runs"');
  assert.strictEqual(D.askLine('runs 5').line, '/council "runs 5"');
  assert.strictEqual(D.askLine('RUNS 20261206-x').line, '/council "RUNS 20261206-x"');
  assert.strictEqual(D.askLine('C:\\notes\\question.md').line, '/council "C:\\notes\\question.md"');
  assert.strictEqual(D.askLine('docs/plan.MD').line, '/council "docs/plan.MD"');
  assert.strictEqual(D.askLine('runsheet or spreadsheet?').line, '/council runsheet or spreadsheet?');
  assert.strictEqual(D.askLine('what do the runs show?').line, '/council what do the runs show?');
  assert.strictEqual(D.askLine('is README.md enough?').line, '/council is README.md enough?');
  assert.strictEqual(D.askLine('runs 5').quoted, true);
  assert.strictEqual(D.askLine('a question').quoted, false);
});

test('monthLine: known spend of the cap, labelled "in saved runs"; unknown runs are said, not zeroed', () => {
  assert.strictEqual(D.monthLine({ knownUsd: 0.42, unknown: 0, runs: 2 }, 20), '$0.42 of $20 this month, in saved runs');
  assert.strictEqual(D.monthLine({ knownUsd: 0.42, unknown: 1, runs: 3 }, 20),
    '$0.42 of $20 this month, in saved runs (1 run with cost unknown)');
  // no cap in the config: no "of $..."
  assert.strictEqual(D.monthLine({ knownUsd: 1, unknown: 0, runs: 1 }, null), '$1.00 this month, in saved runs');
  assert.strictEqual(D.monthLine(null, 20), '');
});

test('F5: when every cost this month is unknown, the line leads with "cost unknown", never "$0.00"', () => {
  assert.strictEqual(D.monthLine({ knownUsd: 0, unknown: 3, runs: 3 }, 20), 'cost unknown (3 runs) this month, in saved runs');
  assert.strictEqual(D.monthLine({ knownUsd: 0, unknown: 1, runs: 1 }, null), 'cost unknown (1 run) this month, in saved runs');
  // no runs at all is a true zero
  assert.strictEqual(D.monthLine({ knownUsd: 0, unknown: 0, runs: 0 }, 20), '$0.00 of $20 this month, in saved runs');
});

test('whenText: relative for recent runs, the date for older, honest when unreadable', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.strictEqual(D.whenText('2026-12-06T11:59:40Z', now), 'just now');
  assert.strictEqual(D.whenText('2026-12-06T11:30:00Z', now), '30 min ago');
  assert.strictEqual(D.whenText('2026-12-06T07:00:00Z', now), '5 h ago');
  assert.strictEqual(D.whenText('2026-12-03T12:00:00Z', now), '3 d ago');
  assert.strictEqual(D.whenText('2026-10-01T12:00:00Z', now), '2026-10-01');
  assert.strictEqual(D.whenText('soon', now), 'when unknown');
  assert.strictEqual(D.whenText(null, now), 'when unknown');
});

test('seatDot: error beats everything, then a cut answer, then ok; anything else is unknown', () => {
  assert.strictEqual(D.seatDot({ status: 'ok', truncated: false }), 'ok');
  assert.strictEqual(D.seatDot({ status: 'ok', truncated: true }), 'cut');
  assert.strictEqual(D.seatDot({ status: 'error', error: { code: 'timeout', message: '' } }), 'bad');
  assert.strictEqual(D.seatDot({ status: 'ok', error: { code: null, message: 'x' } }), 'bad');
  assert.strictEqual(D.errorText({ code: 'pending', message: 'never settled' }), 'pending: never settled');
  assert.strictEqual(D.errorText({ code: 'timeout', message: '' }), 'timeout');
  assert.strictEqual(D.errorText({ code: null, message: 'old string error' }), 'old string error');
  assert.strictEqual(D.errorText(null), null);
  assert.strictEqual(D.seatDot({ status: null }), 'unknown');
  assert.strictEqual(D.seatDot(null), 'unknown');
});

// ---- PR #279 Miguel F3 + F8: the painters, in a jsdom window. Nodes are updated by key, never rebuilt with innerHTML, and
// every string from a file (seats.toml, a run) goes in through textContent.
const { JSDOM } = require('jsdom');
const REAL_RUN = (() => {
  const { parseRun } = require('../host/council-runs');
  return parseRun(require('fs').readFileSync(require('path').join(__dirname, 'council-run.fixture.json'), 'utf8'), 'D:\\runs\\real.json');
})();
const { summarize } = require('../host/council-runs');
const NOW = Date.parse('2026-12-06T10:45:00Z');

function dom() {
  const win = new JSDOM('<!doctype html><body><div id="seats"></div><div id="runs"></div></body>').window;
  return { doc: win.document, seats: win.document.getElementById('seats'), runs: win.document.getElementById('runs'), win };
}
const sum = (over = {}, key = 'real.json') => ({ ...summarize(REAL_RUN, key), ...over });
const frame = (runs, extra = {}) => ({ runs, totalRuns: runs.length, skipped: 0, missing: false, error: null, dir: 'D:\\runs', ...extra });
const rows = (el) => [...el.querySelectorAll('details.c-run')];

test('paintSeats: one row per real seat, text only; an unreadable file says why with its path', () => {
  const { doc, seats } = dom();
  D.paintSeats(seats, { seats: [{ ...SEATS[0], label: '<b>x</b>' }], error: null, refusal: null, path: 'C:/s.toml' }, doc);
  assert.strictEqual(seats.querySelectorAll('.seat').length, 1);
  assert.strictEqual(seats.querySelector('b'), null, 'a label is text, never markup');
  assert.match(seats.textContent, /<b>x<\/b>.*OpenAI.*\$8 \/ \$40 per M/);
  D.paintSeats(seats, { seats: [], error: 'the council seats file was not found', refusal: null, path: 'C:/s.toml' }, doc);
  assert.match(seats.textContent, /not found/);
  assert.match(seats.textContent, /C:\/s\.toml/);
});

test('F8: a file council-mcp refuses is said above its seats', () => {
  const { doc, seats } = dom();
  D.paintSeats(seats, { seats: [SEATS[0], SEATS[0]], error: null, refusal: 'duplicate seat ids: openai/gpt-6.2-astra', path: 'C:/s.toml' }, doc);
  assert.strictEqual(seats.querySelector('.seat-warn').textContent, 'council-mcp will refuse this file: duplicate seat ids: openai/gpt-6.2-astra');
  assert.strictEqual(seats.querySelectorAll('.seat').length, 2);
  assert.strictEqual(D.canAsk({ seats: [SEATS[0]], refusal: 'x' }), false);
  assert.strictEqual(D.canAsk({ seats: [SEATS[0]], refusal: null }), true);
  assert.strictEqual(D.canAsk({ seats: [], refusal: null }), false);
  assert.strictEqual(D.canAsk(null), false);
});

test('paintRuns: a row per run with dots, label, when and cost; an unknown cost reads "cost unknown", never $0', () => {
  const { doc, runs } = dom();
  D.paintRuns(runs, frame([sum({ costUsd: null })]), NOW, { doc, onOpen() {} });
  const [r] = rows(runs);
  assert.strictEqual(r.dataset.run, 'real.json');
  assert.strictEqual(r.querySelector('.c-label').textContent, 'Postgres or SQLite for the ledger?');
  assert.strictEqual(r.querySelector('.c-when').textContent, '30 min ago');
  assert.strictEqual(r.querySelector('summary .c-cost').textContent, 'cost unknown');
  assert.deepStrictEqual([...r.querySelectorAll('summary .c-dot')].map(x => x.className), ['c-dot cut', 'c-dot bad', 'c-dot bad', 'c-dot bad']);
  assert.match(r.querySelector('summary .c-dot.bad').title, /timeout: no answer after 120 s/);
});

test('F3: opening a row asks for its answers once; fillRun puts them in as TEXT, with the error code and message and paths', () => {
  const { doc, runs } = dom();
  const asked = [];
  D.paintRuns(runs, frame([sum()]), NOW, { doc, onOpen: (k) => asked.push(k) });
  const r = rows(runs)[0];
  r.open = true;
  r.dispatchEvent(new doc.defaultView.Event('toggle'));
  r.dispatchEvent(new doc.defaultView.Event('toggle'));
  assert.deepStrictEqual(asked, ['real.json']);
  D.fillRun(runs, { key: 'real.json', run: { ...REAL_RUN, note: 'D:\\runs\\real.md' } }, doc);
  assert.strictEqual(r.querySelector('.c-verdict').textContent, 'SQLite: one user, one file, no server.');
  const seats = [...r.querySelectorAll('details.c-seat')];
  assert.strictEqual(seats.length, 4);
  assert.ok(seats.every(s => !s.open), 'each seat folded');
  assert.strictEqual(r.querySelector('.c-answer').textContent, 'SQLite. <b>One</b> file.\nNo server to run.');
  assert.strictEqual(r.querySelector('.c-answer b'), null, 'an answer is text, never markup');
  assert.deepStrictEqual(seats.slice(1).map(s => s.querySelector('.c-err').textContent), [
    'timeout: no answer after 120 s', 'pending: the call never settled; the ledger keeps its reservation',
    'budget_exceeded: the monthly cap of $20.00 would be exceeded']);
  assert.ok(!/no answer saved/.test(r.textContent));
  assert.deepStrictEqual([...r.querySelectorAll('.c-path')].map(p => p.textContent), ['note: D:\\runs\\real.md', 'run: D:\\runs\\real.json']);
  // a late duplicate reply does not refill (it would fold what the person opened)
  seats[0].open = true;
  D.fillRun(runs, { key: 'real.json', run: REAL_RUN }, doc);
  assert.strictEqual(r.querySelector('details.c-seat').open, true);
});

test('F3: a new frame keeps every node: open runs, open seats, the answer node (so its scroll and a selection survive)', () => {
  const { doc, runs } = dom();
  D.paintRuns(runs, frame([sum()]), NOW, { doc, onOpen() {} });
  const r = rows(runs)[0];
  r.open = true;
  D.fillRun(runs, { key: 'real.json', run: REAL_RUN }, doc);
  const seat = r.querySelector('details.c-seat');
  seat.open = true;
  const answer = r.querySelector('.c-answer');
  answer.scrollTop = 40;
  const newer = sum({ runId: 'n', label: 'newer', startedAt: '2026-12-06T10:44:00Z' }, 'newer.json');
  D.paintRuns(runs, frame([newer, sum()]), NOW + 60000, { doc, onOpen() {} });
  assert.deepStrictEqual(rows(runs).map(x => x.dataset.run), ['newer.json', 'real.json']);
  assert.strictEqual(rows(runs)[1], r, 'the same node, not a rebuilt one');
  assert.strictEqual(r.open, true);
  assert.strictEqual(r.querySelector('details.c-seat'), seat);
  assert.strictEqual(seat.open, true);
  assert.strictEqual(r.querySelector('.c-answer'), answer);
  assert.strictEqual(r.querySelector('.c-when').textContent, '31 min ago', 'the time still moves');
});

test('F3: a run whose file changed is re-asked when open; a run gone from the list is removed', () => {
  const { doc, runs } = dom();
  const asked = [];
  D.paintRuns(runs, frame([sum()]), NOW, { doc, onOpen: (k) => asked.push(k) });
  const r = rows(runs)[0];
  r.open = true;
  D.fillRun(runs, { key: 'real.json', run: REAL_RUN }, doc);
  D.paintRuns(runs, frame([sum({ verdict: 'Postgres after all.' })]), NOW, { doc, onOpen: (k) => asked.push(k) });
  assert.deepStrictEqual(asked, ['real.json']);
  assert.match(r.querySelector('.c-body').textContent, /loading/);
  D.paintRuns(runs, frame([]), NOW, { doc, onOpen() {} });
  assert.strictEqual(rows(runs).length, 0);
});

test('paintRuns: the empty, missing, error, skipped and older states are each said', () => {
  const { doc, runs } = dom();
  const foot = () => runs.querySelector('.c-foot').textContent;
  D.paintRuns(runs, null, NOW, { doc, onOpen() {} });
  assert.match(foot(), /loading/);
  D.paintRuns(runs, frame([], { missing: true }), NOW, { doc, onOpen() {} });
  assert.match(foot(), /no runs yet in D:\\runs/);
  D.paintRuns(runs, frame([], { error: 'the runs folder could not be read (EACCES)' }), NOW, { doc, onOpen() {} });
  assert.match(foot(), /EACCES/);
  D.paintRuns(runs, frame([sum()], { skipped: 2, totalRuns: 60 }), NOW, { doc, onOpen() {} });
  assert.match(foot(), /59 older runs not shown/);
  assert.match(foot(), /2 files skipped/);
  const err = dom();
  D.paintRuns(err.runs, frame([sum()]), NOW, { doc: err.doc, onOpen() {} });
  D.fillRun(err.runs, { key: 'real.json', run: null, error: 'the run could not be read (EBUSY)' }, err.doc);
  assert.match(rows(err.runs)[0].querySelector('.c-body').textContent, /EBUSY/);
});

test('F3: the painters never use innerHTML', () => {
  const src = Object.values(D).filter(v => typeof v === 'function').map(String).join('\n');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
});

// The shared-scope check (only `councilDisplay` leaks) lives in test/source-contracts.test.js and test/renderer-scope.test.js:
// it reads the module as text, which the mutation command must not do.
