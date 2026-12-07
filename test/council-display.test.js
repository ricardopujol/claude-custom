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

test('worstCase: UTF-8 bytes, not characters', () => {
  const one = [{ id: 'x/y', promptPerM: 1e6, completionPerM: 0, maxTokens: 1 }];
  assert.strictEqual(D.worstCase('é', one).cents, D.worstCase('ab', one).cents);
  assert.notStrictEqual(D.worstCase('é', one).cents, D.worstCase('a', one).cents);
});

// PR #279 Miguel F4: the /council skill ALWAYS sends this system role (council-plan.js DEFAULT_SYSTEM). Copied here by value.
const SKILL_SYSTEM = 'You are one seat on an advisory council. Answer independently and concretely; say what you are unsure of.';
test('F4: the system role is the skill\'s', () => { assert.strictEqual(D.SYSTEM_ROLE, SKILL_SYSTEM); });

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

// ---- PR #279 Dexter ---------------------------------------------------------------------------------------------------

// D-F2: an unreadable folder, or files that could not be counted, never read as a confident "$0.00".
test('D-F2: the month line when the runs folder cannot be read, or files were skipped', () => {
  const m = { knownUsd: 0, unknown: 0, runs: 0 };
  assert.strictEqual(D.monthLine(m, 20, { error: 'the runs folder could not be read (EPERM)' }), 'cannot read runs: this month\'s cost is unknown');
  assert.strictEqual(D.monthLine(m, 20, { skipped: 2 }), 'cost unknown (2 files unreadable) this month, in saved runs');
  assert.strictEqual(D.monthLine({ knownUsd: 0.12, unknown: 0, runs: 1 }, 20, { skipped: 1 }),
    '\u2265 $0.12 of $20 this month, in saved runs (1 file unreadable)');
  assert.strictEqual(D.monthLine({ knownUsd: 0.12, unknown: 1, runs: 2 }, 20, { skipped: 2 }),
    '\u2265 $0.12 of $20 this month, in saved runs (1 run with cost unknown, 2 files unreadable)');
  assert.strictEqual(D.monthLine({ knownUsd: 0, unknown: 1, runs: 1 }, 20, { skipped: 2 }),
    'cost unknown (1 run, 2 files unreadable) this month, in saved runs');
  for (const extra of [{ error: 'x' }, { skipped: 1 }, { skipped: 3 }]) assert.doesNotMatch(D.monthLine(m, 20, extra), /\$0\.00/);
});

// D-F3 + D-F4 (and Miguel F4): ONE rule, the skill's: (bytes + the 105-byte system role + 64) in, max_tokens out, each seat
// rounded UP to the micro-dollar and then to the cent, the cents summed (council-plan.js worstCaseMicro + shownTotalCents).
test('D-F4: the worst case matches the skill\'s cost line: system role counted, each seat rounded UP to the cent', () => {
  assert.strictEqual(Buffer.byteLength(D.SYSTEM_ROLE, 'utf8'), 105);
  const w = D.worstCase('a'.repeat(429), SEATS);
  // GPT (429+105+64)*8 + 8000*40 = 324784 -> 33 c; Gemini 2392 + 160000 = 162392 -> 17 c; Grok 1196 + 48000 = 49196 -> 5 c
  assert.deepStrictEqual(w, { cents: 55, text: 'worst case \u2248 $0.55' });
  // a short question: the README's "about $0.53" rounded up per seat
  assert.strictEqual(D.worstCase('hi', SEATS).cents, 33 + 17 + 5);
  // exact decimal prices: 0.15 must not drift into an extra cent
  const cheap = [{ id: 'x/y', promptPerM: 0.15, completionPerM: 0.6, maxTokens: 10000 }];
  // (2+105+64)*0.15 + 10000*0.6 = 25.65 + 6000 = 6025.65 -> 6026 micro -> 1 c
  assert.strictEqual(D.worstCase('hi', cheap).cents, 1);
});

test('D-F3: a question that names a .md file cannot be estimated here: the skill reads the file; said, not a wrong number', () => {
  for (const q of ['C:\\notes\\question.md', 'docs/plan.MD', '"C:\\notes\\question.md"']) {
    const w = D.worstCase(q, SEATS);
    assert.strictEqual(w.cents, null, q);
    assert.strictEqual(w.text, 'worst case shown when the skill plans it', q);
  }
  assert.deepStrictEqual(D.worstCase('x', [{ ...SEATS[0], completionPerM: null }]), { cents: null, text: 'worst case: cost unknown' });
  assert.deepStrictEqual(D.worstCase('x', []), { cents: null, text: '' });
});

// Dexter's coverage note: a question ending in `@<partial path>` may leave the CLI's file list open, so the gate's Enter could
// take a suggestion instead of submitting. Not measured with the real CLI (open question); the safe default refuses it.
test('askLine refuses a question that ends in an @word', () => {
  for (const q of ['look at @src/ma', 'see @', '@readme']) {
    const r = D.askLine(q);
    assert.strictEqual(r.line, null, q);
    assert.match(r.why, /@/, q);
  }
  assert.ok(D.askLine('ask @dexter about it').line, 'an @word in the middle is fine');
  assert.ok(D.askLine('mail me at a@b.com please').line);
  assert.ok(D.askLine('mail a@b.com').line, 'an address is not an @ mention');
});
