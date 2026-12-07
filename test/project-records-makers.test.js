'use strict';
/**
 * The two factories main hands app/project-records.js (secretsMaker, layoutStoreMaker), as behaviour. They lived in app/main.js, where
 * only source-text pins could reach them; moved into project-records.js they load under plain node, so the facts those pins stood for
 * are run here: new secrets go under the window's STATE root, older ones under its project root or launch folder stay visible, and a
 * `.claude-custom` that is not a real folder is neither read nor written.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { secretsMaker, layoutStoreMaker } = require('../app/project-records');
const { createStore } = require('../host/store');
const { TREE_NAMES } = require('../app/layout-bridge');
const { tmpDir } = require('./tmp-dir');

// Stands in for Electron safeStorage: reversible, and obviously not real crypto.
const fakeCrypto = () => ({
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
  decryptString: (b) => {
    const raw = Buffer.from(b).toString('utf8');
    if (!raw.startsWith('ENC:')) throw new Error('not encrypted by this cipher');
    return Buffer.from(raw.slice(4), 'base64').toString('utf8');
  },
});
function fakeClipboard() {
  const c = { text: '', writes: [] };
  c.writeText = (t) => { c.text = t; c.writes.push(t); };
  c.readText = () => c.text;
  return c;
}

function rig() {
  const dir = tmpDir('cc-recmk-');
  const clipboard = fakeClipboard();
  const make = secretsMaker({ vaultFile: path.join(dir, 'secrets.enc'), crypto: fakeCrypto(), clipboard });
  const root = path.join(dir, 'proj');
  const win = { stateRoot: path.join(root, 'state'), root, launchCwd: path.join(root, 'dev') };
  const only = (p) => ({ stateRoot: p, root: p, launchCwd: p });     // a window whose three folders are one
  return { make, win, only, clipboard };
}
const labels = (svc) => svc.list().map((e) => e.label).sort();

test('secretsMaker: a new secret goes under the window\'s state root, not its project root or launch folder', () => {
  const { make, win, only } = rig();
  assert.strictEqual(make(win).add({ label: 'new', secret: 's1' }).ok, true);
  assert.deepStrictEqual(labels(make(only(win.stateRoot))), ['new'], 'the state root sees it');
  assert.deepStrictEqual(labels(make(only(win.root))), [], 'the project root alone does not');
  assert.deepStrictEqual(labels(make(only(win.launchCwd))), [], 'the launch folder alone does not');
});

test('secretsMaker: secrets saved under the project root or the launch folder stay visible to the window (scopes)', () => {
  const { make, win, only } = rig();
  make(only(win.root)).add({ label: 'old-root', secret: 's1' });
  make(only(win.launchCwd)).add({ label: 'old-launch', secret: 's2' });
  make(only(path.join(win.root, '..', 'elsewhere'))).add({ label: 'other', secret: 's3' });
  assert.deepStrictEqual(labels(make(win)), ['old-launch', 'old-root']);
});

test('secretsMaker: each call is its own service over its own vault object (one per window)', () => {
  const { make, win } = rig();
  assert.notStrictEqual(make(win), make(win));
});

test('secretsMaker: copy goes through the handed-in clipboard', () => {
  const { make, win, clipboard } = rig();
  const svc = make(win);
  const added = svc.add({ label: 'k', secret: 'hunter2' });
  assert.strictEqual(svc.copy(added.entry.id).ok, true);
  assert.strictEqual(clipboard.readText(), 'hunter2');
});

test('layoutStoreMaker: a real project folder reads and writes its own .claude-custom, the fallback only seeds it', () => {
  const root = tmpDir('cc-recmk-lay-');
  const fallback = createStore({ dir: tmpDir('cc-recmk-fb-') });
  fallback.write(TREE_NAMES.key, { tree: 'GLOBAL' });
  const store = layoutStoreMaker({ fallback, log: () => {} })({ stateRoot: root });
  assert.deepStrictEqual(store.read(TREE_NAMES.key, null), { tree: 'GLOBAL' }, 'nothing of its own yet: the install-wide default');
  store.write(TREE_NAMES.key, { tree: 'MINE' });
  assert.ok(fs.statSync(path.join(root, '.claude-custom')).isDirectory(), 'prepare made the project\'s own folder');
  assert.deepStrictEqual(store.read(TREE_NAMES.key, null), { tree: 'MINE' });
  assert.deepStrictEqual(fallback.read(TREE_NAMES.key, null), { tree: 'GLOBAL' }, 'the install-wide file is untouched');
});

test('layoutStoreMaker: a .claude-custom that is not a real folder is neither read (usable) nor written (prepare)', () => {
  const root = tmpDir('cc-recmk-foreign-');
  fs.writeFileSync(path.join(root, '.claude-custom'), 'not a folder');
  const fallback = createStore({ dir: tmpDir('cc-recmk-fb2-') });
  fallback.write(TREE_NAMES.key, { tree: 'GLOBAL' });
  const logs = [];
  const store = layoutStoreMaker({ fallback, log: (m) => logs.push(m) })({ stateRoot: root });
  assert.strictEqual(store.readState(TREE_NAMES.key).status, 'unreadable', 'not read through, and the default does not stand in');
  assert.throws(() => store.write(TREE_NAMES.key, { tree: 'X' }), /link to somewhere else/);
  assert.strictEqual(fs.readFileSync(path.join(root, '.claude-custom'), 'utf8'), 'not a folder');
});
