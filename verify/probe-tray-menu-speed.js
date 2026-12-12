'use strict';
/**
 * PROBE: how long the tray's right-click menu takes to build, in a REAL window (fix/tray-menu-speed). (re-runnable)
 *
 *   node verify/probe-tray-menu-speed.js      (exit 0 = every LATER right click built its menu in under 1 s, with the same fixed rows;
 *                                              the first click, as the Tray appears, is timed but exempt: the first read may still run)
 *
 * The right click's template (app/tray-controller.js template(), through the probe driver's `tray-menu`) used to wait for the list
 * of every running host (host/background-hosts.js): two powershell.exe runs, 7.7-9.2 s a read measured on Raider (2026-11-28). It now
 * opens from the kept read (younger than 60 s) and reads again after. This times five right clicks: one at once when the Tray exists,
 * then four after the first read has had 15 s to land. It also prints the time from the launch to the Tray (the Tray's first read
 * now starts there: compare it with a run on develop's code).
 *
 * The windowless rows are the machine's REAL sessions (the list is machine-wide), so a session that starts or ends during the run
 * changes them: "the same rows" compares only the rows this probe owns (Home, its window's row, Show/Hide, Start minimised, Quit).
 * NOT measured here: that a later menu shows a NEWER list (it would need a real session to start or end on cue; the unit tests pin it).
 *
 * SAFE. The host's `claude` is cmd.exe (CLAUDE_CUSTOM_BIN), so nothing bills; ELECTRON_RUN_AS_NODE is deleted along with every
 * CLAUDE_CUSTOM_* the probe doesn't set; registry, portraits, uploads, UI state and user data are temp folders; the repo is a temp
 * git repo. Only this probe's window gets a tray (CLAUDE_CUSTOM_TRAY_PROBE=1). The app is asked to quit, and every host whose folder
 * is inside the probe's temp folder is ended by its proven pid and start (verify/lib/run-hosts.js, verify/lib/seen-pids.js).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawnElectron } = require('./lib/launch-electron');
const { createHygieneRegistry } = require('./lib/process-hygiene');
const { hostsUnder } = require('./lib/run-hosts');

const ROOT = path.join(__dirname, '..');
const HARNESS_DIR = path.join(ROOT, '.harness');
const { tmpDir } = require(path.join(ROOT, 'test', 'tmp-dir'));

const BUDGET_MS = 1000;
const hygiene = createHygieneRegistry();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmp = tmpDir('cc-probe-tray-speed-');
const repo = path.join(tmp, 'proj');
const userData = path.join(tmp, 'user-data');
const uiState = path.join(tmp, 'ui-state');
fs.mkdirSync(uiState, { recursive: true });

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
};

async function waitFor(fn, ms, step = 250) {
  const deadline = Date.now() + ms;
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(step);
  }
}

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

const PASSED_ENV = ['CLAUDE_CUSTOM_BIN', 'CLAUDE_CUSTOM_CWD', 'CLAUDE_CUSTOM_TABS_PROBE', 'CLAUDE_CUSTOM_TABS_PROBE_TOKEN',
  'CLAUDE_CUSTOM_REGISTRY', 'CLAUDE_CUSTOM_PORTRAITS', 'CLAUDE_CUSTOM_UPLOADS', 'CLAUDE_CUSTOM_TRAY_PROBE', 'CLAUDE_CUSTOM_UI_STATE_DIR'];

async function launchApp(cwd) {
  const port = await freePort();
  const token = require('crypto').randomBytes(16).toString('hex');
  const env = {
    ...process.env,
    CLAUDE_CUSTOM_BIN: 'C:\\Windows\\System32\\cmd.exe',
    CLAUDE_CUSTOM_CWD: cwd,
    CLAUDE_CUSTOM_TABS_PROBE: String(port),
    CLAUDE_CUSTOM_TABS_PROBE_TOKEN: token,
    CLAUDE_CUSTOM_REGISTRY: path.join(tmp, 'registry'),
    CLAUDE_CUSTOM_PORTRAITS: path.join(tmp, 'portraits'),
    CLAUDE_CUSTOM_UPLOADS: path.join(tmp, 'uploads'),
    CLAUDE_CUSTOM_TRAY_PROBE: '1',
    CLAUDE_CUSTOM_UI_STATE_DIR: uiState,
  };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CUSTOM_') && !PASSED_ENV.includes(k)) delete env[k];
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(env.CLAUDE_CUSTOM_REGISTRY, { recursive: true });
  const child = spawnElectron(require(path.join(ROOT, 'node_modules', 'electron')),
    [ROOT, `--user-data-dir=${userData}`], { cwd: ROOT, env }, { keepEnv: PASSED_ENV });
  hygiene.registerChild(child);
  const app = { port, token, child, out: '', exited: false };
  child.stdout.on('data', d => { app.out += d; });
  child.stderr.on('data', d => { app.out += d; });
  child.on('exit', () => { app.exited = true; hygiene.unregisterSpawnedTree(child.pid); });
  return app;
}

function command(app, cmd, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: app.port });
    let buf = '';
    const done = (v) => { clearTimeout(t); sock.destroy(); resolve(v); };
    const t = setTimeout(() => done({ ok: false, error: `no reply to ${cmd.cmd} in ${timeoutMs}ms` }), timeoutMs);
    sock.on('connect', () => sock.write(JSON.stringify({ ...cmd, token: app.token }) + '\n'));
    sock.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) { try { done(JSON.parse(buf.slice(0, i))); } catch { done({ ok: false, error: 'unparseable reply' }); } }
    });
    sock.on('error', (e) => done({ ok: false, error: e.message }));
  });
}

const seenPids = require(path.join(ROOT, 'verify', 'lib', 'seen-pids')).createSeenPids();
function killEverything() {
  for (const h of hostsUnder(HARNESS_DIR, tmp)) seenPids.add(h.pid, h.processStartedAt);
  seenPids.endAll();
}
hygiene.addCleanup(killEverything);

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args],
  { cwd, stdio: 'pipe', windowsHide: true, encoding: 'utf8' });

async function timedMenu(app) {
  const s = Date.now();
  const m = await command(app, { cmd: 'tray-menu' });
  return { ms: Date.now() - s, ok: m && m.ok === true, labels: ((m && m.rows) || []).map(r => r.label), error: m && m.error };
}

async function main() {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'develop');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');

  const launchedAt = Date.now();
  const app = await launchApp(repo);
  const up = await waitFor(async () => {
    const t = await command(app, { cmd: 'tray' }, 5000);
    return t && t.ok && t.tray && t.tray.exists ? t : null;
  }, 60000);
  check('the window came up with its Tray', !!up, up ? '' : app.out.slice(-600));
  if (!up) return;
  console.log(`      launch to Tray: ${Date.now() - launchedAt} ms (the probe polls every 250 ms)`);

  const first = await timedMenu(app);
  console.log(`      right click as the Tray appears: ${first.ms} ms (the first read may still run)`);
  check('the menu builds, with its rows', first.ok && first.labels.includes('Quit Jiandu'), JSON.stringify(first));

  await sleep(15000);
  const later = [];
  for (let i = 0; i < 4; i++) later.push(await timedMenu(app));
  console.log(`      four right clicks after the first read had 15 s: ${later.map(r => r.ms).join(', ')} ms`);
  check(`every later right click builds its menu in under ${BUDGET_MS} ms`, later.every(r => r.ok && r.ms < BUDGET_MS),
    JSON.stringify(later.map(r => ({ ms: r.ms, ok: r.ok, error: r.error }))));
  // only the rows this probe owns: the windowless rows are the machine's real sessions, which may start or end meanwhile
  const OWN_ROW = /^(Home|proj  ·  .*|Hide all windows|Show all windows|Start minimised to tray|Quit Jiandu)$/;
  const own = (labels) => labels.filter((l) => OWN_ROW.test(l));
  check('...with the same rows each time (the probe\'s own rows; real sessions may come and go)',
    own(first.labels).length >= 4 && later.every(r => JSON.stringify(own(r.labels)) === JSON.stringify(own(first.labels))),
    JSON.stringify({ first: first.labels, later: later.map(r => r.labels) }));

  await command(app, { cmd: 'quit' }, 10000);
  await waitFor(() => app.exited, 20000);
}

main()
  .catch((err) => { console.log('FAIL  the probe threw: ' + ((err && err.stack) || err)); failures++; })
  .finally(() => {
    killEverything();
    console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  });
