'use strict';
/**
 * #225 part 2: the council's REAL seats, read from council-mcp's `config/seats.toml` -- the allowlist the
 * MCP server actually calls -- so the Models tab never shows a council that is not the one that answers.
 *
 * A tiny TOML SUBSET, enough for that file and nothing more: `# comments`, `[table]`, `[[seat]]`, and
 * `key = value` where value is a "basic" or 'literal' string, an integer or float (underscores allowed), or
 * true/false. Anything else is an error naming its line, and the whole read is refused (an empty seat list
 * with the reason) rather than half-trusted.
 *
 * Prices stay `null` when absent or not a number: an unpriced seat is not a free one (the worst-case
 * estimate becomes "unknown", never $0). No coercion: `"8"` is a string, not 8.
 *
 * Read by the HOST; no network, no key, nothing spent.
 */
const fs = require('fs');
const path = require('path');

// council-mcp's own default when neither [limits] nor the seat sets max_tokens (src/council_mcp/config.py).
const DEFAULT_MAX_TOKENS = 8000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
// pydantic's lax int (council-mcp config.py `max_tokens: int, gt=0`): a whole number, 16000.0 included, or a string of digits.
// 16000.5 and 0 are refused (PR #279 Dexter F5).
const posInt = (v) => {
  const n = typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Strips a trailing `# comment` that is outside any quoted string. */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (quote === '"' && c === '\\') { i++; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

const UNPARSED = Symbol('unparsed');

function parseValue(raw) {
  const v = raw.trim();
  let m = /^"((?:[^"\\]|\\.)*)"$/.exec(v);
  if (m) {
    try { return JSON.parse('"' + m[1] + '"'); } catch { return UNPARSED; }
  }
  m = /^'([^']*)'$/.exec(v);
  if (m) return m[1];
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(v) && !/__|_\.|\._|_$|_[eE]/.test(v)) {
    const n = Number(v.replace(/_/g, ''));
    return Number.isFinite(n) ? n : UNPARSED;
  }
  return UNPARSED;
}

/**
 * `{ seats: [{ id, label, provider, promptPerM, completionPerM, maxTokens }], capUsd, maxTokens, error }`.
 * TOTAL: never throws; any input that is not the subset answers `seats: []` and an `error`.
 */
function parseSeatsToml(text) {
  const fail = (error) => ({ seats: [], capUsd: null, maxTokens: DEFAULT_MAX_TOKENS, error, refusal: null });
  if (typeof text !== 'string') return fail('the seats file is not text');

  const tables = { budget: {}, limits: {} };
  const rawSeats = [];
  let current = null;           // the object keys go into, or null for a table we ignore
  let atTop = true;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]).trim();
    if (!line) continue;
    let m = /^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]$/.exec(line);
    if (m) {
      atTop = false;
      if (m[1] === 'seat') { current = {}; rawSeats.push(current); } else current = null;
      continue;
    }
    m = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/.exec(line);
    if (m) {
      atTop = false;
      current = Object.prototype.hasOwnProperty.call(tables, m[1]) ? tables[m[1]] : null;
      continue;
    }
    m = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!m) return fail(`line ${i + 1} is not a key = value, a [table] or a [[seat]]`);
    const value = parseValue(m[2]);
    if (value === UNPARSED) return fail(`line ${i + 1}: the value is not a string, number or true/false`);
    if (!atTop && current) current[m[1]] = value;
  }

  const maxTokens = posInt(tables.limits.max_tokens) || DEFAULT_MAX_TOKENS;
  // PR #279 Dexter F5: the server reads the file with read_text("utf-8"), which keeps a BOM, and tomllib refuses it.
  const refusal = text.charCodeAt(0) === 0xfeff
    ? 'the file starts with a BOM (byte order mark), which council-mcp cannot read; save it as UTF-8 without BOM'
    : refusalOf(tables, rawSeats);
  const seats = [];
  for (const s of rawSeats) {
    const id = str(s.id);
    if (!id) continue;
    seats.push({
      id,
      label: str(s.label) || id,
      provider: str(s.provider) || '',
      promptPerM: num(s.prompt_usd_per_mtok),
      completionPerM: num(s.completion_usd_per_mtok),
      maxTokens: posInt(s.max_tokens) || maxTokens,
    });
  }
  return { seats, capUsd: num(tables.budget.monthly_cap_usd), maxTokens, error: null, refusal };
}

/**
 * PR #279 Miguel F8: why council-mcp would refuse this file (its Settings / Seat models, src/council_mcp/config.py), or null.
 * The server does not start on such a file, so the panel says so and offers no ask. Checked: at least one seat, a
 * monthly_cap_usd >= 0, each seat's id ("provider/model", not anthropic), provider and label, both prices >= 0, a
 * max_tokens > 0 when given, and no duplicate ids. (A price given as text is left alone: the server may coerce it; the
 * estimate already reads it as unknown.)
 */
function refusalOf(tables, rawSeats) {
  if (!rawSeats.length) return 'the file has no [[seat]]';
  const cap = tables.budget.monthly_cap_usd;
  if (cap === undefined) return '[budget] monthly_cap_usd is missing';
  if (typeof cap === 'number' && !(cap >= 0)) return '[budget] monthly_cap_usd is below 0';
  if (tables.limits.max_tokens !== undefined && !posInt(tables.limits.max_tokens)) {
    return '[limits] max_tokens must be a whole number above 0';
  }
  const ids = [];
  for (const s of rawSeats) {
    if (typeof s.id !== 'string' || s.id === '') return 'a [[seat]] has no id';
    const id = s.id;
    const slash = id.indexOf('/');
    if (slash <= 0 || slash === id.length - 1 || id !== id.trim()) return `seat id "${id}" must look like provider/model`;
    if (id.split('/', 1)[0].replace(/^~+/, '').trim().toLowerCase() === 'anthropic') {
      return `seat ${id} is an anthropic (Claude) model, and Claude seats are refused`;
    }
    for (const k of ['provider', 'label']) {
      if (typeof s[k] !== 'string') return `seat ${id} has no ${k}`;
    }
    for (const k of ['prompt_usd_per_mtok', 'completion_usd_per_mtok']) {
      if (s[k] === undefined) return `seat ${id} has no ${k}`;
      if (typeof s[k] === 'number' && !(s[k] >= 0)) return `seat ${id}: ${k} is below 0`;
    }
    if (s.max_tokens !== undefined && !posInt(s.max_tokens)) return `seat ${id}: max_tokens must be a whole number above 0`;
    ids.push(id);
  }
  const dupes = [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))].sort();
  if (dupes.length) return `duplicate seat ids: ${dupes.join(', ')}`;
  return null;
}

/**
 * PR #279 Miguel F6: where the seats file is, in the order the /council skill (council-plan.js seatsPath) and the server
 * find it, after Jiandu's own override: CLAUDE_CUSTOM_COUNCIL_SEATS, COUNCIL_CONFIG, the `council` server in ~/.claude.json
 * (its env COUNCIL_CONFIG, else <repo>/config/seats.toml next to the .venv its command runs from), else
 * <home>/VibeCode/council-mcp/config/seats.toml. `claudeJsonText` is that file's text, or null; only those two fields are
 * read from it, and nothing of it is logged. `{ file, source }`.
 */
function resolveSeatsFile({ env = {}, home, claudeJsonText = null } = {}) {
  const val = (k) => (env && typeof env[k] === 'string' && env[k] !== '' ? env[k] : null);
  if (val('CLAUDE_CUSTOM_COUNCIL_SEATS')) return { file: val('CLAUDE_CUSTOM_COUNCIL_SEATS'), source: 'CLAUDE_CUSTOM_COUNCIL_SEATS' };
  if (val('COUNCIL_CONFIG')) return { file: val('COUNCIL_CONFIG'), source: 'COUNCIL_CONFIG' };
  let server = null;
  try {
    const j = typeof claudeJsonText === 'string' ? JSON.parse(claudeJsonText) : null;
    server = j && j.mcpServers && j.mcpServers.council && typeof j.mcpServers.council === 'object' ? j.mcpServers.council : null;
  } catch { server = null; }
  const serverConfig = server && server.env && typeof server.env.COUNCIL_CONFIG === 'string' && server.env.COUNCIL_CONFIG;
  if (serverConfig) return { file: serverConfig, source: 'council server env' };
  if (server && typeof server.command === 'string') {
    const parts = path.resolve(server.command).split(path.sep);
    const venv = parts.lastIndexOf('.venv');
    if (venv > 0) return { file: path.join(parts.slice(0, venv).join(path.sep), 'config', 'seats.toml'), source: 'council server command' };
  }
  return { file: path.join(home, 'VibeCode', 'council-mcp', 'config', 'seats.toml'), source: 'default' };
}

/** Reads (async: PR #279 Miguel F2) and parses; `{ ...parseSeatsToml, path }`. A missing or unreadable file is said, never thrown. */
async function readCouncilSeats(file, { readFile = (f) => fs.promises.readFile(f, 'utf8') } = {}) {
  let text;
  try {
    text = await readFile(file);
  } catch (err) {
    const why = err && err.code === 'ENOENT' ? 'the council seats file was not found' : `the council seats file could not be read (${(err && err.message) || err})`;
    return { seats: [], capUsd: null, maxTokens: DEFAULT_MAX_TOKENS, error: why, refusal: null, path: file };
  }
  return { ...parseSeatsToml(text), path: file };
}

module.exports = { parseSeatsToml, readCouncilSeats, resolveSeatsFile, refusalOf, DEFAULT_MAX_TOKENS };
