'use strict';
/**
 * The tray icon's wiring (BACKLOG #119 A8), pinned as source text like test/main-shell-wiring.test.js: app/main.js requires
 * Electron and cannot be loaded here. The rules are tested in test/tray-model.test.js, the effects in
 * test/tray-controller.test.js; these pin that main hands them the real things and keeps the rules that cost something:
 *
 *   - the Tray is made ONCE (one controller), by startTray, and never in a probe window that isn't the tray's own probe
 *   - closing hides ONLY through hidesOnClose (off by default), and a quit always closes
 *   - "Start minimised" shows nothing only when startsHidden says so (the icon is on)
 *   - "Stop that session" is the ▾ menu's own Stop (it asks), never a direct stopHost
 *   - Quit is the app's own quit, with its watchdog
 */
const test = require('node:test');
const { rendererSource } = require('./renderer-source');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mainProcessSource, bodyAt } = require('./main-source');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
const MAIN = strip(mainProcessSource());

const bodyOf = (re) => {
  const at = MAIN.search(re);
  assert.ok(at !== -1, 'must exist: ' + re);
  return bodyAt(MAIN, at);   // brace-matched: some of these functions moved into app/project-window.js and are indented there
};

test('main makes the one Tray through the controller, in startTray, called once from whenReady', () => {
  assert.strictEqual((MAIN.match(/createTrayController\(/g) || []).length, 1);
  assert.strictEqual((MAIN.match(/new Tray\(/g) || []).length, 0, 'the Tray is made in app/tray-controller.js only');
  assert.strictEqual((MAIN.match(/^\s+startTray\(\);/gm) || []).length, 1);
  assert.match(MAIN, /Tray, Menu, nativeImage, renderIcon: renderTrayIcon/);
});

test('a probe window has no tray (a killed Electron leaves a ghost icon) unless it is the tray probe', () => {
  assert.match(MAIN, /const TRAY_ON = !PROBE_PORT \|\| process\.env\.CLAUDE_CUSTOM_TRAY_PROBE === '1';/);
  assert.match(bodyOf(/function startTray\(\)/), /if \(!TRAY_ON\) return;/);
  // PR 3 step 7: the start's word decides (startHiddenFor), and without TRAY_ON it is never hidden (test/project-window.test.js)
  assert.match(MAIN, /const startHidden = startHiddenFor\(\{ show, trayOn: TRAY_ON, settings: readTraySettings\(uiStore\) \}\);/);
});

test('close hides to the tray only through hidesOnClose, ahead of the unsaved-text guard, and a quit closes', () => {
  const close = MAIN.slice(MAIN.indexOf("win.on('close'"), MAIN.indexOf("win.on('closed'"));
  const hide = close.indexOf('if (hidesOnClose(');      // `if (`: Jiandu Home's window (app/main.js) calls hidesOnClose too
  assert.ok(hide !== -1);
  assert.ok(hide < close.indexOf('closeGuarded ||'), 'the hide decision comes first: hiding loses nothing, so no question');
  assert.match(close, /const tray = getTray\(\);\s*if \(hidesOnClose\(\{ settings: readTraySettings\(uiStore\), trayExists: !!tray && tray\.state\(\)\.exists, quitting: isQuitting\(\) \}\)\)/);
  assert.match(close, /e\.preventDefault\(\);\s*win\.hide\(\);/);
  // PR 3: one before-quit handler, the quit gate first (test/single-instance-wiring.test.js pins the whole body)
  assert.match(MAIN, /if \(quitGate\.onBeforeQuit\(e\)\) return;[\s\S]{0,400}?markRecordClean\(\);\s*quitting = true;/);
  // PR 3: a session end is also a clean quit for the crash-restore record (sessionEnded)
  assert.match(MAIN, /win\.on\('session-end', \(\) => \{ setQuitting\(true\); sessionEnded\(\); \}\);/);
});

test('start minimised: the window is created without being shown, only when startsHidden says so', () => {
  assert.match(MAIN, /show: !startHidden,/);
  // the check is each window's own, made right after the window exists (single-instance PR 2: the lifecycle's afterStart; the tray itself is made before any window)
  assert.match(MAIN, /afterStart: \(pw\) => \{[\s\S]*?trayController && !trayController\.state\(\)\.exists && w && !w\.isDestroyed\(\) && !w\.isVisible\(\)\) pw\.focusWindow\(\);/,
    'no icon could be made: the hidden window is shown, never left unreachable');
});

test('the tray\'s "hidden" is any window hidden, as hideAll and showAll act on every window (PR #256 Dexter 6)', () => {
  // Jiandu Home is one of those windows (PR #263 Dexter 7, the open question's default)
  assert.match(MAIN, /isHidden: \(\) => anyWindowHidden\(\[\.\.\.registry\.list\(\)\.map\(\(p\) => p\.win\), \.\.\.\(homeWindow\.isOpen\(\) \? \[homeWindow\.win\(\)\] : \[\]\)\]\),/);
});

test('the tray follows the shell and goes with the app', () => {
  assert.match(bodyOf(/function onShellChanged\(/), /const tray = getTray\(\);\s*if \(tray\) tray\.sync\(\);/);
  assert.match(MAIN, /app\.on\('will-quit', \(\) => \{ if \(trayController\) trayController\.destroy\(\);/);
  assert.match(MAIN, /registerTrayHandlers\(\{ ipcMain, store: uiStore, isSender: isTabView,/, 'the switches answer this window\'s views only');
});

test('the menu actions: Stop is the ▾ menu\'s own (it asks), Quit is app.quit, Hide hides, Show is focusWindow', () => {
  const actions = bodyOf(/function startTray\(\)/);
  // single-instance PR 3: one tray for every window. Stop's question sits on the session's project window when open, else the window used last
  assert.match(actions, /const w = \(p && registry\.get\(p\.root\)\) \|\| registry\.lastUsed\(\);\s*if \(!w\) return null;\s*w\.focusWindow\(\);\s*return w\.backgroundActions\.stop\(row\)/);
  assert.doesNotMatch(actions, /trayWindow\(\)/, 'no window is "the" tray\'s any more');
  assert.match(actions, /focusWindow: \(root, key\) => \{ const w = registry\.get\(root\); if \(!w\) return; if \(key && w\.tabShell\) w\.tabShell\.select\(key\); w\.focusWindow\(\); \}/);
  assert.match(actions, /windows: \(\) => registry\.list\(\)\.map\(/);
  assert.match(actions, /lastUsed: \(\) => \{ const w = registry\.lastUsed\(\);/);
  assert.match(actions, /background: \(\) => appBackgroundModel\(\),/);
  assert.doesNotMatch(actions, /stopHost\(/);
  assert.match(actions, /quit: \(\) => app\.quit\(\),/);
  assert.match(actions, /hideAll: \(\) => \{ registry\.forEach\(\(p\) => \{ const w = p\.win; if \(w && !w\.isDestroyed\(\)\) w\.hide\(\); \}\); const h = homeWindow\.win\(\); if \(h\) h\.hide\(\); \}/);
  assert.match(actions, /showAll: \(\) => \{ if \(homeWindow\.isOpen\(\)\) homeWindow\.show\(\); registry\.forEach\(\(p\) => p\.focusWindow\(\)\); \}/);
  // Open on a session with no window: a window in this process (DESIGN_TABS_SESSIONS.md 3.4), through main's one open
  assert.match(actions, /openBackground: \(o\) => \(o && typeof o\.cwd === 'string' \? openProject\(\{ cwd: o\.cwd, port: o\.port, show: 'shown' \}\) : undefined\),/);
  assert.match(actions, /setStartMinimised: on => \{ writeTraySetting\(uiStore, 'startMinimised', on === true\); \}/);
});

test('Quit from the tray: the one quit question brings a hidden dirty window up first (Miguel Y1, now the quit gate\'s)', () => {
  // PR 3: the tray only asks to quit; the gate's question sits on the dirty window used last, focused (shown) first
  assert.match(bodyOf(/function startTray\(\)/), /quit: \(\) => app\.quit\(\),/);
  assert.match(MAIN, /const parent = dirtyParent\(\);\s*if \(parent\) parent\.focusWindow\(\);/);
});

test('a cancelled close puts quitting back, so close-to-tray keeps working (Miguel Y2)', () => {
  const close = MAIN.slice(MAIN.indexOf("win.on('close'"), MAIN.indexOf("win.on('closed'"));
  // PR 3: through main's quitCancelled(), which sets quitting = false (pinned in test/single-instance-wiring.test.js)
  assert.match(close, /closeGuarded = true; win\.close\(\); \}[\s\S]{0,300}else quitCancelled\(\);/);
  // quitCancelled is app/app-lifecycle.js's: setQuitting(false) first (behaviour-tested there), through main's setter
  assert.match(MAIN, /const quitCancelled = \(\) => appLifecycle\.quitCancelled\(\);/);
  assert.match(MAIN, /setQuitting: \(v\) => \{ quitting = v; \},/);
});

test('will-quit destroys the tray FIRST, so a throwing sampler stop cannot leave a ghost icon (Miguel S1)', () => {
  assert.match(MAIN, /app\.on\('will-quit', \(\) => \{ if \(trayController\) trayController\.destroy\(\); if \(resourceSampler\) resourceSampler\.stop\(\);/);
});

test('the preload and the Style tab: the DESIRED state goes out, the saved answer comes back', () => {
  const preload = read('app/preload.js');
  assert.match(preload, /get: \(\) => ipcRenderer\.invoke\('tray:getSettings'\)/);
  assert.match(preload, /set: \(key, on\) => ipcRenderer\.invoke\('tray:setSetting', key, on\)/);
  const JS = rendererSource();
  assert.match(JS, /id="style-tray-icon"/);
  assert.match(JS, /id="style-tray-close"/);
  assert.match(JS, /tray\.set\('trayIcon', trayIconBox\.checked\)/);
  assert.match(JS, /tray\.set\('minimiseOnClose', trayCloseBox\.checked\)/);
  assert.match(JS, /^traySetting\.refresh\(\);/m);
  assert.match(JS, /\.then\(traySetting\.settle\)\.catch\(\(\) => traySetting\.refresh\(\)\)/);
  const at = JS.indexOf('const traySetting = window.settingReader.create({');
  assert.ok(at !== -1);
  const refresh = JS.slice(at, JS.indexOf('\n});', at));
  assert.match(refresh, /accept: \(s\) => !!s && typeof s === 'object',/, 'a null answer asks again, never reads as OFF');
  assert.match(refresh, /apply: applyTraySettings,/);
});

test('found by a probe run: main imports menuModel, which appBackgroundModel calls (the tray said "menuModel is not defined" and listed no windowless session)', () => {
  // PR #265 Dexter R2-1: the call moved into backgroundModelOf(list), which Home's Stop also uses on a list it read itself
  // fix/tray-menu-speed: through the one shared read of the list (host/shared-read.js)
  // `opts`: { fresh } for an ask made after a Stop (PR #267 Dexter 1)
  assert.match(MAIN, /async function appBackgroundModel\(opts\) \{ return backgroundModelOf\(await sharedBackground\.refresh\(opts\)\); \}/);
  assert.match(bodyOf(/function backgroundModelOf\(list\)/), /return menuModel\(list, \{ now: Date\.now\(\), tabsByPort, projectRoot: null \}\);/);
  // main.js ALONE (this file's MAIN also holds app/project-window.js, which has its own import)
  assert.match(require('./main-source').mainOnly(), /^const \{ menuModel \} = require\('\.\/background-menu'\);/m);
});

test('fix/tray-menu-speed: ONE shared read of the list for the tray and Home\'s cards; the menu opens from the last one at once', () => {
  const only = require('./main-source').mainOnly();
  assert.strictEqual((only.match(/createSharedRead\(/g) || []).length, 1, 'one shared read for the process');
  assert.match(MAIN, /const sharedBackground = createSharedRead\(\{ read: \(\) => listBackground\(\) \}\);/);
  // the kept read's LIST, made a model now (the tab ports are this moment's, so a session that got a tab since is not "windowless"),
  // with the time it landed and whether the last read failed: the tray's age limit reads them (PR #267 Miguel Y2)
  assert.match(MAIN, /function lastBackgroundModel\(\) \{ const l = sharedBackground\.latest\(\); return l \? \{ model: backgroundModelOf\(l\.value\), at: l\.at, failed: l\.failed \} : null; \}/);
  const tray = bodyOf(/function startTray\(\)/);
  assert.match(tray, /lastBackground: \(\) => lastBackgroundModel\(\),/);
  // PR #267 Dexter 2: a Stop from the menu that ended a session drops its row from the kept list, and a read that starts after it follows
  assert.match(tray, /backgroundStopped: \(row\) => \{ sharedBackground\.forget\(\(list\) => withoutHost\(list, row\)\); sharedBackground\.refresh\(\{ fresh: true \}\)\.catch\(\(\) => \{\}\); \},/);
  assert.match(require('./main-source').mainOnly(), /const \{ listBackgroundHosts, installsBeside, identitiesIn, withoutHost \} = require\('\.\.\/host\/background-hosts'\);/);
  // the tray's Stop hands back the outcome (the controller tells backgroundStopped only on an ended session)
  assert.match(tray, /w\.focusWindow\(\);\s*return w\.backgroundActions\.stop\(row\)\.catch\(\(\) => null\);/);
  // Home's cards read through it (homeSessionRows -> sharedBackground.refresh, PR #269: sessionFacts on the shared list), so their read
  // and the tray's are one; a forced Home refresh (after a Stop) asks it fresh, never the read in flight (PR #267 Dexter 1, Miguel Y1)
  assert.match(MAIN, /async function homeSessionRows\(opts\) \{ return sessionFacts\(await sharedBackground\.refresh\(opts\), backgroundModelOf, windowlessItems\); \}/);
  assert.match(MAIN, /windowless: \(\{ force \} = \{\}\) => homeSessionRows\(\{ fresh: force === true \}\),/);
  // Home's Stop decides on a list it reads NOW (with its own `verified`), never a kept one
  assert.match(MAIN, /readList: \(\) => listBackground\(\),/);
});
