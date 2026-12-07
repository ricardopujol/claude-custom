'use strict';
/**
 * #225 part 2, option A: the Models tab's council section -- pure decisions and HTML strings, no DOM.
 *
 *   - worstCase: the skill's own cost line (council-plan.js), which is council-mcp's reservation rule (server.py
 *     estimate_micro): (prompt bytes + system role bytes + 64) in, max_tokens out, each seat rounded UP to the cent.
 *     An unpriced seat, or a question that names a .md file, gives no number: unknown is never shown as $0.
 *   - askLine: what "Ask all N" types into THIS tab's session -- one line, `/council <text>`. Jiandu itself
 *     never calls OpenRouter and never spends: the session's /council skill does, through council-mcp's budget gate.
 *   - monthLine / paintSeats / paintRuns / fillRun: the header, the real seats and the run rows, painted as DOM nodes by
 *     key (PR #279 Miguel F3). Every string that came from a file goes in as textContent.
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

function utf8Bytes(s) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  return unescape(encodeURIComponent(s)).length;
}

/**
 * A price as [digits, decimals] for the exact decimal value of String(n), the same digits as the server's
 * Decimal(str(price)) and the skill's council-plan.js decimal(): 0.15 -> [15n, 2]. null when it is not a plain number >= 0.
 */
function decimal(n) {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(n));
  if (!m) return null;
  const frac = m[2] || '';
  const digits = BigInt(m[1] + frac);
  const exp = Number(m[3] || 0) - frac.length;
  return exp >= 0 ? [digits * 10n ** BigInt(exp), 0] : [digits, -exp];
}

/** One seat's worst case in micro-dollars, rounded UP (council-plan.js worstCaseMicro), or null when it is unpriced. */
function seatMicro(seat, inTokens) {
  if (!seat || !isNum(seat.maxTokens)) return null;
  const pin = isNum(seat.promptPerM) ? decimal(seat.promptPerM) : null;
  const pout = isNum(seat.completionPerM) ? decimal(seat.completionPerM) : null;
  if (!pin || !pout) return null;
  const d = Math.max(pin[1], pout[1]);
  const scale = (x, from) => x * 10n ** BigInt(d - from);
  const num = BigInt(inTokens) * scale(pin[0], pin[1]) + BigInt(seat.maxTokens) * scale(pout[0], pout[1]);
  const den = 10n ** BigInt(d);
  return Number((num + den - 1n) / den);   // USD per Mtok == micro-dollars per token
}

// The skill reads an argument that ends in .md as a FILE and sends its text (SKILL.md section 1), so the box cannot know the bytes.
const NAMES_FILE = /\.md"?$/i;

/**
 * PR #279 Dexter F3/F4 (Miguel F4): ONE rule, the skill's own cost line. Per seat: (question bytes + the system role's bytes + 64)
 * in at the prompt price, max_tokens out, rounded up to the micro-dollar and then to the cent; the cents summed
 * (council-plan.js shownTotalCents). Returns { cents, text }; cents is null when it cannot be known, and the text says why.
 * The skill can still add a "## Context" section; the tooltip says so (PR open question).
 */
function worstCase(text, seats) {
  if (!Array.isArray(seats) || seats.length === 0) return { cents: null, text: '' };
  const q = typeof text === 'string' ? text.trim() : '';
  if (NAMES_FILE.test(q)) return { cents: null, text: 'worst case shown when the skill plans it' };
  const inTokens = utf8Bytes(q) + utf8Bytes(SYSTEM_ROLE) + OVERHEAD_TOKENS;
  let cents = 0;
  for (const seat of seats) {
    const micro = seatMicro(seat, inTokens);
    if (micro === null) return { cents: null, text: 'worst case: cost unknown' };
    cents += Math.ceil(micro / 10000);
  }
  return { cents, text: 'worst case \u2248 $' + (cents / 100).toFixed(2) };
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
  // PR #279 Dexter: a last word that starts with @ may leave the CLI's file list open, and the Enter could take a suggestion
  // instead of sending. Not measured with the real CLI (PR open question); refused until it is.
  if (/(^|\s)@\S*$/.test(t)) return no('a question ending in an @word cannot be typed: the terminal may take the Enter as a file pick. Add a word after it');
  // PR #279 Miguel F7: the skill reads `runs [N | run_id]` as "list runs" and an argument ending in .md as a file to read.
  // A question that looks like either is sent in double quotes, so the skill asks it instead.
  const quoted = /^runs(\s|$)/i.test(t) || /\.md$/i.test(t);
  return { line: '/council ' + (quoted ? '"' + t + '"' : t), why: null, quoted };
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/**
 * "$0.42 of $20 this month, in saved runs (1 run with cost unknown)". From the saved runs, not the ledger.
 * `listing` is the council frame: an unreadable folder (`error`) or files that could not be read (`skipped`) make the total
 * a lower bound or unknown, never a confident $0.00 (PR #279 Dexter F2). A skipped file's month cannot be read, so all count.
 */
function monthLine(month, capUsd, listing) {
  if (listing && typeof listing.error === 'string' && listing.error) return 'cannot read runs: this month\'s cost is unknown';
  if (!month || typeof month !== 'object') return '';
  const known = isNum(month.knownUsd) ? month.knownUsd : 0;
  const unknownRuns = isNum(month.unknown) && month.unknown > 0 ? month.unknown : 0;
  const skipped = listing && isNum(listing.skipped) && listing.skipped > 0 ? listing.skipped : 0;
  const files = skipped ? plural(skipped, 'file', 'files') + ' unreadable' : '';
  // PR #279 Miguel F5: nothing known is not $0.00 (the absence-reported-as-zero trap). Wording is Ricardo's (PR open question).
  if (known === 0 && (unknownRuns > 0 || skipped > 0)) {
    const parts = [unknownRuns ? plural(unknownRuns, 'run', 'runs') : '', files].filter(Boolean);
    return 'cost unknown (' + parts.join(', ') + ') this month, in saved runs';
  }
  const cap = isNum(capUsd) ? ' of ' + (Number.isInteger(capUsd) ? '$' + capUsd : usd(capUsd)) : '';
  const notes = [unknownRuns ? plural(unknownRuns, 'run', 'runs') + ' with cost unknown' : '', files].filter(Boolean);
  return (skipped ? '\u2265 ' : '') + usd(known) + cap + ' this month, in saved runs' + (notes.length ? ' (' + notes.join(', ') + ')' : '');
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

const DOT_WORD = { ok: 'answered', cut: 'answered, cut at max_tokens', bad: 'failed', unknown: 'status unknown' };

// ---- the painters (PR #279 Miguel F3) ----------------------------------------------------------------------------------
// DOM nodes, never innerHTML: every string from a file (seats.toml, a run) goes in through textContent. The runs list is
// updated BY KEY: a row's node lives as long as its run is listed, so an open run, an open seat, the scroll inside an answer
// and a text selection survive every re-read. `doc` is the page's document (a jsdom one in the tests).

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

/** Can "Ask all" be offered: seats, and a file council-mcp would accept (F8). */
function canAsk(info) {
  return !!(info && Array.isArray(info.seats) && info.seats.length && !info.refusal && !info.error);
}

/** The real seats from council-mcp's seats.toml; a refusal (F8) or a read error is said above them. */
function paintSeats(root, info, doc) {
  const out = [];
  if (!info) {
    out.push(el(doc, 'div', 'none', 'reading the council seats…'));
  } else if (info.error) {
    out.push(el(doc, 'div', 'none', info.error));
    if (info.path) out.push(el(doc, 'div', 'c-path dim', info.path));
  } else {
    if (info.refusal) out.push(el(doc, 'div', 'seat-warn', 'council-mcp will refuse this file: ' + info.refusal));
    const seats = Array.isArray(info.seats) ? info.seats : [];
    if (!seats.length) out.push(el(doc, 'div', 'none', 'no seats in ' + (info.path || 'the seats file')));
    for (const s of seats) {
      const row = el(doc, 'div', 'seat c-real');
      row.title = s.id || '';
      const price = isNum(s.promptPerM) && isNum(s.completionPerM) ? '$' + s.promptPerM + ' / $' + s.completionPerM + ' per M' : 'price unknown';
      row.append(el(doc, 'span', 'seat-name', s.label || s.id), el(doc, 'span', 'seat-provider', s.provider || ''), el(doc, 'span', 'seat-provider', price));
      out.push(row);
    }
  }
  root.replaceChildren(...out);
}

function dotNode(doc, s) {
  const d = seatDot(s);
  const n = el(doc, 'span', 'c-dot ' + d);
  n.title = (s.label || s.model || 'seat') + ': ' + DOT_WORD[d] + (s.error ? ' (' + errorText(s.error) + ')' : '');
  return n;
}

function newRow(doc, key, onOpen) {
  const row = el(doc, 'details', 'c-run');
  row.dataset.run = key;
  const summary = el(doc, 'summary');
  summary.append(el(doc, 'span', 'c-dots'), el(doc, 'span', 'c-label'), el(doc, 'span', 'c-when'), el(doc, 'span', 'c-cost'));
  row.append(summary, el(doc, 'div', 'c-body', 'loading the answers…'));
  // asked once per version of the run; a reply fills it (fillRun)
  row.addEventListener('toggle', () => {
    if (row.open && row.dataset.loaded !== row.dataset.sig && row.dataset.asked !== row.dataset.sig) {
      row.dataset.asked = row.dataset.sig;
      onOpen(key);
    }
  });
  return row;
}

const rowsOf = new WeakMap();   // the list element -> Map(key -> row)

/** The runs, by key. `frame` is the host's `council` frame (summaries, no answers); `onOpen(key)` asks for one run. */
function paintRuns(root, frame, now, { doc, onOpen }) {
  let list = root.querySelector(':scope > .c-list');
  let foot = root.querySelector(':scope > .c-foot');
  if (!list) { list = el(doc, 'div', 'c-list'); foot = el(doc, 'div', 'c-foot none'); root.replaceChildren(list, foot); }
  if (!rowsOf.has(list)) rowsOf.set(list, new Map());
  const rows = rowsOf.get(list);

  const runs = frame && !frame.error && Array.isArray(frame.runs) ? frame.runs : [];
  const keep = new Set();
  let cursor = list.firstChild;
  for (const r of runs) {
    const key = String(r.key || r.runId || '');
    if (!key || keep.has(key)) continue;
    keep.add(key);
    let row = rows.get(key);
    if (!row) { row = newRow(doc, key, onOpen); rows.set(key, row); }
    // the summary's parts, in place
    const [dots, label, when, cost] = row.firstChild.children;
    const sig = JSON.stringify(r);
    if (row.dataset.sig !== sig) {
      row.dataset.sig = sig;
      dots.replaceChildren(...(r.seats || []).map((s) => dotNode(doc, s)));
      label.textContent = r.label || r.runId || 'untitled run';
      cost.textContent = usd(r.costUsd);
      cost.classList.toggle('unknown', !isNum(r.costUsd));
      if (row.dataset.loaded) {
        // the file changed: what is in the body is out of date
        row.dataset.loaded = '';
        row.lastChild.replaceChildren(doc.createTextNode('loading the answers…'));
      }
      if (row.open && row.dataset.asked !== sig) { row.dataset.asked = sig; onOpen(key); }
    }
    when.textContent = whenText(r.startedAt, now);
    // order without moving a node that is already in place (a move would drop a selection inside it)
    if (row === cursor) cursor = cursor.nextSibling;
    else list.insertBefore(row, cursor);
  }
  for (const [key, row] of rows) {
    if (!keep.has(key)) { row.remove(); rows.delete(key); }
  }

  const lines = [];
  if (!frame) lines.push('loading the council runs…');
  else if (frame.error) lines.push(frame.error);
  else {
    if (!runs.length) lines.push('no runs yet' + (frame.dir ? ' in ' + frame.dir : ''));
    const older = isNum(frame.totalRuns) ? frame.totalRuns - runs.length : 0;
    if (older > 0) lines.push(plural(older, 'older run', 'older runs') + ' not shown');
    if (isNum(frame.skipped) && frame.skipped > 0) lines.push(plural(frame.skipped, 'file skipped', 'files skipped') + ' (not a v1 council run, or unreadable)');
  }
  foot.replaceChildren(...lines.map((t) => el(doc, 'div', null, t)));
}

function seatNode(doc, s) {
  const d = el(doc, 'details', 'c-seat');
  const summary = el(doc, 'summary');
  summary.title = (s.model || '') + ' -- ' + DOT_WORD[seatDot(s)];
  summary.append(dotNode(doc, s), el(doc, 'span', 'c-seat-name', s.label || s.model || 'seat'));
  if (s.pick) summary.append(el(doc, 'span', 'c-pick', s.pick));
  summary.append(el(doc, 'span', 'c-cost', usd(s.costUsd)));
  d.append(summary);
  if (s.gist) d.append(el(doc, 'div', 'c-gist', s.gist));
  if (s.error) d.append(el(doc, 'div', 'c-err', errorText(s.error)));
  if (s.truncated) d.append(el(doc, 'div', 'c-err', 'the answer was cut at max_tokens'));
  if (typeof s.answer === 'string' && s.answer) d.append(el(doc, 'pre', 'c-answer', s.answer));
  else if (!s.error) d.append(el(doc, 'div', 'none', 'no answer saved'));
  return d;
}

/** One run's answers, from the host's `council-run` reply, into its row's body. A late duplicate reply is ignored. */
function fillRun(root, reply, doc) {
  const list = root.querySelector(':scope > .c-list');
  const row = list && rowsOf.get(list) && rowsOf.get(list).get(reply && reply.key);
  if (!row || (row.dataset.loaded && row.dataset.loaded === row.dataset.sig)) return;
  const body = row.lastChild;
  const run = reply.run;
  if (!run) { body.replaceChildren(el(doc, 'div', 'c-err', 'could not show this run: ' + (reply.error || 'unknown reason'))); return; }
  const parts = [];
  if (run.prompt) parts.push(el(doc, 'div', 'c-prompt', run.prompt));
  parts.push(run.verdict ? el(doc, 'div', 'c-verdict', run.verdict) : el(doc, 'div', 'c-verdict none', 'no verdict saved'));
  for (const s of run.seats || []) parts.push(seatNode(doc, s));
  if (run.note) parts.push(el(doc, 'div', 'c-path dim', 'note: ' + run.note));
  if (run.file) parts.push(el(doc, 'div', 'c-path dim', 'run: ' + run.file));
  body.replaceChildren(...parts);
  row.dataset.loaded = row.dataset.sig;
}

const api = { worstCase, usd, askLine, monthLine, whenText, seatDot, errorText, canAsk, paintSeats, paintRuns, fillRun, ASK_MAX, SYSTEM_ROLE };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
} else {
  root.councilDisplay = api;
}

})(typeof window !== 'undefined' ? window : globalThis);
