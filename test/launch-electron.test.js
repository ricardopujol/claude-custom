'use strict';
/**
 * verify/lib/launch-electron.js (BACKLOG #74 B): the one way a probe starts an Electron. Pinned here without
 * starting one: the environment it hands over, the ledger entry it writes, and the order it stops in
 * (polite first, wait, then kill by PID -- never by name).
 */
const test = require('node:test');
const assert = require('node:assert');
const { tmpDir } = require('./tmp-dir');
const EventEmitter = require('node:events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanElectronEnv, launchElectron, stopElectron } = require('../verify/lib/launch-electron');
const ledger = require('../host/pid-ledger');

test('the environment: ELECTRON_RUN_AS_NODE and every CLAUDE_CUSTOM_* are gone, the rest is kept', () => {
  const env = cleanElectronEnv({ PATH: 'p', ELECTRON_RUN_AS_NODE: '1', CLAUDE_CUSTOM_PORT: '7', CLAUDE_CUSTOM_X: 'y', KEEP: 'k' });
  assert.deepStrictEqual(env, { PATH: 'p', KEEP: 'k' });
});

test('the environment: what the probe sets explicitly is added AFTER the strip (it may be a CLAUDE_CUSTOM_ var)', () => {
  const env = cleanElectronEnv({ CLAUDE_CUSTOM_PORT: '7', ELECTRON_RUN_AS_NODE: '1' }, { CLAUDE_CUSTOM_BIN: 'cmd.exe', ELECTRON_RUN_AS_NODE: undefined });
  assert.strictEqual(env.CLAUDE_CUSTOM_BIN, 'cmd.exe');
  assert.ok(!('CLAUDE_CUSTOM_PORT' in env));
  assert.ok(!('ELECTRON_RUN_AS_NODE' in env), 'an extra of undefined does not re-add the variable');
});

test('the environment: the caller\'s object is not modified', () => {
  const src = { CLAUDE_CUSTOM_A: '1' };
  cleanElectronEnv(src);
  assert.deepStrictEqual(src, { CLAUDE_CUSTOM_A: '1' });
});

function fakes({ exitsOnPolite = true } = {}) {
  const calls = [];
  const child = new EventEmitter();
  child.pid = 4242;
  child.exitCode = null;
  const alive = { v: true };
  const die = () => { alive.v = false; child.exitCode = 0; child.emit('exit', 0); };
  return {
    calls, child, alive, die,
    spawnFn: (exe, args, opts) => { calls.push(['spawn', exe, args, opts]); return child; },
    startTimes: async (pids) => new Map(pids.map(p => [p, p === 4242 ? '777' : '555'])),
    kill: (pid) => { calls.push(['kill', pid]); die(); },
    polite: () => { calls.push(['polite']); if (exitsOnPolite) setTimeout(die, 5); },
  };
}

test('launch: spawns with the cleaned env, writes a ledger entry proven by start time, naming this process as the launcher', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const f = fakes();
    const file = path.join(dir, 'l.jsonl');
    const h = await launchElectron({
      electronPath: 'E.exe', args: ['app'], env: { ELECTRON_RUN_AS_NODE: '1', A: 'a' }, extraEnv: { B: 'b' }, label: 'probe-x',
      ledgerFile: file, spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555', install: false,
    });
    const [, exe, args, opts] = f.calls[0];
    assert.strictEqual(exe, 'E.exe');
    assert.deepStrictEqual(args, ['app']);
    assert.deepStrictEqual(opts.env, { A: 'a', B: 'b' });
    assert.strictEqual(h.pid, 4242);
    const [e] = ledger.readLedger(file);
    assert.strictEqual(e.pid, 4242);
    assert.strictEqual(e.start, '777');
    assert.strictEqual(e.kind, 'probe-window');
    assert.strictEqual(e.label, 'probe-x');
    assert.deepStrictEqual(e.launcher, { pid: process.pid, start: '555' });
    assert.ok(Number.isFinite(e.createdAt));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('launch: when the start time cannot be read the process is killed at once and the launch fails (no unproven process is left)', async () => {
  const f = fakes();
  await assert.rejects(launchElectron({
    electronPath: 'E.exe', args: [], env: {}, label: 'x', ledgerFile: path.join(os.tmpdir(), 'cc-never.jsonl'),
    spawnFn: f.spawnFn, startTimes: async () => null, selfStart: async () => '555', install: false, killFn: f.kill,
  }), /start time/);
  assert.deepStrictEqual(f.calls.filter(c => c[0] === 'kill'), [['kill', 4242]]);
});

test('stop: polite first, waits for the exit, and does NOT kill a process that left by itself', async () => {
  const f = fakes({ exitsOnPolite: true });
  const r = await stopElectron({ child: f.child, pid: 4242, start: '777', recorded: true }, { polite: f.polite, killFn: f.kill, politeMs: 2000 });
  assert.deepStrictEqual(f.calls.map(c => c[0]), ['polite']);
  assert.strictEqual(r.how, 'polite');
});

test('stop: when it does not leave in time it is killed BY PID, once', async () => {
  const f = fakes({ exitsOnPolite: false });
  const r = await stopElectron({ child: f.child, pid: 4242, start: '777', recorded: true }, { polite: f.polite, killFn: f.kill, politeMs: 30 });
  assert.deepStrictEqual(f.calls, [['polite'], ['kill', 4242]]);
  assert.strictEqual(r.how, 'killed');
});

test('stop: a polite step that throws still ends in the kill', async () => {
  const f = fakes({ exitsOnPolite: false });
  await stopElectron({ child: f.child, pid: 4242, start: '777', recorded: true }, { polite: () => { throw new Error('socket gone'); }, killFn: f.kill, politeMs: 30 });
  assert.deepStrictEqual(f.calls, [['kill', 4242]]);
});

test('stop: removes the ledger entry once the process is gone, and leaves it if the kill did not take', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const file = path.join(dir, 'l.jsonl');
    ledger.appendEntry(file, { pid: 4242, start: '777', launcher: null, label: 'x' });
    const f = fakes({ exitsOnPolite: true });
    await stopElectron({ child: f.child, pid: 4242, start: '777', recorded: true }, { polite: f.polite, killFn: f.kill, politeMs: 2000, ledgerFile: file });
    assert.deepStrictEqual(ledger.readLedger(file), []);

    ledger.appendEntry(file, { pid: 4242, start: '777', launcher: null, label: 'x' });
    const g = fakes({ exitsOnPolite: false });
    const r = await stopElectron({ child: g.child, pid: 4242, start: '777', recorded: true }, { polite: g.polite, killFn: () => {}, politeMs: 20, graceMs: 20, ledgerFile: file });
    assert.strictEqual(r.how, 'stuck');
    assert.strictEqual(ledger.readLedger(file).length, 1, 'a process that would not die stays in the ledger for the reaper');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- spawnElectron: the synchronous drop-in for `spawn(electron, args, opts)` the probes call --------------------

const { probeEnv, spawnElectron } = require('../verify/lib/launch-electron');

test('probeEnv: ELECTRON_RUN_AS_NODE always goes; a CLAUDE_CUSTOM_* equal to the parent\'s (inherited from a tab) goes', () => {
  const parent = { CLAUDE_CUSTOM_PORT: '7', CLAUDE_CUSTOM_PIPE: '\\\\.\\pipe\\tab', ELECTRON_RUN_AS_NODE: '1', PATH: 'p' };
  const child = { ...parent, KEEP: 'k' };
  assert.deepStrictEqual(probeEnv(child, parent), { PATH: 'p', KEEP: 'k' });
});

test('probeEnv: a CLAUDE_CUSTOM_* the probe set itself (new, or a different value) is kept', () => {
  const parent = { CLAUDE_CUSTOM_PIPE: 'tab-pipe', CLAUDE_CUSTOM_PORT: '7' };
  const child = { ...parent, CLAUDE_CUSTOM_PIPE: 'probe-pipe', CLAUDE_CUSTOM_BIN: 'cmd.exe' };
  assert.deepStrictEqual(probeEnv(child, parent), { CLAUDE_CUSTOM_PIPE: 'probe-pipe', CLAUDE_CUSTOM_BIN: 'cmd.exe' });
});

test('probeEnv: no env given means the parent\'s, cleaned; neither object is modified', () => {
  const parent = { CLAUDE_CUSTOM_PORT: '7', ELECTRON_RUN_AS_NODE: '1', A: 'a' };
  assert.deepStrictEqual(probeEnv(undefined, parent), { A: 'a' });
  assert.deepStrictEqual(parent, { CLAUDE_CUSTOM_PORT: '7', ELECTRON_RUN_AS_NODE: '1', A: 'a' });
});

function spawnFakes({ start = '777' } = {}) {
  const calls = [];
  const child = new EventEmitter();
  child.pid = 5151;
  child.exitCode = null;
  const die = () => { child.exitCode = 0; child.emit('exit', 0); };
  return {
    calls, child, die,
    spawnFn: (exe, args, opts) => { calls.push(['spawn', exe, args, opts]); return child; },
    startTimes: async (pids) => { calls.push(['startTimes', pids]); return start === null ? null : new Map(pids.map(p => [p, start])); },
    kill: (pid) => { calls.push(['kill', pid]); },
  };
}

test('spawnElectron: returns the child at once, with exe, args and the other options passed through and the env cleaned', () => {
  const f = spawnFakes();
  const child = spawnElectron('E.exe', ['app', '--x'], { cwd: 'C:/r', stdio: 'pipe', env: { ELECTRON_RUN_AS_NODE: '1', A: 'a' } },
    { spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555', ledgerFile: null, install: false, parentEnv: {} });
  assert.strictEqual(child, f.child);
  const [, exe, args, opts] = f.calls[0];
  assert.strictEqual(exe, 'E.exe');
  assert.deepStrictEqual(args, ['app', '--x']);
  assert.strictEqual(opts.cwd, 'C:/r');
  assert.strictEqual(opts.stdio, 'pipe');
  assert.deepStrictEqual(opts.env, { A: 'a' });
});

test('spawnElectron: writes a ledger entry proven by start time, and removes it when the child exits', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const file = path.join(dir, 'l.jsonl');
    const f = spawnFakes();
    const child = spawnElectron('E.exe', [], {}, { spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555',
      ledgerFile: file, install: false, label: 'probe-y', parentEnv: {} });
    assert.strictEqual(await child.ledgered, true);
    const [e] = ledger.readLedger(file);
    assert.strictEqual(e.pid, 5151);
    assert.strictEqual(e.start, '777');
    assert.strictEqual(e.label, 'probe-y');
    assert.deepStrictEqual(e.launcher, { pid: process.pid, start: '555' });
    f.die();
    assert.deepStrictEqual(ledger.readLedger(file), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('spawnElectron: an unreadable start time kills the child by pid and writes nothing', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const file = path.join(dir, 'l.jsonl');
    const f = spawnFakes({ start: null });
    const child = spawnElectron('E.exe', [], {}, { spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555',
      ledgerFile: file, install: false, killFn: f.kill, parentEnv: {} });
    assert.strictEqual(await child.ledgered, false);
    assert.deepStrictEqual(f.calls.filter(c => c[0] === 'kill'), [['kill', 5151]]);
    assert.deepStrictEqual(ledger.readLedger(file), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('spawnElectron: a child that exited before its start time was read is neither killed (its pid may be reused) nor recorded', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const file = path.join(dir, 'l.jsonl');
    const f = spawnFakes({ start: null });
    const child = spawnElectron('E.exe', [], {}, { spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555',
      ledgerFile: file, install: false, killFn: f.kill, parentEnv: {} });
    f.die();
    assert.strictEqual(await child.ledgered, false);
    assert.deepStrictEqual(f.calls.filter(c => c[0] === 'kill'), []);
    assert.deepStrictEqual(ledger.readLedger(file), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('launch: a child that exited before its start time was read is not killed by pid (its pid may be reused)', async () => {
  const f = fakes();
  await assert.rejects(launchElectron({
    electronPath: 'E.exe', args: [], env: {}, label: 'x', ledgerFile: path.join(os.tmpdir(), 'cc-never.jsonl'),
    spawnFn: f.spawnFn, startTimes: async () => { f.die(); return null; }, selfStart: async () => '555', install: false, killFn: f.kill,
  }), /exited/);
  assert.deepStrictEqual(f.calls.filter(c => c[0] === 'kill'), []);
});

test('the exit sweep kills, by pid, only the children still running', async () => {
  const { sweepLive } = require('../verify/lib/launch-electron');
  const a = spawnFakes(); a.child.pid = 6001;
  const b = spawnFakes(); b.child.pid = 6002;
  const kills = [];
  const opts = (f) => ({ spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555', ledgerFile: null,
    install: false, killFn: (pid) => kills.push(pid), parentEnv: {} });
  const ca = spawnElectron('E.exe', [], {}, opts(a));
  const cb = spawnElectron('E.exe', [], {}, opts(b));
  await ca.ledgered; await cb.ledgered;
  a.die();
  sweepLive();
  assert.deepStrictEqual(kills, [6002]);
});

test('stop: a child that has already exited is not killed by pid (its pid may be reused), and its ledger entry goes', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const file = path.join(dir, 'l.jsonl');
    ledger.appendEntry(file, { pid: 4242, start: '777', launcher: null, label: 'x' });
    const f = fakes();
    f.die();
    const r = await stopElectron({ child: f.child, pid: 4242, start: '777', recorded: true }, { killFn: f.kill, politeMs: 0, graceMs: 20, ledgerFile: file });
    assert.deepStrictEqual(f.calls.filter(c => c[0] === 'kill'), []);
    assert.strictEqual(r.how, 'gone');
    assert.deepStrictEqual(ledger.readLedger(file), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('spawnElectron: a launcher whose own start cannot be read is recorded as { pid, start: null }, which keeps the Electron (Dexter #3)', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const file = path.join(dir, 'l.jsonl');
    const f = spawnFakes();
    const child = spawnElectron('E.exe', [], {}, { spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => null,
      ledgerFile: file, install: false, parentEnv: {} });
    assert.strictEqual(await child.ledgered, true);
    const [e] = ledger.readLedger(file);
    assert.deepStrictEqual(e.launcher, { pid: process.pid, start: null });
    assert.deepStrictEqual(ledger.selectReapable([e], new Map([[5151, '777'], [process.pid, '1']])), [],
      'this launcher is running: its Electron is not reapable');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// PR #130 review, Dexter #7 = Miguel S2: value equality cannot tell "inherited from the tab" from "set by the probe to
// the same value", so the probe names what it set (keepEnv) and those are never dropped.
test('probeEnv: a CLAUDE_CUSTOM_* the probe names in keepEnv stays even when it equals the parent\'s value', () => {
  const parent = { CLAUDE_CUSTOM_CWD: 'C:/w', CLAUDE_CUSTOM_PORT: '7' };
  const child = { ...parent, CLAUDE_CUSTOM_CWD: 'C:/w' };
  assert.deepStrictEqual(probeEnv(child, parent, ['CLAUDE_CUSTOM_CWD']), { CLAUDE_CUSTOM_CWD: 'C:/w' });
  assert.deepStrictEqual(probeEnv(child, parent), {}, 'without keepEnv the equal value reads as inherited');
});

test('spawnElectron: keepEnv reaches the child env', () => {
  const f = spawnFakes();
  spawnElectron('E.exe', [], { env: { CLAUDE_CUSTOM_CWD: 'C:/w', CLAUDE_CUSTOM_PORT: '7' } },
    { spawnFn: f.spawnFn, startTimes: f.startTimes, selfStart: async () => '555', ledgerFile: null, install: false,
      parentEnv: { CLAUDE_CUSTOM_CWD: 'C:/w', CLAUDE_CUSTOM_PORT: '7' }, keepEnv: ['CLAUDE_CUSTOM_CWD'] });
  assert.deepStrictEqual(f.calls[0][3].env, { CLAUDE_CUSTOM_CWD: 'C:/w' });
});

// PR #130 review, Miguel S4: launchElectron and spawnElectron share one ledger path. Before, launchElectron never
// removed a child that exited by itself (its line waited for the reaper).
test('launch: a child that exits by itself leaves the ledger at once, as spawnElectron\'s does', async () => {
  const dir = tmpDir('cc-launch-test-');
  try {
    const f = fakes();
    const file = path.join(dir, 'l.jsonl');
    await launchElectron({ electronPath: 'E.exe', env: {}, ledgerFile: file, spawnFn: f.spawnFn, startTimes: f.startTimes,
      selfStart: async () => '555', install: false });
    assert.strictEqual(ledger.readLedger(file).length, 1);
    f.die();
    assert.deepStrictEqual(ledger.readLedger(file), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// PR #130 review, Miguel S3: the sweep's signal handlers run once and exit only when nothing else handles the signal,
// so a probe's own handler (and its async cleanup) is not cut short.
test('installSweep: a signal with no other listener sweeps and exits 130 / 143; with a probe\'s own listener it does not exit', () => {
  const { installSweep } = require('../verify/lib/launch-electron');
  const mk = () => { const p = new EventEmitter(); p.exits = []; p.exit = (c) => p.exits.push(c); return p; };
  const a = mk();
  installSweep(a);
  a.emit('SIGINT');
  assert.deepStrictEqual(a.exits, [130]);
  const b = mk();
  installSweep(b);
  b.on('SIGTERM', () => {});              // the probe's own handler
  b.emit('SIGTERM');
  assert.deepStrictEqual(b.exits, []);
  b.emit('SIGTERM');
  assert.strictEqual(b.listenerCount('SIGTERM'), 1, 'ours ran once and is gone; the probe\'s stays');
});

// BACKLOG #100 d: the machine-wide heavy-work lock is taken before the first launch (injected here; the real one is never touched).
test('heavy lock: ensure() runs before the Electron is spawned, for launchElectron and spawnElectron', async () => {
  const f = fakes();
  const order = [];
  const heavyLock = { ensure: () => order.push('lock') };
  const spawnFn = (...a) => { order.push('spawn'); return f.spawnFn(...a); };
  await launchElectron({ electronPath: 'E.exe', env: {}, ledgerFile: null, spawnFn, startTimes: f.startTimes,
    selfStart: async () => '555', install: false, heavyLock });
  const f2 = fakes();
  spawnElectron('E.exe', [], {}, { spawnFn: (...a) => { order.push('spawn'); return f2.spawnFn(...a); }, startTimes: f2.startTimes,
    selfStart: async () => '555', ledgerFile: null, install: false, parentEnv: {}, heavyLock });
  assert.deepStrictEqual(order, ['lock', 'spawn', 'lock', 'spawn']);
});

test('heavy lock: busy means nothing is spawned and the error reaches the probe', async () => {
  const f = fakes();
  const heavyLock = { ensure: () => { throw new Error('busy: hub'); } };
  await assert.rejects(launchElectron({ electronPath: 'E.exe', env: {}, ledgerFile: null, spawnFn: f.spawnFn,
    startTimes: f.startTimes, selfStart: async () => '555', install: false, heavyLock }), /busy: hub/);
  assert.throws(() => spawnElectron('E.exe', [], {}, { spawnFn: f.spawnFn, startTimes: f.startTimes, ledgerFile: null,
    install: false, parentEnv: {}, heavyLock }), /busy: hub/);
  assert.strictEqual(f.calls.filter(c => c[0] === 'spawn').length, 0);
});

test('heavy lock: HEAVY_LOCK_HELD survives the env stripping, so a spawned node child is re-entrant too', () => {
  assert.strictEqual(cleanElectronEnv({ HEAVY_LOCK_HELD: '1', CLAUDE_CUSTOM_X: 'y' }).HEAVY_LOCK_HELD, '1');
  const { probeEnv } = require('../verify/lib/launch-electron');
  assert.strictEqual(probeEnv({ HEAVY_LOCK_HELD: '1' }, { HEAVY_LOCK_HELD: '1' }).HEAVY_LOCK_HELD, '1');
});

// Miguel I3 / I4 / I5, Dexter 3: which processes take the lock, and what a refusal looks like.
test('heavy lock: a unit test process is not a probe, so launching with no heavyLock option takes no lock', () => {
  const { probeName } = require('../verify/lib/launch-electron');
  assert.strictEqual(probeName(process.argv[1]), null);
  assert.strictEqual(probeName(path.join(__dirname, '..', 'test', 'x.test.js')), null);
  assert.strictEqual(probeName(path.join(__dirname, '..', 'verify', 'probe-dock-tree.js')), 'probe-dock-tree.js', 'the owner label names the probe');
  assert.strictEqual(probeName(undefined), null);
  assert.strictEqual(probeName(path.join(__dirname, '..', 'verify2', 'probe-x.js')), null, 'a sibling dir that starts with "verify" is not verify/');
  assert.strictEqual(probeName(path.join(__dirname, '..', 'verify-old', 'probe-x.js')), null);
});

test('heavy lock: busy / too loaded is the reason, the NOT RUN line and exit 75, not a stack; other errors are thrown as they were', () => {
  const { takeLock } = require('../verify/lib/launch-electron');
  const { HeavyLockError } = require('../host/heavy-lock');
  const said = []; const exits = [];
  const busy = { ensure: () => { throw new HeavyLockError('busy', 'busy: hub. Wait and retry', { holder: 'hub (since 10:00:00)', waitedMs: 20 * 60000 }); } };
  assert.throws(() => takeLock(busy, (c) => exits.push(c), (m) => said.push(m)), HeavyLockError);   // the fake exit returns, so it rethrows
  assert.deepStrictEqual(exits, [75], '#178 b: NOT RUN is 75, never a probe\'s own failure code');
  assert.strictEqual(said.length, 2);
  assert.match(said[0], /did not run: busy: hub/);
  assert.strictEqual(said[1], '[heavy-lock] lock busy for 20 min, held by hub (since 10:00:00): NOT RUN', 'the NOT RUN line comes last');
  const other = { ensure: () => { throw new TypeError('x'); } };
  assert.throws(() => takeLock(other, (c) => exits.push(c), (m) => said.push(m)), TypeError);
  assert.deepStrictEqual(exits, [75], 'no exit for an unexpected error');
  assert.doesNotThrow(() => takeLock(null));
});

test('Dexter r2 1: the Electron root and its start time are recorded as the lock\'s work, for launchElectron and spawnElectron', async () => {
  const f = fakes();
  const seen = [];
  const heavyLock = { ensure: () => {}, addWork: (pid, start) => { seen.push([pid, start]); return true; } };
  const h = await launchElectron({ electronPath: 'E.exe', env: {}, ledgerFile: null, spawnFn: f.spawnFn,
    startTimes: f.startTimes, selfStart: async () => '555', install: false, heavyLock });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0][0], h.pid);
  assert.strictEqual(typeof seen[0][1], 'string');
  const f2 = fakes();
  const c = spawnElectron('E.exe', [], {}, { spawnFn: f2.spawnFn, startTimes: f2.startTimes, ledgerFile: null, install: false, parentEnv: {}, heavyLock });
  await c.ledgered;
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[1][0], c.pid);
});

test('BACKLOG #112: noteChild records a hand-started child twice (unknown start first, then its start time), and returns it', () => {
  const { noteChild } = require('../verify/lib/launch-electron');
  const seen = [];
  const heavyLock = { addWork: (pid, start) => { seen.push([pid, start]); return true; } };
  const child = { pid: 77 };
  assert.strictEqual(noteChild(child, heavyLock), child);
  assert.deepStrictEqual(seen, [[77, null], [77, undefined]]);
  const noPid = { pid: undefined };
  assert.strictEqual(noteChild(noPid, heavyLock), noPid, '#113 M3: the very child comes back, recorded or not');
  assert.strictEqual(seen.length, 2, 'a child with no pid is not recorded');
  assert.doesNotThrow(() => noteChild(child, null), 'no lock, nothing to record');
  assert.doesNotThrow(() => noteChild(child, { addWork: () => { throw new Error('disk'); } }), 'a failing record never stops the probe');
});

test('#112 M5: lockFor is declared before noteWork and noteChild, its users', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'verify', 'lib', 'launch-electron.js'), 'utf8');
  const at = (re) => { const m = re.exec(src); assert.ok(m, String(re)); return m.index; };
  const decl = at(/^const lockFor = /m);
  assert.ok(decl < at(/^const noteWork = /m), 'lockFor before noteWork');
  assert.ok(decl < at(/^const noteChild = /m), 'lockFor before noteChild');
});

// BACKLOG #234: the owner proof read each launch's start with ONE plain query (5 s). Under load it came back empty and the
// launcher killed a healthy Electron mid hand-over. With no reader handed in, the proof now uses the PATIENT one (one retry on
// the longer budget), as the app's own owner proof does since PR #261.
test('#234: with no startTimes handed in, the owner proof asks the patient reader, not the one-shot one', async () => {
  const procStart = require('../host/proc-start');
  const launcherPath = require.resolve('../verify/lib/launch-electron');
  const saved = { startTimes: procStart.startTimes, patientStartTimes: procStart.patientStartTimes, cached: require.cache[launcherPath] };
  const asked = [];
  procStart.startTimes = async (pids) => { asked.push('one-shot'); return null; };
  procStart.patientStartTimes = async (pids) => { asked.push('patient'); return new Map(pids.map(p => [p, '777'])); };
  delete require.cache[launcherPath];
  try {
    const { spawnElectron: fresh } = require('../verify/lib/launch-electron');
    const f = spawnFakes();
    const child = fresh('E.exe', [], {}, { spawnFn: f.spawnFn, selfStart: async () => '555', killFn: f.kill,
      ledgerFile: null, install: false, parentEnv: {}, heavyLock: null });
    assert.strictEqual(await child.ledgered, true);
    assert.deepStrictEqual(asked, ['patient']);
    assert.deepStrictEqual(f.calls.filter(c => c[0] === 'kill'), [], 'a launch the patient reader proved is not killed');
  } finally {
    procStart.startTimes = saved.startTimes;
    procStart.patientStartTimes = saved.patientStartTimes;
    require.cache[launcherPath] = saved.cached;
  }
});

// PR #277 Dexter 1: the launcher's OWN start (the ledger's `launcher.start`) is asked with the retry too, as app/main.js asks its
// own: a first query that timed out under load must not leave every launch of the next minute with a null launcher start.
test('Dexter 1: the launcher\'s own start time is read with the retry exec, as the app reads its own', () => {
  const procStart = require('../host/proc-start');
  const launcherPath = require.resolve('../verify/lib/launch-electron');
  const saved = { create: procStart.createSelfStartTime, cached: require.cache[launcherPath] };
  const seen = [];
  procStart.createSelfStartTime = (opts) => { seen.push(opts); return async () => '555'; };
  delete require.cache[launcherPath];
  try {
    require('../verify/lib/launch-electron');
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(typeof (seen[0] && seen[0].retryExec), 'function');
    assert.strictEqual(seen[0].retryExec, procStart.retryExec, 'the same longer-budget retry the app uses');
  } finally {
    procStart.createSelfStartTime = saved.create;
    require.cache[launcherPath] = saved.cached;
  }
});
