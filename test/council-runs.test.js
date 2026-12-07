'use strict';
// #225 part 2: the council's saved runs (~/.claude/council/runs/*.json, written by agent-creator's /council
// skill) read by the host for the Models tab. Contract v1:
// {"v":1,run_id,label,prompt,started_at,finished_at,total_cost_usd,verdict,seats:[{model,label,pick,gist,
//  answer,status,error,cost_usd,prompt_tokens,completion_tokens,truncated}]}
const test = require('node:test');
const assert = require('node:assert');
const { parseRun, readRuns, monthSummary, runsDir, councilFrame, RUNS_SENT } = require('../host/council-runs');

const run = (over = {}) => JSON.stringify({
  v: 1, run_id: 'r1', label: 'Which DB?', prompt: 'Postgres or SQLite?', started_at: '2026-12-05T10:00:00Z',
  finished_at: '2026-12-05T10:01:00Z', total_cost_usd: 0.12, verdict: 'SQLite for now.',
  seats: [{ model: 'openai/gpt-6.2-astra', label: 'GPT', pick: 'SQLite', gist: 'small', answer: 'Long answer', status: 'ok',
    error: null, cost_usd: 0.05, prompt_tokens: 20, completion_tokens: 300, truncated: false }],
  ...over,
});

test('parseRun: a v1 run keeps its fields and its file', () => {
  const r = parseRun(run(), 'C:/runs/r1.json');
  assert.strictEqual(r.runId, 'r1');
  assert.strictEqual(r.label, 'Which DB?');
  assert.strictEqual(r.costUsd, 0.12);
  assert.strictEqual(r.verdict, 'SQLite for now.');
  assert.strictEqual(r.file, 'C:/runs/r1.json');
  assert.strictEqual(r.seats.length, 1);
  assert.deepStrictEqual(r.seats[0], { model: 'openai/gpt-6.2-astra', label: 'GPT', pick: 'SQLite', gist: 'small',
    answer: 'Long answer', status: 'ok', error: null, costUsd: 0.05, promptTokens: 20, completionTokens: 300, truncated: false });
});

// PR #279 Miguel F1: the REAL sidecar, built by ~/.claude/skills/council/scripts/council-save.js (build + sidecar), writes a seat's
// error as {code, message}. test/council-run.fixture.json is that output, verbatim.
const REAL = require('fs').readFileSync(require('path').join(__dirname, 'council-run.fixture.json'), 'utf8');

test('F1: the real sidecar: a failed seat keeps its error code AND message (timeout, pending, budget_exceeded)', () => {
  const r = parseRun(REAL, 'C:/runs/x.json');
  assert.strictEqual(r.seats.length, 4);
  assert.strictEqual(r.seats[0].error, null);
  assert.strictEqual(r.seats[0].truncated, true);
  assert.deepStrictEqual(r.seats[1].error, { code: 'timeout', message: 'no answer after 120 s' });
  assert.deepStrictEqual(r.seats[2].error, { code: 'pending', message: 'the call never settled; the ledger keeps its reservation' });
  assert.deepStrictEqual(r.seats[3].error, { code: 'budget_exceeded', message: 'the monthly cap of $20.00 would be exceeded' });
  assert.strictEqual(r.costUsd, 0.25023);
});

test('F1: an older file with a string error keeps it as the message; junk error shapes still mark the seat failed', () => {
  const one = (error) => parseRun(run({ seats: [{ model: 'm', status: 'error', error }] }), 'f').seats[0].error;
  assert.deepStrictEqual(one('timeout after 120 s'), { code: null, message: 'timeout after 120 s' });
  assert.deepStrictEqual(one({ code: 'timeout' }), { code: 'timeout', message: '' });
  assert.deepStrictEqual(one({ message: 'odd' }), { code: null, message: 'odd' });
  assert.deepStrictEqual(one({ code: 3, message: 4 }), { code: null, message: '' });
  assert.strictEqual(one(null), null);
  assert.strictEqual(one(undefined), null);
  assert.strictEqual(one(''), null);
});

test('parseRun: an unknown v, a non-object or bad JSON is null, never a throw', () => {
  assert.strictEqual(parseRun(run({ v: 2 }), 'f'), null);
  assert.strictEqual(parseRun(run({ v: '1' }), 'f'), null);
  assert.strictEqual(parseRun('[1]', 'f'), null);
  assert.strictEqual(parseRun('null', 'f'), null);
  assert.strictEqual(parseRun('{not json', 'f'), null);
  assert.strictEqual(parseRun(undefined, 'f'), null);
});

test('parseRun: an absent, null, string or negative cost is UNKNOWN (null), never 0', () => {
  for (const c of [undefined, null, '0.12', -1, NaN]) {
    const over = c === undefined ? { total_cost_usd: undefined } : { total_cost_usd: c };
    assert.strictEqual(parseRun(run(over), 'f').costUsd, null, String(c));
  }
  // a real zero (a free model) stays zero
  assert.strictEqual(parseRun(run({ total_cost_usd: 0 }), 'f').costUsd, 0);
  const s = parseRun(run({ seats: [{ model: 'm', cost_usd: null }] }), 'f').seats[0];
  assert.strictEqual(s.costUsd, null);
  assert.strictEqual(s.promptTokens, null);
});

test('parseRun: junk seats are dropped, missing seats is an empty list', () => {
  assert.deepStrictEqual(parseRun(run({ seats: [null, 3, 'x'] }), 'f').seats, []);
  assert.deepStrictEqual(parseRun(run({ seats: undefined }), 'f').seats, []);
});

test('parseRun: a note path is kept when the run names one', () => {
  assert.strictEqual(parseRun(run({ note: 'C:/vault/Council/r1.md' }), 'f').note, 'C:/vault/Council/r1.md');
  assert.strictEqual(parseRun(run(), 'f').note, null);
});

function fakeFs(files) {
  return {
    readdir: () => Object.keys(files),
    readFile: (f) => {
      const name = f.replace(/\\/g, '/').split('/').pop();
      if (files[name] instanceof Error) throw files[name];
      return files[name];
    },
  };
}

test('readRuns: newest first; unknown v and bad files are counted as skipped; non-json ignored', () => {
  const r = readRuns('D:/runs', fakeFs({
    'a.json': run({ run_id: 'a', started_at: '2026-12-01T00:00:00Z' }),
    'b.json': run({ run_id: 'b', started_at: '2026-12-03T00:00:00Z' }),
    'c.json': run({ run_id: 'c', v: 9 }),
    'd.json': '{bad',
    'e.json': new Error('EBUSY'),
    'notes.txt': 'x',
  }));
  assert.deepStrictEqual(r.runs.map(x => x.runId), ['b', 'a']);
  assert.strictEqual(r.skipped, 3);
  assert.strictEqual(r.error, null);
});

test('readRuns: a run with no readable date sorts last', () => {
  const r = readRuns('D:/runs', fakeFs({
    'x.json': run({ run_id: 'x', started_at: 'yesterday' }),
    'y.json': run({ run_id: 'y', started_at: '2026-01-01T00:00:00Z' }),
  }));
  assert.deepStrictEqual(r.runs.map(x => x.runId), ['y', 'x']);
});

test('readRuns: a missing folder is "no runs yet", not an error', () => {
  const e = new Error('ENOENT'); e.code = 'ENOENT';
  const r = readRuns('D:/runs', { readdir: () => { throw e; }, readFile: () => '' });
  assert.deepStrictEqual(r.runs, []);
  assert.strictEqual(r.missing, true);
  assert.strictEqual(r.error, null);
  const e2 = new Error('EACCES denied');
  const r2 = readRuns('D:/runs', { readdir: () => { throw e2; }, readFile: () => '' });
  assert.match(r2.error, /EACCES/);
});

test('monthSummary: sums KNOWN costs in this UTC month; unknown ones are counted, not added as 0', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const runs = [
    { startedAt: '2026-12-05T10:00:00Z', costUsd: 0.12 },
    { startedAt: '2026-12-01T00:00:00Z', costUsd: 0.3 },
    { startedAt: '2026-12-02T00:00:00Z', costUsd: null },
    { startedAt: '2026-11-30T23:59:59Z', costUsd: 5 },        // last month
    { startedAt: 'garbage', costUsd: 1 },                      // no date: not this month
  ];
  const s = monthSummary(runs, now);
  assert.ok(Math.abs(s.knownUsd - 0.42) < 1e-9);
  assert.strictEqual(s.runs, 3);
  assert.strictEqual(s.unknown, 1);
  assert.strictEqual(s.month, '2026-12');
});

test('runsDir: the env override wins, else ~/.claude/council/runs', () => {
  assert.strictEqual(runsDir({ CLAUDE_CUSTOM_COUNCIL_RUNS: 'D:/r' }, 'C:/Users/u'), 'D:/r');
  assert.match(runsDir({}, 'C:/Users/u').replace(/\\/g, '/'), /^C:\/Users\/u\/\.claude\/council\/runs$/);
});

test('councilFrame: seats, newest runs (capped), the month summary from ALL runs, and the folder', () => {
  const many = {};
  for (let i = 0; i < RUNS_SENT + 5; i++) {
    many[`r${i}.json`] = run({ run_id: `r${i}`, started_at: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 60000).toISOString(), total_cost_usd: 0.01 });
  }
  const f = councilFrame({ dir: 'D:/runs', seats: { seats: [{ id: 'a/b' }], capUsd: 20, maxTokens: 8000, error: null, path: 's' },
    now: Date.parse('2026-12-06T00:00:00Z'), fsApi: fakeFs(many) });
  assert.strictEqual(f.type, 'council');
  assert.strictEqual(f.runs.length, RUNS_SENT);
  assert.strictEqual(f.runs[0].runId, `r${RUNS_SENT + 4}`);
  assert.strictEqual(f.totalRuns, RUNS_SENT + 5);
  assert.strictEqual(f.month.runs, RUNS_SENT + 5);
  assert.strictEqual(f.dir, 'D:/runs');
  assert.strictEqual(f.seats.capUsd, 20);
});
