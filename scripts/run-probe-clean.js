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
 * them removed (CLAUDE_CUSTOM_PROBE_VISIBLE, the probe launcher's own switch, is kept), passes stdio and the exit code through,
 * and forwards Ctrl+C / SIGTERM to the child so the probe's own cleanup runs.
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

function main(argv = process.argv.slice(2)) {
  if (argv.length === 0) {
    console.error('usage: node scripts/run-probe-clean.js <script.js> [args...]');
    return process.exit(2);
  }
  const [script, ...rest] = argv;
  const child = spawn(process.execPath, [path.resolve(script), ...rest], { stdio: 'inherit', env: cleanEnv(), windowsHide: true });
  const forward = (sig) => () => { try { child.kill(sig); } catch { /* already gone */ } };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, forward(sig));
  child.on('error', (err) => { console.error(`[run-probe-clean] could not start ${script}: ${err.message}`); process.exit(1); });
  child.on('exit', (code, signal) => process.exit(code === null ? (signal ? 1 : 0) : code));
}

if (require.main === module) main();

module.exports = { cleanEnv };
