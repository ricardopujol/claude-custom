'use strict';
/**
 * The wiring of Pause / Resume (BACKLOG #19): source assertions in the style of test/renderer-resources-wiring.test.js, because
 * main.js, preload.js and renderer.js need Electron or a DOM. The rules live in host/resource-pause.js, host/process-suspend.js,
 * host/pause-state.js and app/resources-display.js (tested directly); verify/probe-pause-panel.js drives the same paths in a real window.
 *
 * Repo-scanning, so deliberately NOT in Stryker's command.
 */
const test = require('node:test');
const { rendererSource } = require('./renderer-source');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mainProcessSource } = require('./main-source');

const APP = path.join(__dirname, '..', 'app');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
const RAW = rendererSource();
const HTML = fs.readFileSync(path.join(APP, 'renderer.html'), 'utf8');
const PRELOAD = strip(fs.readFileSync(path.join(APP, 'preload.js'), 'utf8'));
const MAIN = strip(mainProcessSource());
const BLOCK = strip(RAW.slice(RAW.indexOf('// RESOURCES-BEGIN'), RAW.indexOf('// RESOURCES-END')));

test('main answers resources:pause and resources:resume only for a tab page, and refuses anything else', () => {
  for (const ch of ['pause', 'resume']) {
    const m = new RegExp(`ipcMain\\.handle\\('resources:${ch}',[^;]*?isTabView\\(e\\.sender\\)[^;]*?resources\\s*\\n?\\s*\\?\\s*resources\\.${ch}\\(req\\)\\s*:\\s*\\{ ok: false, reason: 'refused'`).exec(MAIN);
    assert.ok(m, `resources:${ch} is gated on a tab page and forwards to the service`);
  }
});

test('main builds the service with a suspend that is host/process-suspend.js through a PowerShell exec', () => {
  assert.match(MAIN, /require\('\.\.\/host\/process-suspend'\)/);
  assert.match(MAIN, /suspend:\s*\(action, targets\)\s*=>\s*suspendVerified\(action, targets, \{ exec: createPowerShellExec\(\d+\) \}\)/);
});

test('a quit wakes whatever this window paused: will-quit is held once while resumeAll runs, then asked for again', () => {
  const at = MAIN.indexOf('resources.hasPaused()');
  assert.ok(at !== -1);
  const body = MAIN.slice(MAIN.lastIndexOf("app.on('will-quit'", at), MAIN.indexOf('});', at) + 3);
  assert.match(body, /pausedWoken/);
  assert.match(body, /e\.preventDefault\(\)/);
  assert.match(body, /resources\.resumeAll\(\{ deadlineMs: 10000 \}\)\.catch\(\(\) => \{\}\)\.finally\(\(\) => app\.quit\(\)\)/);
});

test('the probe can quit the way a closed window does, so a quit with a paused process is testable (the hard exit skips will-quit)', () => {
  const SHELL = strip(fs.readFileSync(path.join(APP, 'tab-shell.js'), 'utf8'));
  assert.match(SHELL, /case 'quit': return await api\.quit\(cmd\.graceful === true\);/);
  assert.match(MAIN, /async quit\(graceful\)/);
  assert.match(MAIN, /graceful === true \? app\.quit\(\) : app\.exit\(0\)/);
});

test('the preload bridge carries pause and resume with the request only', () => {
  assert.match(PRELOAD, /pause:\s*\(req\)\s*=>\s*ipcRenderer\.invoke\('resources:pause', req\)/);
  assert.match(PRELOAD, /resume:\s*\(req\)\s*=>\s*ipcRenderer\.invoke\('resources:resume', req\)/);
});

test('the page sends pause and resume by pid and start time, one at a time, and shows the answer', () => {
  assert.match(BLOCK, /a\.act === 'pause' \|\| a\.act === 'resume'/);
  assert.match(BLOCK, /resState\.pauseBusy/);
  assert.match(BLOCK, /D\.beginPause\(resState, a\)/);
  assert.match(BLOCK, /resBridge\[a\.act\]\(\{ pid: a\.pid, startTime: a\.start \}\)/);
  assert.match(BLOCK, /D\.pauseResult\(resState, a, /);
});

test('the pause button and the paused row have styles', () => {
  assert.match(HTML, /\.res-pause\b/);
  assert.match(HTML, /\.res-paused-row\b/);
  assert.match(HTML, /\.res-paused\b/);
});

test('the agent card\'s Pause / Resume: the script loads before renderer.js, the card draws the control, and the click types through the submit gate', () => {
  const at = HTML.indexOf('<script src="./agent-pause-display.js"></script>');
  assert.ok(at !== -1 && at < HTML.indexOf('<script src="./renderer.js"></script>'));
  const code = strip(RAW);
  assert.match(code, /const agentPauses = window\.agentPauseDisplay\.createAgentPauses\(\)/);
  assert.match(code, /agentPauseHtml\(r, counts\)/, 'the live roster card carries the control (per card: #142 b, PR #239 Dexter 4)');
  // PR #158 Dexter 1 is pinned through the REAL planTyping in test/agent-pause-display.test.js; here only that the click names that kind.
  assert.match(code, /typeCommand\(command, [\s\S]*?window\.agentPauseDisplay\.INPUT_KIND, \{ submit: true, typeOnly: false \}\)/);
  // the click: validated, then typed with the gate (submit true, not type-only), and a refusal puts the phase back
  const click = code.slice(code.indexOf("closest('.agent-pause-btn')"), code.indexOf("let activeRosterTab = 'active'"));
  assert.match(click, /window\.agentPauseDisplay\.clickAction\(b\.dataset\)/);
  assert.ok(click.includes('window.agentPauseDisplay.commandFor(act.act, act.agent, taskId)'));
  assert.ok(click.includes("agentPauses.begin(act.agent, act.act, Date.now(), command.includes('(task id ') ? taskId : undefined)"));
  assert.match(click, /typeCommand\(command, [\s\S]*\{ submit: true, typeOnly: false \}\)/);
  assert.match(click, /agentPauses\.refused\(act\.agent\)/);
  assert.match(click, /r\.submitted !== true/, 'typed-but-not-sent is not a Pause either');
});


test("main keeps the paused set on disk and wakes a dead run's leftovers at start", () => {
  assert.ok(MAIN.includes("pausePersist: createPausePersist({ dir: path.join(uiStore.dir, 'paused'), ownPid: process.pid, ownStart: ownProcStart,"), 'an owner is a pid AND a start time');
  assert.ok(MAIN.includes('ownerState: async (pid) =>'));
  assert.ok(MAIN.includes('resources.wakeLeftover().catch'));
  assert.ok(MAIN.includes('setInterval(sweepPaused, 60_000).unref()'), 'a live window also sweeps a sibling that died after it started');
});

test('the agent pause machine is fed what it needs: the turn state, the CLI\'s TaskStop call, and the session id', () => {
  const code = strip(RAW);
  assert.ok(code.includes('agentPauses.seen(counts, Date.now(), { turn: sessionTurn })'), 'the idle-time timeout needs the turn');
  assert.ok(code.includes("p.tool === 'TaskStop' && p.state === 'running' && typeof p.startedAt === 'number') agentPauses.sawTaskStop(p.startedAt, p.taskId)"), 'our TaskStop, seen in the hook feed, with the task it stops');
  assert.ok(code.includes('agentPauses.sessionIs(msg.sessionId)'), 'a new session (/clear) forgets every pause');
  // R2-5: hello seeds the id BEFORE its renderRoster; the session frame compares it
  const helloAt = code.indexOf("if (msg.type === 'hello') {");
  const hello = code.slice(helloAt, code.indexOf("if (msg.type === 'session') {", helloAt));
  assert.ok(hello.includes('agentPauses.sessionIs(msg.sessionId)') && hello.indexOf('agentPauses.sessionIs') < hello.indexOf('renderRoster();'), 'hello seeds the session id');
  // R2-4: the turn frame itself stamps the busy -> idle edge
  assert.ok(code.includes('agentPauses.turnIs(sessionTurn, Date.now())'));
  // R2-1: the run's ids ride on every processes frame, and the line names the one id there is
  assert.ok(code.includes('latestAgentIds = Array.isArray(msg.agents)'));
  // ...unless the card is one instance's (#142 b), which names its own run (PR #239 Dexter 4)
  assert.ok(code.includes('const taskId = act.taskId !== undefined ? act.taskId : ids.length === 1 ? ids[0] : undefined;'));
  assert.ok(code.includes("window.agentPauseDisplay.INPUT_KIND, { submit: true, typeOnly: false }"), 'the line is typed with the kind planTyping accepts');
});

test('N4: a failed TaskStop in a processes frame undoes "stop seen" (stopFailed), next to the running one that sets it', () => {
  assert.match(RAW, /p\.tool === 'TaskStop' && p\.failed === true && typeof p\.startedAt === 'number'\) agentPauses\.stopFailed\(p\.startedAt, p\.taskId\)/);
});

test('N5: the idle edge of the turn re-arms the redraw that ends a pause\'s timeout (the click-time timer fires too early after a long turn)', () => {
  const at = RAW.indexOf('agentPauses.turnIs(sessionTurn, Date.now())');
  assert.ok(at !== -1);
  const after = RAW.slice(at, at + 500);
  assert.match(after, /sessionTurn === 'idle' && agentPauses\.waiting\(\)\) setTimeout\(renderRoster, window\.agentPauseDisplay\.PAUSE_TIMEOUT_MS \+ 500\)/);
});
