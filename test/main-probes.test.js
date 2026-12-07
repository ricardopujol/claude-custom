'use strict';
/**
 * app/main-probes.js: the main process's headless-verification code, moved out of app/main.js. It loads under plain node, so what
 * source pins used to say about it is run here.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { capture, stripFileFor, startVaultProbe, homeProbeApi } = require('../app/main-probes');
const { tmpDir } = require('./tmp-dir');

function quietLog(t) {
  const lines = [];
  t.mock.method(console, 'log', (...a) => lines.push(a.map(String).join(' ')));
  return lines;
}

test('stripFileFor: the strip\'s file sits next to the view\'s', () => {
  assert.strictEqual(stripFileFor('C:/x/shot.png'), 'C:/x/shot.strip.png');
  assert.strictEqual(stripFileFor('C:/x/shot.PNG'), 'C:/x/shot.strip.png');
  assert.strictEqual(stripFileFor('C:/x/shot'), 'C:/x/shot.strip.png');
});

test('capture: an empty image is retried, and the PNG on disk is the one captured', async (t) => {
  const lines = quietLog(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const png = Buffer.from('PNGDATA');
  let calls = 0;
  const wc = { capturePage: async () => { calls++; return { toPNG: () => (calls < 3 ? Buffer.alloc(0) : png) }; } };
  const file = path.join(tmpDir('cc-mprobe-'), 'shot.png');
  const done = capture(wc, file);
  for (let i = 0; i < 2; i++) { await new Promise(setImmediate); t.mock.timers.tick(700); }
  assert.strictEqual(await done, png.length);
  assert.strictEqual(calls, 3);
  assert.deepStrictEqual(fs.readFileSync(file), png);
  assert.strictEqual(lines.filter((l) => /came back empty/.test(l)).length, 2);
});

test('capture: four empty images throw, and nothing is written', async (t) => {
  quietLog(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const wc = { capturePage: async () => ({ toPNG: () => Buffer.alloc(0) }) };
  const file = path.join(tmpDir('cc-mprobe-'), 'shot.png');
  const done = capture(wc, file);
  for (let i = 0; i < 3; i++) { await new Promise(setImmediate); t.mock.timers.tick(700); }
  await assert.rejects(done, /empty image 4 times/);
  assert.strictEqual(fs.existsSync(file), false);
});

test('startVaultProbe: the service is read when the timer fires (registerIpc runs before the launch window\'s record exists)', (t) => {
  const lines = quietLog(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  startVaultProbe({ value: 'hunter2', secretsOf: () => { reads++; return null; }, readClipboard: () => '' });
  assert.strictEqual(reads, 0, 'not read at the call');
  t.mock.timers.tick(2500);
  assert.strictEqual(reads, 1);
  assert.deepStrictEqual(lines, ['[vault-probe] no secret service for the launch window'], 'a missing record is said, not thrown');
});

test('startVaultProbe: it prints booleans and counts only, never the secret, and leaves the entry on disk', (t) => {
  const lines = quietLog(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entries = [];
  let clip = '';
  const secrets = {
    available: () => true,
    add: ({ label, secret }) => { const entry = { id: `e${entries.length}`, label }; entries.push({ ...entry, secret }); return { ok: true, entry }; },
    list: () => entries.map(({ id, label }) => ({ id, label })),
    reveal: (id) => { const e = entries.find((x) => x.id === id); return { ok: true, secret: e.secret }; },
    copy: (id) => { clip = entries.find((x) => x.id === id).secret; return { ok: true }; },
  };
  startVaultProbe({ value: 'hunter2', secretsOf: () => secrets, readClipboard: () => clip });
  t.mock.timers.tick(2500);
  assert.deepStrictEqual(lines, [
    '[vault-probe] available: true', '[vault-probe] stored: true ', '[vault-probe] listed: 1', '[vault-probe] list-leaks: false',
    '[vault-probe] revealed-matches: true', '[vault-probe] clipboard-matches: true', '[vault-probe] left-on-disk: true',
  ]);
  assert.ok(lines.every((l) => !l.includes('hunter2')));
  assert.strictEqual(entries.length, 1, 'not removed');
});

test('homeProbeApi: with no Home window every page action says so, and show() shows Home', async () => {
  let shown = 0;
  const api = homeProbeApi({ homeWindow: { win: () => null, isOpen: () => false, isVisible: () => false }, showHome: () => { shown++; } });
  assert.deepStrictEqual(await api.state(), { open: false, visible: false, focused: false, bounds: null, dom: null });
  assert.deepStrictEqual(await api.type('x'), { ok: false, error: 'Home is not open' });
  assert.deepStrictEqual(await api.navigate('about:blank'), { ok: false, error: 'Home is not open' });
  assert.deepStrictEqual(await api.close(), { ok: false, error: 'Home is not open' });
  assert.deepStrictEqual(await api.dblClick('k', 'open'), { ok: false, error: 'Home is not open' });
  assert.deepStrictEqual(await api.click('k', 'open'), { ok: false, error: 'no such button' });
  assert.deepStrictEqual(await api.show(), { ok: true });
  assert.strictEqual(shown, 1);
});
