'use strict';
/**
 * BACKLOG #214 (Ricardo's pick A, 2026-12-06): a model is named by its family and version, never "Claude" and never the raw id.
 * `claude-opus-5-5[1m]` reads "Opus 5.5 · 1M". An id that is not a `claude-<family>-<version>` id shows as it is, never blank.
 */
const test = require('node:test');
const assert = require('node:assert');
const fc = require('fast-check');
const { modelName } = require('../app/model-name');

test('modelName: the known ids read as family and version', () => {
  assert.strictEqual(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.strictEqual(modelName('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.strictEqual(modelName('claude-fable-5-2'), 'Fable 5.2');
  assert.strictEqual(modelName('claude-haiku-5-5'), 'Haiku 5.5');
});

test('modelName: the 1M-context suffix is a small "1M" after the name', () => {
  assert.strictEqual(modelName('claude-opus-5-5[1m]'), 'Opus 5.5 · 1M');
  assert.strictEqual(modelName('claude-sonnet-5[1M]'), 'Sonnet 5 · 1M');
});

test('modelName: a single version number, a dated id and the older number-first ids', () => {
  assert.strictEqual(modelName('claude-opus-5'), 'Opus 5');
  assert.strictEqual(modelName('claude-sonnet-4-20250514'), 'Sonnet 4');
  assert.strictEqual(modelName('claude-opus-4-1-20250805'), 'Opus 4.1');
  assert.strictEqual(modelName('claude-3-5-sonnet-20241022'), 'Sonnet 3.5');
  assert.strictEqual(modelName('claude-3-haiku-20240307'), 'Haiku 3');
  assert.strictEqual(modelName('  claude-haiku-5-5  '), 'Haiku 5.5');
});

test('modelName: an id with no claude-<family> pattern shows as it is, never blank and never "Claude"', () => {
  for (const id of ['gpt-5', 'openrouter/meta-llama-4', 'claude', 'claude-', 'claude-opus', 'opus', 'claude-opus-5-5-extra-bits', 'qwen3:14b']) {
    assert.strictEqual(modelName(id), id.trim(), id);
  }
});

test('modelName: a display name that starts with "Claude " loses that word (backlog #214\'s own words)', () => {
  assert.strictEqual(modelName('Claude Opus 5.5'), 'Opus 5.5');
  assert.strictEqual(modelName('claude  Sonnet 5.5 (1M context)'), 'Sonnet 5.5 (1M context)');
});

test('modelName: no model is null (absence is never a name)', () => {
  for (const v of [null, undefined, '', '   ', 0, 5, {}, [], true]) assert.strictEqual(modelName(v), null, String(v));
});

test('modelName property: any non-blank string gives a non-blank name that never starts with "Claude"', () => {
  fc.assert(fc.property(fc.string({ minLength: 1 }), (s) => {
    const n = modelName(s);
    if (s.trim() === '') return n === null;
    return typeof n === 'string' && n !== '' && !/^claude /i.test(n);
  }));
});
