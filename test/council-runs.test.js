'use strict';
// #225 part 2: the council's saved runs (~/.claude/council/runs/*.json, written by agent-creator's /council
// skill) read by the host for the Models tab. Contract v1:
// {"v":1,run_id,label,prompt,started_at,finished_at,total_cost_usd,verdict,seats:[{model,label,pick,gist,
//  answer,status,error,cost_usd,prompt_tokens,completion_tokens,truncated}]}
const test = require('node:test');
const assert = require('node:assert');
const { parseRun, monthSummary, runsDir, councilFrame, createRunsCache, isRunKey, RUNS_SENT } = require('../host/council-runs');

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

// ---- PR #279 Miguel F2: an async cache keyed by (name, mtime, size); summaries in the frame, answers on demand -------------

/** A fake fs.promises over { name: text | Error | { text, mtimeMs } }, counting reads. `files` can be changed between calls. */
function fakeFsp(files) {
  const reads = [];
  const base = (f) => f.replace(/\\/g, '/').split('/').pop();
  const get = (f) => {
    const v = files[base(f)];
    if (v === undefined) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
    if (v instanceof Error) throw v;
    return typeof v === 'string' ? { text: v, mtimeMs: 1 } : v;
  };
  return {
    reads,
    readdir: async () => Object.keys(files),
    stat: async (f) => { const v = get(f); return { mtimeMs: v.mtimeMs, size: Buffer.byteLength(v.text) }; },
    readFile: async (f) => { reads.push(base(f)); return get(f).text; },
    access: async (f) => { get(f); },
  };
}

test('F2: refresh: newest first; unknown v and bad files are skipped and counted; non-json ignored', async () => {
  const fsp = fakeFsp({
    'a.json': run({ run_id: 'a', started_at: '2026-12-01T00:00:00Z' }),
    'b.json': run({ run_id: 'b', started_at: '2026-12-03T00:00:00Z' }),
    'c.json': run({ run_id: 'c', v: 9 }),
    'd.json': '{bad',
    'e.json': new Error('EBUSY'),
    'notes.txt': 'x',
    'x.reserved': 'x',
  });
  const r = await createRunsCache({ dir: 'D:/runs', fsp }).refresh();
  assert.deepStrictEqual(r.runs.map(x => x.runId), ['b', 'a']);
  assert.strictEqual(r.skipped, 3);
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.missing, false);
});

test('F2: a summary carries no answer, gist or prompt -- only what a row and its dots need', async () => {
  const fsp = fakeFsp({ 'real.json': REAL });
  const r = await createRunsCache({ dir: 'D:/runs', fsp }).refresh();
  const s = r.runs[0];
  assert.strictEqual(s.key, 'real.json');
  assert.strictEqual(s.label, 'Postgres or SQLite for the ledger?');
  assert.strictEqual(s.verdict, 'SQLite: one user, one file, no server.');
  assert.strictEqual(s.costUsd, 0.25023);
  assert.strictEqual(s.prompt, undefined);
  for (const seat of s.seats) {
    assert.strictEqual(seat.answer, undefined);
    assert.strictEqual(seat.gist, undefined);
  }
  assert.deepStrictEqual(s.seats.map(x => [x.status, x.error && x.error.code, x.truncated]),
    [['ok', null, true], ['error', 'timeout', false], ['error', 'pending', false], ['error', 'budget_exceeded', false]]);
  assert.ok(JSON.stringify(r.runs).length < 1500, 'a summary is small');
});

test('F2: a second refresh re-reads only the files whose mtime or size changed, and forgets deleted ones', async () => {
  const files = {
    'a.json': { text: run({ run_id: 'a' }), mtimeMs: 1 },
    'b.json': { text: run({ run_id: 'b' }), mtimeMs: 1 },
  };
  const fsp = fakeFsp(files);
  const cache = createRunsCache({ dir: 'D:/runs', fsp });
  await cache.refresh();
  assert.deepStrictEqual(fsp.reads.sort(), ['a.json', 'b.json']);
  fsp.reads.length = 0;
  await cache.refresh();
  assert.deepStrictEqual(fsp.reads, [], 'nothing changed: nothing read');
  files['a.json'] = { text: run({ run_id: 'a', label: 'changed' }), mtimeMs: 2 };
  delete files['b.json'];
  const r = await cache.refresh();
  assert.deepStrictEqual(fsp.reads, ['a.json']);
  assert.deepStrictEqual(r.runs.map(x => [x.runId, x.label]), [['a', 'changed']]);
});

test('F2: refreshes asked while one runs share ONE follow-up scan (never a pile of parallel full reads)', async () => {
  const fsp = fakeFsp({ 'a.json': run({ run_id: 'a' }) });
  let scans = 0;
  const readdir = fsp.readdir;
  fsp.readdir = async () => { scans++; await new Promise(r => setTimeout(r, 5)); return readdir(); };
  const cache = createRunsCache({ dir: 'D:/runs', fsp });
  const all = await Promise.all([cache.refresh(), cache.refresh(), cache.refresh(), cache.refresh()]);
  assert.strictEqual(scans, 2);
  for (const r of all) assert.deepStrictEqual(r.runs.map(x => x.runId), ['a']);
});

test('F2: a missing folder is "no runs yet", not an error; another failure is said', async () => {
  const e = new Error('ENOENT'); e.code = 'ENOENT';
  const r = await createRunsCache({ dir: 'D:/runs', fsp: { readdir: async () => { throw e; } } }).refresh();
  assert.deepStrictEqual([r.runs, r.missing, r.error], [[], true, null]);
  const r2 = await createRunsCache({ dir: 'D:/runs', fsp: { readdir: async () => { throw new Error('EACCES denied'); } } }).refresh();
  assert.match(r2.error, /EACCES/);
});

test('F2: readRun gives one run in full (answers, gist, prompt, the error message) and finds the note beside it', async () => {
  const fsp = fakeFsp({ 'r.json': REAL, 'r.md': '# note' });
  const cache = createRunsCache({ dir: 'D:\\runs', fsp });
  await cache.refresh();
  const d = await cache.readRun('r.json');
  assert.strictEqual(d.run.prompt, 'Postgres or SQLite for a single-user ledger?');
  assert.strictEqual(d.run.seats[0].answer, 'SQLite. <b>One</b> file.\nNo server to run.');
  assert.strictEqual(d.run.seats[0].gist, 'One user needs no server.');
  assert.deepStrictEqual(d.run.seats[3].error, { code: 'budget_exceeded', message: 'the monthly cap of $20.00 would be exceeded' });
  assert.match(d.run.note.replace(/\\/g, '/'), /^D:\/runs\/r\.md$/);
  assert.match(d.run.file.replace(/\\/g, '/'), /^D:\/runs\/r\.json$/);
  // no .md beside it, and the run names none: no note
  const fsp2 = fakeFsp({ 'r.json': REAL });
  const c2 = createRunsCache({ dir: 'D:/runs', fsp: fsp2 });
  await c2.refresh();
  assert.strictEqual((await c2.readRun('r.json')).run.note, null);
});

test('F2: readRun refuses a key that is not a listed run file (no path escapes the runs folder)', async () => {
  const fsp = fakeFsp({ 'r.json': REAL, 'bad.json': '{bad' });
  const cache = createRunsCache({ dir: 'D:/runs', fsp });
  await cache.refresh();
  for (const k of ['../secret.json', '..\\x.json', 'C:/x.json', 'nope.json', 'bad.json', 'r.md', '', null, 42]) {
    const d = await cache.readRun(k);
    assert.strictEqual(d.run, null, String(k));
    assert.ok(d.error, String(k));
  }
  assert.strictEqual(isRunKey('20261206-101500-x-a1b2.json'), true);
  assert.strictEqual(isRunKey('../x.json'), false);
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

test('councilFrame: seats, the newest 50 summaries, the month from ALL runs, and the folder', async () => {
  const many = {};
  for (let i = 0; i < RUNS_SENT + 5; i++) {
    many[`r${i}.json`] = run({ run_id: `r${i}`, started_at: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 60000).toISOString(), total_cost_usd: 0.01 });
  }
  const listing = await createRunsCache({ dir: 'D:/runs', fsp: fakeFsp(many) }).refresh();
  const f = councilFrame({ dir: 'D:/runs', seats: { seats: [{ id: 'a/b' }], capUsd: 20, maxTokens: 8000, error: null, path: 's' },
    listing, now: Date.parse('2026-12-06T00:00:00Z') });
  assert.strictEqual(f.type, 'council');
  assert.strictEqual(f.runs.length, RUNS_SENT);
  assert.strictEqual(f.runs[0].runId, `r${RUNS_SENT + 4}`);
  assert.strictEqual(f.totalRuns, RUNS_SENT + 5);
  assert.strictEqual(f.month.runs, RUNS_SENT + 5);
  assert.strictEqual(f.dir, 'D:/runs');
  assert.strictEqual(f.seats.capUsd, 20);
  assert.ok(!JSON.stringify(f).includes('"answer"'), 'no answers in the frame');
});

// ---- PR #279 Dexter ---------------------------------------------------------------------------------------------------

test('D-F2: an unreadable runs folder (EPERM) gives a frame with the error, and its month line is not "$0.00"', async () => {
  const D = require('../app/council-display');
  const e = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  const listing = await createRunsCache({ dir: 'D:/runs', fsp: { readdir: async () => { throw e; } } }).refresh();
  const f = councilFrame({ dir: 'D:/runs', seats: null, listing, now: Date.parse('2026-12-06T00:00:00Z') });
  assert.match(f.error, /EPERM/);
  assert.doesNotMatch(D.monthLine(f.month, 20, f), /\$0\.00/);
  // a cut file this month: skipped, and the line says so
  const listing2 = await createRunsCache({ dir: 'D:/runs', fsp: fakeFsp({ 'cut.json': '{"v":1,"run_id":"x","sea' }) }).refresh();
  const f2 = councilFrame({ dir: 'D:/runs', seats: null, listing: listing2, now: Date.parse('2026-12-06T00:00:00Z') });
  assert.strictEqual(f2.skipped, 1);
  assert.strictEqual(D.monthLine(f2.month, 20, f2), 'cost unknown (1 file unreadable) this month, in saved runs');
});

test('D-F7: a run counts in the month it FINISHED in (when known), else the month it started', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const s = monthSummary([
    { startedAt: '2026-11-30T23:59:58Z', finishedAt: '2026-12-01T00:00:09Z', costUsd: 0.1 },   // December
    { startedAt: '2026-12-31T23:59:58Z', finishedAt: '2027-01-01T00:00:05Z', costUsd: 5 },     // January
    { startedAt: '2026-12-02T00:00:00Z', finishedAt: 'garbage', costUsd: 0.2 },                // no finish: its start
    { startedAt: '2026-12-02T00:00:00Z', costUsd: 0.3 },
  ], now);
  assert.strictEqual(s.runs, 3);
  assert.ok(Math.abs(s.knownUsd - 0.6) < 1e-9);
});

test('D-F7: a summary carries finishedAt', async () => {
  const r = await createRunsCache({ dir: 'D:/runs', fsp: fakeFsp({ 'real.json': REAL }) }).refresh();
  assert.strictEqual(r.runs[0].finishedAt, '2026-12-06T10:16:10.000Z');
});
