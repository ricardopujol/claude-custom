'use strict';
/**
 * BACKLOG #119 A5: how host/host.js and app/main.js are wired for a shell host. host.js is a module-scope script that can't be
 * required, so, as test/side-session-wiring.test.js does, this pins the lines the behaviour rests on; verify/probe-shell-tab.js
 * runs the real thing.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mainProcessSource } = require('./main-source');

const HOST = fs.readFileSync(path.join(__dirname, '..', 'host', 'host.js'), 'utf8');
const MAIN = mainProcessSource();

test('host.js: the shell flag is read once, before the hook helper is looked for, and a shell host has no helper', () => {
  assert.match(HOST, /const SHELL = isShellEnv\(process\.env\);\s*\nconst helperExists = !SHELL && fs\.existsSync\(HELPER_PATH\);/);
});

test('host.js: a shell host takes no session lock', () => {
  assert.match(HOST, /const SESSION_LOCK = SIDE \|\| SHELL \? null : lockPathFor\(CWD\);/);
});

test('host.js: the pty runs the picked shell with its (empty) arguments, not claude with claude\'s', () => {
  assert.match(HOST, /const SHELL_TARGET = SHELL \? pickShell\(process\.env\) : null;/);
  assert.match(HOST, /const spawnPty = \(\) => pty\.spawn\(SHELL \? SHELL_TARGET\.bin : liveClaudeBin\(\), SHELL \? SHELL_TARGET\.args : claudeArgs\(\), \{/);     // #166: claudeArgs() is ARGS, plus --continue for a lane's main session (host/continue-flag.js)
});

test('host.js: a shell\'s environment goes through shellEnv and gets no provider, no mod token and no harness session marker', () => {
  // Since #74 F2 the env is built by host/pty-env.js: host.js hands it the kind and the parts, and its shell branch is pinned by
  // behaviour in test/pty-env.test.js (a shell tab gets shellEnv(base), the worktree's, no provider, no mod token, no marker).
  const spawn = HOST.slice(HOST.indexOf('const spawnPty = () => pty.spawn('), HOST.indexOf('trackExit(term);'));
  assert.match(spawn, /env: ptyEnv\(\{ kind: SHELL \? 'shell' : SIDE \? 'side' : 'branch', base: cleanEnv\(\), shellEnv, sessionEnv, providerEnv,/);
  // The text pin on pty-env.js's shell branch lives in test/source-contracts.test.js (pty-env.js is a mutated module: PR #246 Y6).
});

test('host.js: every identity the host writes says whether it is a shell host, as well as a side host', () => {
  const writes = HOST.match(/writeIdentity\(\{[^}]*\}\)/g) || [];
  assert.ok(writes.length >= 3, `found ${writes.length} writeIdentity calls`);
  for (const w of writes) assert.match(w, /\.\.\.identityFor\(\)/, w);
  // The probe mark (BACKLOG #169) rides along on the same helper's result; the role fields still come from identityFields, unchanged.
  assert.match(HOST, /const identityFor = \(\) => \(\{ \.\.\.identityFields\(\{ side: SIDE, shell: SHELL, sessionId \}\), probeMark: markFromEnv\(process\.env\) \}\);/);
});

test('host.js: a shell that fails to spawn ENDS the host through the same exit path as an exited shell (Dexter 1)', () => {
  const start = HOST.slice(HOST.indexOf('function startSession()'), HOST.indexOf('trackExit(term);'));
  // Both paths spawn through spawnTimed, which only reads the clock around the same spawnPty for the job guard (PR #235 K2).
  assert.match(start, /const spawnTimed = \(\) => \{ const before = Date\.now\(\); const t = spawnPty\(\); spawnWindow = \{ before, after: Date\.now\(\) \}; return t; \};/);
  assert.match(start, /const started = startShellPty\(spawnTimed\);\s*\n\s*if \(!started\.term\) \{/);
  assert.match(start, /endHost\(started\.frame\.exitCode, started\.frame\.signal, \{ error: started\.frame\.error \}, FAILED_START_LINGER_MS\);\s*\n\s*return;/);
  // BACKLOG #217: still the plain timed spawn, now inside the try whose retryable failures host/boot-retry.js waits out.
  assert.match(start, /\} else \{\s*\n(?:\s*\/\/[^\n]*\n)+\s*try \{\s*\n\s*term = spawnTimed\(\);/, 'claude keeps the plain spawn, timed');
  const end = HOST.slice(HOST.indexOf('function endHost('));
  assert.match(end, /releaseSessionLock\(SESSION_LOCK, lockOwner\)[\s\S]*type: 'exit', exitCode, signal, \.\.\.extra[\s\S]*process\.exit\(exitCode \?\? 0\)/);
  assert.match(HOST, /t\.onExit\(\(\{ exitCode, signal \}\) => \{[\s\S]{0,420}endHost\(exitCode, signal\);/);
});

test('host.js: a shell host polls no quota, asks for none on attach, and loads no mod', () => {
  assert.match(HOST, /const quotaTimer = SHELL \? null : setInterval\(/);
  assert.match(HOST, /if \(!SHELL\) refreshQuota\(\)/);
  assert.match(HOST, /if \(!lastQuota && !SHELL\) \{/);
  assert.match(HOST, /async function prepareMod\(\) \{\s*\n[^\n]*\n\s*if \(SHELL\) \{ setModStatus\(/);
});

test('host.js: a shell host runs no "another claude session in this worktree" check', () => {
  assert.match(HOST, /async function refreshTerminals\(\) \{[^\n]*\n[^\n]*\n\s*if \(SHELL \|\| terminalsRunning\) return;/);
});

test('main.js: a shell tab\'s host is spawned with the shell flag, and found as a shell host through a port of its own', () => {
  assert.match(MAIN, /hostEnv\(process\.env, \{ cwd: tab\.cwd, port, token, project: HOST_PROJECT, side: tab\.side === true, shell: tab\.shell === true \}\)/);
  assert.match(MAIN, /resolvePort\(\{ cwd: tab\.cwd, occupantAt, side, kind: tab\.shell === true \? 'shell' : undefined, hint: companion \? null : attachHint\.take\(tab\.cwd\) \}\)/,
    'a shell tab never gets the Open hint (#239)');
  const choose = MAIN.slice(MAIN.indexOf('async function chooseHostPort'), MAIN.indexOf('function spawnHost'));
  assert.match(choose, /const side = tab\.side === true;/);
  assert.match(choose, /const companion = side \|\| tab\.shell === true;/);
  assert.match(choose, /if \(!companion && EXPLICIT_PORT\)/);
});

test('main.js: the tab menu offers Open shell here, and its click opens it on the branch tab the menu names', () => {
  const menu = MAIN.slice(MAIN.indexOf('function tabMenuTemplate('), MAIN.indexOf('let win = null;'));
  assert.match(menu, /tabShell\.shellMenu\(key\)/);
  assert.match(menu, /label: shellState\.enabled \? shellState\.label : `\$\{shellState\.label\} \(\$\{shellState\.why\}\)`/);
  assert.match(menu, /tabShell\.openShell\(shellState\.target\)/);
  assert.match(menu, /if \(isShellKey\(key\)\) return \[shellItem,/, 'on a shell tab the menu starts with this item');
  assert.match(menu, /sideItem,\s*\n\s*shellItem,/, 'the shell item sits right after the side item on a branch tab');
});

test('main.js: a shell tab\'s menu has its shell item and a Close shell that goes through the hand close (Ricardo\'s look, 2026-10-26)', () => {
  const menu = MAIN.slice(MAIN.indexOf('function tabMenuTemplate('), MAIN.indexOf('let win = null;'));
  assert.ok(menu.includes("const closeShellItem = { label: 'Close shell', enabled: st.close, click: () => closeTabFlow(key) };"));
  assert.ok(menu.includes("if (isShellKey(key)) return [shellItem, { type: 'separator' }, closeShellItem];"));
});

test('main.js: the probe driver clicks the menu a person gets, and a tab\'s x with a real click (Ricardo\'s look, 2026-10-26)', () => {
  const drv = MAIN.slice(MAIN.indexOf('function createProbeApi('), MAIN.indexOf('async mouseMove('));   // the window's half of the probe driver (app/project-window-probe.js; the server is app/probe-driver.js)
  assert.match(drv, /Menu\.buildFromTemplate\(tabMenuTemplate\(key\)\)\.items/,'the popup\'s own template, built by Electron');
  assert.match(drv, /if \(!hit\.enabled\) return \{ ok: false, error: `\$\{item\} is disabled`, items \};\s*hit\.click\(\);/, 'a disabled item is not clicked');
  assert.match(drv, /async xClick\(label\) \{ return stripClick\(label, true, \[\]\); \}/);
  assert.match(drv, /async ctrlClick\(label\) \{ return stripClick\(label, false, \['control'\]\); \}/);
  assert.match(drv, /win\.webContents\.sendInputEvent\(\{ type: 'mouseDown', \.\.\.base \}\);/, 'a real input event, so the page\'s own handler runs');
});

test('main.js: the probe driver clicks the strip alert\'s Stop button with a real input event, and the state says whether it is drawn (#129)', () => {
  const drv = MAIN.slice(MAIN.indexOf('function createProbeApi('), MAIN.indexOf('async mouseMove('));
  assert.match(drv, /async stopClick\(\) \{ return stripStopClick\(\); \}/);
  assert.match(drv, /const stripStopClick = async \(\) => \{[\s\S]*?querySelector\('#strip-alert \.stop'\)[\s\S]*?return clickAt\(rect, \[\]\);/);
  assert.match(drv, /const clickAt = \(rect, modifiers\) => \{[\s\S]*?sendInputEvent\(\{ type: 'mouseDown', \.\.\.base \}\)/, 'clickAt is a real input event');
  assert.match(drv, /stop: !!document\.querySelector\('#strip-alert \.stop'\)/, 'stripChrome says if the offer is drawn');
});

test('host.js: a stop ends the shell host the way it ends any host: the pty tree by pid, then its identity file', () => {
  const stop = HOST.slice(HOST.indexOf("if (msg.type === 'stop') {"), HOST.indexOf("if (msg.type === 'raise') {"));
  assert.match(stop, /shutdown\(\);\s*process\.exit\(0\);/);
  const down = HOST.slice(HOST.indexOf('function shutdown({ removeIdentity = true } = {}) {'), HOST.indexOf("process.on('SIGINT'"));
  assert.ok(down.includes('stopPty(term, { killChildTree })'), 'host/kill-tree.js by pid, proven by start time');
  assert.match(down, /if \(removeIdentity\) fs\.unlinkSync\(fileFor\(HARNESS_DIR, PORT\)\)/);
  // #121 (PR #217 Dexter F1, F2): the pty is ended FIRST; the session lock and the identity file (both mean "a live claude is here") go after it.
  const pty = down.indexOf("stopPty(term, { killChildTree })");
  assert.ok(pty > 0 && pty < down.indexOf("releaseSessionLock("), "the lock outlives the pty");
  assert.ok(pty < down.indexOf("fs.unlinkSync(fileFor("), "the identity file outlives the pty");
  assert.ok(down.includes("steps: [") && !down.includes("release: ["), "one ordered list under the watchdog");
  assert.doesNotMatch(down, /hostQuota.release/, "the lease is released by the exit handler alone, once");
  assert.doesNotMatch(down, /SHELL/, 'nothing in the teardown is skipped for a shell host');
  assert.ok(HOST.includes('trackExit(term);'), 'the pty is tracked at spawn, so its tree can be killed by pid');
});

test('main.js: the + menu offers a Shell tab for the selected lane', () => {
  // #160: the template is app/tab-shell.js plusMenuTemplate (its labels are pinned in test/tab-shell-develop.test.js); main hands
  // it the shell's openShell for the item's target.
  const plus = MAIN.slice(MAIN.indexOf("ipcMain.on('strip:plus'"), MAIN.indexOf("ipcMain.on('strip:plus'") + 300);
  assert.match(plus, /Menu\.buildFromTemplate\(p\.plusMenuFor\(\)\)/);   // `p` is the strip's owning window (stripOwner(e))
  const builder = MAIN.slice(MAIN.indexOf('function plusMenuFor('), MAIN.indexOf('function plusMenuFor(') + 500);
  assert.match(builder, /plusMenuTemplate\(tabShell\.plusMenu\(\)/);
  assert.match(builder, /openShell: \(target\) => tabShell\.openShell\(target\)/);
  // The item's label and its click on the lane's target are plusMenuTemplate's, pinned by behaviour in test/tab-shell-develop.test.js
  // (not read here as text: tab-shell.js is mutated, test/stryker-config.test.js).
});

test('main.js: the probe driver can open a shell by the branch tab\'s label', () => {
  assert.match(MAIN, /async shellOpen\(label\)/);
  assert.match(MAIN, /tabShell\.openShell\(key\)/);
});

test('main.js: the identity files are searched for shell hosts as well as side hosts', () => {
  assert.match(MAIN, /shellHosts: \(\) => shellHostsOf\(ownIdentities\(\)\)/);
});
