'use strict';
// #225 part 2: the Models tab's "Council seats" come from council-mcp's REAL config/seats.toml, parsed here.
const test = require('node:test');
const assert = require('node:assert');
const { parseSeatsToml, readCouncilSeats, resolveSeatsFile } = require('../host/council-seats');

const REAL_SHAPE = `# council-mcp configuration.
[budget]
# Hard cap per UTC calendar month.
monthly_cap_usd = 20.0

[limits]
max_tokens = 8000   # per-call completion cap
timeout_s = 120     # per-request timeout

[[seat]]
id = "openai/gpt-6.2-astra"
provider = "OpenAI"
label = "GPT-6.2 Astra"
notes = "OpenAI's current flagship."
prompt_usd_per_mtok = 8.0
completion_usd_per_mtok = 40.0

[[seat]]
id = "x-ai/grok-4.7"
provider = "xAI"
label = "Grok 4.7"
prompt_usd_per_mtok = 2.0
completion_usd_per_mtok = 6.0
max_tokens = 4000
`;

test('the real seats.toml shape: seats in order, with prices, the cap and max_tokens', () => {
  const r = parseSeatsToml(REAL_SHAPE);
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.capUsd, 20);
  assert.strictEqual(r.maxTokens, 8000);
  assert.deepStrictEqual(r.seats.map(s => s.id), ['openai/gpt-6.2-astra', 'x-ai/grok-4.7']);
  assert.deepStrictEqual(r.seats[0], {
    id: 'openai/gpt-6.2-astra', label: 'GPT-6.2 Astra', provider: 'OpenAI',
    promptPerM: 8, completionPerM: 40, maxTokens: 8000,
  });
  // a seat's own max_tokens overrides [limits]
  assert.strictEqual(r.seats[1].maxTokens, 4000);
});

test('a # inside a quoted string is text, not a comment', () => {
  const r = parseSeatsToml('[[seat]]\nid = "a/b#c" # real comment\nlabel = \'x # y\'\n');
  assert.strictEqual(r.seats[0].id, 'a/b#c');
  assert.strictEqual(r.seats[0].label, 'x # y');
});

test('a seat with no price has null prices, never 0 (unknown is not free)', () => {
  const r = parseSeatsToml('[[seat]]\nid = "a/b"\n');
  assert.strictEqual(r.seats[0].promptPerM, null);
  assert.strictEqual(r.seats[0].completionPerM, null);
  // no [limits] max_tokens: council-mcp's own default is 8000 (config.py)
  assert.strictEqual(r.seats[0].maxTokens, 8000);
  assert.strictEqual(r.capUsd, null);
});

test('a price given as a string is not a number (no coercion)', () => {
  const r = parseSeatsToml('[[seat]]\nid = "a/b"\nprompt_usd_per_mtok = "8"\n');
  assert.strictEqual(r.seats[0].promptPerM, null);
});

test('a seat without an id is dropped; a label falls back to the id', () => {
  const r = parseSeatsToml('[[seat]]\nlabel = "no id"\n[[seat]]\nid = "x/y"\n');
  assert.deepStrictEqual(r.seats.map(s => s.id), ['x/y']);
  assert.strictEqual(r.seats[0].label, 'x/y');
});

test('keys in other tables never leak into a seat', () => {
  const r = parseSeatsToml('[[seat]]\nid = "a/b"\n[other]\nlabel = "nope"\n');
  assert.strictEqual(r.seats[0].label, 'a/b');
});

test('integers, negatives, underscores and booleans parse; a bad line is an error with its number', () => {
  const ok = parseSeatsToml('[limits]\nmax_tokens = 8_000\n[[seat]]\nid = "a/b"\nprompt_usd_per_mtok = 1.5e0\n');
  assert.strictEqual(ok.maxTokens, 8000);
  assert.strictEqual(ok.seats[0].promptPerM, 1.5);
  const bad = parseSeatsToml('[[seat]]\nid = "a/b"\nthis is not toml\n');
  assert.match(bad.error, /line 3/);
  assert.deepStrictEqual(bad.seats, []);
});

test('garbage input never throws', () => {
  for (const v of [null, undefined, 42, {}, '', '[[seat', 'id = "unterminated']) {
    const r = parseSeatsToml(v);
    assert.ok(Array.isArray(r.seats));
  }
});

// PR #279 Miguel F6: found in the order council-plan.js seatsPath() and the server use, so the panel shows the council that answers.
test('F6: resolveSeatsFile: Jiandu\'s override, then COUNCIL_CONFIG, then the council server in ~/.claude.json, then the default', () => {
  const path = require('path');
  const home = 'C:\\Users\\u';
  const cj = (council) => JSON.stringify({ mcpServers: { council, other: { env: { SECRET: 'x' } } } });
  assert.deepStrictEqual(resolveSeatsFile({ env: { CLAUDE_CUSTOM_COUNCIL_SEATS: 'D:\\p\\s.toml', COUNCIL_CONFIG: 'E:\\c.toml' }, home, claudeJsonText: null }),
    { file: 'D:\\p\\s.toml', source: 'CLAUDE_CUSTOM_COUNCIL_SEATS' });
  assert.deepStrictEqual(resolveSeatsFile({ env: { COUNCIL_CONFIG: 'E:\\c.toml' }, home, claudeJsonText: cj({ env: { COUNCIL_CONFIG: 'F:\\f.toml' } }) }),
    { file: 'E:\\c.toml', source: 'COUNCIL_CONFIG' });
  assert.deepStrictEqual(resolveSeatsFile({ env: {}, home, claudeJsonText: cj({ env: { COUNCIL_CONFIG: 'F:\\f.toml' }, command: 'C:/x/.venv/Scripts/python.exe' }) }),
    { file: 'F:\\f.toml', source: 'council server env' });
  assert.deepStrictEqual(resolveSeatsFile({ env: {}, home, claudeJsonText: cj({ command: 'C:/VibeCode/council-mcp/dev/.venv/Scripts/python.exe' }) }),
    { file: path.join(path.resolve('C:/VibeCode/council-mcp/dev'), 'config', 'seats.toml'), source: 'council server command' });
  const def = { file: path.join(home, 'VibeCode', 'council-mcp', 'config', 'seats.toml'), source: 'default' };
  assert.deepStrictEqual(resolveSeatsFile({ env: {}, home, claudeJsonText: cj({ command: 'uvx' }) }), def);
  assert.deepStrictEqual(resolveSeatsFile({ env: {}, home, claudeJsonText: '{not json' }), def);
  assert.deepStrictEqual(resolveSeatsFile({ env: {}, home, claudeJsonText: null }), def);
  assert.deepStrictEqual(resolveSeatsFile({ env: { COUNCIL_CONFIG: '' }, home, claudeJsonText: null }), def);
});

// PR #279 Miguel F8: what council-mcp's Settings refuses (config.py) is said, and the ask is not offered.
test('F8: a file council-mcp refuses carries the reason; a good file carries none', () => {
  assert.strictEqual(parseSeatsToml(REAL_SHAPE).refusal, null);
  const ref = (t) => parseSeatsToml(t).refusal;
  const seat = (extra = '') => `[[seat]]\nid = "openai/x"\nprovider = "OpenAI"\nlabel = "X"\nprompt_usd_per_mtok = 1.0\ncompletion_usd_per_mtok = 2.0\n${extra}`;
  const cap = '[budget]\nmonthly_cap_usd = 20.0\n';
  assert.strictEqual(ref(cap + seat()), null);
  assert.match(ref(cap), /no \[\[seat\]\]/);
  assert.match(ref(seat()), /monthly_cap_usd/);
  assert.match(ref(cap + seat().replace('prompt_usd_per_mtok = 1.0\n', '')), /openai\/x.*prompt_usd_per_mtok/);
  assert.match(ref(cap + seat().replace('completion_usd_per_mtok = 2.0', 'completion_usd_per_mtok = -1.0')), /completion_usd_per_mtok/);
  assert.match(ref(cap + seat() + seat()), /duplicate seat ids: openai\/x/);
  assert.match(ref(cap + seat().replace('openai/x', 'anthropic/claude-x')), /anthropic/);
  assert.match(ref(cap + seat().replace('openai/x', '~Anthropic/claude-x')), /anthropic/);
  assert.match(ref(cap + seat().replace('openai/x', 'nomodel')), /provider\/model/);
  assert.match(ref(cap + seat().replace('provider = "OpenAI"\n', '')), /provider/);
  assert.match(ref(cap + seat().replace('label = "X"\n', '')), /label/);
  assert.match(ref(cap + seat().replace('id = "openai/x"\n', '')), /no id/);
  assert.match(ref(cap + seat('max_tokens = 0\n')), /max_tokens/);
  // the seats are still listed, so the person sees what the file says
  assert.strictEqual(parseSeatsToml(cap + seat() + seat()).seats.length, 2);
});

test('readCouncilSeats (async, F2): a missing file says so, with the path, and never throws', async () => {
  const r = await readCouncilSeats('C:/nope/seats.toml', { readFile: async () => { const e = new Error('ENOENT: no such file'); e.code = 'ENOENT'; throw e; } });
  assert.deepStrictEqual(r.seats, []);
  assert.match(r.error, /not found/);
  assert.strictEqual(r.path, 'C:/nope/seats.toml');
});

test('readCouncilSeats (async, F2): reads and parses', async () => {
  const r = await readCouncilSeats('f', { readFile: async () => REAL_SHAPE });
  assert.strictEqual(r.seats.length, 2);
  assert.strictEqual(r.path, 'f');
  assert.strictEqual(r.error, null);
});

// ---- PR #279 Dexter F5: refuse what council-mcp's load_config refuses (config.py), and say why ------------------------------

test('D-F5: a file that starts with a BOM is refused: Python read_text(utf-8) keeps U+FEFF and tomllib rejects it', () => {
  const r = parseSeatsToml('\ufeff' + REAL_SHAPE);
  assert.match(r.refusal, /BOM/);
  assert.strictEqual(parseSeatsToml(REAL_SHAPE).refusal, null);
});

test('D-F5: max_tokens follows pydantic (lax): 16000.0 is 16000; 16000.5 or 0 is refused, in [limits] and in a seat', () => {
  const lim = (v) => REAL_SHAPE.replace(/max_tokens = [\d_]+/, 'max_tokens = ' + v);
  const ok = parseSeatsToml(lim('16000.0'));
  assert.strictEqual(ok.refusal, null);
  assert.strictEqual(ok.maxTokens, 16000);
  assert.strictEqual(ok.seats[0].maxTokens, 16000);
  assert.match(parseSeatsToml(lim('16000.5')).refusal, /\[limits\] max_tokens/);
  assert.match(parseSeatsToml(lim('0')).refusal, /\[limits\] max_tokens/);
  assert.match(parseSeatsToml(lim('"8000"')).refusal || '', /^$/, 'a numeric string is coerced by pydantic (lax), not refused');
});

test('D-F5: an unpriced seat is refused; the refusal names the seat and the key', () => {
  const unpriced = REAL_SHAPE.replace(/\nprompt_usd_per_mtok = [^\n]*/, '');
  assert.match(parseSeatsToml(unpriced).refusal, /has no prompt_usd_per_mtok/);
});
