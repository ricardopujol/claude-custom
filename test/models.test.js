'use strict';
/**
 * The model catalogue — normalising, filtering and ranking 445 live models.
 *
 * All the judgement here is about what a row MEANS, and every one of those
 * decisions can be silently wrong in a way that still renders:
 *
 *   - OpenRouter prices in dollars PER TOKEN, as strings. Showing that number
 *     as "per million" understates by a factor of a million, and $0.0000006
 *     rounds to $0.00 in any sane formatter -- so every model looks free.
 *   - A model that cannot call tools CANNOT drive the main session: Agent,
 *     hooks and structured output all depend on it. Picking one would break the
 *     harness in a way that looks like the harness being broken.
 *   - "free" and "unpriced" are different, and an unpriced model billed later
 *     is the expensive kind of wrong.
 */
const test = require('node:test');
const assert = require('node:assert');

const {
  normalizeModel, normalizeCatalogue, sortModels, perMillion,
} = require('../host/models');

// BACKLOG #93 (Ricardo 2026-11-06): filterModels was used only by its own tests; the Models panel filters the rows itself
// (app/models-favourites.js filterCatalogue, tested in models-favourites.test.js). TARGETS went with it (PR #246 Miguel Y4).
test('#93: filterModels and its TARGETS are no longer exported (only their own tests used them)', () => {
  assert.strictEqual(require('../host/models').filterModels, undefined);
  assert.strictEqual(require('../host/models').TARGETS, undefined);
});

// A row shaped like the real endpoint returns. Prices are STRINGS, per token.
const raw = (over = {}) => ({
  id: 'openai/gpt-5.1',
  name: 'OpenAI: GPT-5.1',
  context_length: 400000,
  pricing: { prompt: '0.00000125', completion: '0.00001' },
  supported_parameters: ['tools', 'tool_choice', 'max_tokens'],
  ...over,
});

// --- price, which is the easiest thing to be quietly wrong about -------------

test('prices are converted from per-token to per-million', () => {
  // The endpoint gives dollars per token as a string. Rendered raw, every
  // model on the sheet reads as $0.00 and the picker becomes price-blind.
  const m = normalizeModel(raw());
  assert.strictEqual(m.promptPerM, 1.25);
  assert.strictEqual(m.completionPerM, 10);
});

test('a genuinely free model is free, not unknown', () => {
  const m = normalizeModel(raw({ pricing: { prompt: '0', completion: '0' } }));
  assert.strictEqual(m.promptPerM, 0);
  assert.strictEqual(m.free, true);
  assert.strictEqual(m.priced, true);
});

test('a model with NO pricing is unknown, not free', () => {
  // The expensive kind of wrong: an unpriced row shown as $0.00 invites picking
  // it, and the bill arrives later.
  const m = normalizeModel(raw({ pricing: undefined }));
  assert.strictEqual(m.priced, false);
  assert.strictEqual(m.free, false);
  assert.strictEqual(m.promptPerM, null);
});

test('a malformed price is unknown rather than zero', () => {
  for (const bad of [{ prompt: 'n/a', completion: 'n/a' }, { prompt: null, completion: null }, {}]) {
    const m = normalizeModel(raw({ pricing: bad }));
    assert.strictEqual(m.priced, false, JSON.stringify(bad));
    assert.strictEqual(m.promptPerM, null, JSON.stringify(bad));
  }
});

test('perMillion never renders a real price as zero', () => {
  // $0.0000006/token is $0.60/M. A formatter that rounds to two decimals on the
  // per-token figure prints $0.00 and the row reads as free.
  assert.strictEqual(perMillion('0.0000006'), 0.6);
  assert.strictEqual(perMillion('0.00000000025'), 0.00025);
  assert.strictEqual(perMillion('0'), 0);
  assert.strictEqual(perMillion(undefined), null);
});

// --- tool support, which decides whether a model can drive the session -------

test('tool support is read from supported_parameters', () => {
  assert.strictEqual(normalizeModel(raw()).tools, true);
  assert.strictEqual(normalizeModel(raw({ supported_parameters: ['max_tokens'] })).tools, false);
});

test('a missing supported_parameters is NOT taken as tool support', () => {
  // Fails closed. Claiming tools on a model that has none puts it in the
  // main-session list, where choosing it breaks Agent, hooks and structured
  // output at once -- and it looks like the harness is broken, not the model.
  assert.strictEqual(normalizeModel(raw({ supported_parameters: undefined })).tools, false);
  assert.strictEqual(normalizeModel(raw({ supported_parameters: null })).tools, false);
});

// --- ordering -----------------------------------------------------------------

test('sorting by price puts the cheapest first and the UNPRICED last', () => {
  // An unpriced row sorting as 0 would sit at the top of a "cheapest" list,
  // which is the one place it must not be.
  const list = normalizeCatalogue([
    raw({ id: 'mid', pricing: { prompt: '0.000002', completion: '0' } }),
    raw({ id: 'unpriced', pricing: undefined }),
    raw({ id: 'cheap', pricing: { prompt: '0.0000001', completion: '0' } }),
  ]);
  assert.deepStrictEqual(sortModels(list, 'price').map(m => m.id), ['cheap', 'mid', 'unpriced']);
});

test('sorting by context puts the largest first', () => {
  const list = normalizeCatalogue([
    raw({ id: 'small', context_length: 8000 }),
    raw({ id: 'huge', context_length: 1000000 }),
  ]);
  assert.deepStrictEqual(sortModels(list, 'context').map(m => m.id), ['huge', 'small']);
});

test('sorting is stable and total, so the list never reshuffles on a redraw', () => {
  const list = normalizeCatalogue([
    raw({ id: 'b/x', pricing: { prompt: '0.000001', completion: '0' } }),
    raw({ id: 'a/x', pricing: { prompt: '0.000001', completion: '0' } }),
  ]);
  const once = sortModels(list, 'price').map(m => m.id);
  const twice = sortModels(sortModels(list, 'price'), 'price').map(m => m.id);
  assert.deepStrictEqual(once, twice);
});

// --- the catalogue as a whole -------------------------------------------------

test('a junk row is dropped rather than rendered as a blank', () => {
  const list = normalizeCatalogue([raw(), null, {}, { id: '' }, 'nonsense']);
  assert.deepStrictEqual(list.map(m => m.id), ['openai/gpt-5.1']);
});

test('a catalogue that is not an array yields an empty list, not a throw', () => {
  for (const bad of [null, undefined, {}, 'x', 42]) {
    assert.deepStrictEqual(normalizeCatalogue(bad), [], String(bad));
  }
});

test('the provider is derived from the id, which is where it actually lives', () => {
  assert.strictEqual(normalizeModel(raw({ id: 'google/gemini-2.5-pro' })).provider, 'google');
  assert.strictEqual(normalizeModel(raw({ id: 'noprovider' })).provider, '');
});

test('normalising never mutates the row it was given', () => {
  // The cached catalogue is re-normalised on every filter change.
  const row = raw();
  const before = JSON.stringify(row);
  normalizeModel(row);
  assert.strictEqual(JSON.stringify(row), before);
});

// ---- BACKLOG #231 (Mortimer 2026-11-27: host/models.js 62.60%, the sort entirely unasserted) -----------------------------------------

const row = (id, context, prompt, completion) => ({ id, context, promptPerM: prompt, completionPerM: completion,
  priced: prompt !== null && completion !== null });
const ids = (list) => list.map((m) => m.id);
// Three priced rows whose order differs by every key, plus a free row and an unpriced row.
const TABLE = [
  row('b/mid', 200000, 3, 15),
  row('a/big', 1000000, 10, 30),
  row('c/small', 8000, 0.5, 1.5),
  row('d/free', 32000, 0, 0),
  row('e/unpriced', 64000, null, null),
];

test('#231: sortModels by context is widest first, tie-broken by id', () => {
  assert.deepStrictEqual(ids(sortModels(TABLE, 'context')), ['a/big', 'b/mid', 'e/unpriced', 'd/free', 'c/small']);
  assert.deepStrictEqual(ids(sortModels([row('z', 5, 1, 1), row('y', 5, 1, 1)], 'context')), ['y', 'z']);
});

test('#231: sortModels by price is cheapest first, free at the top, unpriced LAST', () => {
  assert.deepStrictEqual(ids(sortModels(TABLE, 'price')), ['d/free', 'c/small', 'b/mid', 'a/big', 'e/unpriced']);
  // the same prompt price is broken by the completion price, then by id
  assert.deepStrictEqual(ids(sortModels([row('q', 1, 2, 9), row('p', 1, 2, 3), row('o', 1, 2, 9)], 'price')), ['p', 'o', 'q']);
  // two unpriced rows are ordered by id, after every priced one
  assert.deepStrictEqual(ids(sortModels([row('u2', 1, null, null), row('x', 1, 99, 99), row('u1', 1, null, null)], 'price')), ['x', 'u1', 'u2']);
});

test('#231: sortModels by anything else is by id; it never sorts the caller\'s array; a non-array is []', () => {
  const input = TABLE.slice();
  assert.deepStrictEqual(ids(sortModels(input, 'name')), ['a/big', 'b/mid', 'c/small', 'd/free', 'e/unpriced']);
  assert.deepStrictEqual(ids(sortModels(input)), ['a/big', 'b/mid', 'c/small', 'd/free', 'e/unpriced']);
  assert.deepStrictEqual(ids(input), ids(TABLE), 'the input is not reordered');
  assert.deepStrictEqual(sortModels(null, 'price'), []);
});

test('#231: perMillion turns a per-token string into dollars per million; absent, blank, negative and junk are null', () => {
  assert.strictEqual(perMillion('0.00000125'), 1.25);
  assert.strictEqual(perMillion(0), 0);
  assert.strictEqual(perMillion('0'), 0);
  for (const bad of [null, undefined, '', 'abc', '-0.000001', -1, 'Infinity', NaN]) assert.strictEqual(perMillion(bad), null, String(bad));
});

test('#231: normalizeModel refuses a row with no usable id, and treats a missing pricing block as unpriced', () => {
  for (const bad of [null, 'x', 42, {}, { id: '' }, { id: 7 }]) assert.strictEqual(normalizeModel(bad), null, JSON.stringify(bad));
  const m = normalizeModel({ id: 'acme/m', pricing: 'cheap' });
  assert.deepStrictEqual([m.promptPerM, m.completionPerM, m.priced, m.free], [null, null, false, false]);
});

test('#231: priced needs BOTH prices; free needs both to be zero', () => {
  const half = normalizeModel({ id: 'a/h', pricing: { prompt: '0.000001' } });
  assert.deepStrictEqual([half.priced, half.free], [false, false]);
  const halfFree = normalizeModel({ id: 'a/hf', pricing: { completion: '0' } });
  assert.deepStrictEqual([halfFree.priced, halfFree.free], [false, false], 'one zero price and one missing is not free');
  const free = normalizeModel({ id: 'a/f', pricing: { prompt: '0', completion: '0' } });
  assert.deepStrictEqual([free.priced, free.free], [true, true]);
  const paidOut = normalizeModel({ id: 'a/p', pricing: { prompt: '0', completion: '0.000002' } });
  assert.deepStrictEqual([paidOut.priced, paidOut.free], [true, false]);
  const paidIn = normalizeModel({ id: 'a/q', pricing: { prompt: '0.000002', completion: '0' } });
  assert.deepStrictEqual([paidIn.priced, paidIn.free], [true, false]);
});

test('#231: the name falls back to the id when it is missing, empty or not a string; the provider is the id before the slash', () => {
  assert.strictEqual(normalizeModel({ id: 'a/x', name: 'X' }).name, 'X');
  for (const name of [undefined, '', 42]) assert.strictEqual(normalizeModel({ id: 'a/x', name }).name, 'a/x', String(name));
  assert.strictEqual(normalizeModel({ id: 'google/gemini' }).provider, 'google');
  assert.strictEqual(normalizeModel({ id: 'noslash' }).provider, '');
  assert.strictEqual(normalizeModel({ id: '/lead' }).provider, '');
  assert.strictEqual(normalizeModel({ id: 'a/x', context_length: '4096' }).context, 4096);
  assert.strictEqual(normalizeModel({ id: 'a/x', context_length: 'lots' }).context, 0);
});

test('#231: two half-priced rows (unpriced) are ordered by id, not by the one price they have', () => {
  assert.deepStrictEqual(ids(sortModels([row('h1', 1, 9, null), row('h2', 1, 1, null)], 'price')), ['h1', 'h2']);
});

test('#231: a row or a pricing block that is a function, not an object, is not read', () => {
  assert.strictEqual(normalizeModel(Object.assign(() => {}, { id: 'a/fn' })), null);
  const m = normalizeModel({ id: 'a/x', pricing: Object.assign(() => {}, { prompt: '0.000001', completion: '0.000001' }) });
  assert.strictEqual(m.priced, false);
});
