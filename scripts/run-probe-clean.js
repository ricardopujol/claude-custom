'use strict';
/**
 * Run a verify/ probe (or any node script) in a CLEAN environment (BACKLOG #219):
 *
 *   node scripts/run-probe-clean.js verify/probe-tray.js [probe args...]
 *
 * A probe started from inside a claude-custom session inherits that session's ELECTRON_RUN_AS_NODE and its CLAUDE_CUSTOM_*
 * identity (CLAUDE_CUSTOM_PORT, _TOKEN, _PROJECT_STATE, _CWD ...). verify/lib/launch-electron.js strips them for the Electron it starts,
 * but the probe's OWN node keeps them, and so does every host or helper the probe starts itself. Measured 2026-11-11 (#219):
 * with them inherited, probe-worktree-tabs failed 5 more checks and probe-tab-strip-lanes 3. This runner starts the script with
 * the session's own variables removed (DROP below; the switches a person sets on purpose are kept), and passes stdio and the exit
 * code through.
 *
 * Signals (PR #284 r1, Dexter 2 = Miguel Y5): the runner NEVER cuts the probe's own cleanup short. On Windows `child.kill(sig)` is
 * TerminateProcess for every signal, and the probe shares this console, so a Ctrl+C already reaches it and starts its own SIGINT path
 * (sweep the hosts, restore the files). The runner forwards nothing there: it waits for the probe to end, at most WAIT_MS, then says
 * the probe is still running (with its pid) and exits 130, leaving the probe to finish. On POSIX `child.kill(sig)` is a real signal,
 * so every signal the runner receives is forwarded (PR #284 r2, Dexter Low 1): a `kill -INT <runner pid>` reaches the runner ALONE,
 * and a SIGINT kept back left the probe running with no cleanup. A keyboard Ctrl+C, which the terminal also sends to the probe, then
 * reaches it twice; the probes' SIGINT paths clean up synchronously and exit, so the second one finds nothing left to do.
 *
 * It takes no heavy lock itself: the probe takes it (verify/lib/launch-electron.js, verify/lib/electron-main-lock.js).
 */
const { spawn } = require('child_process');
const path = require('path');

// host/tab-env.js PER_TAB_KEYS, named here rather than required: requiring it would pull this runner's slow, process-spawning tests
// into the Stryker command (test/stryker-config.test.js). test/tab-env.test.js fails if the two lists drift apart.
const SESSION_IDENTITY_KEYS = Object.freeze(['CLAUDE_CUSTOM_CWD', 'CLAUDE_CUSTOM_PORT', 'CLAUDE_CUSTOM_TOKEN', 'CLAUDE_CUSTOM_SESSION_ID',
  'CLAUDE_CUSTOM_SIDE_TAB', 'CLAUDE_CUSTOM_SIDE_SESSION', 'CLAUDE_CUSTOM_SHELL_HOST', 'CLAUDE_CUSTOM_PROJECT_ROOT', 'CLAUDE_CUSTOM_PROJECT_STATE']);

/*
 * WHAT goes (PR #284 r1, Dexter 6 = Miguel Y6): a DENY-list of what a claude-custom session hands its shells, never a CLAUDE_CUSTOM_*
 * wildcard. The wildcard also dropped the switches a person sets ON PURPOSE for a probe run (CLAUDE_CUSTOM_PROBE_REAL_CLAUDE,
 * _CONPTY, _BIN, _HELPER, _PROBE_DEBUG, _PROBE_VISIBLE, _QUOTA_DIR ...), and the probe then ran its free path and passed "green".
 * Dropped: ELECTRON_RUN_AS_NODE (the host runs as node), the tab's identity (host/tab-env.js PER_TAB_KEYS: its folder, port, token,
 * session, project), the session mark (host/pty-env.js), the mod server's port and token (host/host.js), and the probe/launcher
 * markers a probe window's tabs inherit (_TABS_PROBE, _TABS_PROBE_TOKEN, _ATTACH_ONLY). The names dropped are printed.
 */
const DROP = new Set(['ELECTRON_RUN_AS_NODE', ...SESSION_IDENTITY_KEYS,'CLAUDE_CUSTOM_SESSION', 'CLAUDE_CUSTOM_MOD_PORT', 'CLAUDE_CUSTOM_MOD_TOKEN',
  'CLAUDE_CUSTOM_TABS_PROBE', 'CLAUDE_CUSTOM_TABS_PROBE_TOKEN', 'CLAUDE_CUSTOM_ATTACH_ONLY']);

function cleanEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!DROP.has(k)) out[k] = v;
  return out;
}

const droppedNames = (env = process.env) => Object.keys(env).filter((k) => DROP.has(k)).sort();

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
    if (platform !== 'win32') { try { child.kill(sig); } catch { /* already gone */ } }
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
  const dropped = droppedNames();
  if (dropped.length) console.error(`[run-probe-clean] not passed to the probe (inherited from the session): ${dropped.join(', ')}`);
  const child = spawn(process.execPath, [path.resolve(script), ...rest], { stdio: 'inherit', env: cleanEnv(), windowsHide: true });
  child.on('error', (err) => { console.error(`[run-probe-clean] could not start ${script}: ${err.message}`); process.exit(1); });
  installSignalPolicy({ child });
}

if (require.main === module) main();

module.exports = { cleanEnv, droppedNames, installSignalPolicy, WAIT_MS, SESSION_IDENTITY_KEYS };
