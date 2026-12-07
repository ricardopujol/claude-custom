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
const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : null);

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
  const fail = (error) => ({ seats: [], capUsd: null, maxTokens: DEFAULT_MAX_TOKENS, error });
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
  return { seats, capUsd: num(tables.budget.monthly_cap_usd), maxTokens, error: null };
}

/** Where the seats file is: `CLAUDE_CUSTOM_COUNCIL_SEATS`, else `<home>/VibeCode/council-mcp/config/seats.toml`. */
function seatsFile(env, home) {
  const o = env && typeof env.CLAUDE_CUSTOM_COUNCIL_SEATS === 'string' && env.CLAUDE_CUSTOM_COUNCIL_SEATS;
  if (o) return o;
  return path.join(home, 'VibeCode', 'council-mcp', 'config', 'seats.toml');
}

/** Reads and parses; `{ ...parseSeatsToml, path }`. A missing or unreadable file is said, never thrown. */
function readCouncilSeats(file, { readFile = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  let text;
  try {
    text = readFile(file);
  } catch (err) {
    const why = err && err.code === 'ENOENT' ? 'the council seats file was not found' : `the council seats file could not be read (${(err && err.message) || err})`;
    return { seats: [], capUsd: null, maxTokens: DEFAULT_MAX_TOKENS, error: why, path: file };
  }
  return { ...parseSeatsToml(text), path: file };
}

module.exports = { parseSeatsToml, readCouncilSeats, seatsFile, DEFAULT_MAX_TOKENS };
