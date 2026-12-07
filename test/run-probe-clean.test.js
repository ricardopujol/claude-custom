'use strict';
/**
 * scripts/run-probe-clean.js (#219): a probe started from inside a claude-custom session must not inherit the session's
 * ELECTRON_RUN_AS_NODE or its CLAUDE_CUSTOM_* identity (with them, probe-worktree-tabs failed 5 more checks and probe-tab-strip-lanes 3).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./tmp-dir');
const { cleanEnv } = require('../scripts/run-probe-clean');

test('cleanEnv drops ELECTRON_RUN_AS_NODE and the session\'s CLAUDE_CUSTOM_* identity; the launcher\'s visible switch stays', () => {
  const out = cleanEnv({ PATH: 'p', ELECTRON_RUN_AS_NODE: '1', CLAUDE_CUSTOM_PORT: '7774', CLAUDE_CUSTOM_PROJECT_STATE: 'C:\\dev',
    CLAUDE_CUSTOM_PROBE_VISIBLE: '1', HEAVY_LOCK_HELD: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'g' });
  assert.deepStrictEqual(out, { PATH: 'p', CLAUDE_CUSTOM_PROBE_VISIBLE: '1', HEAVY_LOCK_HELD: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'g' });
});

test('the child really runs without them, and its exit code comes back', () => {
  const script = path.join(__dirname, '..', 'scripts', 'run-probe-clean.js');
  const child = path.join(tmpDir('cc-run-probe-clean-'), 'print-env-keys.js');
  fs.writeFileSync(child, 'process.stdout.write(JSON.stringify(Object.keys(process.env))); process.exitCode = 3;\n');
  const r = spawnSync(process.execPath, [script, child], { encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CUSTOM_TOKEN: 'secret' } });
  assert.strictEqual(r.status, 3);
  const keys = JSON.parse(r.stdout);
  assert.ok(!keys.includes('ELECTRON_RUN_AS_NODE'));
  assert.ok(!keys.includes('CLAUDE_CUSTOM_TOKEN'));
});

// ---- PR #284 r1 (Dexter 2 = Miguel Y5): on Windows, child.kill('SIGINT') is TerminateProcess ----
// The console already gives the probe its own Ctrl+C; the runner's forward cut the probe's cleanup short. The runner now waits.
test('Dexter 2: a Ctrl+C at the runner does not cut the probe short: the probe finishes its cleanup and its exit code comes back', () => {
  const dir = tmpDir('cc-run-probe-clean-');
  const marker = path.join(dir, 'cleanup-done');
  const child = path.join(dir, 'slow-cleanup.js');
  // The probe's cleanup in progress: it takes 900 ms, writes the marker, and exits 7.
  fs.writeFileSync(child, `setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); process.exit(7); }, 900);\n`);
  // The runner gets SIGINT 250 ms in (the console's Ctrl+C, as Node raises it in the runner).
  const preload = path.join(dir, 'raise-sigint.js');
  fs.writeFileSync(preload, "setTimeout(() => process.emit('SIGINT', 'SIGINT'), 250);\n");
  const script = path.join(__dirname, '..', 'scripts', 'run-probe-clean.js');
  const r = spawnSync(process.execPath, ['-r', preload, script, child], { encoding: 'utf8', timeout: 30000 });
  assert.ok(fs.existsSync(marker), `the probe's cleanup ran to the end (runner said: ${r.stderr})`);
  assert.strictEqual(r.status, 7, 'the probe\'s own exit code comes back');
});

const { installSignalPolicy } = require('../scripts/run-probe-clean');
const { EventEmitter } = require('node:events');
function fakes(platform) {
  const proc = new EventEmitter();
  const child = new EventEmitter();
  child.pid = 4242;
  child.killed = [];
  child.kill = (sig) => { child.killed.push(sig); return true; };
  const exits = [];
  const lines = [];
  const timers = [];
  installSignalPolicy({ child, platform, proc, waitMs: 1000, log: (m) => lines.push(m), exit: (c) => exits.push(c),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } });
  return { proc, child, exits, lines, timers };
}

test('Dexter 2: on win32 no signal is forwarded; after the bounded wait the runner says the probe is left running, and exits 130', () => {
  const f = fakes('win32');
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) f.proc.emit(sig, sig);
  assert.deepStrictEqual(f.child.killed, [], 'nothing is TerminateProcess-ed');
  assert.strictEqual(f.timers.length, 1, 'one bounded wait, however many signals');
  assert.strictEqual(f.timers[0].ms, 1000);
  f.timers[0].fn();
  assert.match(f.lines.join('\n'), /4242[\s\S]*still running/);
  assert.deepStrictEqual(f.exits, [130]);
});

test('Dexter 2: the child\'s own exit is passed through; a signal death is non-zero', () => {
  const a = fakes('win32');
  a.child.emit('exit', 3, null);
  assert.deepStrictEqual(a.exits, [3]);
  const b = fakes('win32');
  b.child.emit('exit', null, 'SIGTERM');
  assert.deepStrictEqual(b.exits, [1]);
});

// PR #284 r2 (Dexter Low 1): `kill -INT <runner pid>` reaches the runner ALONE, so a SIGINT the runner kept to itself left the probe
// running with no cleanup. On POSIX every signal the runner receives goes on to the probe; the bounded wait and 130 stay.
test('Dexter r2 Low 1: on POSIX, a SIGINT sent to the runner alone is forwarded to the probe', () => {
  const f = fakes('linux');
  f.proc.emit('SIGINT', 'SIGINT');
  assert.deepStrictEqual(f.child.killed, ['SIGINT'], 'the probe hears the SIGINT and starts its own cleanup');
  assert.strictEqual(f.timers.length, 1, 'the runner still waits, bounded');
  f.timers[0].fn();
  assert.deepStrictEqual(f.exits, [130]);
});

test('Dexter r2 Low 1: on POSIX, SIGINT, SIGTERM and SIGHUP are all forwarded, in order; one bounded wait', () => {
  const f = fakes('darwin');
  f.proc.emit('SIGINT', 'SIGINT');
  f.proc.emit('SIGTERM', 'SIGTERM');
  f.proc.emit('SIGHUP', 'SIGHUP');
  assert.deepStrictEqual(f.child.killed, ['SIGINT', 'SIGTERM', 'SIGHUP']);
  assert.strictEqual(f.timers.length, 1);
});

// ---- PR #284 r1 (Dexter 6 = Miguel Y6): keep the switches a person sets ON PURPOSE; drop only what a session hands down ----
test('Dexter 6: the deliberate opt-in switches are kept', () => {
  const opt = { CLAUDE_CUSTOM_PROBE_REAL_CLAUDE: '1', CLAUDE_CUSTOM_CONPTY: 'builtin', CLAUDE_CUSTOM_BIN: 'C:/stub.cmd',
    CLAUDE_CUSTOM_HELPER: 'C:/h.exe', CLAUDE_CUSTOM_PROBE_DEBUG: '1', CLAUDE_CUSTOM_PROBE_VISIBLE: '1', CLAUDE_CUSTOM_QUOTA_DIR: 'C:/q' };
  assert.deepStrictEqual(cleanEnv({ PATH: 'p', ...opt }), { PATH: 'p', ...opt });
});

test('Dexter 6: every variable a claude-custom session hands its shells is dropped (tab identity, session mark, mod, probe port)', () => {
  // The tab identity keys are host/tab-env.js PER_TAB_KEYS; test/tab-env.test.js pins that the runner's copy matches them.
  const session = { ELECTRON_RUN_AS_NODE: '1', CLAUDE_CUSTOM_SESSION: '1', CLAUDE_CUSTOM_MOD_PORT: '9', CLAUDE_CUSTOM_MOD_TOKEN: 't',
    CLAUDE_CUSTOM_TABS_PROBE: '7790', CLAUDE_CUSTOM_TABS_PROBE_TOKEN: 'x', CLAUDE_CUSTOM_ATTACH_ONLY: '1',
    CLAUDE_CUSTOM_CWD: 'v', CLAUDE_CUSTOM_PORT: 'v', CLAUDE_CUSTOM_TOKEN: 'v', CLAUDE_CUSTOM_SESSION_ID: 'v', CLAUDE_CUSTOM_SIDE_TAB: 'v',
    CLAUDE_CUSTOM_SIDE_SESSION: 'v', CLAUDE_CUSTOM_SHELL_HOST: 'v', CLAUDE_CUSTOM_PROJECT_ROOT: 'v', CLAUDE_CUSTOM_PROJECT_STATE: 'v' };
  assert.deepStrictEqual(cleanEnv({ PATH: 'p', ...session }), { PATH: 'p' });
});

test('Dexter 6: the names dropped are reported, so a missing switch is never silent', () => {
  const { droppedNames } = require('../scripts/run-probe-clean');
  assert.deepStrictEqual(droppedNames({ PATH: 'p', CLAUDE_CUSTOM_PORT: '1', CLAUDE_CUSTOM_BIN: 'b', ELECTRON_RUN_AS_NODE: '1' }),
    ['CLAUDE_CUSTOM_PORT', 'ELECTRON_RUN_AS_NODE']);
});
