'use strict';
/**
 * app/main.js as the tab shell (PR 2), pinned as source text -- main.js
 * requires Electron and cannot be loaded here. The decisions it delegates are
 * tested in test/tab-shell.test.js; these pin that the wiring keeps the rules
 * that cost something:
 *
 *   - EVERY ipcMain channel is gated. Tab-page channels on "one of this
 *     window's tab views"; the strip's on the window's own webContents. A
 *     handler that answers anyone is not a boundary.
 *   - The host is spawned through hostEnv, never an inline env: one tab's
 *     token or port must not reach another's host.
 *   - The bridges that used to compare with `win.webContents` are handed the
 *     tab-view predicate (the window's own webContents is now the strip).
 *   - git is run with LC_ALL=C and a 5 s timeout, and the probe driver does
 *     nothing without its env var.
 *
 * Repo-scanning, so deliberately NOT in Stryker's command.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mainProcessSource, bodyAt } = require('./main-source');

const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
// The main process is two files since the per-project state moved into app/project-window.js: read both (test/main-source.js),
// CRLF-normalised (app/main.js has CRLF on a core.autocrlf checkout), so a pin never passes on a subset of the code.
const MAIN = mainProcessSource({ strip: true });

// A function's braced body, its end found by brace matching (some of these functions are indented now, inside app/project-window.js's
// factory, so a column-0 closing brace would overrun into the rest of the file). A missing start or end FAILS instead of reading to EOF.
const topLevelBody = (at) => {
  assert.ok(at !== -1, 'the function must exist');
  return bodyAt(MAIN, at);
};

// A slice from `at` up to the next `end` marker. A missing start or end FAILS instead of reading to EOF.
const sliceTo = (at, end) => {
  assert.ok(at !== -1, 'the slice must start somewhere');
  const stop = MAIN.indexOf(end, at);
  assert.ok(stop !== -1, 'the slice must end at ' + JSON.stringify(end));
  return MAIN.slice(at, stop);
};

const channelsIn = (src) => [...src.matchAll(/ipcMain\.(on|handle)\(\s*'([^']+)'/g)]
  .map(m => ({ kind: m[1], name: m[2], at: m.index }));
const channels = channelsIn(MAIN);

// The text of ONE registration's call, so the gate check reads only that
// handler. Miguel, PR #75 M3: a fixed window after each registration let an
// ungated handler pass whenever the NEXT one was gated.
function callText(src, at) {
  const open = src.indexOf('(', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      // Skip the string, so a ')' inside one doesn't end the call early.
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error(`unbalanced ipcMain call at ${at}`);
}

/** The channels in `src` whose own call text lacks `gate`. */
function ungated(src, gate, filter = () => true) {
  return channelsIn(src).filter(filter).filter(c => !gate.test(callText(src, c.at))).map(c => c.name);
}

test('the gate check reads each handler alone: an ungated handler right before a gated one is caught', () => {
  const src = [
    "ipcMain.handle('a:open', (e) => doIt());",
    "ipcMain.handle('a:shut', (e) => (fromWindow(e) ? done() : null));",
    "ipcMain.on('a:str', (e, s) => say(')' + s));",
    "ipcMain.on('a:ok', (e) => { if (!isTabView(e.sender)) return; go(); });",
  ].join('\n');
  assert.deepStrictEqual(ungated(src, /isTabView\(|fromWindow\(/), ['a:open', 'a:str']);
});

test('the scan finds the channels this file registers', () => {
  const names = channels.map(c => c.name);
  for (const n of ['strip:select', 'strip:close', 'strip:stop', 'strip:contextMenu', 'strip:background', 'tab:status', 'tab:close', 'tab:goTo', 'tab:selectFolder',
    'tab:raise', 'attention', 'secrets:list', 'secrets:melt', 'look:setDim',
    // the Git drawer (Enhancement #46)
    'tab:states', 'tab:typeMerged', 'tab:typed']) {
    assert.ok(names.includes(n), `${n} must be registered`);
  }
});

test('the accent reaches the strip: a tab reports it, main validates and pushes the selected tab\'s (#64)', () => {
  assert.ok(channels.some(c => c.name === 'tab:accent'), 'tab:accent must be registered');
  const at = channels.find(c => c.name === 'tab:accent').at;
  const handler = callText(MAIN, at);
  assert.match(handler, /isTabView\(e\.sender\)/);
  assert.match(handler, /stripAccent\.report\(e\.sender, hex\)/, 'only a #rrggbb is kept (app/strip-accent.js)');
  assert.match(handler, /pushStripAccent\(\)/);
  assert.match(MAIN, /stripAccent\.show\(sel\.webContents\)/, 'the strip gets the SELECTED tab\'s own accent, never the last one sent');
  // The strip hears it on selection changes and on a reload of its page, not only when a tab reports.
  const apply = MAIN.slice(MAIN.indexOf('function applySelection'), MAIN.indexOf('function openBranchForm'));
  assert.match(apply, /pushStripAccent\(\)/);
  assert.match(MAIN, /win\.webContents\.send\('strip-accent', lastStripAccent\)/);
});

test('every strip channel is gated on the window\'s own page, and only they', () => {
  assert.deepStrictEqual(ungated(MAIN, /fromStrip\(e\)/, c => c.name.startsWith('strip:')), []);
  for (const c of channels.filter(x => !x.name.startsWith('strip:'))) {
    assert.doesNotMatch(callText(MAIN, c.at), /fromStrip\(/, `${c.name} is a tab channel and must not be gated on the strip`);
  }
});

test('every other channel is gated on "one of this window\'s tab views"', () => {
  // secretsFor(e) IS a gate: its definition below is `fromWindow(event) ? <that window's service> : null`, and every secrets:* handler answers a refusal on null
  assert.match(MAIN, /const secretsFor = \(event\) => \(fromWindow\(event\) \? projectRecords\.secretsOf\(viewOwner\(event\.sender\)\) : null\);/);
  // tabOf(e.sender) IS a gate too (El Gordo 11): its definition is the isTabView check first, and null for any other sender; every site
  // refuses on null (behaviour: test/tab-ipc-trust.test.js)
  assert.match(MAIN, /const tabOf = \(sender\) => \(isTabView\(sender\) \? viewOwner\(sender\)\.tabShell\.tabForSender\(sender\) : null\);/);
  assert.deepStrictEqual(ungated(MAIN, /isTabView\(|fromWindow\(|secretsFor\(|tabOf\(e\.sender\)/, c => !c.name.startsWith('strip:') && !c.name.startsWith('home:')), []);
  // Jiandu Home's two channels are its page's alone: gated on the Home window's own webContents (app/home-window.js isSender)
  assert.deepStrictEqual(ungated(MAIN, /homeWindow\.isSender\(/, c => c.name.startsWith('home:')), []);
});

test('nothing compares a sender to the window\'s own webContents except the strip gate', () => {
  const uses = [...MAIN.matchAll(/sender\s*===\s*[^;\n]*webContents/g)].map(m => m[0]);
  assert.strictEqual(uses.length, 1, `only fromStrip may: ${uses.join(' | ')}`);
  assert.match(MAIN, /const isStrip = \(sender\) => [^\n]*sender === win\.webContents/);
  assert.match(MAIN, /const fromStrip = \(event\) => stripOwner\(event\) !== null;/);
  assert.match(MAIN, /function stripOwner\(event\) \{ return registry\.stripOwner\(event\); \}/);
  assert.match(require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'project-registry.js'), 'utf8'), /find\(\(p\) => p\.isStrip\(s\)\)/);
  assert.match(MAIN, /const isTabView = \(sender\) => viewOwner\(sender\) !== null;/, 'the gates stay boolean: every bridge requires isSender(...) === true');
});

test('the bridges that took `win` are handed the tab-view predicate', () => {
  assert.match(MAIN, /registerClipboardHandlers\(\{[^}]*isSender: isTabView[^}]*\}\)/);
  assert.match(MAIN, /registerFavouriteHandlers\(\{[^}]*isSender: isTabView[^}]*\}\)/);
  assert.match(MAIN, /registerAvatarHandlers\(\{[^}]*isSender: isTabView[^}]*send: pushToAll[^}]*\}\)/);
  assert.match(MAIN, /watchImagesEnabled\(\{[\s\S]*?send: pushToAll/);
  // Layout pass L2: the window-chrome settings, the same shape.
  assert.match(MAIN, /registerChromeHandlers\(\{[^}]*isSender: isTabView[^}]*send: pushToAll[^}]*\}\)/);
  assert.match(MAIN, /watchChromeSettings\(\{[\s\S]*?send: pushToAll[\s\S]*?`\$\{CHROME_KEY\}\.json`/);
  // #34: the background video's play inputs (minimised, hidden, on battery), pushed to every view.
  // single-instance PR 2: registered once; each window is watched (`playback.watch(pw.win, pushToProject(pw))`), the channel answers the asking page's own window
  assert.match(MAIN, /playback = registerPlaybackHandlers\(\{ ipcMain, powerMonitor, isSender: isTabView, winOf: /);
  assert.match(MAIN, /playback\.watch\(pw\.win, pushToProject\(pw\)\)/);
});

test('the window-wide broadcasts reach EVERY tab view', () => {
  assert.match(MAIN, /forEachView\(\(v\) => v\.webContents\.send\('window-focus'/);
  assert.match(MAIN, /forEachView\(\(v\) => v\.webContents\.send\('attention-cue'/);
  assert.match(MAIN, /const \{ pushToAll, pushToProject \} = createPushers\(registry\);/, 'install-wide settings reach every window; a project\'s own state only its own (app/push-targets.js)');
});

test('the per-window constants are gone: the port, token and cwd belong to a tab', () => {
  assert.doesNotMatch(MAIN, /\bPROJECT_CWD\b/);
  assert.doesNotMatch(MAIN, /\bSESSION_TOKEN\b/);
  assert.doesNotMatch(MAIN, /^let PORT\b/m);
  assert.match(MAIN, /function tokenForRunningHost\(port\)/);
  assert.match(MAIN, /async function chooseHostPort\(tab\)/);
  assert.match(MAIN, /function spawnHost\(tab, port, token\)/);
});

test('a host is spawned through hostEnv, never an inline environment', () => {
  const at = MAIN.indexOf('function spawnHost(');
  const body = topLevelBody(at);
  assert.match(body, /env: hostEnv\(process\.env, \{ cwd: tab\.cwd, port, token, project: HOST_PROJECT, side: tab\.side === true, shell: tab\.shell === true \}\)/);
  assert.doesNotMatch(body, /\.\.\.process\.env/);
  assert.doesNotMatch(body, /ELECTRON_RUN_AS_NODE/);
  assert.match(body, /detached: true/);
});

test('PR 3: Open from the ▾ menu on another project\'s session opens its window in THIS process (no attach-only spawn, no second tray)', () => {
  assert.strictEqual(MAIN.indexOf('spawnWindow'), -1, 'the attach-only spawn is gone from the menu\'s Open');
  const at = MAIN.indexOf('createBackgroundActions({');
  const body = MAIN.slice(at, MAIN.indexOf('confirmStop:', at));
  assert.match(body, /openProject: \(\{ cwd, port \}\) => openProject\(\{ cwd, port, show: 'shown' \}\),/);
  assert.doesNotMatch(body, /attachEnv|spawn\(/);
});

test('an attach-only window (Open from ▾) never spawns: it refuses and says why (Dexter, PR 2 F2)', () => {
  const at = MAIN.indexOf('async function chooseHostPort(');
  const body = MAIN.slice(at, MAIN.indexOf('function spawnHost(', at));
  assert.match(body, /attachOnlyDecision\(decideAttach\(\{/);
  assert.match(body, /attachOnlyRefusal = decision/);
  const start = MAIN.indexOf("const launched = await startProject(LAUNCH_CWD, { launch: true, show: 'setting' });");   // PR 3: read as `launched`
  assert.ok(start !== -1, 'main opens the launch window and reads what came back');
  const after = MAIN.slice(start, start + 1500);
  assert.match(after, /if \(launchWindow\.attachOnlyRefusal\)/);
  assert.match(after, /attachOnlyText\(launchWindow\.attachOnlyRefusal\)/);
  assert.match(after, /app\.exit\(1\)/);
});

test('explicitPort, occupantAt, isHostListening and waitForHost survive', () => {
  for (const f of ['function explicitPort()', 'async function occupantAt(port)', 'function isHostListening(port)',
    'async function waitForHost(port']) assert.ok(MAIN.includes(f), f);
});

test('CLAUDE_CUSTOM_PORT keeps a window single-tab, so every existing probe works unchanged', () => {
  assert.match(MAIN, /const MODE = \(PROJECT && PROJECT\.kind === 'container' && EXPLICIT_PORT === null\) \? 'tabs' : 'single'/);
  assert.match(MAIN, /if \(MODE === 'tabs'\) timers\.startPoll\(/);   // the window's own guarded timer (app/window-timers.js), cleared by dispose()
});

test('the worktree list runs with LC_ALL=C and a 5 s timeout, from dev', () => {
  const at = MAIN.indexOf('function listWorktrees()');
  const body = topLevelBody(at);
  assert.match(body, /'worktree', 'list', '--porcelain'/);
  assert.match(body, /LC_ALL: 'C'/);
  assert.match(body, /timeout: 5000/);
  assert.match(body, /'-C', HOST_PROJECT\.dev/);
});

test('the poller runs every 3 s', () => {
  assert.match(MAIN, /const POLL_MS = 3000/);
  // #40: each poll re-reads the tab marks first, so another window's mark shows by the next one.
  assert.match(MAIN, /timers\.startPoll\(POLL_MS, \(\) => \{ reloadMarks\(\); return tabShell\.poll\(\); \}\)/);
});

test('the probe driver does nothing without its env var, and only listens locally', () => {
  assert.match(MAIN, /const PROBE_PORT = Number\(process\.env\.CLAUDE_CUSTOM_TABS_PROBE\) \|\| 0/);
  // single-instance PR 2: one server for the process (app/probe-driver.js), started only under a probe port; the window offers its api
  assert.match(MAIN, /function startProbe\(\) \{\s*if \(!PROBE_PORT\) return;\s*startProbeServer\(\{/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'app', 'probe-driver.js'), 'utf8'), /server\.listen\(port, '127\.0\.0\.1'/);
  assert.match(MAIN, /if \(PROBE_PORT\) \{\r?\n\s+probeConfirms\.push\(\{ label: tab\.branch \|\| projectLabel\(tab\.cwd\), reason, unsaved \}\);\r?\n\s+return reason === '';/,
    'the confirm is auto-yes only under the driver, and only for a close that had no reason to ask');
});

test('a hand close asks first, every time', () => {
  assert.match(MAIN, /dialog\.showMessageBox\(win, \{/);
  assert.match(MAIN, /message: `End the session in \$\{label\}\?`/);
  // the detail line is app/reader-unsaved.js closeDetail: 'The folder stays.' plus the reader's unsaved file (#50)
  assert.match(MAIN, /detail: closeDetail\(\{ reason, unsaved \}\)/);
});

test('#77: Ctrl+click reaches the shell as ifSafe, only when the strip sent exactly true; the reason rides into the confirm', () => {
  assert.match(MAIN, /ipcMain\.on\('strip:close', \(e, key, ifSafe\)/);
  assert.match(MAIN, /ipcMain\.on\('strip:stop', \(e, key\) => \{\s*if \(!fromStrip\(e\) \|\| typeof key !== 'string'\) return;\s*stripOwner\(e\)\.closeTabFlow\(key, \{ stop: true \}\);/, 'Stop is its own gated channel');
  assert.match(MAIN, /stripOwner\(e\)\.closeTabFlow\(key, \{ ifSafe: ifSafe === true \}\)/);
  assert.match(MAIN, /tabShell\.closeTab\(key, \{ ifSafe, stop \}\)/);
  assert.match(MAIN, /async function confirmClose\(tab, \{ reason = '' \} = \{\}\)/);
  assert.match(MAIN, /safety: \{ facts: \(folder\) => readCloseFacts\(folder\), readerUnsaved: \(tab\) => readerUnsaved\.pathFor\(tab\.key\) \}/);
  assert.match(MAIN, /occupancy: \{ claims: \(\) => occupancyService\.current\(\), known: \(folder\) => occupancyService\.known\(folder\) \}/,
    'a Ctrl+click close asks the service whether it could look (#77 D2)');
  // the context menu and the plain x stay plain
  assert.match(MAIN, /label: 'Close tab', enabled: st\.close, click: \(\) => closeTabFlow\(key\)/);
});

test('there is NO application menu bar: it is nulled once, before the window, and never set', () => {
  const calls = MAIN.match(/Menu\.setApplicationMenu\([^)]*\)/g) || [];
  assert.deepStrictEqual(calls, ['Menu.setApplicationMenu(null)']);
  // the window is made by start() inside startProject (single-instance PR 2), and the bar is removed before the first one
  assert.match(MAIN, /Menu\.setApplicationMenu\(null\);\s*registerIpc\(\);[\s\S]*?await startProject\(LAUNCH_CWD, \{ launch: true, show: 'setting' \}\)/,
    'the bar is removed before the window is created');
  assert.doesNotMatch(MAIN, /buildAppMenu|accelerator:/);
});

test('override and close live in the right-click popup only', () => {
  const at = MAIN.indexOf("ipcMain.on('strip:contextMenu'");
  const handler = MAIN.slice(at, MAIN.indexOf("ipcMain.on('strip:plus'", at));
  const body = MAIN.slice(MAIN.indexOf('function tabMenuTemplate('), MAIN.indexOf('let win = null;'));
  assert.match(body, /label: 'Allow a second session here'/);
  assert.match(body, /label: 'Close tab'/);
  assert.match(handler, /Menu\.buildFromTemplate\(p\.tabMenuTemplate\(key\)\)\.popup\(\{ window: p\.win \}\);/, 'the popup is that template');
});

test('the shortcuts are registered on the strip AND on every tab view, and only shortcutFor decides', () => {
  assert.match(MAIN, /registerShortcuts\(win\.webContents\)/);
  assert.match(MAIN, /const wc = view\.webContents;\s*registerShortcuts\(wc\);/);
  const at = MAIN.indexOf('function registerShortcuts');
  const body = MAIN.slice(at, at + 900);
  assert.match(body, /shortcutFor\(input\)/);
  assert.match(body, /if \(!action \|\| !shortcutWillAct\(action, tabShell\)\) return;\s*event\.preventDefault\(\)/);
});

test('the raise flashes the frame as well as focusing (Windows may refuse to hand focus over)', () => {
  const at = MAIN.indexOf("ipcMain.on('tab:raise'");
  const body = MAIN.slice(at, at + 260);
  assert.match(body, /tabShell\.raise\(e\.sender\)/);
  assert.match(body, /flashFrame\(true\)/);
});

test('setCue drives the taskbar flash from cueFlash, and focus stops it (BACKLOG #117)', () => {
  const at = MAIN.indexOf('function setCue(on)');
  const body = MAIN.slice(at, at + 400);
  assert.match(body, /cueFlash\(cueOn, !!on, focused\)/);
  assert.match(body, /win\.flashFrame\(flash\)/);
  assert.ok(body.indexOf('cueFlash(') < body.indexOf('cueOn = !!on'), 'the previous state must be read before it is overwritten');
  assert.match(MAIN, /require\('\.\/cue-flash'\)/);
  const f = MAIN.indexOf("win.on('focus'");
  assert.match(MAIN.slice(f, f + 300), /flashFrame\(false\)/);
});

test('the screenshot path captures the SELECTED view and the strip beside it', () => {
  assert.match(MAIN, /capture\(sel\.webContents, outFile\)/);
  assert.match(MAIN, /capture\(pw\.win\.webContents, stripFileFor\(outFile\)\)/);   // app/project-window-probe.js reads the window through `pw`
  // the capture and the strip's file name live in app/main-probes.js (behaviour: test/main-probes.test.js)
  assert.match(MAIN, /const \{ capture, stripFileFor, startVaultProbe, homeProbeApi \} = require\('\.\/main-probes'\);/);
});

test('the notification click goes to the tab that raised it', () => {
  // ...through the holder (app/toast-holder.js), which keeps the toast alive until clicked (#145).
  assert.match(MAIN, /onClick: clickFor\(registry\),/, 'the click goes to the window recorded when the toast was shown');
  assert.match(MAIN, /toasts\.show\(surfaces\.toast, \{ sender: event\.sender, owner \}\)/);
  assert.doesNotMatch(MAIN, /new Notification\(/);
});

test('each tab view is shown only when selected and laid out below the strip', () => {
  assert.match(MAIN, /const STRIP_HEIGHT = 34/);
  // ...and not while the branch form's issue list is open (#119 A6): the strip page draws it over that area.
  assert.match(MAIN, /const shows = tab\.key === snapshot\.selectedKey && !pickerOpen;\s*tab\.view\.setVisible\(shows\)/);
  assert.match(MAIN, /const pickerOpen = !!\(snapshot\.create && snapshot\.create\.picker === true\)/);
  // Below the strip -- unless focus mode lifts it over the strip (layout pass L1, #1),
  // which a frameless window doesn't (Dexter L2 #3; the rule is viewTop's, unit-tested).
  assert.match(MAIN, /const top = viewTop\(\{ focusMode, frameless: windowFrameless, stripHeight: STRIP_HEIGHT \}\);/);
  assert.match(MAIN, /for \(const ev of \['resize'/);
});

test('every tab view is created with context isolation on and node integration off', () => {
  const at = MAIN.indexOf('function createTabView(');
  const body = topLevelBody(at);
  // the preferences live in app/tab-view-prefs.js, shared with the probes that stand a tab page up (PR #224, Miguel I4)
  assert.match(body, /tabViewWebPreferences\(path\.join\(__dirname, 'preload\.js'\)\)/);
  const prefs = require('../app/tab-view-prefs').tabViewWebPreferences('x.js');
  assert.strictEqual(prefs.contextIsolation, true);
  assert.strictEqual(prefs.nodeIntegration, false);
  assert.strictEqual(prefs.preload, 'x.js');
  const win = MAIN.slice(MAIN.indexOf('function createWindow('), MAIN.indexOf('function createWindow(') + 900);
  assert.match(win, /preload: path\.join\(__dirname, 'preload-strip\.js'\)/);
  assert.match(win, /contextIsolation: true/);
  assert.match(win, /nodeIntegration: false/);
});

test('the tab view learns its mode from the shell', () => {
  assert.match(MAIN, /tabmode: tabShell\.tabmodeOf\(tab\)/);
});

test('only the headless paths switch native occlusion tracking off (an occluded window captures EMPTY)', () => {
  assert.match(MAIN, /if \(process\.env\.CLAUDE_CUSTOM_SCREENSHOT \|\| PROBE_PORT\) \{\s*app\.commandLine\.appendSwitch\('disable-features', 'CalculateNativeWinOcclusion'\);/);
  assert.strictEqual((MAIN.match(/CalculateNativeWinOcclusion/g) || []).length, 1);
});

test('F4 (Dexter, PR #75): applySelection focuses by view IDENTITY via focusStep, not by a changed selection key', () => {
  const start = MAIN.indexOf('function applySelection(');
  assert.ok(start !== -1);
  const body = bodyAt(MAIN, start);
  assert.ok(/focusStep\(\s*lastFocusedView\s*,/.test(body), 'applySelection must ask focusStep');
  assert.ok(/lastFocusedView\s*=\s*\w+\.lastFocused/.test(body),
    'and keep what focusStep says holds the keyboard, including null (R2-4)');
  assert.ok(!/selectedKey\s*!==\s*lastSelectedKey/.test(body),
    'a key that has not changed says nothing about whether its NEW view has the keyboard');
  assert.ok(/\.webContents\.focus\(\)/.test(body), 'and it must actually focus the view');
});

test('R2-4 (Dexter, PR #75): the strip page taking focus means no view has the keyboard', () => {
  assert.match(MAIN, /win\.webContents\.on\('focus',\s*\(\)\s*=>\s*\{?\s*lastFocusedView\s*=\s*null/);
});

test('F4: the window-focus path records which view it focused, so applySelection does not repeat it', () => {
  // single-instance PR 2 (S3): ONE focusSelected({ evenWithField }) serves the window's focus event and the indexing overlay's leave / close-list
  const i = MAIN.indexOf('function focusSelected({ evenWithField = false } = {})');
  assert.ok(i !== -1);
  const body = bodyAt(MAIN, i);
  assert.ok(/lastFocusedView\s*=/.test(body));
  assert.match(body, /if \(indexFieldFocused && !evenWithField\) return;/, 'coming back to the window keeps a half-typed note\'s keyboard, unless the field is being left');
  assert.match(MAIN, /win\.on\('focus', \(\) => \{[\s\S]*?focusSelected\(\);/, 'the window\'s focus event asks plainly');
  assert.match(MAIN, /focusSelected: \(\) => pw\.focusSelected\(\{ evenWithField: true \}\)/, 'the overlay\'s leave and close-list ask with evenWithField');
  assert.doesNotMatch(MAIN, /focusSelectedView/, 'the second copy is gone');
});

// --- PR 3 -------------------------------------------------------------------------

test('PR 3: the shell gets the marker reader, the three-answer probe and the contract scripts', () => {
  const at = MAIN.indexOf('tabShell = createShell({');
  const call = sliceTo(at, '\n    });');   // inside startServices() in app/project-window.js
  assert.match(call, /marker: readMergedMarker/);
  assert.match(call, /probe: \(port\) => probePort\(port\)/);
  assert.match(call, /ops: createOps\(\{ dir: scriptsDir\(process\.env\) \}\)/);
  assert.doesNotMatch(call, /isListening/);
});

test('PR 3: the + channels exist and are the strip page’s alone', () => {
  for (const name of ['strip:plus', 'strip:create', 'strip:cancelCreate']) {
    const c = channels.find(x => x.name === name);
    assert.ok(c, name);
    assert.match(callText(MAIN, c.at), /fromStrip\(e\)/, name);
  }
});

test('L2 #28: the window-button channels exist and are the strip page’s alone', () => {
  for (const name of ['strip:winMinimize', 'strip:winClose']) {
    const c = channels.find(x => x.name === name);
    assert.ok(c, name);
    assert.match(callText(MAIN, c.at), /fromStrip\(e\)/, name);
  }
});

test('Dexter L2 #3: the view\'s top comes from viewTop, with this window\'s frameless flag', () => {
  assert.match(MAIN, /const top = viewTop\(\{ focusMode, frameless: windowFrameless, stripHeight: STRIP_HEIGHT \}\);/);
  assert.match(MAIN, /windowFrameless = chrome\.framelessWindow === true;/);
});

test('L2 #28: createWindow reads the frameless setting for THIS window and tells the strip', () => {
  const body = MAIN.slice(MAIN.indexOf('function createWindow({ show } = {})'), MAIN.indexOf('registerShortcuts(win.webContents)'));
  assert.match(body, /readChromeSettings\(uiStore\)/);
  assert.match(body, /frame: !\w+\.framelessWindow/);
  assert.match(body, /loadFile\([^)]*tab-strip\.html'\),\s*\{\s*query:/);
});

test('PR #80 Miguel Y2: every fire-and-forget create / reopen has a catch, so nothing rejects unhandled in main', () => {
  // A call that is returned or awaited hands its rejection to its caller. `pw.tabShell` is the probe driver's (app/project-window-probe.js).
  const calls = [...MAIN.matchAll(/(?:pw\.)?tabShell\.(createWorktree|reopen)\(/g)]
    .filter(m => !/(return|await)\s+$/.test(MAIN.slice(Math.max(0, m.index - 8), m.index)));
  assert.ok(calls.length >= 4, `found ${calls.length}`);
  for (const m of calls) {
    const rest = MAIN.slice(m.index, MAIN.indexOf('\n', m.index));
    assert.match(rest, /\)\.catch\(/, rest.trim());
  }
});

test('PR #80 Miguel G3: a branch name in a native menu label goes through menuText (the Lanes menu, since #139)', () => {
  // #170 S8: the template is app/tab-shell.js lanesMenuTemplate now, whose rows go through menuText (test/tab-shell-develop.test.js
  // pins `feat/r&d` -> `feat/r&&d`); main must build the menu with it, not by hand.
  const c = channels.find(x => x.name === 'strip:lanes');
  assert.match(callText(MAIN, c.at), /Menu\.buildFromTemplate\(p\.lanesMenuFor\(asked\)\)/);   // `p` is the strip's owning window (stripOwner(e))
  const builder = MAIN.slice(MAIN.indexOf('function lanesMenuFor('), MAIN.indexOf('function lanesMenuFor(') + 400);
  assert.match(builder, /lanesMenuTemplate\(tabShell\.lanesMenu\(asked\)/);
  assert.doesNotMatch(builder, /label: `\$\{/, 'no hand-built row labels left in main');
});

test('#139 + #141: the Lanes and reorder channels are the strip page\'s alone, and check what they were sent', () => {
  for (const name of ['strip:lanes', 'strip:reorder']) {
    const c = channels.find(x => x.name === name);
    assert.ok(c, `${name} is registered`);
    assert.match(callText(MAIN, c.at), /fromStrip\(e\)/, name);
  }
  const lanes = callText(MAIN, channels.find(x => x.name === 'strip:lanes').at);
  assert.match(lanes, /Array\.isArray\(hidden\)/);
  assert.match(lanes, /typeof k === 'string'/, 'only strings are looked up');
  assert.match(lanes, /lanesMenuFor\(asked\)/);
  const builder = MAIN.slice(MAIN.indexOf('function lanesMenuFor('), MAIN.indexOf('function lanesMenuFor(') + 400);
  assert.match(builder, /tabShell\.lanesMenu\(/);
  assert.match(builder, /r\.action === 'reopen' \? tabShell\.reopen\(r\.key\) : tabShell\.select\(r\.key\)/);
  const reorder = callText(MAIN, channels.find(x => x.name === 'strip:reorder').at);
  assert.match(reorder, /typeof key !== 'string'/);
  assert.match(reorder, /tabShell\.reorder\(key, typeof before === 'string' \? before : null\)/);
});

test('#139: the + menu no longer lists the tabs closed by hand; the strip gets only the tabs with a place (snapshot.strip) and the Lanes rows', () => {
  const plus = callText(MAIN, channels.find(x => x.name === 'strip:plus').at);
  assert.doesNotMatch(plus, /Reopen|m\.reopen/);
  assert.match(MAIN, /model: snapshot\.strip, lanes: snapshot\.lanes,/);
});

test('#141: the shell is given the strip layout store, which main builds from the project\'s look folder', () => {
  assert.match(MAIN, /createStripLayout\(\{ file: layoutFile \}\)/);
  assert.match(MAIN, /layoutFile = stripLayoutFileFor\(STATE_ROOT\)/);
  const call = MAIN.slice(MAIN.indexOf('tabShell = createShell({'), MAIN.indexOf('\n    });', MAIN.indexOf('tabShell = createShell({')));
  assert.match(call, /layout: stripLayout,/);
});

test('PR #80 Miguel G5: strip:create refuses a non-string or a branch longer than 200 characters', () => {
  const c = channels.find(x => x.name === 'strip:create');
  assert.match(callText(MAIN, c.at), /typeof branch !== 'string' \|\| branch\.length > 200\) return/);
});

test('#35: Ctrl+Alt+T opens the branch form through the shell, which applies the rule of the + menu item', () => {
  assert.match(MAIN, /action === 'new-branch'\) openBranchForm\(\)/);
  assert.doesNotMatch(MAIN, /accelerator:/);
});

test('#35 (Dexter F2): a key that will not act is not swallowed -- the decision comes BEFORE preventDefault', () => {
  const at = MAIN.indexOf('function registerShortcuts');
  const body = MAIN.slice(at, at + 900);
  assert.match(body, /if \(!action \|\| !shortcutWillAct\(action, tabShell\)\) return;\s*event\.preventDefault\(\)/);
});

test('#35 (Dexter F3): Ctrl+Alt+T on a form that is already open hands the keyboard to its field', () => {
  const at = MAIN.indexOf('function openBranchForm');
  assert.ok(at !== -1, 'main has openBranchForm');
  const body = MAIN.slice(at, at + 700);
  assert.match(body, /const wasOpen = !!tabShell\.snapshot\(\)\.create/);
  assert.match(body, /if \(!tabShell\.openCreate\(\)\) return false/);
  assert.match(body, /if \(wasOpen[^]*win\.webContents\.focus\(\)/);
  assert.match(body, /getElementById\('create-branch'\)\.focus\(\)/);
});

test('#31 (Dexter F1): the window regaining focus is a look at the selected tab', () => {
  const at = MAIN.indexOf("win.on('focus'");
  const body = MAIN.slice(at, at + 400);
  assert.match(body, /tabShell.looked()/);
});

test('PR 3: Ctrl+Shift+T reopens, and the branch form keeps the keyboard while open', () => {
  assert.match(MAIN, /action === 'reopen-tab'\) tabShell\.reopen\(\)/);
  assert.match(MAIN, /focusStep\(lastFocusedView, \{ windowFocused: focused, selectedView: live, stripBusy \}\)/);
  // PR #236 Miguel Y4: the view with the keyboard went and none replaces it: the strip page takes it
  assert.match(MAIN, /else if \(step\.focusStrip === true && win && !win\.isDestroyed\(\)\) win\.webContents\.focus\(\);/);
  // Dexter F7 (PR #80): only while the field takes typing -- not during Contract A's fetch.
  // #66: the indexing field holds the keyboard the same way while it has focus.
  assert.match(MAIN, /const stripBusy = \(!!snapshot\.create && snapshot\.create\.phase !== 'running'\) \|\| indexFieldFocused;/);
  assert.match(MAIN, /create: snapshot\.create/);
});

// --- fix/terminal-links (2026-10-01) ------------------------------------------------

test('a link from a tab page opens only through openInBrowser, on a channel gated FIRST', () => {
  const c = channels.find(x => x.name === 'tab:openExternal');
  assert.ok(c, 'tab:openExternal is registered');
  const body = callText(MAIN, c.at);
  // Miguel #7: the gate is the handler's first statement, not merely present.
  assert.match(body, /^ipcMain\.handle\(\s*'tab:openExternal',\s*\(e, url\) => \{\s*if \(!isTabView\(e\.sender\)\) return false;/);
  // It answers whether the link was opened, so the page can say when it wasn't (Dexter F5).
  assert.match(body, /return openInBrowser\(url, /);
});

test('nothing reaches shell.openExternal unchecked -- above all the about:blank of a blank window.open', () => {
  // Miguel #3: ONE call, inside openInBrowser, fed by externalUrl and caught.
  const calls = [...MAIN.matchAll(/shell\.openExternal\(([^)]*)\)/g)].map(m => m[1]);
  assert.deepStrictEqual(calls, ['target']);
  const at = MAIN.indexOf('function openInBrowser(');
  assert.ok(at !== -1, 'openInBrowser exists');
  const fn = topLevelBody(at);
  assert.match(fn, /const target = externalUrl\(url\);/);
  assert.match(fn, /shell\.openExternal\(target\)\.catch\(/);
  const handler = MAIN.slice(MAIN.indexOf('wc.setWindowOpenHandler('), MAIN.indexOf('});', MAIN.indexOf('wc.setWindowOpenHandler(')));
  assert.match(handler, /openInBrowser\(url, /);
});

test('Miguel #4: the tab:raise handler keeps its own comment', () => {
  const at = MAIN.indexOf("ipcMain.on('tab:raise'");
  const before = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8');
  const raw = before.slice(0, before.indexOf("ipcMain.on('tab:raise'"));
  assert.ok(at !== -1);
  assert.match(raw.slice(-300), /The receiving side of a host `raise`/);
});

// --- layout pass L1 ----------------------------------------------------------

test("L1: the project's own layout is served to this window's tab views and pushed to them", () => {
  assert.match(MAIN, /const \{ registerLayoutHandlers, watchLayout, LAYOUT_KEY, TREE_NAMES, PRESET_NAMES \} = require\('\.\/layout-bridge'\);/);
  const at = MAIN.indexOf('registerLayoutHandlers({');
  assert.ok(at !== -1, 'registerLayoutHandlers is called');
  const call = callText(MAIN, at);
  // single-instance PR 2: one registration, served from the asking page's window's own store, sync and send (app/project-records.js scopeFor);
  // #211: the project's own layout store, the install-wide file is only a default (layoutStoreMaker, app/project-records.js)
  assert.match(call, /scopeFor: projectRecords\.scopeFor\(viewOwner, 'layoutSync'\)/);
  assert.doesNotMatch(call, /store:|isSender:|send:/, 'no store, gate or push of its own: the scope carries them');
});

test('L1: another project window\'s layout change reaches this one through the store file', () => {
  const at = MAIN.indexOf('watchLayout({');
  assert.ok(at !== -1, 'watchLayout is started');
  const call = callText(MAIN, at);
  assert.match(call, /sync: layoutSync/);
  assert.match(call, /send,/, "it pushes to THIS window's views only (the record's send)");
  assert.match(call, /layoutStore\.pathOf\(LAYOUT_KEY\)/);       // the project's own file, so another project's change is never followed
});

test('L1: the preload exposes the layout bridge with one listener at a time', () => {
  const PRELOAD = strip(fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8'));
  assert.match(PRELOAD, /get: \(\) => ipcRenderer\.invoke\('layout:get'\)/);
  assert.match(PRELOAD, /set: \(layout\) => ipcRenderer\.invoke\('layout:set', layout\)/);
  assert.match(PRELOAD, /ipcRenderer\.removeAllListeners\('layout-global'\), ipcRenderer\.on\('layout-global'/);
});

test('D1: the tree layout is a second registration under TREE_NAMES, with its own sync and its own store file', () => {
  assert.match(MAIN, /const \{ registerLayoutHandlers, watchLayout, LAYOUT_KEY, TREE_NAMES, PRESET_NAMES \} = require\('\.\/layout-bridge'\);/);
  const reg = callText(MAIN, MAIN.indexOf('registerLayoutHandlers({', MAIN.indexOf('registerLayoutHandlers({') + 1));
  assert.match(reg, /names: TREE_NAMES/);
  assert.match(reg, /scopeFor: projectRecords\.scopeFor\(viewOwner, 'treeSync'\)/);
  const watch = callText(MAIN, MAIN.indexOf('watchLayout({', MAIN.indexOf('watchLayout({') + 1));
  assert.match(watch, /names: TREE_NAMES/);
  assert.match(watch, /sync: treeSync/);
  assert.match(watch, /send,/);
  assert.match(watch, /layoutStore\.pathOf\(TREE_NAMES\.key\)/);
  assert.strictEqual(MAIN.split('registerLayoutHandlers({').length - 1, 3, 'the L1 pair stays, for older windows and the one migration read; D3 adds the presets as the third');
  assert.strictEqual(MAIN.split('watchLayout({').length - 1, 4, 'the three layout records, plus the fonts record (#88), which reuses the same poll');
});

test('D3: the preset list is a third registration under PRESET_NAMES, with its own sync and its own store file', () => {
  assert.strictEqual(MAIN.split("require('./layout-bridge')").length - 1, 1, 'one require of the bridge');
  const first = MAIN.indexOf('registerLayoutHandlers({');
  const third = MAIN.indexOf('registerLayoutHandlers({', MAIN.indexOf('registerLayoutHandlers({', first + 1) + 1);
  assert.ok(third !== -1, 'a third registerLayoutHandlers call');
  const reg = callText(MAIN, third);
  assert.match(reg, /names: PRESET_NAMES/);
  assert.match(reg, /sync: presetSync/);
  assert.match(reg, /store: uiStore/);
  assert.match(reg, /isSender: isTabView/);
  assert.match(reg, /send: pushToAll/, 'the presets are install-wide: every window hears a change');
  const w1 = MAIN.indexOf('watchLayout({');
  const watch = callText(MAIN, MAIN.indexOf('watchLayout({', MAIN.indexOf('watchLayout({', w1 + 1) + 1));
  assert.match(watch, /names: PRESET_NAMES/);
  assert.match(watch, /sync: presetSync/);
  assert.match(watch, /store: uiStore/);
  assert.match(watch, /send: pushToAll/);
  assert.match(watch, /`\$\{PRESET_NAMES\.key\}\.json`/);
});

test('D3: the preload exposes layoutPresets with one listener at a time, on its own channels', () => {
  const PRELOAD = strip(fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8'));
  assert.match(PRELOAD, /layoutPresets: \{/);
  assert.match(PRELOAD, /get: \(\) => ipcRenderer\.invoke\('layout-presets:get'\)/);
  assert.match(PRELOAD, /op: \(req\) => ipcRenderer\.invoke\('layout-presets:op', req\)/);
  assert.doesNotMatch(PRELOAD, /layout-presets:set/, 'the page can no longer write the whole list');
  assert.match(PRELOAD, /ipcRenderer\.removeAllListeners\('layout-presets'\), ipcRenderer\.on\('layout-presets'/);
});

test('D1: the preload exposes layoutTree with one listener at a time, on its own channels', () => {
  const PRELOAD = strip(fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8'));
  assert.match(PRELOAD, /layoutTree: \{/);
  assert.match(PRELOAD, /get: \(\) => ipcRenderer\.invoke\('layout-tree:get'\)/);
  assert.match(PRELOAD, /set: \(layout\) => ipcRenderer\.invoke\('layout-tree:set', layout\)/);
  assert.match(PRELOAD, /ipcRenderer\.removeAllListeners\('layout-tree'\), ipcRenderer\.on\('layout-tree'/);
});

test('L1 #1: focus mode lifts the tab view over the strip, and every view is told', () => {
  assert.match(MAIN, /\n  let focusMode = false;/);   // per window: a closure variable of the project window, never main's
  assert.doesNotMatch(MAIN, /\nlet focusMode\b/);
  const lv = bodyAt(MAIN, MAIN.indexOf('function layoutView('));
  assert.match(lv, /const top = viewTop\(\{ focusMode, frameless: windowFrameless, stripHeight: STRIP_HEIGHT \}\);/);
  assert.match(lv, /y: top,/);
  const set = bodyAt(MAIN, MAIN.indexOf('function setFocusMode('));
  assert.match(set, /forEachView\(layoutView\)/);
  assert.match(set, /send\('focus-mode', focusMode\)/);
});

test('L1 #1: Ctrl+Shift+F toggles it, and only a tab view may ask through IPC', () => {
  assert.match(MAIN, /action === 'focus-mode'\) setFocusMode\(!focusMode\)/);
  for (const name of ['focus:toggle', 'focus:set']) {
    const c = channels.find(x => x.name === name);
    assert.ok(c, name);
    assert.match(callText(MAIN, c.at), /if \(!isTabView\(e\.sender\)/, name);
  }
  assert.match(callText(MAIN, channels.find(x => x.name === 'focus:set').at), /typeof on !== 'boolean'/);
});

test('L1 #1: a tab view that loads while focus mode is on hears it too', () => {
  const at = MAIN.indexOf("wc.on('did-finish-load', () => {", MAIN.indexOf('function createTabView('));   // main's own giveUiFont has one too
  assert.ok(at !== -1);
  assert.match(sliceTo(at, '\n    });'), /if \(focusMode\) wc\.send\('focus-mode', true\);/);
});

test('L1 S7: the window keeps room for the terminal and two side zones', () => {
  const at = MAIN.indexOf('win = new BrowserWindow(forProbe({');
  assert.ok(at !== -1);
  const opts = MAIN.slice(at, MAIN.indexOf('}));', at));
  assert.match(opts, /minWidth: 640,/);
  assert.match(opts, /minHeight: 480,/);
});

// Dexter, PR #83 F6: a window on a folder in no project (C:\Users\ricar) has
// no project to stop all of; its launch folder would cover every project.
test('Stop all gets a project root only when the window is in a project', () => {
  assert.match(MAIN, /projectRoot: PROJECT \? PROJECT_ROOT : null/);
});

// --- #37 terminal file links (2026-10-02) ------------------------------------------

test('#37: tab:checkPaths and tab:openPath are gated FIRST and resolve against the tab\'s own folder', () => {
  const check = channels.find(x => x.name === 'tab:checkPaths');
  const open = channels.find(x => x.name === 'tab:openPath');
  assert.ok(check && open, 'both channels are registered');
  const cb = callText(MAIN, check.at);
  // the gate is tabOf (isTabView first, null for any other sender: pinned above), and its null is refused before anything else
  assert.match(cb, /^ipcMain\.handle\(\s*'tab:checkPaths',\s*\(e, lists\) => \{\s*const tab = tabOf\(e\.sender\);\s*return tab \? /);
  assert.match(cb, /fileLink\.check\(lists, tab\.cwd, fileFs\)/);
  const ob = callText(MAIN, open.at);
  assert.match(ob, /^ipcMain\.handle\(\s*'tab:openPath',\s*\(e, p\) => \{\s*const tab = tabOf\(e\.sender\);\s*if \(!tab\) return \{ ok: false, why: 'refused' \};/);
  assert.match(ob, /fileLink\.open\(p, tab\.cwd, fileFs, shell\)/);
});

test('#37: shell.openPath and shell.showItemInFolder are reached only through app/file-link.js', () => {
  assert.deepStrictEqual([...MAIN.matchAll(/shell\.(openPath|showItemInFolder)\(/g)].map(m => m[0]), []);
  assert.match(MAIN, /const fileLink = require\('\.\/file-link'\);/);
  // Dexter F3: without lstat and readlink, a symlink to a share is followed.
  assert.match(MAIN, /const fileFs = \{[^}]*lstat: \(p\) => fs\.promises\.lstat\(p\)[^}]*readlink: \(p\) => fs\.promises\.readlink\(p\)/);
});

// --- #40 tab marks ---------------------------------------------------------------

test('the tab menu offers Mark first, for the branch the tab is on NOW (Dexter #87 F1)', () => {
  assert.match(MAIN, /return \[\s*markSubmenu\(tabShell\.branchOf\(key\)\),/);
});

test('the shell reads marks from the loaded store; the window prunes once, in tabs mode', () => {
  assert.match(MAIN, /marks: \{ markFor: \(branch\) => tabMarks\.markFor\(marks\.store, branch\) \}/);
  assert.match(MAIN, /reloadMarks\(\);\s*if \(MODE === 'tabs'\) pruneGoneMarks\(\);/);
});

test('a mark is never saved over a file that could not be read', () => {
  const body = MAIN.slice(MAIN.indexOf('function chooseMark('), MAIN.indexOf('function pruneGoneMarks('));
  assert.match(body, /const cur = reloadMarks\(\);\s*if \(cur\.store === null\) return false;/);
  const prune = MAIN.slice(MAIN.indexOf('function pruneGoneMarks('), MAIN.indexOf('function markSubmenu('));
  assert.match(prune, /if \(live === null \|\| cur\.state !== 'ok'\) return;/);
  assert.match(prune, /'--format=%\(refname\)', 'refs\/heads'/);
});

test('the Mark rows are checkboxes: a radio group gets a default tick from Electron (Dexter #87 F2)', () => {
  const body = MAIN.slice(MAIN.indexOf('function markSubmenu('), MAIN.indexOf('let win = null;'));
  assert.match(body, /type: 'checkbox', checked: r.checked/);
  assert.doesNotMatch(body, /'radio'/);
});

test('a Mark row does what its model row says: the ticked one clears (Dexter #87 r2)', () => {
  assert.match(MAIN, /click: \(\) => chooseMark\(branch, r\.choose\) \}\)\),/);
});

test('#37 PR #92 Miguel S3: a clicked path is logged quoted, so it cannot forge a log line', () => {
  const open = channels.find(x => x.name === 'tab:openPath');
  assert.match(callText(MAIN, open.at), /file link \$\{JSON\.stringify\(String\(p\)\.slice\(0, 200\)\)\}/);
});

test('M8 (PR #91): the probe reduced-motion switch clears its emulation and detaches the debugger when turned off', () => {
  const at = MAIN.indexOf('async reducedMotion(on)');
  assert.ok(at > 0);
  const body = MAIN.slice(at, MAIN.indexOf('async quit()', at));
  assert.match(body, /if \(on\) \{[\s\S]*?dbg\.attach\('1\.3'\)/, 'attaches only to turn it on');
  assert.match(body, /setEmulatedMedia', \{ features: \[\] \}/, 'clears the emulated media');
  assert.match(body, /finally \{ dbg\.detach\(\); \}/, 'detaches even when clearing fails');
});
