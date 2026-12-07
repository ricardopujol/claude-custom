'use strict';
/**
 * #225 part 2, option A: the Models tab's council section -- pure decisions and HTML strings, no DOM.
 *
 *   - worstCaseUsd: council-mcp's OWN reservation rule (src/council_mcp/server.py estimate_micro): input tokens
 *     bounded by the prompt's UTF-8 BYTE count plus 64 overhead tokens, output by the seat's max_tokens, at the
 *     seat's configured prices, summed over the seats. An unpriced seat makes the whole estimate unknown (null):
 *     unknown is never shown as $0.
 *   - askLine: what "Ask all N" types into THIS tab's session -- one line, `/council <text>`. Jiandu itself
 *     never calls OpenRouter and never spends: the session's /council skill does, through council-mcp's budget gate.
 *   - monthLine / runsHtml / seatsHtml: the header, the run rows and the real seats. Every string that came from
 *     a file is escaped here.
 *
 * WRAPPED IN AN IIFE: renderer.html loads plain <script> tags into ONE shared global scope
 * (test/renderer-scope.test.js); this file adds only `councilDisplay`.
 */
(function (root) {

const OVERHEAD_TOKENS = 64;
// The system role the /council skill sends with EVERY seat (~/.claude/skills/council/scripts/council-plan.js DEFAULT_SYSTEM).
// council-mcp's reservation counts its bytes, so the worst case does too (PR #279 Miguel F4).
const SYSTEM_ROLE = 'You are one seat on an advisory council. Answer independently and concretely; say what you are unsure of.';
// The typed line stays inside the lengths the read-back is proven on (a panel line is at most 2000 characters).
const ASK_MAX = 1988;   // + "/council " + two quotes stays under 2000
// What app/top-bar-display.js's SLASH_COMMAND refuses: C0, DEL and C1. (Line breaks are turned into spaces first.)
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function utf8Bytes(s) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  return unescape(encodeURIComponent(s)).length;
}

/** USD worst case for one council question, or null when it cannot be known. */
function worstCaseUsd(text, seats) {
  if (!Array.isArray(seats) || seats.length === 0) return null;
  const inTokens = utf8Bytes(typeof text === 'string' ? text : '') + utf8Bytes(SYSTEM_ROLE) + OVERHEAD_TOKENS;
  let micro = 0;
  for (const s of seats) {
    if (!s || !isNum(s.promptPerM) || !isNum(s.completionPerM) || !isNum(s.maxTokens)) return null;
    // USD per million tokens == micro-dollars per token
    micro += inTokens * s.promptPerM + s.maxTokens * s.completionPerM;
  }
  return micro / 1e6;
}

/** Money for a person: null/undefined is "cost unknown", never $0. */
function usd(n) {
  if (!isNum(n)) return 'cost unknown';
  if (n === 0) return '$0.00';
  if (n >= 0.01) return '$' + n.toFixed(2);
  return '$' + n.toPrecision(2);
}

/** `{ line, why }`: the one line to type, or why it cannot be typed. Line breaks become spaces. */
function askLine(text) {
  const no = (why) => ({ line: null, why });
  if (typeof text !== 'string') return no('the question was not text');
  const t = text.replace(/[\r\n\t\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (!t) return no('the question is empty');
  if (t.length > ASK_MAX) return no(`the question is longer than ${ASK_MAX} characters`);
  if (CONTROL.test(t)) return no('the question has a control character, and only plain text can be typed');
  if (t.endsWith('\\')) return no('a question ending in a backslash cannot be typed: the terminal would take the Enter as a new line');
  // PR #279 Miguel F7: the skill reads `runs [N | run_id]` as "list runs" and an argument ending in .md as a file to read.
  // A question that looks like either is sent in double quotes, so the skill asks it instead.
  const quoted = /^runs(\s|$)/i.test(t) || /\.md$/i.test(t);
  return { line: '/council ' + (quoted ? '"' + t + '"' : t), why: null, quoted };
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/** "$0.42 of $20 this month, in saved runs (1 run with cost unknown)". From the saved runs, not the ledger. */
function monthLine(month, capUsd) {
  if (!month || typeof month !== 'object') return '';
  const known = isNum(month.knownUsd) ? month.knownUsd : 0;
  const unknownRuns = isNum(month.unknown) ? month.unknown : 0;
  // PR #279 Miguel F5: nothing known is not $0.00 (the absence-reported-as-zero trap). Wording is Ricardo's (PR open question).
  if (known === 0 && unknownRuns > 0) return 'cost unknown (' + plural(unknownRuns, 'run', 'runs') + ') this month, in saved runs';
  const cap = isNum(capUsd) ? ' of ' + (Number.isInteger(capUsd) ? '$' + capUsd : usd(capUsd)) : '';
  const unknown = isNum(month.unknown) && month.unknown > 0
    ? ' (' + plural(month.unknown, 'run', 'runs') + ' with cost unknown)' : '';
  return usd(known) + cap + ' this month, in saved runs' + unknown;
}

function whenText(iso, now) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return 'when unknown';
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + ' min ago';
  const hours = Math.round(mins / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  if (days < 14) return days + ' d ago';
  return new Date(t).toISOString().slice(0, 10);
}

/** 'ok' | 'cut' | 'bad' | 'unknown' -- the colour of a seat's dot in a run row. */
function seatDot(seat) {
  if (!seat || typeof seat !== 'object') return 'unknown';
  if (seat.error || (seat.status && seat.status !== 'ok')) return 'bad';
  if (seat.truncated === true) return 'cut';
  if (seat.status === 'ok') return 'ok';
  return 'unknown';
}

/** A parsed seat error ({code, message}, host/council-runs.js) as one line: "timeout: no answer after 120 s". null when none. */
function errorText(e) {
  if (!e || typeof e !== 'object') return null;
  const code = typeof e.code === 'string' && e.code ? e.code : '';
  const msg = typeof e.message === 'string' ? e.message : '';
  if (code && msg) return code + ': ' + msg;
  return code || msg || 'failed (no reason saved)';
}

const DOT_WORD ={ ok: 'answered', cut: 'answered, cut at max_tokens', bad: 'failed', unknown: 'status unknown' };

/** The real seats from council-mcp's seats.toml. */
function seatsHtml(info) {
  if (!info) return '<div class="none">reading the council seats…</div>';
  if (info.error) {
    return '<div class="none">' + esc(info.error) + '</div>' +
      (info.path ? '<div class="c-path dim">' + esc(info.path) + '</div>' : '');
  }
  const seats = Array.isArray(info.seats) ? info.seats : [];
  if (!seats.length) return '<div class="none">no seats in ' + esc(info.path || 'the seats file') + '</div>';
  return seats.map((s) => {
    const price = isNum(s.promptPerM) && isNum(s.completionPerM)
      ? '$' + s.promptPerM + ' / $' + s.completionPerM + ' per M' : 'price unknown';
    return '<div class="seat c-real" title="' + esc(s.id) + '">' +
      '<span class="seat-name">' + esc(s.label || s.id) + '</span>' +
      '<span class="seat-provider">' + esc(s.provider || '') + '</span>' +
      '<span class="seat-provider">' + esc(price) + '</span></div>';
  }).join('');
}

function seatHtml(s) {
  const dot = seatDot(s);
  const name = s.label || s.model || 'seat';
  const head = '<span class="c-dot ' + dot + '"></span>' +
    '<span class="c-seat-name">' + esc(name) + '</span>' +
    (s.pick ? '<span class="c-pick">' + esc(s.pick) + '</span>' : '') +
    '<span class="c-cost">' + esc(usd(s.costUsd)) + '</span>';
  const body = (s.gist ? '<div class="c-gist">' + esc(s.gist) + '</div>' : '') +
    (s.error ? '<div class="c-err">' + esc(errorText(s.error)) + '</div>' : '') +
    (s.truncated ? '<div class="c-err">the answer was cut at max_tokens</div>' : '') +
    (s.answer ? '<pre class="c-answer">' + esc(s.answer) + '</pre>' : (s.error ? '' : '<div class="none">no answer saved</div>'));
  return '<details class="c-seat"><summary title="' + esc((s.model || '') + ' -- ' + DOT_WORD[dot]) + '">' + head +
    '</summary>' + body + '</details>';
}

/** The runs list. `open` is a Set of run file paths the person has opened, kept open across a re-read. */
function runsHtml(frame, now, open) {
  if (!frame) return '<div class="none">loading the council runs…</div>';
  if (frame.error) return '<div class="none">' + esc(frame.error) + '</div>';
  const runs = Array.isArray(frame.runs) ? frame.runs : [];
  const out = [];
  if (!runs.length) {
    out.push('<div class="none">no runs yet' + (frame.dir ? ' in ' + esc(frame.dir) : '') + '</div>');
  }
  for (const r of runs) {
    const key = r.file || r.runId || '';
    const isOpen = open && open.has && open.has(key);
    const dots = (r.seats || []).map((s) => '<span class="c-dot ' + seatDot(s) + '" title="' +
      esc((s.label || s.model || 'seat') + ': ' + DOT_WORD[seatDot(s)]) + '"></span>').join('');
    out.push('<details class="c-run" data-run="' + esc(key) + '"' + (isOpen ? ' open' : '') + '><summary>' +
      '<span class="c-dots">' + dots + '</span>' +
      '<span class="c-label">' + esc(r.label || r.prompt || r.runId || 'untitled run') + '</span>' +
      '<span class="c-when">' + esc(whenText(r.startedAt, now)) + '</span>' +
      '<span class="c-cost' + (isNum(r.costUsd) ? '' : ' unknown') + '">' + esc(usd(r.costUsd)) + '</span>' +
      '</summary>' +
      (r.prompt ? '<div class="c-prompt">' + esc(r.prompt) + '</div>' : '') +
      '<div class="c-verdict">' + (r.verdict ? esc(r.verdict) : '<span class="none">no verdict saved</span>') + '</div>' +
      (r.seats || []).map(seatHtml).join('') +
      (r.note ? '<div class="c-path dim">note: ' + esc(r.note) + '</div>' : '') +
      (r.file ? '<div class="c-path dim">run: ' + esc(r.file) + '</div>' : '') +
      '</details>');
  }
  const older = isNum(frame.totalRuns) ? frame.totalRuns - runs.length : 0;
  if (older > 0) out.push('<div class="none">' + plural(older, 'older run', 'older runs') + ' not shown</div>');
  if (isNum(frame.skipped) && frame.skipped > 0) {
    out.push('<div class="none">' + plural(frame.skipped, 'file skipped', 'files skipped') +
      ' (not a v1 council run, or unreadable)</div>');
  }
  return out.join('');
}

const api = { worstCaseUsd, usd, askLine, monthLine, whenText, seatDot, errorText, seatsHtml, runsHtml, ASK_MAX, SYSTEM_ROLE };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
} else {
  root.councilDisplay = api;
}

})(typeof window !== 'undefined' ? window : globalThis);
