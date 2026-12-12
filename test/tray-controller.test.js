'use strict';
// The tray's effects (app/tray-controller.js) with Electron faked: the Tray is made once, the image and tooltip follow the
// cues, a click goes to the oldest cue, the menu is built fresh at the moment it opens.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { createTrayController, LAST_READ_MAX_AGE_MS } = require('../app/tray-controller');

class FakeTray extends EventEmitter {
  constructor(image) {
    super();
    FakeTray.made.push(this);
    this.images = [image];
    this.tooltips = [];
    this.destroyed = false;
    this.popups = [];
  }
  setImage(i) { this.images.push(i); }
  setToolTip(t) { this.tooltips.push(t); }
  destroy() { this.destroyed = true; }
  popUpContextMenu(menu) { this.popups.push(menu); }
}
FakeTray.made = [];

function setup(over = {}) {
  FakeTray.made = [];
  const log = [];
  const state = { tabs: [], windows: null, lastUsed: 'A', settings: { trayIcon: true, minimiseOnClose: false, startMinimised: false }, hidden: false, time: 1000, background: { items: [], footer: null } };
  const rendered = [];
  const built = [];
  const deps = {
    Tray: FakeTray,
    Menu: { buildFromTemplate: (t) => { built.push(t); return { template: t }; } },
    nativeImage: { createFromBitmap: (buf, o) => ({ buf, o }) },
    renderIcon: (text) => { rendered.push(text); return { width: 32, height: 32, bgra: Buffer.from(text || '-') }; },
    getSettings: () => state.settings,
    // one window A unless a test lists its own (single-instance PR 3: the tray speaks for every window of the process)
    windows: () => state.windows || [{ root: 'A', label: 'alpha', tabs: state.tabs }],
    lastUsed: () => state.lastUsed,
    isHidden: () => state.hidden,
    background: async () => state.background,
    now: () => state.time,
    actions: {
      focusWindow: (root, key) => log.push(['focus', root, key]), openBackground: o => log.push(['open', o]),
      stopBackground: r => log.push(['stop', r]), hideAll: () => log.push(['hide']), showAll: () => log.push(['show']),
      setStartMinimised: on => log.push(['start', on]), quit: () => log.push(['quit']),
    },
    log: () => {},
    ...over,
  };
  const c = createTrayController(deps);
  return { c, state, log, rendered, built };
}
const tab = (key, status) => ({ key, status });

test('the Tray is created once, however many times it is synced', () => {
  const { c } = setup();
  c.sync(); c.sync(); c.sync();
  assert.strictEqual(FakeTray.made.length, 1);
  assert.strictEqual(c.state().exists, true);
});

test('with the tray icon switched off no Tray is made, and switching it off later destroys it', () => {
  const { c, state } = setup();
  state.settings = { ...state.settings, trayIcon: false };
  c.sync();
  assert.strictEqual(FakeTray.made.length, 0);
  state.settings = { ...state.settings, trayIcon: true };
  c.sync();
  assert.strictEqual(FakeTray.made.length, 1);
  state.settings = { ...state.settings, trayIcon: false };
  c.sync();
  assert.strictEqual(FakeTray.made[0].destroyed, true);
  assert.strictEqual(c.state().exists, false);
  state.settings = { ...state.settings, trayIcon: true };
  c.sync();
  assert.strictEqual(FakeTray.made.length, 2, 'switched back on: a new one');
});

test('a Tray that cannot be made (no tray area) leaves the app running and says why', () => {
  const lines = [];
  const { c } = setup({ Tray: class { constructor() { throw new Error('no tray here'); } }, log: m => lines.push(m) });
  assert.doesNotThrow(() => c.sync());
  assert.strictEqual(c.state().exists, false);
  assert.ok(lines.some(l => /no tray here/.test(l)));
});

test('the tooltip and image follow the count; an unchanged count touches nothing', () => {
  const { c, state, rendered } = setup();
  state.tabs = [tab('a', null), tab('b', null), tab('c', null)];
  c.sync();
  const t = FakeTray.made[0];
  assert.strictEqual(c.state().tooltip, 'Jiandu · 1 window · 3 sessions');
  assert.strictEqual(c.state().badge, '');
  state.tabs = [tab('a', null), tab('b', { needsInput: true }), tab('c', null)];
  c.sync();
  assert.strictEqual(c.state().tooltip, 'Jiandu · 1 window · 3 sessions · 1 needs you');
  assert.strictEqual(c.state().badge, '1');
  const images = t.images.length;
  const tips = t.tooltips.length;
  c.sync(); c.sync();
  assert.strictEqual(t.images.length, images);
  assert.strictEqual(t.tooltips.length, tips);
  state.tabs = [tab('a', { finished: true }), tab('b', { needsInput: true }), tab('c', null)];
  c.sync();
  assert.strictEqual(c.state().badge, '2');
  state.tabs = [tab('a', null), tab('b', null), tab('c', null)];
  c.sync();
  assert.strictEqual(c.state().badge, '', 'plain icon at 0');
});

test('the badge is 9+ beyond nine', () => {
  const { c, state } = setup();
  state.tabs = Array.from({ length: 12 }, (_, i) => tab('k' + i, { finished: true }));
  c.sync();
  assert.strictEqual(c.state().badge, '9+');
  assert.match(c.state().tooltip, /12 need you$/);
});

test('an image is drawn once per badge text and reused', () => {
  const { c, state, rendered } = setup();
  for (let i = 0; i < 3; i++) {
    state.tabs = [tab('a', { finished: true })]; c.sync();
    state.tabs = [tab('a', null)]; c.sync();
  }
  assert.deepStrictEqual(rendered, ['', '1']);
});

test('the image is handed to Electron as a 2x bitmap of the size drawn', () => {
  const { c } = setup();
  c.sync();
  const img = FakeTray.made[0].images[0];
  assert.strictEqual(img.o.width, 32);
  assert.strictEqual(img.o.height, 32);
  assert.strictEqual(img.o.scaleFactor, 2);
});

test('left click: the tab that has waited longest, then the window; with no cue, just the window', () => {
  const { c, state, log } = setup();
  state.tabs = [tab('a', null), tab('b', null)];
  c.sync();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log.splice(0), [['focus', 'A', null]], 'no cue: the window used last');
  state.time = 2000; state.tabs = [tab('a', null), tab('b', { finished: true })]; c.sync();
  state.time = 3000; state.tabs = [tab('a', { needsInput: true }), tab('b', { finished: true })]; c.sync();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log.splice(0), [['focus', 'A', 'b']], 'b was first');
});

test('a cue that cleared and came back is young again', () => {
  const { c, state, log } = setup();
  state.time = 1; state.tabs = [tab('a', { finished: true }), tab('b', { finished: true })]; c.sync();
  state.time = 2; state.tabs = [tab('b', { finished: true })]; c.sync();
  state.time = 3; state.tabs = [tab('a', { finished: true }), tab('b', { finished: true })]; c.sync();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log.splice(0), [['focus', 'A', 'b']]);
});

test('right click: the menu is built at that moment from the live state, and popped up', async () => {
  const { c, state, built } = setup();
  state.tabs = [tab('a', { needsInput: true })];
  c.sync();
  state.hidden = true;
  state.background = { items: [{ label: 'x', open: null, stop: true, row: { windows: 0, port: 9 } }], footer: null };
  FakeTray.made[0].emit('right-click');
  await new Promise(r => setImmediate(r));
  assert.strictEqual(built.length, 1);
  const labels = built[0].filter(x => x.type !== 'separator').map(x => x.label);
  assert.deepStrictEqual(labels, ['alpha  ·  1 tab  ·  needs you', 'Sessions with no window', 'x', 'Show all windows', 'Start minimised to tray', 'Quit Jiandu']);
  assert.strictEqual(FakeTray.made[0].popups.length, 1);
});

test('right click: a background list that fails still opens the menu, without the windowless rows', async () => {
  const { c, built } = setup({ background: async () => { throw new Error('ps failed'); } });
  c.sync();
  FakeTray.made[0].emit('right-click');
  await new Promise(r => setImmediate(r));
  assert.strictEqual(built.length, 1);
  assert.strictEqual(FakeTray.made[0].popups.length, 1);
});

// fix/tray-menu-speed: the background list costs two powershell.exe runs (7.7-9.2 s measured on Raider, 2026-11-28), so the menu opens
// from the last read and the read is refreshed after it.
const xRow = { items: [{ label: 'x', open: null, stop: true, row: { windows: 0, port: 9 } }], footer: null };
const labelsOf = (t) => t.filter(x => x.type !== 'separator').map(x => x.label);

// lastBackground() -> { model, at, failed }: the kept list (host/shared-read.js latest()), made a model now. state.time is 1000.
const kept = (model, over = {}) => ({ model, at: 1000, failed: false, ...over });
const yRow = { items: [{ label: 'y', open: null, stop: true, row: { windows: 0, port: 8 } }], footer: null };
const tick = () => new Promise(r => setImmediate(r));

test('right click with a recent read kept: the menu opens at once from it, without waiting for a new read', async () => {
  let reads = 0;
  const never = new Promise(() => {});
  const { c, built } = setup({ lastBackground: () => kept(xRow), background: () => { reads++; return never; } });
  c.sync();
  reads = 0;
  FakeTray.made[0].emit('right-click');
  await tick();
  assert.strictEqual(built.length, 1, 'shown while the new read still runs');
  assert.ok(labelsOf(built[0]).includes('x'), 'the windowless rows of the kept read');
  assert.strictEqual(FakeTray.made[0].popups.length, 1);
  assert.strictEqual(reads, 1, 'and a new read was started for the next time');
});

test('right click with nothing read yet: the menu waits for the read, as before', async () => {
  const { c, built } = setup({ lastBackground: () => null, background: async () => xRow });
  c.sync();
  FakeTray.made[0].emit('right-click');
  await tick();
  assert.strictEqual(built.length, 1);
  assert.ok(labelsOf(built[0]).includes('x'));
});

// PR #267 Miguel Y2: the kept list has an age limit (LAST_READ_MAX_AGE_MS, 60 s: a default for Ricardo's open question).
test('the kept list is used up to its age limit; at the limit or past it the menu waits for a new read', async () => {
  for (const [age, from] of [[0, 'x'], [LAST_READ_MAX_AGE_MS - 1, 'x'], [LAST_READ_MAX_AGE_MS, 'y'], [LAST_READ_MAX_AGE_MS * 10, 'y']]) {
    const { c, state, built } = setup({ lastBackground: () => kept(xRow, { at: 1000 }), background: async () => yRow });
    c.sync();
    state.time = 1000 + age;
    FakeTray.made[0].emit('right-click');
    await tick();
    const labels = labelsOf(built[0]);
    assert.ok(labels.includes(from) && !labels.includes(from === 'x' ? 'y' : 'x'), `age ${age} ms: the menu is from ${from === 'x' ? 'the kept list' : 'a new read'}`);
  }
});

test('a kept list whose last read failed, or with no time, or from the future (a clock set back), is not used: the menu waits', async () => {
  for (const over of [{ failed: true }, { at: null }, { at: undefined }, { at: '1000' }, { at: NaN }, { at: 5000 }]) {
    const { c, built } = setup({ lastBackground: () => kept(xRow, over), background: async () => yRow });
    c.sync();
    FakeTray.made[0].emit('right-click');
    await tick();
    assert.ok(labelsOf(built[0]).includes('y') && !labelsOf(built[0]).includes('x'), JSON.stringify(over));
  }
});

test('the tray starts a read when it is made, so the first right click finds one', () => {
  let reads = 0;
  const { c } = setup({ lastBackground: () => null, background: async () => { reads++; return xRow; } });
  c.sync(); c.sync(); c.sync();
  assert.strictEqual(reads, 1, 'once, when the Tray is made; not at every sync');
});

test('an older wiring with no kept list (no lastBackground) starts no read when the Tray is made', () => {
  let reads = 0;
  const { c } = setup({ background: async () => { reads++; return xRow; } });
  c.sync();
  assert.strictEqual(reads, 0);
});

test('a refresh that fails after the menu opened from the kept list is logged, never unhandled', async () => {
  const lines = [];
  let fail;
  const failing = new Promise((_, rej) => { fail = rej; });
  const { c, built } = setup({ lastBackground: () => kept(xRow), background: () => failing, log: m => lines.push(m) });
  c.sync();
  FakeTray.made[0].emit('right-click');
  await tick();
  assert.strictEqual(built.length, 1, 'built before the read failed');
  assert.ok(labelsOf(built[0]).includes('x'), 'from the kept list');
  fail(new Error('ps failed'));
  await tick();
  assert.ok(lines.some(l => /could not list background sessions: ps failed/.test(l)));
});

test('a lastBackground that throws is logged as such, and the menu waits for the read', async () => {
  const lines = [];
  const { c, built } = setup({ lastBackground: () => { throw new Error('bad cache'); }, background: async () => xRow, log: m => lines.push(m) });
  c.sync();
  FakeTray.made[0].emit('right-click');
  await tick();
  assert.ok(labelsOf(built[0]).includes('x'));
  assert.ok(lines.some(l => /could not read the kept background list: bad cache/.test(l)), JSON.stringify(lines));
});

// PR #267 Dexter 2: "Stopped is its own answer: the row is gone from the next list" (app/background-actions.js).
test('a Stop from the menu that ended the session tells backgroundStopped(row); a cancelled or kept one does not', async () => {
  for (const [outcome, told] of [['stopped', true], ['gone', true], ['cancelled', false], ['kept', false], ['failed', false]]) {
    const stopped = [];
    const { c, built } = setup({
      lastBackground: () => kept(xRow), background: () => new Promise(() => {}), backgroundStopped: (row) => stopped.push(row),
      actions: { stopBackground: async () => ({ outcome }), hideAll() {}, showAll() {}, setStartMinimised() {}, quit() {}, focusWindow() {}, openBackground() {} },
    });
    c.sync();
    FakeTray.made[0].emit('right-click');
    await tick();
    built[0].find(x => x.label === 'x').submenu.find(x => /^Stop/.test(x.label)).click();
    await tick();
    assert.deepStrictEqual(stopped, told ? [{ windows: 0, port: 9 }] : [], outcome);
  }
});

test('a stopBackground that throws or rejects is logged, and nothing is forgotten', async () => {
  for (const stop of [() => { throw new Error('sync no'); }, async () => { throw new Error('async no'); }]) {
    const lines = [];
    const stopped = [];
    const { c, built } = setup({
      lastBackground: () => kept(xRow), background: () => new Promise(() => {}), backgroundStopped: (row) => stopped.push(row), log: m => lines.push(m),
      actions: { stopBackground: stop, hideAll() {}, showAll() {}, setStartMinimised() {}, quit() {}, focusWindow() {}, openBackground() {} },
    });
    c.sync();
    FakeTray.made[0].emit('right-click');
    await tick();
    assert.doesNotThrow(() => built[0].find(x => x.label === 'x').submenu.find(x => /^Stop/.test(x.label)).click());
    await tick();
    assert.deepStrictEqual(stopped, []);
    assert.ok(lines.some(l => /tray: Stop failed: (sync|async) no/.test(l)), JSON.stringify(lines));
  }
});

test('with the real shared read: after a Stop from the menu, the next menu has no row for it, even from a read started before', async () => {
  const { createSharedRead } = require('../host/shared-read');
  let resolveRead;
  const reads = [Promise.resolve(xRow), new Promise((r) => { resolveRead = r; }), Promise.resolve({ items: [], footer: null })];
  const shared = createSharedRead({ read: () => reads.shift(), now: () => 1000 });
  const without = (m, row) => ({ ...m, items: m.items.filter((it) => !(it.row && it.row.port === row.port)) });
  const { c, built } = setup({
    background: () => shared.refresh(),
    lastBackground: () => { const l = shared.latest(); return l ? { model: l.value, at: l.at, failed: l.failed } : null; },
    backgroundStopped: (row) => { shared.forget((m) => without(m, row)); shared.refresh({ fresh: true }).catch(() => {}); },
    actions: { stopBackground: async () => ({ outcome: 'stopped' }), hideAll() {}, showAll() {}, setStartMinimised() {}, quit() {}, focusWindow() {}, openBackground() {} },
  });
  c.sync();                                         // the Tray's first read: x
  await tick();
  FakeTray.made[0].emit('right-click');             // opens from x; starts read 2 (it still sees x)
  await tick();
  assert.ok(labelsOf(built[0]).includes('x'));
  built[0].find(x => x.label === 'x').submenu.find(x => /^Stop/.test(x.label)).click();
  await tick();
  FakeTray.made[0].emit('right-click');             // before read 2 lands
  await tick();
  assert.ok(!labelsOf(built[1]).includes('x'), 'not in the kept list');
  resolveRead(xRow);                                // read 2 lands: it started before the stop
  await tick(); await tick();
  FakeTray.made[0].emit('right-click');
  await tick();
  assert.ok(!labelsOf(built[2]).includes('x'), 'not from the read that started before the stop');
});

test('the menu rows reach the actions', async () => {
  const { c, state, built, log } = setup();
  state.settings = { ...state.settings, startMinimised: true };
  c.sync();
  FakeTray.made[0].emit('right-click');
  await new Promise(r => setImmediate(r));
  const t = built[0];
  t.find(x => x.label === 'Hide all windows').click();
  t.find(x => x.label === 'Start minimised to tray').click({ checked: false });
  t.find(x => x.label === 'Quit Jiandu').click();
  assert.deepStrictEqual(log, [['hide'], ['start', false], ['quit']]);
  assert.strictEqual(t.find(x => x.label === 'Start minimised to tray').checked, true, 'it shows what the file says');
});

test('destroy: the Tray goes, and a later sync after destroy does not bring it back', () => {
  const { c } = setup();
  c.sync();
  c.destroy();
  assert.strictEqual(FakeTray.made[0].destroyed, true);
  c.sync();
  assert.strictEqual(FakeTray.made.length, 1);
});

test('state().image tells a probe what the Tray shows: a digest of the pixels that changes with the badge', () => {
  const imgs = (buf, o) => ({ buf, o, toBitmap: () => buf, getSize: () => ({ width: o.width, height: o.height }) });
  const { c, state } = setup({ nativeImage: { createFromBitmap: imgs } });
  c.sync();
  const plain = c.state().image;
  assert.deepStrictEqual(plain.size, { width: 32, height: 32 });
  assert.match(plain.sha1, /^[0-9a-f]{40}$/);
  state.tabs = [tab('a', { finished: true })];
  c.sync();
  assert.notStrictEqual(c.state().image.sha1, plain.sha1);
  assert.strictEqual(c.image().buf.toString(), '1');
  state.tabs = [];
  c.sync();
  assert.strictEqual(c.state().image.sha1, plain.sha1, 'back to the plain icon at 0');
});

test('state().image is null where the image cannot be read, and with no Tray', () => {
  const { c, state } = setup();
  assert.strictEqual(c.state().image, null);
  c.sync();
  assert.strictEqual(c.state().image, null, 'a fake image with no toBitmap');
  state.settings = { ...state.settings, trayIcon: false };
  c.sync();
  assert.strictEqual(c.image(), null);
});

// ---- single-instance PR 3 step 9: one tray controller for the process ------------------------------------------------------------

test('PR 3: the tooltip and badge sum every window: windows, sessions (tabs) and who needs you', () => {
  const { c, state } = setup();
  state.windows = [
    { root: 'A', label: 'alpha', tabs: [tab('develop', { needsInput: true }), tab('feat-a', null)] },
    { root: 'B', label: 'beta', tabs: [tab('develop', { finished: true }), tab('x', null), tab('y', null)] },
  ];
  c.sync();
  assert.strictEqual(c.state().tooltip, 'Jiandu · 2 windows · 5 sessions · 2 need you');
  assert.strictEqual(c.state().badge, '2');
  assert.strictEqual(c.state().windows, 2);
});

test('PR 3: a left click with cues in two windows goes to the oldest; with none, to the window used last', () => {
  const { c, state, log } = setup();
  state.windows = [{ root: 'A', label: 'a', tabs: [tab('develop', null)] }, { root: 'B', label: 'b', tabs: [tab('develop', null)] }];
  state.lastUsed = 'B';
  c.sync();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log.splice(0), [['focus', 'B', null]]);
  state.time = 10; state.windows[1].tabs = [tab('develop', { finished: true })]; c.sync();
  state.time = 20; state.windows[0].tabs = [tab('develop', { needsInput: true })]; c.sync();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log.splice(0), [['focus', 'B', 'develop']], 'B\'s develop waited longer than A\'s (a develop tab is in every project)');
});

test('PR 3: a row click calls focusWindow(root, waitingKey): that window, and the tab waiting in it', async () => {
  const { c, state, built, log } = setup();
  state.windows = [{ root: 'A', label: 'a', tabs: [tab('develop', null)] }, { root: 'B', label: 'b', tabs: [tab('k1', null), tab('k2', { finished: true })] }];
  c.sync();
  FakeTray.made[0].emit('right-click');
  await new Promise(r => setImmediate(r));
  const t = built[0];
  t.find((x) => /^b  ·/.test(x.label)).click();
  t.find((x) => /^a  ·/.test(x.label)).click();
  assert.deepStrictEqual(log, [['focus', 'B', 'k2'], ['focus', 'A', null]]);
});

test('PR 3: a closed window\'s cues are forgotten (its oldest cue is never the click target)', () => {
  const { c, state, log } = setup();
  state.time = 1;
  state.windows = [{ root: 'A', label: 'a', tabs: [tab('develop', { finished: true })] }, { root: 'B', label: 'b', tabs: [tab('develop', null)] }];
  c.sync();
  state.time = 2; state.windows[1].tabs = [tab('develop', { finished: true })]; c.sync();
  state.windows = [state.windows[1]];                  // A closed
  c.sync();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log.splice(0), [['focus', 'B', 'develop']]);
  assert.deepStrictEqual(c.state().cues, [{ root: 'B', key: 'develop' }]);
});

test('Jiandu Home: with actions.showHome the menu starts with Home, and a left click with no window to go to shows Home', async () => {
  const homeLog = [];
  const actions = { focusWindow: (r, k) => homeLog.push(['focus', r, k]), openBackground: () => {}, stopBackground: () => {},
    hideAll: () => {}, showAll: () => {}, setStartMinimised: () => {}, quit: () => {}, showHome: () => homeLog.push(['home']) };
  const withHome = setup({ actions });
  withHome.state.windows = [];
  withHome.state.lastUsed = null;
  withHome.c.sync();
  const t = await withHome.c.template();
  assert.strictEqual(t[0].label, 'Home');
  t[0].click();
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(homeLog, [['home'], ['home']]);
});

test('Jiandu Home: without actions.showHome (an older wiring) there is no Home row, and a click with no window does nothing', async () => {
  const { c, state, log } = setup();
  state.windows = [];
  state.lastUsed = null;
  c.sync();
  assert.notStrictEqual((await c.template())[0].label, 'Home');
  FakeTray.made[0].emit('click');
  assert.deepStrictEqual(log, []);
});
