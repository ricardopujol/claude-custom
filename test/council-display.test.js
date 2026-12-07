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

test('seatsHtml: one row per real seat, escaped; an error is shown with the file path', () => {
  const html = D.seatsHtml({ seats: [{ ...SEATS[0], label: '<b>x</b>' }], error: null, path: 'C:/s.toml' });
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>x/);
  assert.match(html, /OpenAI/);
  const err = D.seatsHtml({ seats: [], error: 'the council seats file was not found', path: 'C:/s.toml' });
  assert.match(err, /not found/);
  assert.match(err, /C:\/s\.toml/);
});

const RUN = {
  runId: 'r1', label: 'Which <DB>?', prompt: 'Postgres or SQLite?', startedAt: '2026-12-06T11:30:00Z', costUsd: null,
  verdict: 'SQLite.', note: 'C:/vault/r1.md', file: 'C:/runs/r1.json',
  seats: [
    { model: 'openai/gpt-6.2-astra', label: 'GPT', pick: 'SQLite', gist: 'small', answer: 'Long <answer>', status: 'ok', error: null, costUsd: 0.05, truncated: false },
    { model: 'x-ai/grok-4.7', label: 'Grok', pick: null, gist: null, answer: null, status: 'error', error: { code: 'budget_exceeded', message: 'the monthly cap of $20.00 would be exceeded' }, costUsd: null, truncated: false },
  ],
};

test('runsHtml: a row per run with dots, label, when, and cost -- unknown cost never reads $0', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const html = D.runsHtml({ runs: [RUN], totalRuns: 1, skipped: 0, missing: false, error: null, dir: 'C:/runs' }, now);
  assert.match(html, /Which &lt;DB&gt;\?/);
  assert.match(html, /30 min ago/);
  assert.match(html, /cost unknown/);
  assert.doesNotMatch(html, /\$0\.00/);
  assert.match(html, /class="c-dot ok"/);
  assert.match(html, /class="c-dot bad"/);
  // it opens to the verdict, each seat's answer folded, and the note path
  assert.match(html, /<details class="c-run"/);
  assert.match(html, /SQLite\./);
  assert.match(html, /<details class="c-seat"/);
  assert.match(html, /Long &lt;answer&gt;/);
  assert.match(html, /budget_exceeded: the monthly cap of \$20\.00 would be exceeded/, 'F1: the code and the message');
  assert.doesNotMatch(html, /no answer saved/, 'F1: a failed seat says why, not "no answer saved"');
  assert.match(html, /C:\/vault\/r1\.md/);
});

test('runsHtml: the empty, missing, error and skipped states are each said', () => {
  const now = Date.now();
  assert.match(D.runsHtml({ runs: [], missing: true, dir: 'C:/runs' }, now), /no runs yet/);
  assert.match(D.runsHtml({ runs: [], error: 'the runs folder could not be read (EACCES)', dir: 'C:/runs' }, now), /EACCES/);
  assert.match(D.runsHtml({ runs: [RUN], skipped: 2, totalRuns: 1, dir: 'C:/runs' }, now), /2 files skipped/);
  assert.match(D.runsHtml({ runs: [RUN], totalRuns: 60, skipped: 0, dir: 'C:/runs' }, now), /59 older runs not shown/);
  assert.match(D.runsHtml(null, now), /loading/);
});

test('runsHtml: keeps open the runs the caller says are open (a re-read must not fold what was opened)', () => {
  const html = D.runsHtml({ runs: [RUN], totalRuns: 1 }, Date.now(), new Set(['C:/runs/r1.json']));
  assert.match(html, /<details class="c-run" data-run="C:\/runs\/r1\.json" open>/);
});

// The shared-scope check (only `councilDisplay` leaks) lives in test/source-contracts.test.js and test/renderer-scope.test.js:
// it reads the module as text, which the mutation command must not do.
