'use strict';
/**
 * The standing read-only side session (BACKLOG #81), in a REAL window with REAL hosts.  (re-runnable)
 *
 *   node verify/probe-side-session.js [screenshot-dir]        (exit 0 = every check held)
 *
 * test/tab-shell-side.test.js pins the lifecycle and test/side-session.test.js the host-level pieces. Nothing else runs
 * app/main.js, the strip page, the tab views and a second real host together, and that is where this feature can lie:
 * the side host must really be a SECOND host on the same folder, running claude in plan mode and never with permissions
 * bypassed, must take no session lock, and must be found again as itself and never as the folder's own host.
 *
 * Against a throwaway container repo  <tmp>\proj\dev  (+ feat-a, feat-b made with `git worktree add`):
 *   open       Open side session on feat/a: a tab "feat/a · side" right after feat/a, selected, started, small, no close
 *   argv       the side claude's command line has `--permission-mode plan` and not `--dangerously-skip-permissions`; the
 *              branch tab's claude is the other way round (the ground truth of "read-only", read off the OS)
 *   hosts      two hosts for one folder: different pids and ports, the identity file says side:true for one only
 *   lock       the side host does not hold the worktree's session lock; the branch tab's host does
 *   once       opening it again spawns nothing (same pid, one tab)
 *   stays      selecting another tab leaves it running
 *   reopen     stop the side host: its tab says it ended; Open side session again starts a fresh host, still one tab
 *   adopt      close the window and reopen: the running side host comes back as the side tab, same pid, nothing spawned
 *   ends       hand-closing feat/a ends BOTH hosts and removes both tabs
 *   shots      screenshots of the strip with the side tab (two states) land in the directory named (default: the temp dir)
 *
 * SAFE. Every host's `claude` is cmd.exe (CLAUDE_CUSTOM_BIN), so nothing runs that bills; ELECTRON_RUN_AS_NODE is deleted
 * before each window launch (Claude Code is itself an Electron app and exports it); the registry, portraits and uploads
 * point at temp folders. The app is driven through CLAUDE_CUSTOM_TABS_PROBE (app/main.js), which does nothing when unset.
 * Every process it started is ended through host/kill-tree.js by pid AND start time (verify/lib/seen-pids.js), never by name.
 * WINDOWS ONLY (cmd.exe).
 */
const { execFileSync, spawn } = require('child_process');
const { spawnElectron, noteChild } = require('./lib/launch-electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HARNESS_DIR = path.join(ROOT, '.harness');
const { createHygieneRegistry } = require('./lib/process-hygiene');
const { readIdentity } = require(path.join(ROOT, 'host', 'host-identity'));
const { samePath } = require(path.join(ROOT, 'verify', 'lib', 'run-hosts'));   // by real path: 8.3 vs long (#237, PR #284 S3)
const { sendControl } = require(path.join(ROOT, 'host', 'host-client'));
const sideSession = require(path.join(ROOT, 'host', 'side-session'));
// A host's teardown is bounded by the host itself (host/bounded-shutdown.js: the pty kill is proven by start time, up to 30 s on a
// loaded machine, then 15 s more). Measured on 2026-11-04: with 15 s / 20 s waits here, 3 of 4 runs saw a side host still ending when
// the wait ran out. So "the host is gone" is awaited for the host's own bound, and the time it took is printed.
const HOST_GONE_MS = require(path.join(ROOT, 'host', 'bounded-shutdown')).SHUTDOWN_BOUND_MS + 10000;
const { buildClaudeArgs } = require(path.join(ROOT, 'host', 'settings-writer'));

if (process.platform !== 'win32') {
  console.log('SKIP: this probe drives cmd.exe; Windows only');
  process.exit(0);
}

const hygiene = createHygieneRegistry();
hygiene.setResumeFn(() => true);
hygiene.install();

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-probe-side-'));
const container = path.join(tmp, 'proj');
const dev = path.join(container, 'dev');
const featA = path.join(container, 'feat-a');
const userData = path.join(tmp, 'user-data');
const shotDir = process.argv[2] ? path.resolve(process.argv[2]) : tmp;
const git = (cwd, ...args) => execFileSync('git', [
  '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args,
], { cwd, stdio: 'pipe', windowsHide: true, encoding: 'utf8' });

let failures = 0;
let skipped = false;      // set when the app never came up, so later checks are not answered wrongly
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
};

async function waitFor(fn, ms = 20000, step = 250) {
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

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
};

function makeContainer() {
  fs.mkdirSync(dev, { recursive: true });
  git(dev, 'init', '-q', '-b', 'develop');
  git(dev, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(dev, 'worktree', 'add', '-q', featA, '-b', 'feat/a');
  git(dev, 'worktree', 'add', '-q', path.join(container, 'feat-b'), '-b', 'feat/b');
}

// --- one app instance = one "window" --------------------------------------------------
let windowNo = 0;
async function launchApp(cwd) {
  windowNo++;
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
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CLAUDE_CUSTOM_PORT;
  delete env.CLAUDE_CUSTOM_TOKEN;
  fs.mkdirSync(env.CLAUDE_CUSTOM_REGISTRY, { recursive: true });
  const child = spawnElectron(require(path.join(ROOT, 'node_modules', 'electron')),
    [ROOT, `--user-data-dir=${userData}`], { cwd: ROOT, env }, { keepEnv: ['CLAUDE_CUSTOM_BIN', 'CLAUDE_CUSTOM_CWD', 'CLAUDE_CUSTOM_PORT', 'CLAUDE_CUSTOM_PORTRAITS', 'CLAUDE_CUSTOM_REGISTRY', 'CLAUDE_CUSTOM_SCREENSHOT', 'CLAUDE_CUSTOM_SCREENSHOT_DELAY', 'CLAUDE_CUSTOM_TABS_PROBE', 'CLAUDE_CUSTOM_TABS_PROBE_TOKEN', 'CLAUDE_CUSTOM_TOKEN', 'CLAUDE_CUSTOM_UPLOADS'] });
  hygiene.registerChild(child);
  const app = { no: windowNo, port, token, child, out: '', exited: false, exitCode: null };
  child.stdout.on('data', d => { app.out += d; });
  child.stderr.on('data', d => { app.out += d; });
  child.on('exit', (code) => { app.exited = true; app.exitCode = code; hygiene.unregisterSpawnedTree(child.pid); });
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

const state = (app) => command(app, { cmd: 'state' });
const labelsOf = (s) => (s && s.tabs ? s.tabs.map(t => t.label) : []);
const tabOf = (s, label) => (s && s.tabs ? s.tabs.find(t => t.label === label) : null);
const hostOf = (s, label) => (s && s.hosts ? s.hosts.find(h => h.label === label) : null);
const domOf = (s, label) => (s && Array.isArray(s.stripDom) ? s.stripDom.find(d => d.label === label) : null);
const SIDE_A = 'feat/a \u00b7 side';

async function driverUp(app) {
  return waitFor(async () => {
    if (app.exited) throw new Error('the app exited');
    const s = await state(app);
    return s && s.ok ? s : null;
  }, 40000, 500);
}

async function quit(app) {
  if (!app.exited) await command(app, { cmd: 'quit' }, 5000);
  await waitFor(() => app.exited, 15000, 200);
  if (!app.exited) hygiene._emergencyCleanup('quit-timeout');
}

// The raw identity files of the hosts serving `dir` (the OS-level ground truth of which hosts run), side flag included.
function identitiesUnder(dir) {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(path.join(HARNESS_DIR, 'hosts')).filter(f => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    const port = Number(f.replace(/\.json$/, ''));
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, 'hosts', f), 'utf8')); } catch { continue; }
    const id = readIdentity({ dir: HARNESS_DIR, port });
    if (id && raw && samePath(id.cwd, dir)) out.push({ ...id, claudePid: raw.claudePid, processStartedAt: raw.processStartedAt });
  }
  return out;
}

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
function commandLineOf(pid) {
  if (!Number.isInteger(pid)) return null;
  try {
    return execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim();
  } catch { return null; }
}

const seenPids = require(path.join(ROOT, 'verify', 'lib', 'seen-pids')).createSeenPids();
const remember = (s) => { for (const h of (s && s.hosts) || []) if (Number.isInteger(h.pid)) seenPids.see(h.pid); };

function killEverything() {
  for (const id of identitiesUnder(featA).concat(identitiesUnder(dev), identitiesUnder(path.join(container, 'feat-b')))) {
    seenPids.add(id.pid, id.processStartedAt);
  }
  seenPids.endAll();
}

function removeTemp() {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) {
    console.log(`(could not remove ${tmp}: ${e.message})`);
  }
}
hygiene.addCleanup(killEverything);

const tokenOf = (port) => fs.readFileSync(path.join(HARNESS_DIR, 'hosts', `${port}.token`), 'utf8').trim();
const pngOk = (f) => { try { const b = fs.readFileSync(f); return b.length > 2000 && b.slice(0, 8).toString('hex') === '89504e470d0a1a0a'; } catch { return false; } };

// --- the probe ---------------------------------------------------------------------------
async function main() {
  console.log('temp repo:', tmp);
  fs.mkdirSync(shotDir, { recursive: true });
  makeContainer();

  let app = await launchApp(container);
  let s = await driverUp(app);
  if (!s) {
    check('the window came up and its driver answers', false, `\n${app.out.split('\n').slice(-25).join('\n')}`);
    skipped = true;
    await quit(app);
    return;
  }
  check('the window came up and its driver answers', true, `pid ${app.child.pid}`);
  s = await waitFor(async () => { const x = await state(app); return labelsOf(x).length >= 3 ? x : null; }, 30000);
  remember(s);
  check('three tabs, dev first, and no side tab until one is asked for',
    !!s && JSON.stringify(labelsOf(s)) === JSON.stringify(['develop', 'feat/a', 'feat/b']), s ? labelsOf(s).join(', ') : 'no tabs');
  if (!s) { skipped = true; return; }

  // The branch tab's own session first, so there are two hosts on one folder to tell apart.
  const sel = await command(app, { cmd: 'select', label: 'feat/a' }, 60000);
  s = await state(app);
  remember(s);
  const aHost = hostOf(s, 'feat/a');
  check("feat/a's own host is running", !!sel.ok && sel.started === true && !!aHost && alive(aHost.pid), JSON.stringify(sel));
  if (!aHost) { skipped = true; return; }

  // ===== open =====
  const opened = await command(app, { cmd: 'side-open', label: 'feat/a' }, 60000);
  s = await waitFor(async () => { const x = await state(app); return tabOf(x, SIDE_A) && tabOf(x, SIDE_A).started ? x : null; }, 40000);
  remember(s);
  check('Open side session on feat/a: the tab "feat/a \u00b7 side" is there, started, and the open succeeded', !!s && opened.ok === true, JSON.stringify(opened));
  if (!s) { skipped = true; return; }
  check('it sits right after its branch tab, before feat/b',
    JSON.stringify(labelsOf(s)) === JSON.stringify(['develop', 'feat/a', SIDE_A, 'feat/b']), labelsOf(s).join(', '));
  const sideTab = tabOf(s, SIDE_A);
  check('it is selected, a reader, and closable', sideTab.selected === true && sideTab.role === 'reader' && sideTab.closable === true, JSON.stringify(sideTab));
  s = await waitFor(async () => { const x = await state(app); return domOf(x, SIDE_A) ? x : null; }, 15000) || s;
  const dom = domOf(s, SIDE_A);
  check('the strip PAINTED it as a small side tab with a close button', !!dom && dom.side === true && dom.hasClose === true, JSON.stringify(dom));
  check('and its hover says what it is', !!dom && /No Bash, PowerShell, Edit, Write or MCP/.test(dom.title || ''), dom && dom.title);
  check('the side tab\'s page rendered and connected (xterm mounted)', !!(await waitFor(async () => {
    const x = await state(app);
    return x.viewDom && x.viewDom.xterm > 0 && x.viewDom.hasTerm ? x : null;
  }, 30000)));
  const shot1 = path.join(shotDir, 'side-session-open.png');
  const r1 = await command(app, { cmd: 'screenshot', file: shot1 });
  check('a screenshot of the strip with the side tab selected is a real image', !!r1.ok && pngOk(r1.stripFile), r1.stripFile);

  // ===== hosts, argv, lock =====
  const sideHost = hostOf(s, SIDE_A);
  check('a SECOND host: its own pid and port, the branch tab\'s host untouched',
    !!sideHost && sideHost.pid !== aHost.pid && sideHost.port !== aHost.port && alive(aHost.pid) && alive(sideHost.pid),
    sideHost && `side ${sideHost.pid}:${sideHost.port}, branch ${aHost.pid}:${aHost.port}`);
  const ids = identitiesUnder(featA);
  const sideId = ids.find(i => i.pid === (sideHost && sideHost.pid));
  const mainId = ids.find(i => i.pid === aHost.pid);
  check('the identity files say so: side:true for the side host only, both serving feat-a',
    !!sideId && !!mainId && sideId.side === true && mainId.side !== true, JSON.stringify(ids.map(i => ({ pid: i.pid, side: i.side === true }))));
  if (sideId) seenPids.add(sideId.pid, sideId.processStartedAt);
  if (mainId) seenPids.add(mainId.pid, mainId.processStartedAt);

  const sideLine = await waitFor(async () => {
    const id = identitiesUnder(featA).find(i => i.pid === (sideHost && sideHost.pid));
    return id && id.claudePid ? commandLineOf(id.claudePid) : null;
  }, 20000, 500);
  const mainLine = await waitFor(async () => {
    const id = identitiesUnder(featA).find(i => i.pid === aHost.pid);
    return id && id.claudePid ? commandLineOf(id.claudePid) : null;
  }, 20000, 500);
  check('the side claude runs with --permission-mode plan and WITHOUT --dangerously-skip-permissions',
    !!sideLine && /--permission-mode\s+plan/.test(sideLine) && !/--dangerously-skip-permissions/.test(sideLine), sideLine || 'no command line');
  // Plan mode is only where a session STARTS (Shift+Tab or accepting the plan leaves it); the deny rule is what holds in every
  // mode. Whether the CLI enforces it after a mode change takes a model turn to show, which bills, so this pins what the OS
  // says was passed (PR #149 Dexter 1); the CLI's deny-before-prompt behaviour is its documented one.
  const toolsOf = (line, flag) => { const m = new RegExp(flag + '\\s+"?([A-Za-z,]+)"?').exec(line || ''); return m ? m[1].split(',') : null; };
  const lineTools = toolsOf(sideLine, '--tools');
  const lineDenied = toolsOf(sideLine, '--disallowedTools');
  check('and is offered ONLY the read-only built-in tools (--tools), with PowerShell and Monitor in neither that list nor outside the deny',
    !!lineTools && JSON.stringify(lineTools) === JSON.stringify(sideSession.SIDE_ALLOWED_TOOLS)
    && !lineTools.includes('PowerShell') && !lineTools.includes('Monitor') && !lineTools.includes('Bash'), sideLine || 'no command line');
  check('and PowerShell and Monitor are denied by name too, with no MCP server loaded (--strict-mcp-config)',
    !!lineDenied && lineDenied.includes('PowerShell') && lineDenied.includes('Monitor') && lineDenied.includes('Bash')
    && /--strict-mcp-config/.test(sideLine || '') && !/--mcp-config/.test(sideLine || ''), sideLine || 'no command line');
  check('the branch tab\'s claude is the other way round (bypass, no plan mode, nothing denied)',
    !!mainLine && /--dangerously-skip-permissions/.test(mainLine) && !/--permission-mode/.test(mainLine) && !/--disallowedTools/.test(mainLine) && !/--tools/.test(mainLine), mainLine || 'no command line');

  // ===== the REAL CLI's tool list, with no billed call =====
  // `claude -p` prints its init message (with the tools it will offer) BEFORE any model request, and ANTHROPIC_BASE_URL on a dead port
  // lets nothing be sent. So the args the side host really passes are measured against the installed CLI: only the allow-list exists in
  // the session (PowerShell, Monitor and Bash are not there), and an unrestricted session's tools are all ones this repo has reviewed.
  // The init line arrives within seconds; the process then keeps retrying its dead endpoint, so it is read as a stream and the child is
  // ended through its own handle the moment the line is in.
  const initTools = (extra) => new Promise((resolve) => {
    const exe = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (!fs.existsSync(exe)) { resolve({ skipped: exe }); return; }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-probe-side-cli-'));
    const child = spawn(exe, ['-p', 'hi', '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--no-session-persistence', ...extra],
      { cwd, windowsHide: true, env: { ...process.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'ignore'] });
    noteChild(child);   // the lock's work record covers a host / claude this probe started by hand (BACKLOG #112)
    let buf = '';
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* already gone */ }
      setTimeout(() => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* temp */ } }, 1500);
      resolve(v);
    };
    const timer = setTimeout(() => finish({ error: 'no init message in 60 s' }), 60000);
    child.on('error', (e) => finish({ error: e.message }));
    child.on('exit', () => finish({ error: 'exited before its init message' }));
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let j = null;
        try { j = JSON.parse(l); } catch { continue; }
        if (j && j.type === 'system' && j.subtype === 'init') { finish({ tools: j.tools, mcp: (j.mcp_servers || []).map(m => m.name), mode: j.permissionMode }); return; }
      }
    });
  });
  const real = await initTools(buildClaudeArgs({ settingsFile: null, helperExists: false, side: true }));
  if (real.skipped) console.log(`SKIP  the CLI's claude.exe is not at ${real.skipped}: its real tool list was not measured`);
  else {
    check('the REAL CLI, given the side args, offers exactly the read-only tools: no Bash, PowerShell, Monitor, Edit or Write; no MCP; plan mode',
      !!real.tools && real.tools.every(t => sideSession.SIDE_ALLOWED_TOOLS.includes(t)) && real.tools.includes('Read')
      && !real.tools.some(t => ['Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'NotebookEdit'].includes(t)) && real.mcp.length === 0 && real.mode === 'plan',
      JSON.stringify(real));
    const open = await initTools([]);
    // mcp__<server>__<tool> names are whatever connectors the signed-in account has (they differ per machine and per day), not the CLI's
    // built-ins. They are fenced by --strict-mcp-config, which the check above measures on the real CLI (mcp: [] in a side session).
    const builtIn = (open.tools || []).filter(t => !t.startsWith('mcp__'));
    check('and every built-in tool an UNRESTRICTED session of the installed CLI offers has been reviewed (a new one fails here until it is classified)',
      !!open.tools && builtIn.length > 20 && builtIn.every(t => sideSession.SIDE_REVIEWED_TOOLS.includes(t)),
      JSON.stringify(open.tools ? builtIn.filter(t => !sideSession.SIDE_REVIEWED_TOOLS.includes(t)) : open));
  }

  // The session lock lives in the worktree's git dir: the branch tab's host holds it, the side host does not.
  const gitDir = git(featA, 'rev-parse', '--git-dir').trim();
  const lockDir = path.isAbsolute(gitDir) ? gitDir : path.join(featA, gitDir);
  let lockPid = null;
  try {
    const name = fs.readdirSync(lockDir).find(f => /lock/i.test(f) && /claude-custom|session/i.test(f));
    if (name) lockPid = JSON.parse(fs.readFileSync(path.join(lockDir, name), 'utf8')).pid;
  } catch { /* reported below */ }
  check('the session lock names the branch tab\'s host, never the side host',
    Number.isInteger(lockPid) && lockPid === aHost.pid && lockPid !== (sideHost && sideHost.pid), `lock pid ${lockPid}, branch host ${aHost.pid}`);

  // ===== once, stays =====
  const hostCount = identitiesUnder(featA).length;
  const again = await command(app, { cmd: 'side-open', label: 'feat/a' }, 60000);
  s = await state(app);
  check('opening it again goes to the live one and spawns nothing',
    again.ok === true && again.already === true && identitiesUnder(featA).length === hostCount && labelsOf(s).filter(l => l === SIDE_A).length === 1
    && (hostOf(s, SIDE_A) || {}).pid === sideHost.pid, JSON.stringify(again));
  await command(app, { cmd: 'select', label: 'feat/b' }, 60000);
  await sleep(3500);   // a poll happens
  s = await state(app);
  remember(s);
  check('it stays: another tab selected, a poll passed, the side tab and its host are still there',
    !!tabOf(s, SIDE_A) && alive(sideHost.pid), labelsOf(s).join(', '));

  // ===== reopen: stop the side host =====
  const stopped = await sendControl({ port: sideHost.port, token: tokenOf(sideHost.port), msg: { type: 'stop' } });
  const stopT0 = Date.now();
  const gone = await waitFor(async () => !alive(sideHost.pid), HOST_GONE_MS, 250);
  console.log(`NOTE  the stopped side host took ${Date.now() - stopT0} ms to end`);
  // The reply to a stop is the socket closing; a host that takes a moment to tear down can outlast the client's 3 s wait, so
  // the answer is reported, and what is judged is whether the host is really gone.
  check('stopping the side host ends it (the branch tab\'s host is untouched)', !!gone && alive(aHost.pid), JSON.stringify(stopped));
  const endedState = await waitFor(async () => { const x = await state(app); return /ended/.test(((tabOf(x, SIDE_A) || {}).phaseText) || '') ? x : null; }, 15000, 400);
  check('its tab says the side session ended and how to reopen it', !!endedState, endedState ? tabOf(endedState, SIDE_A).phaseText : 'no phase text');
  const reopened = await command(app, { cmd: 'side-open', label: 'feat/a' }, 60000);
  s = await waitFor(async () => { const x = await state(app); return tabOf(x, SIDE_A) && tabOf(x, SIDE_A).started && hostOf(x, SIDE_A) && alive(hostOf(x, SIDE_A).pid) ? x : null; }, 40000);
  remember(s);
  const newSide = s && hostOf(s, SIDE_A);
  check('Open side session again starts a FRESH host, and there is still one side tab',
    reopened.ok === true && !!newSide && newSide.pid !== sideHost.pid && labelsOf(s).filter(l => l === SIDE_A).length === 1,
    newSide && `new pid ${newSide.pid}, old ${sideHost.pid}`);
  const shot2 = path.join(shotDir, 'side-session-reopened.png');
  const r2 = await command(app, { cmd: 'screenshot', file: shot2 });
  check('a screenshot of the reopened side session is a real image', !!r2.ok && pngOk(r2.stripFile), r2.stripFile);

  // ===== closed by hand (Ricardo's look, 2026-10-26: "when opening a side session, this one can't be closed") =====
  // Each way a person has: a real click on the tab's x, then the tab's own right-click menu (the popup's template, clicked by the
  // driver). Either ends ONLY the side host and its claude; the branch tab's host stays, and Open side session starts a fresh one.
  let liveSide = newSide;
  for (const way of [
    { name: 'a real click on its x', cmd: { cmd: 'xClick', label: SIDE_A } },
    { name: 'its menu Close side session', cmd: { cmd: 'tabMenu', label: SIDE_A, item: 'Close side session' } },
  ]) {
    if (!liveSide) break;
    const sideId = identitiesUnder(featA).find(i => i.pid === liveSide.pid);
    if (way.cmd.cmd === 'tabMenu') {
      const menu = await command(app, { cmd: 'tabMenu', label: SIDE_A });
      check('the side tab menu is Go to side session and Close side session, both on',
        JSON.stringify((menu.items || []).map(i => [i.label, i.enabled])) === JSON.stringify([['Go to side session', true], ['Close side session', true]]), JSON.stringify(menu));
    }
    const confirmsBefore = ((await state(app)).confirms || []).length;
    const r = await command(app, way.cmd);
    const closeT0 = Date.now();
    const gone = await waitFor(async () => !alive(liveSide.pid) && !(sideId && sideId.claudePid && alive(sideId.claudePid)), HOST_GONE_MS, 300);
    console.log(`NOTE  ${way.name}: the side host and its claude took ${Date.now() - closeT0} ms to end`);
    const x = await waitFor(async () => { const y = await state(app); return y && !tabOf(y, SIDE_A) ? y : null; }, 10000, 300);
    check(`${way.name} closes the side tab: its host and its claude end, the branch tab's host stays, feat/a shows next, nothing asked`,
      r.ok === true && !!gone && !!x && alive(aHost.pid) && (tabOf(x, 'feat/a') || {}).selected === true && (x.confirms || []).length === confirmsBefore,
      `side host ${alive(liveSide.pid) ? 'alive' : 'gone'}, branch host ${alive(aHost.pid) ? 'alive' : 'GONE'}, tabs ${x ? labelsOf(x).join(', ') : '?'}`);
    const again2 = await command(app, { cmd: 'side-open', label: 'feat/a' }, 60000);
    s = await waitFor(async () => { const y = await state(app); return tabOf(y, SIDE_A) && tabOf(y, SIDE_A).started && hostOf(y, SIDE_A) && alive(hostOf(y, SIDE_A).pid) ? y : null; }, 40000);
    remember(s);
    const fresh = s && hostOf(s, SIDE_A);
    check(`and Open side session after ${way.name} starts a FRESH host`, again2.ok === true && !!fresh && fresh.pid !== liveSide.pid, JSON.stringify(again2));
    liveSide = fresh || null;
  }

  // ===== adopt: close the window, reopen =====
  const before = { side: liveSide && liveSide.pid, count: identitiesUnder(featA).length };
  await quit(app);
  check('closing the window leaves the side host running (detach), like every host', !!before.side && alive(before.side));
  app = await launchApp(container);
  s = await driverUp(app);
  if (!s) { check('the window reopened', false, app.out.split('\n').slice(-15).join('\n')); skipped = true; return; }
  s = await waitFor(async () => { const x = await state(app); return tabOf(x, SIDE_A) && tabOf(x, SIDE_A).started ? x : null; }, 40000);
  remember(s);
  check('reopened: the running side host came back as the side tab, same pid, nothing spawned',
    !!s && (hostOf(s, SIDE_A) || {}).pid === before.side && identitiesUnder(featA).length === before.count,
    s && `${(hostOf(s, SIDE_A) || {}).pid}/${before.side}, hosts ${identitiesUnder(featA).length}/${before.count}`);
  check('and the branch tab did not pick the side host up as its own',
    !!s && !!hostOf(s, 'feat/a') && hostOf(s, 'feat/a').pid === aHost.pid, s && `feat/a host ${(hostOf(s, 'feat/a') || {}).pid}/${aHost.pid}`);

  // ===== ends with its branch tab =====
  const closed = await command(app, { cmd: 'close', label: 'feat/a' });
  const bothGone = await waitFor(async () => !alive(aHost.pid) && !alive(before.side), 20000, 300);
  s = await state(app);
  check('hand-closing feat/a ends BOTH hosts', closed.ok === true && !!bothGone, JSON.stringify(closed));
  check('and both tabs leave the strip', !!s && !tabOf(s, 'feat/a') && !tabOf(s, SIDE_A), labelsOf(s).join(', '));
  check('the folder is still there', fs.existsSync(featA));
  await quit(app);
}

(async () => {
  try {
    await main();
  } catch (err) {
    console.log(`FAIL  the probe threw: ${err && err.stack || err}`);
    failures++;
  } finally {
    hygiene._emergencyCleanup('done');     // ends the window(s) and, via the cleanup, every host it started
    await sleep(800);
    removeTemp();
  }
  if (skipped) {
    console.log(`\n${failures} FAILED -- the app or a host did not start, so the rest was never measured`);
    process.exit(1);
  }
  console.log(failures ? `\n${failures} FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
})();
