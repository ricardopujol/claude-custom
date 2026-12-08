'use strict';
/**
 * app/attach-hint.js (#239; PR #273 Miguel G1 + Y2, Dexter F1): the ports the ▾ menu's Open named, held by a project window PER FOLDER until
 * the port choice for a tab on that folder takes its own hint once. A later tab on the same folder (after the host ended and its ephemeral
 * port was reused) walks as usual, and a tab on another folder never sees it.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createAttachHint } = require('../app/attach-hint');
const { samePath, normPath } = require('../host/project-layout');
const { resolvePort, portForCwd } = require('../host/port-for-project');

const mk = () => createAttachHint({ keyOf: normPath });

test('a hint is taken once, by a tab on its folder, then cleared', () => {
  const h = mk();
  h.set('C:/p/loose', 65059);
  assert.strictEqual(h.take('C:/p/loose'), 65059);
  assert.strictEqual(h.take('C:/p/loose'), null, 'consumed: a second ask walks as usual');
});

test('a tab on another folder neither takes nor clears it', () => {
  const h = mk();
  h.set('C:/p/feat-a', 65059);
  assert.strictEqual(h.take('C:/p/dev'), null);
  assert.strictEqual(h.take('C:/p/feat-a'), 65059);
});

test('the folder is matched as a path, not as a string', () => {
  const h = mk();
  h.set('C:\\P\\Loose\\', 65059);
  assert.ok(samePath('C:\\P\\Loose\\', 'c:/p/loose'));
  assert.strictEqual(h.take('c:/p/loose'), 65059);
});

test('Dexter F1: each folder keeps its own hint; a newer Open on the same folder replaces only that folder\'s', () => {
  const h = mk();
  h.set('C:/p/dev', 51000);
  h.set('C:/p/wt-a', 51001);
  h.set('C:/p/wt-a', 51002);
  assert.strictEqual(h.take('C:/p/wt-a'), 51002);
  assert.strictEqual(h.take('C:/p/dev'), 51000, 'a set on wt-a never cleared dev\'s');
});

test('a bad port or folder sets nothing and clears nothing', () => {
  const h = mk();
  h.set('C:/p/b', 65002);
  for (const [cwd, port] of [['C:/p/c', null], ['C:/p/c', 0], ['C:/p/c', 65536], ['C:/p/c', '65003'], ['', 65003], [null, 65003], ['C:/p/b', null]]) {
    h.set(cwd, port);
  }
  assert.strictEqual(h.take('C:/p/c'), null, 'no bad set took hold');
  assert.strictEqual(h.take('C:/p/b'), 65002, 'and none cleared the good one');
});

test('no hint, or no folder asked: null', () => {
  const h = mk();
  assert.strictEqual(h.take('C:/p/a'), null);
  h.set('C:/p/a', 65001);
  assert.strictEqual(h.take(undefined), null);
  assert.strictEqual(h.take('C:/p/a'), 65001);
});

// Dexter F1's counterexample, through the real resolvePort: project P, H2 serves dev on 51000 and H3 serves wt-a on 51001, both outside
// 7700-7799. Open H2 made the window; Open H3 then hints wt-a. The wt-a tab must attach to H3, never spawn H4 on its derived port.
test('Dexter F1: two out-of-range hosts of one project: each tab attaches to its own, no second host', async () => {
  const dev = 'C:/p/dev';
  const wtA = 'C:/p/wt-a';
  const hosts = { 51000: { cwd: dev }, 51001: { cwd: wtA } };
  const occupantAt = (port) => hosts[port] || null;
  const h = mk();
  h.set(dev, 51000);                      // Open H2: the new window
  const a = await resolvePort({ cwd: dev, occupantAt, hint: h.take(dev) });
  assert.deepStrictEqual(a, { port: 51000, action: 'attach' });
  // attachIfRunning on wt-a before its Open: no hint of its own, so nothing is taken and the walk finds nothing in range
  const early = await resolvePort({ cwd: wtA, occupantAt, hint: h.take(wtA) });
  assert.deepStrictEqual(early, { port: portForCwd(wtA), action: 'spawn' });
  h.set(wtA, 51001);                      // Open H3: the existing window
  const b = await resolvePort({ cwd: wtA, occupantAt, hint: h.take(wtA) });
  assert.deepStrictEqual(b, { port: 51001, action: 'attach' });
});
