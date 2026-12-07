'use strict';
/**
 * Run a verify/ probe (or any node script) in a CLEAN environment (BACKLOG #219):
 *
 *   node scripts/run-probe-clean.js verify/probe-tray.js [probe args...]
 *
 * A probe started from inside a claude-custom session inherits that session's ELECTRON_RUN_AS_NODE and every CLAUDE_CUSTOM_*
 * (CLAUDE_CUSTOM_PORT, _TOKEN, _PROJECT_STATE, _CWD ...). verify/lib/launch-electron.js strips them for the Electron it starts,
 * but the probe's OWN node keeps them, and so does every host or helper the probe starts itself. Measured 2026-11-11 (#219):
 * with them inherited, probe-worktree-tabs failed 5 more checks and probe-tab-strip-lanes 3. This runner starts the script with
 * them removed (CLAUDE_CUSTOM_PROBE_VISIBLE, the probe launcher's own switch, is kept), and passes stdio and the exit code through.
 *
 * Signals (PR #284 r1, Dexter 2 = Miguel Y5): the runner NEVER cuts the probe's own cleanup short. On Windows `child.kill(sig)` is
 * TerminateProcess for every signal, and the probe shares this console, so a Ctrl+C already reaches it and starts its own SIGINT path
 * (sweep the hosts, restore the files). The runner forwards nothing there: it waits for the probe to end, at most WAIT_MS, then says
 * the probe is still running (with its pid) and exits 130, leaving the probe to finish. On POSIX the terminal sends SIGINT to the whole
 * group, so only SIGTERM and SIGHUP (which reach the runner alone) are forwarded.
 *
 * It takes no heavy lock itself: the probe takes it (verify/lib/launch-electron.js, verify/lib/electron-main-lock.js).
 */
const { spawn } = require('child_process');
const path = require('path');

const KEEP = new Set(['CLAUDE_CUSTOM_PROBE_VISIBLE']);

function cleanEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (k === 'ELECTRON_RUN_AS_NODE') continue;
    if (k.startsWith('CLAUDE_CUSTOM_') && !KEEP.has(k)) continue;
    out[k] = v;
  }
  return out;
}

// How long the runner waits, after a signal, for the probe to finish its own cleanup before it says so and leaves.
const WAIT_MS = 120000;

/**
 * The runner's side of a signal (see the header). `proc`, `exit`, `log` and `setTimer` are seams for the tests.
 * The child's exit always ends the runner with the child's code; a death by signal (code null) is 1, never 0.
 */
function installSignalPolicy({ child, platform = process.platform, proc = process, waitMs = WAIT_MS,
  log = (m) => console.error(m), exit = (c) => process.exit(c), setTimer = setTimeout } = {}) {
  let waiting = null;
  const onSignal = (sig) => {
    if (platform !== 'win32' && sig !== 'SIGINT') { try { child.kill(sig); } catch { /* already gone */ } }
    if (waiting !== null) return;
    waiting = setTimer(() => {
      log(`[run-probe-clean] ${sig}: the probe (pid ${child.pid}) is still running ${Math.round(waitMs / 1000)} s later; `
        + 'it is left running so its own cleanup is not cut short. End it by that pid only if it never finishes.');
      exit(130);
    }, waitMs);
    if (waiting && typeof waiting.unref === 'function') waiting.unref();
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) proc.on(sig, onSignal);
  child.on('exit', (code, signal) => exit(code === null ? (signal ? 1 : 0) : code));
}

function main(argv = process.argv.slice(2)) {
  if (argv.length === 0) {
    console.error('usage: node scripts/run-probe-clean.js <script.js> [args...]');
    return process.exit(2);
  }
  const [script, ...rest] = argv;
  const child = spawn(process.execPath, [path.resolve(script), ...rest], { stdio: 'inherit', env: cleanEnv(), windowsHide: true });
  child.on('error', (err) => { console.error(`[run-probe-clean] could not start ${script}: ${err.message}`); process.exit(1); });
  installSignalPolicy({ child });
}

if (require.main === module) main();

module.exports = { cleanEnv, installSignalPolicy, WAIT_MS };
