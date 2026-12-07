'use strict';
/**
 * #225 part 2: the council's saved runs, read by the HOST for the Models tab.
 *
 * The folder (`~/.claude/council/runs`, or `CLAUDE_CUSTOM_COUNCIL_RUNS`) is written by agent-creator's
 * /council skill, one JSON file per run, contract v1:
 *   {"v":1, run_id, label, prompt, started_at, finished_at, total_cost_usd, verdict,
 *    seats:[{model, label, pick, gist, answer, status: "ok" | "error", error: {code, message} | null, cost_usd, prompt_tokens,
 *            completion_tokens, truncated}]}
 * (council-save.js sidecar(); test/council-run.fixture.json is its real output)
 * plus an optional `note` (the vault note's path) when the skill writes one.
 *
 * Rules:
 *   - a file whose `v` is not exactly 1, that is not JSON, or that cannot be read is SKIPPED and counted, never thrown;
 *   - a cost that is absent, null, a string, negative or not finite is UNKNOWN (`null`), never 0 -- the
 *     absence-reported-as-zero trap this project keeps catching (`Number(null)` is 0, so no coercion anywhere);
 *   - newest first by `started_at`; a run with no readable date sorts last;
 *   - the month total counts KNOWN costs in the current UTC calendar month (council-mcp's budget period) and
 *     reports how many runs had no cost, so the panel can say so instead of folding them in as $0.
 *
 * Reads only. No network, nothing spent.
 */
const fs = require('fs');
const path = require('path');

// The newest runs sent to the window, answers and all. The month summary is taken over EVERY run.
const RUNS_SENT = 50;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const cost = (v) => { const n = num(v); return n !== null && n >= 0 ? n : null; };
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const text = (v) => (typeof v === 'string' ? v : null);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A seat's error. council-save.js writes `{code, message}` (PR #279 Miguel F1: read as a string it was dropped, and a
 * budget_exceeded / timeout / pending seat lost its reason). An older file's plain string is kept as the message.
 * Anything else that is there (a junk shape) still counts as an error, with an empty message. null = no error.
 */
function parseError(e) {
  if (e === null || e === undefined || e === '') return null;
  if (typeof e === 'string') return { code: null, message: e };
  if (isObj(e)) {
    return { code: typeof e.code === 'string' && e.code !== '' ? e.code : null, message: typeof e.message === 'string' ? e.message : '' };
  }
  return { code: null, message: '' };
}

function parseSeat(s) {
  return {
    model: text(s.model),
    label: text(s.label),
    pick: text(s.pick),
    gist: text(s.gist),
    answer: text(s.answer),
    status: text(s.status),
    error: parseError(s.error),
    costUsd: cost(s.cost_usd),
    promptTokens: count(s.prompt_tokens),
    completionTokens: count(s.completion_tokens),
    truncated: s.truncated === true,
  };
}

/** One run file's text -> the run, or null for anything that is not a v1 run. Never throws. */
function parseRun(raw, file) {
  if (typeof raw !== 'string') return null;
  let j;
  try { j = JSON.parse(raw); } catch { return null; }
  if (!isObj(j) || j.v !== 1) return null;
  return {
    runId: text(j.run_id),
    label: text(j.label),
    prompt: text(j.prompt),
    startedAt: text(j.started_at),
    finishedAt: text(j.finished_at),
    costUsd: cost(j.total_cost_usd),
    verdict: text(j.verdict),
    note: text(j.note),
    seats: Array.isArray(j.seats) ? j.seats.filter(isObj).map(parseSeat) : [],
    file,
  };
}

const timeOf = (r) => { const t = r && typeof r.startedAt === 'string' ? Date.parse(r.startedAt) : NaN; return Number.isFinite(t) ? t : null; };

function newestFirst(a, b) {
  const ta = timeOf(a); const tb = timeOf(b);
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  }
  return String(b.runId || b.file || '').localeCompare(String(a.runId || a.file || ''));
}

/**
 * `{ runs, skipped, missing, error }`. A folder that does not exist yet is `missing: true` (no runs yet, the
 * normal state before the first /council), not an error.
 */
function readRuns(dir, fsApi = { readdir: (d) => fs.readdirSync(d), readFile: (f) => fs.readFileSync(f, 'utf8') }) {
  let names;
  try {
    names = fsApi.readdir(dir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { runs: [], skipped: 0, missing: true, error: null };
    return { runs: [], skipped: 0, missing: false, error: `the runs folder could not be read (${(err && err.message) || err})` };
  }
  const runs = [];
  let skipped = 0;
  for (const name of names) {
    if (typeof name !== 'string' || !name.toLowerCase().endsWith('.json')) continue;
    const file = path.join(dir, name);
    let raw;
    try { raw = fsApi.readFile(file); } catch { skipped++; continue; }
    const r = parseRun(raw, file);
    if (r) runs.push(r); else skipped++;
  }
  runs.sort(newestFirst);
  return { runs, skipped, missing: false, error: null };
}

/** This UTC calendar month's runs: `{ month: 'YYYY-MM', runs, knownUsd, unknown }`. */
function monthSummary(runs, now) {
  const d = new Date(now);
  const y = d.getUTCFullYear(); const m = d.getUTCMonth();
  let n = 0; let knownUsd = 0; let unknown = 0;
  for (const r of runs || []) {
    const t = timeOf(r);
    if (t === null) continue;
    const rd = new Date(t);
    if (rd.getUTCFullYear() !== y || rd.getUTCMonth() !== m) continue;
    n++;
    if (r.costUsd === null || r.costUsd === undefined) unknown++;
    else knownUsd += r.costUsd;
  }
  return { month: `${y}-${String(m + 1).padStart(2, '0')}`, runs: n, knownUsd, unknown };
}

/** Where the runs are: `CLAUDE_CUSTOM_COUNCIL_RUNS`, else `<home>/.claude/council/runs`. */
function runsDir(env, home) {
  const o = env && typeof env.CLAUDE_CUSTOM_COUNCIL_RUNS === 'string' && env.CLAUDE_CUSTOM_COUNCIL_RUNS;
  if (o) return o;
  return path.join(home, '.claude', 'council', 'runs');
}

/** The `council` control frame the host sends: real seats, the newest runs, the month, the folder. */
function councilFrame({ dir, seats, now = Date.now(), fsApi } = {}) {
  const r = fsApi ? readRuns(dir, fsApi) : readRuns(dir);
  return {
    type: 'council',
    seats,
    runs: r.runs.slice(0, RUNS_SENT),
    totalRuns: r.runs.length,
    skipped: r.skipped,
    missing: r.missing,
    error: r.error,
    month: monthSummary(r.runs, now),
    dir,
  };
}

module.exports = { parseRun, readRuns, monthSummary, runsDir, councilFrame, RUNS_SENT };
