'use strict';
/**
 * The installed build's launches, run for real. (re-runnable; needs the installer's output installed to a TEMP folder)
 *
 *   node verify/smoke-installed-open.js <install-folder>        e.g. a temp folder from `claude-custom-setup-x.exe /S /D=<folder>`
 *
 * Two launches of the installed exe, in the order a person makes them:
 *   1. the Start menu's: no argument, started in its install folder. host/exe-entry.js decideEntry reads that as Jiandu Home (not the
 *      install folder as a project, PR #203 Dexter r2 N1's old failure), so this process shows Home and starts no project host;
 *   2. a project's: the folder as the one argument. One Jiandu process per install (host/app-lock-config.js, the lock in
 *      <install>\resources\app\.harness), so this launch hands its folder to process 1 and ends, and process 1 starts the project's host.
 *
 * SAFE. The host's `claude` is cmd.exe (CLAUDE_CUSTOM_BIN): nothing bills. The project is a temp git repo. The install's app lock and UI
 * state live in the install's own .harness, so the person's running Jiandu is never the one a launch is handed to. Electron is started
 * only through verify/lib/launch-electron.js (heavy lock, stopped by PID); the hosts it leaves are found by identity file and stopped by
 * PID with verify/lib/seen-pids.js. Nothing is stopped by name. The windows open on the desktop for the run. WINDOWS ONLY.
 */
const { launchElectron } = require('./lib/launch-electron');
const { readIdentity } = require('../host/host-identity');
const seenPids = require('./lib/seen-pids').createSeenPids();   // pid + start time: a reused pid is never killed
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const install = process.argv[2];
if (!install || !fs.existsSync(path.join(install, 'claude-custom.exe'))) { console.error('usage: node verify/smoke-installed-open.js <install-folder>'); process.exit(2); }
const exe = path.join(install, 'claude-custom.exe');
const appDir = path.join(install, 'resources', 'app');
const harness = path.join(appDir, '.harness');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-open-smoke-'));
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj);
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'init', '-q', '-b', 'develop'], { cwd: proj, windowsHide: true });
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: proj, windowsHide: true });

const norm = (p) => path.resolve(p).toLowerCase();
const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
let failures = 0;
const check = (label, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  -- ${detail}` : ''}`); if (!ok) failures++; };

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(300); }
}
const common = { CLAUDE_CUSTOM_BIN: 'C:/Windows/System32/cmd.exe', CLAUDE_CUSTOM_REGISTRY: path.join(tmp, 'registry'), CLAUDE_CUSTOM_PORTRAITS: path.join(tmp, 'portraits'), CLAUDE_CUSTOM_UPLOADS: path.join(tmp, 'uploads') };
fs.mkdirSync(common.CLAUDE_CUSTOM_REGISTRY, { recursive: true });

// A launch that is handed over ends within seconds. When it ends before the launcher could read its start time, the launcher refuses
// it (it can't prove what it would stop): that is still a launch that ended, and the host check below says whether it was handed over.
async function start(label, args, { cwd } = {}) {
  let out = '';
  try {
    const h = await launchElectron({ electronPath: exe, args: [...args, `--user-data-dir=${path.join(tmp, 'ud-' + label)}`], extraEnv: common, cwd, label, stdio: ['ignore', 'pipe', 'pipe'] });
    h.child.stdout.on('data', d => { out += d; });
    h.child.stderr.on('data', d => { out += d; });
    h.out = () => out;
    return h;
  } catch (err) {
    if (/exited before its start time could be read/.test(String(err && err.message))) return { early: true, out: () => '', stop: async () => {} };
    throw err;
  }
}

function hostsFor(dir) {
  const found = [];
  try {
    for (const f of fs.readdirSync(path.join(harness, 'hosts')).filter(x => x.endsWith('.json'))) {
      const port = Number(f.replace(/\.json$/, ''));
      const id = readIdentity({ dir: harness, port });
      if (id && typeof id.cwd === 'string' && (dir === null || norm(id.cwd) === norm(dir))) found.push({ port, pid: id.pid, started: id.processStartedAt });
    }
  } catch { /* none yet */ }
  return found;
}

(async () => {
  const handles = [];
  try {
    // 1. The Start menu's launch: no argument, started in the install folder.
    const home = await start('home', [], { cwd: install });
    handles.push(home);
    const shown = await waitFor(() => /\[main\] home\s*:\s*shown/.test(home.out()), 60000);
    check('the Start menu launch (no argument, in the install folder) opens Jiandu Home', !!shown, home.out().slice(-400));
    check('...with the app lock on in the install\'s own .harness', new RegExp(`app lock\\s*:\\s*on \\(${esc(harness)}`, 'i').test(home.out()), (home.out().match(/app lock.*$/m) || [''])[0]);
    check('...and opens no project (no host serves the install folder or anything else)', hostsFor(null).length === 0, JSON.stringify(hostsFor(null)));
    check('...and does not read the install folder as a project', !new RegExp(`project\\s*:\\s*${esc(install)}`, 'i').test(home.out()));
    if (!shown) return;

    // 2. A project's launch: the folder as the argument. Handed to process 1, which starts the project's host.
    const proj1 = await start('proj', [proj]);
    handles.push(proj1);
    const ended = proj1.early || await waitFor(() => proj1.child.exitCode !== null && proj1.child.exitCode !== undefined, 30000);
    check('a second launch on a folder is handed to the running Jiandu and ends (one process per install)', !!ended, proj1.out().slice(-400));
    const host = await waitFor(() => hostsFor(proj)[0], 60000);
    check('the running Jiandu opens that folder: a host serves the project', !!host);
    check('the handed-over launch made no window of its own', !/\[main\] project\s*:/.test(proj1.out()), proj1.out().slice(-400));
  } finally {
    for (const h of handles.reverse()) { try { await h.stop(); } catch { /* gone */ } }
    for (const h of hostsFor(proj)) seenPids.add(h.pid, h.started);   // hosts this run started, found by their identity file inside its temp project
    seenPids.endAll();
    await sleep(1500);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* best effort */ }
    console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
    process.exit(failures ? 1 : 0);
  }
})().catch((e) => { console.error('crashed: ' + (e && e.stack)); process.exit(1); });
