'use strict';
/**
 * app/setting-reader.js: "ask main until it answers" for the Style tab's install-wide settings. Run against a fake clock and bridge.
 * The panel's MCP switch and the mod's switch use it with canvasMcpRetryDelay and oneLoop (PR #125 Miguel M3: back off, stop, never
 * stack); the tray, the window chrome and the fonts use the default, every second, forever. test/renderer-canvas-wiring.test.js and
 * friends pin which setting is wired which way.
 */
const test = require('node:test');
const assert = require('node:assert');
const fc = require('fast-check');
const { settingReader } = require('../app/setting-reader');
const { canvasMcpRetryDelay, CANVAS_MCP_MAX_TRIES } = require('../app/style-display');

const flush = () => new Promise((r) => setImmediate(r));

/** A reader over a queue of answers ('throw' rejects), with a fake timer. */
function rig(answers, opts = {}) {
  const timers = []; const asks = []; const applied = [];
  let available = true;
  const reader = settingReader.create({
    available: () => available,
    get: () => { asks.push(timers.length); const a = answers.shift(); return a === 'throw' ? Promise.reject(new Error('x')) : Promise.resolve(a); },
    accept: (v) => typeof v === 'boolean',
    apply: (v) => applied.push(v),
    schedule: (fn, ms) => timers.push({ fn, ms }),
    ...opts,
  });
  return { ...reader, timers, asks, applied, setAvailable: (v) => { available = v; } };
}
const backoff = { delay: canvasMcpRetryDelay, oneLoop: true };

test('M3: the re-read backs off 1 s, 2 s, 4 s ... and gives up after 8 asks', async () => {
  const r = rig(Array(20).fill(null), backoff);
  r.refresh();
  const waits = [];
  for (let i = 0; i < 20; i++) { await flush(); const t = r.timers.shift(); if (!t) break; waits.push(t.ms); t.fn(); }
  assert.deepStrictEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.strictEqual(r.asks.length, 8);
  await flush();
  assert.strictEqual(r.timers.length, 0, 'it stopped');
});

test('M3: a failed save while a loop runs does not stack a second loop; after a boolean answer a new loop may start', async () => {
  const r = rig([null, null, true, null, true], backoff);
  r.refresh();
  await flush();
  r.settle(null);              // a failed save
  r.settle(null);
  assert.strictEqual(r.asks.length, 1, 'no second loop while one is waiting');
  assert.strictEqual(r.timers.length, 1, 'one timer');
  r.timers.shift().fn(); await flush();
  r.timers.shift().fn(); await flush();   // the third ask answers true
  assert.deepStrictEqual(r.applied, [true]);
  r.settle(null); await flush(); // a fresh loop is allowed now
  assert.strictEqual(r.asks.length, 4);
});

test('M3: a rejected read retries the same way', async () => {
  const r = rig(['throw', true], backoff);
  r.refresh(); await flush();
  assert.strictEqual(r.timers[0].ms, 1000);
  r.timers.shift().fn(); await flush();
  assert.deepStrictEqual(r.applied, [true]);
});

test('M3: once a loop gives up, a later refresh starts a fresh one', async () => {
  const r = rig(Array(20).fill(null), backoff);
  r.refresh();
  for (let i = 0; i < 20; i++) { await flush(); const t = r.timers.shift(); if (!t) break; t.fn(); }
  await flush();
  r.refresh(); await flush();
  assert.strictEqual(r.asks.length, CANVAS_MCP_MAX_TRIES + 1);
});

test('refresh takes no counter from its caller: `.catch(reader.refresh)` hands it an Error and the loop still starts at 1 s, once (PR #283 Miguel S2)', async () => {
  const r = rig(Array(20).fill(null), backoff);
  await Promise.reject(new Error('save failed')).catch(r.refresh);
  r.refresh(3);                // a number from a caller is no attempt either: the loop is waiting, so no second one
  assert.strictEqual(r.asks.length, 1, 'one loop');
  const waits = [];
  for (let i = 0; i < 20; i++) { await flush(); const t = r.timers.shift(); if (!t) break; waits.push(t.ms); t.fn(); }
  assert.deepStrictEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.strictEqual(r.asks.length, CANVAS_MCP_MAX_TRIES);
});

test('the default asks again every second, forever, and never guards: each refresh is its own loop', async () => {
  const r = rig(Array(30).fill(null));
  r.refresh();
  for (let i = 0; i < 25; i++) { await flush(); const t = r.timers.shift(); assert.ok(t, `ask ${i + 1} scheduled another`); assert.strictEqual(t.ms, 1000); t.fn(); }
  await flush();
  const before = r.asks.length;
  r.refresh(); r.refresh();
  assert.strictEqual(r.asks.length, before + 2, 'no single-loop guard');
});

test('the default retries a rejected read every second too', async () => {
  const r = rig(['throw', 'throw', false]);
  r.refresh(); await flush();
  r.timers.shift().fn(); await flush();
  assert.strictEqual(r.timers[0].ms, 1000);
  r.timers.shift().fn(); await flush();
  assert.deepStrictEqual(r.applied, [false]);
  assert.strictEqual(r.timers.length, 0, 'an accepted answer stops asking');
});

test('settle applies an accepted save and re-reads anything else; nothing is asked while the bridge is missing', async () => {
  const r = rig([true]);
  r.settle(false);
  assert.deepStrictEqual(r.applied, [false]);
  assert.strictEqual(r.asks.length, 0, 'an accepted save is not re-read');
  r.setAvailable(false);
  r.settle(null); r.refresh();
  assert.strictEqual(r.asks.length, 0, 'no bridge, no ask');
  r.setAvailable(true);
  r.settle(null); await flush();
  assert.deepStrictEqual(r.applied, [false, true]);
});

test('property: with the back-off, any run of answers asks at most 8 times, and applies exactly the first accepted answer', async () => {
  const answerArb = fc.oneof(fc.boolean(), fc.constant(null), fc.constant('throw'), fc.constant(0), fc.constant({}));
  await fc.assert(fc.asyncProperty(fc.array(answerArb, { maxLength: 12 }), async (answers) => {
    const r = rig([...answers], backoff);
    r.refresh();
    for (let i = 0; i < 20; i++) { await flush(); const t = r.timers.shift(); if (!t) break; t.fn(); }
    await flush();
    const firstOk = answers.slice(0, CANVAS_MCP_MAX_TRIES).findIndex((a) => typeof a === 'boolean');
    assert.ok(r.asks.length <= CANVAS_MCP_MAX_TRIES);
    assert.deepStrictEqual(r.applied, firstOk === -1 ? [] : [answers[firstOk]]);
    assert.strictEqual(r.asks.length, firstOk === -1 ? CANVAS_MCP_MAX_TRIES : firstOk + 1);
  }), { numRuns: 100 });
});

test('the page loads the reader before renderer.js, and reads the five settings through it', () => {
  const fs = require('fs');
  const path = require('path');
  const { rendererSource } = require('./renderer-source');
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'renderer.html'), 'utf8');
  const at = (f) => html.indexOf(`<script src="./${f}"></script>`);
  assert.ok(at('setting-reader.js') !== -1 && at('setting-reader.js') < at('renderer.js'));
  const js = rendererSource();
  for (const name of ['canvasMcpSetting', 'ccModSetting', 'traySetting', 'chromeSetting', 'fontSetting']) {
    assert.match(js, new RegExp(`^const ${name} = window\\.settingReader\\.create\\(\\{`, 'm'), name);
  }
  const fonts = js.slice(js.indexOf('const fontSetting = '), js.indexOf('\n});', js.indexOf('const fontSetting = ')));
  assert.match(fonts, /accept: \(r\) => !!r && \(r\.status === 'ok' \|\| r\.status === 'missing' \|\| r\.status === 'corrupt'\),/,
    'unreadable (a transient lock) is no answer: ask again');
  assert.match(fonts, /apply: \(r\) => takeFontSettings\(r\.settings\),/);
  assert.match(js, /else fontSetting\.refresh\(\); \}\)\s*\.catch\(\(\) => fontSetting\.refresh\(\)\);/, 'a failed font save re-reads');
});

test('loaded as plain scripts in one scope, setting-reader.js and dock-probe.js publish their one name on window', () => {
  // The renderer reaches both through `window.` (CLAUDE.md, "Traps", the first one): only a vm run sees the browser branch.
  const fs = require('fs');
  const path = require('path');
  const vm = require('node:vm');
  const ctx = vm.createContext({});
  ctx.window = ctx;
  for (const f of ['setting-reader.js', 'dock-probe.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', f), 'utf8'), ctx, { filename: f });
  }
  assert.strictEqual(typeof ctx.settingReader.create, 'function');
  assert.strictEqual(typeof ctx.dockProbe.install, 'function');
  assert.strictEqual(ctx.__dockProbe, undefined, 'loading the driver installs nothing: renderer.js calls install() on a ?probe=1 page');
});
