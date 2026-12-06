'use strict';
/**
 * app/attach-hint.js (#239, PR #273 Miguel G1 + Y2): the port the ▾ menu's Open named, held by a project window until ONE port choice
 * for a tab on that folder takes it. A consume-once hint: a later tab on the same folder (after the host ended and its ephemeral port
 * was reused) walks as usual, and a tab on another folder never sees it.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createAttachHint } = require('../app/attach-hint');
const { samePath } = require('../host/project-layout');

test('a hint is taken once, by a tab on its folder, then cleared', () => {
  const h = createAttachHint({ samePath });
  h.set('C:/p/loose', 65059);
  assert.strictEqual(h.take('C:/p/loose'), 65059);
  assert.strictEqual(h.take('C:/p/loose'), null, 'consumed: a second ask walks as usual');
});

test('a tab on another folder neither takes nor clears it', () => {
  const h = createAttachHint({ samePath });
  h.set('C:/p/feat-a', 65059);
  assert.strictEqual(h.take('C:/p/dev'), null);
  assert.strictEqual(h.take('C:/p/feat-a'), 65059);
});

test('the folder is matched as a path, not as a string', () => {
  const h = createAttachHint({ samePath });
  h.set('C:\\P\\Loose\\', 65059);
  assert.strictEqual(h.take('c:/p/loose'), 65059);
});

test('a newer set replaces the older hint; a bad port or folder sets nothing (and clears nothing)', () => {
  const h = createAttachHint({ samePath });
  h.set('C:/p/a', 65001);
  h.set('C:/p/b', 65002);
  assert.strictEqual(h.take('C:/p/a'), null);
  for (const [cwd, port] of [['C:/p/c', null], ['C:/p/c', 0], ['C:/p/c', 65536], ['C:/p/c', '65003'], ['', 65003], [null, 65003]]) {
    h.set(cwd, port);
  }
  assert.strictEqual(h.take('C:/p/c'), null, 'no bad set took hold');
  assert.strictEqual(h.take('C:/p/b'), 65002, 'and none cleared the good one');
});

test('no hint, or no folder asked: null', () => {
  const h = createAttachHint({ samePath });
  assert.strictEqual(h.take('C:/p/a'), null);
  h.set('C:/p/a', 65001);
  assert.strictEqual(h.take(undefined), null);
  assert.strictEqual(h.take('C:/p/a'), 65001);
});
