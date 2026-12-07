'use strict';
// #225 part 2: the Models tab's "Council seats" come from council-mcp's REAL config/seats.toml, parsed here.
const test = require('node:test');
const assert = require('node:assert');
const { parseSeatsToml, readCouncilSeats, seatsFile } = require('../host/council-seats');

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

test('seatsFile: the env override wins, else council-mcp next to VibeCode', () => {
  assert.strictEqual(seatsFile({ CLAUDE_CUSTOM_COUNCIL_SEATS: 'D:/x/seats.toml' }, 'C:/Users/u'), 'D:/x/seats.toml');
  assert.match(seatsFile({}, 'C:/Users/u').replace(/\\/g, '/'), /^C:\/Users\/u\/VibeCode\/council-mcp\/config\/seats\.toml$/);
});

test('readCouncilSeats: a missing file says so, with the path, and never throws', () => {
  const r = readCouncilSeats('C:/nope/seats.toml', { readFile: () => { const e = new Error('ENOENT: no such file'); e.code = 'ENOENT'; throw e; } });
  assert.deepStrictEqual(r.seats, []);
  assert.match(r.error, /not found/);
  assert.strictEqual(r.path, 'C:/nope/seats.toml');
});

test('readCouncilSeats: reads and parses', () => {
  const r = readCouncilSeats('f', { readFile: () => REAL_SHAPE });
  assert.strictEqual(r.seats.length, 2);
  assert.strictEqual(r.path, 'f');
  assert.strictEqual(r.error, null);
});
