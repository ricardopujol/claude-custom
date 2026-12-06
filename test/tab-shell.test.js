'use strict';
/**
 * The tab shell's decisions, with every effect faked (app/tab-shell.js).
 *
 * The properties that cost something get a PROPERTY test: spawns are
 * serialised, `listening` is false only for a started tab whose port REFUSED
 * (never a timeout, never a starting or unstarted tab), and a poll that lists
 * no dev keeps every tab.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fc = require('fast-check');

const {
  createShell, createQueue, captureListening, observeWorktrees, sanitizeStatus,
  handleProbeCommand, noWindowText, shortcutFor, shortcutWillAct, focusStep, probeLineReader, menuText,
} = require('../app/tab-shell');
const { normPath } = require('../host/project-layout');
const tabModel = require('../app/tab-model');

// For the createShell calls that don't exercise PR 3: no scripts, no markers.
const NO_OPS = {
  available: () => ({ create: false, setup: false, remove: false }),
  create: async () => ({ ok: false, error: 'no' }), setup: async () => ({ ok: false, error: 'no' }),
  remove: async () => ({ ok: false, error: 'no' }),
};
const noMarker = () => null;

const ROOT = path.join(os.tmpdir(), 'cc-tabshell-proj');
const wt = (name) => path.join(ROOT, name);
const key = (name) => normPath(wt(name));

const porcelain = (entries) => entries.map(([name, branch]) =>
  `worktree ${wt(name).replace(/\\/g, '/')}\nHEAD 0123456789012345678901234567890123456789\n` +
  (branch ? `branch refs/heads/${branch}\n` : 'detached\n')).join('\n') + '\n';

const THREE = [['dev', 'develop'], ['feat-a', 'feat/a'], ['feat-b', 'feat/b']];

/** A spawned host's child process as the shell sees it: a pid, and 'exit' / 'error' events. */
function childOf(pid) {
  const child = new (require('node:events').EventEmitter)();
  child.pid = pid;
  return child;
}

/** A shell whose every effect is a recording fake. */
function harness({ usage, mode = 'tabs', list = porcelain(THREE), running = {}, launchedFrom = null, focused = true, spawnFails = false, marks, occupancy, resources, safety } = {}) {
  const h = {
    listText: list, listFails: false, running: { ...running },   // port -> cwd of a live host
    pidStops: [], pidWho: [], pidReply: null,
    spawns: [], controls: [], viewsMade: [], viewsGone: [], sent: [], changes: [], focusCalls: 0,
    confirm: true, confirms: [], resolveCalls: [], tokens: 0, failWait: false, spawnRegisters: true, gitInFlight: 0, gitMax: 0,
    // port -> the token file the host that BOUND that port wrote (host.js writes
    // it only on 'listening', PR #75 F2). Unset: a pre-existing host, `tok-<port>`.
    tokenFiles: {},
    identities: {},     // port -> { pid, startedAt } | null: `hosts/<port>.json`, written by the host that bound (#222)
    onSpawn: null,     // (spawn) => void, runs before a registering spawn binds
    hold: null,         // a promise every choosePort waits on while set
    // PR 3: normPath -> the branch /merged marked; the contract scripts' fakes.
    markers: {}, markerReads: [], opsCalls: [], probeOverride: null,
    available: { create: true, setup: true, remove: true },
    createResult: null, setupHold: null, setupResult: { ok: true, result: null }, onLine: null,
    removeResult: { ok: true, already: false },
    focused,            // the window's OS focus; a test flips it
    slept: [],          // the spaced waits typeMerged asked for
    openPr: true,       // Type /merged's gh re-check: true / false / null (unknown), or (branch) => that
    prAsks: [],
    logs: [],           // every log(...) call's arguments
  };
  // A worktree appears in git's list (what new-worktree.ps1 does).
  h.addWorktree = (name, branch) => { h.listText += '\n' + porcelain([[name, branch]]); };
  const base = 7700;
  const fileToken = (port) => (h.running[port] === undefined ? null
    : (h.tokenFiles[port] !== undefined ? h.tokenFiles[port] : `tok-${port}`));
  const deps = {
    mode, container: ROOT, cwd: wt('dev'), launchedFrom,
    log: (...a) => { h.logs.push(a); },
    git: {
      list: async () => {
        h.gitInFlight++; h.gitMax = Math.max(h.gitMax, h.gitInFlight);
        await settle();
        h.gitInFlight--;
        if (h.listFails) throw new Error('git broke');
        return h.listText;
      },
      marker: (p, branch) => {
        h.markerReads.push([normPath(p), branch]);
        return h.markers[normPath(p)] === branch ? { branch, pr: 1, mergedAt: '2026-09-30T00:00:00Z' } : null;
      },
    },
    ops: {
      available: () => ({ ...h.available }),
      create: async ({ branch }) => {
        h.opsCalls.push(['create', branch]);
        await settle();
        if (h.createResult) return h.createResult(branch);
        const dir = branch.replace(/\//g, '-');
        h.addWorktree(dir, branch);
        return { ok: true, path: wt(dir), branch, warning: null };
      },
      setup: async ({ path: p, onLine }) => {
        h.opsCalls.push(['setup', normPath(p)]);
        h.onLine = onLine;
        if (h.setupHold) await h.setupHold;
        return h.setupResult;
      },
      remove: async ({ path: p }) => {
        h.opsCalls.push(['remove', normPath(p)]);
        await settle();
        return typeof h.removeResult === 'function' ? h.removeResult(p) : h.removeResult;
      },
    },
    hosts: {
      choosePort: async (tab) => {
        h.resolveCalls.push(tab.key);
        if (h.hold) await h.hold;
        if (h.walk) {                                    // a test's walk: mutates state, may name the port, and the answer is `spawn` there
          let free = base;
          while (h.running[free] !== undefined) free++;
          const w = h.walk;
          h.walk = null;
          const named = w(free);
          return { port: named || free, action: 'spawn' };
        }
        // resolvePort's walk since PR #75 F1: a host of ours ANYWHERE in the
        // range beats the first free port.
        let free = null;
        for (let p = base; p < base + 50; p++) {
          const occ = h.running[p];
          if (occ === undefined) { if (free === null) free = p; continue; }
          if (normPath(occ) === tab.key) return { port: p, action: 'attach' };
        }
        return free === null ? null : { port: free, action: 'spawn' };
      },
      probe: async (port) => (h.probeOverride ? h.probeOverride(port)
        : (h.running[port] !== undefined ? 'listening' : 'refused')),
      spawn: ({ tab, port, token }) => {
        if (spawnFails) throw new Error('spawn exploded');
        h.spawns.push({ key: tab.key, port, token });
        if (h.onSpawn) h.onSpawn({ key: tab.key, port, token });
        const child = h.spawnChild ? h.spawnChild() : undefined;     // main.js's spawnHost returns the ChildProcess
        // A registering spawn binds -- unless something else bound the port first.
        if (h.spawnRegisters && h.running[port] === undefined) {
          h.running[port] = tab.cwd;
          h.tokenFiles[port] = token;
        }
        return child;
      },
      wait: async (port) => { if (h.onWait) h.onWait(port); return !h.failWait; },
      tokenFor: fileToken,
      tokenFile: fileToken,
      boundBy: (port) => {
        const v = h.identities[port];
        return typeof v === 'function' ? v() : (v === undefined ? null : v);     // a function = a reader that changes between polls (or throws)
      },
      newToken: () => `fresh-${++h.tokens}`,
      control: async (c) => { h.controls.push(c); return h.controlReply ? h.controlReply(c) : { ok: true, reply: null }; },
      // #129: the retry by pid. 'killed' | 'gone' end it; anything else (or a throw) means the host is still there.
      stopByPid: async (port, who) => { h.pidStops.push(port); h.pidWho.push(who); return h.pidReply ? h.pidReply(port) : 'killed'; },
      identity: () => null,
      readToken: () => null,
    },
    views: {
      create: (tab) => { const v = { tab: tab.key, id: h.viewsMade.length }; h.viewsMade.push(v); return v; },
      destroy: (tab) => h.viewsGone.push(tab.key),
      send: (tab, channel, payload) => { h.sent.push([tab.key, channel, payload]); if (h.onSend) h.onSend(tab, channel, payload); },
      owns: (tab, sender) => tab.view === sender,
    },
    ui: {
      confirmClose: async (tab, opts) => { h.confirms.push(opts || null); return h.confirm; },
      changed: (snap) => h.changes.push(snap),
      focusWindow: () => { h.focusCalls++; },
      isFocused: () => h.focused,
    },
  };
  deps.sleep = async (ms) => { h.slept.push(ms); };
  deps.prs = { openFor: async (folder, branch) => {
    h.prAsks.push([normPath(folder), branch]);
    return typeof h.openPr === 'function' ? h.openPr(branch) : h.openPr;
  } };
  if (usage !== undefined) deps.usage = usage;
  if (marks !== undefined) deps.marks = marks;
  if (occupancy !== undefined) deps.occupancy = occupancy;
  if (resources !== undefined) deps.resources = resources;
  if (safety !== undefined) deps.safety = safety;
  h.clock = 1_000_000_000;
  deps.now = () => h.clock;
  h.shell = createShell(deps);
  return h;
}

const labels = (h) => h.shell.model().map(e => e.label);
const settle = () => new Promise(r => setImmediate(r));
const flush = async () => { for (let i = 0; i < 6; i++) await settle(); };

// --- pure helpers ------------------------------------------------------------

test('createQueue runs in order, one at a time, and survives a failure', async () => {
  const q = createQueue();
  const order = [];
  let running = 0;
  let maxRunning = 0;
  const job = (name, ms, fail) => q.run(async () => {
    running++; maxRunning = Math.max(maxRunning, running);
    await new Promise(r => setTimeout(r, ms));
    order.push(name); running--;
    if (fail) throw new Error(name);
  });
  const results = await Promise.allSettled([job('a', 15), job('b', 1, true), job('c', 5)]);
  assert.deepStrictEqual(order, ['a', 'b', 'c']);
  assert.strictEqual(maxRunning, 1);
  assert.deepStrictEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled']);
});

test('captureListening: true when it answers, false ONLY when a started tab port refused; else left OUT', async () => {
  const tabs = [
    { key: 'a', started: true, starting: false, port: 1 },        // answers
    { key: 'b', started: true, starting: false, port: 2 },        // refused: its session ended
    { key: 'c', started: false, starting: true, port: null },     // starting
    { key: 'd', started: false, starting: false, port: null },    // never started
    { key: 'e', started: true, starting: true, port: 5 },         // mid-restart: unknown
    { key: 'f', started: true, starting: false, port: 6 },        // probe throws
    { key: 'g', started: true, starting: false, port: 7 },        // timed out: busy, NOT gone
    { key: 'h', started: false, starting: false, port: 8 },       // refused, but this window never started it
  ];
  const answer = { 1: 'listening', 2: 'refused', 5: 'refused', 7: 'unknown', 8: 'refused' };
  const out = await captureListening(tabs, async (p) => {
    if (p === 6) throw new Error('boom');
    return answer[p];
  });
  assert.deepStrictEqual(out, { a: true, b: false });
});

test('observeWorktrees: no text is NO observation; markers are read with the branch of THIS poll, never for dev', () => {
  assert.strictEqual(observeWorktrees(null, ROOT, noMarker), null);
  assert.strictEqual(observeWorktrees(undefined, ROOT, noMarker), null);
  const reads = [];
  const o = observeWorktrees(porcelain(THREE), ROOT, (p, b) => {
    reads.push([normPath(p), b]);
    if (b === 'feat/b') throw new Error('unreadable');      // a throw is "not merged"
    return b === 'feat/a' ? { branch: b } : null;
  });
  assert.deepStrictEqual(o.merged, { [key('feat-a')]: true });
  assert.deepStrictEqual(reads, [[key('feat-a'), 'feat/a'], [key('feat-b'), 'feat/b']]);
  assert.deepStrictEqual(o.worktrees.map(w => [w.isDev, w.branch]), [[true, 'develop'], [false, 'feat/a'], [false, 'feat/b']]);
  assert.deepStrictEqual(observeWorktrees(porcelain([...THREE, ['feat-c', null]]), ROOT, () => ({})).merged,
    { [key('feat-a')]: true, [key('feat-b')]: true }, 'a detached worktree has no branch to read a marker for');
  assert.deepStrictEqual(observeWorktrees('', ROOT, noMarker).merged, {});
});

test('sanitizeStatus keeps eight fields and never invents a value', () => {
  assert.deepStrictEqual(sanitizeStatus(null), { working: false, needsInput: false, finished: false, messages: 0, lock: null, health: null, turn: null, night: false, summary: null, summaryNote: null, program: null });
  assert.deepStrictEqual(
    sanitizeStatus({ working: 'yes', needsInput: 1, finished: 'true', lock: '', health: '', turn: 'busy', night: 'yes', extra: 1 }),
    { working: false, needsInput: false, finished: false, messages: 0, lock: null, health: null, turn: null, night: false, summary: null, summaryNote: null, program: null });
  assert.deepStrictEqual(
    sanitizeStatus({ working: true, needsInput: true, finished: true, messages: 3, lock: 'blocked', health: '↓3', turn: 'prompt', night: true }),
    { working: true, needsInput: true, finished: true, messages: 3, lock: 'blocked', health: '↓3', turn: 'prompt', night: true, summary: null, summaryNote: null, program: null });
});

// Backlog #39: a renderer may say its summary, cut down to the known fields; garbage is none.
test('sanitizeStatus keeps a usable summary and drops an unusable one', () => {
  const sum = { text: 'Working on: x', model: 'llama3.2:3b', at: 5, stale: true, note: 'n' };
  assert.deepStrictEqual(sanitizeStatus({ summary: { ...sum, extra: 1 } }).summary, sum);
  assert.strictEqual(sanitizeStatus({ summary: { ...sum, at: null } }).summary, null);
  assert.strictEqual(sanitizeStatus({ summary: 'text' }).summary, null);
});

// --- open: criterion 1, X5, criterion 8 --------------------------------------

test('open lists three tabs, dev first, and starts ONLY dev (criterion 1, X5)', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
  const m = h.shell.model();
  assert.deepStrictEqual(m.map(e => e.started), [true, false, false]);
  assert.deepStrictEqual(m.map(e => e.selected), [true, false, false]);
  assert.strictEqual(h.spawns.length, 1);
  assert.strictEqual(h.spawns[0].key, key('dev'));
  assert.strictEqual(h.viewsMade.length, 1);
});

test('a session that is already running is attached at open, with a view and no spawn (criterion 8)', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  assert.strictEqual(h.spawns.length, 0);
  assert.deepStrictEqual(h.shell.model().map(e => e.started), [true, true, false]);
  assert.deepStrictEqual(h.viewsMade.map(v => v.tab).sort(), [key('dev'), key('feat-a')].sort());
});

test('the token of an attached host is the RUNNING host\'s, not a fresh one', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('dev')).token, 'tok-7700');
  assert.strictEqual(h.tokens, 0);
});

test('selecting an unstarted tab starts it, and the port is chosen AT THAT MOMENT', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  const before = h.resolveCalls.filter(k => k === key('feat-a')).length;
  assert.strictEqual(before, 1, 'one probe at open, to see whether a session is running');
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.resolveCalls.filter(k => k === key('feat-a')).length, 2, 'asked again when it started');
  assert.strictEqual(h.spawns.length, 2);
  assert.ok(h.shell.model().find(e => e.label === 'feat/a').started);
  assert.ok(h.sent.some(([k, ch]) => k === key('feat-a') && ch === 'tab-selected') === false,
    'a view that did not exist yet is not messaged');
});

test('a start that fails shows the reason, leaves the other tabs alone, and Retry (select) starts it', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-b'));
  const tab = h.shell.tabByKey(key('feat-b'));
  assert.strictEqual(tab.started, false);
  assert.match(tab.error, /did not come up on port \d+ in time/);
  assert.strictEqual(h.shell.model().find(e => e.label === 'feat/b').startError, tab.error);
  assert.strictEqual(h.shell.model().find(e => e.label === 'develop').started, true, 'dev unaffected');
  h.failWait = false;
  await h.shell.select(key('feat-b'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.error, null);
});

test('no free port for a folder is a tab error too', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  for (let p = 7700; p < 7750; p++) if (h.running[p] === undefined) h.running[p] = path.join(os.tmpdir(), 'stranger' + p);
  await h.shell.select(key('feat-b'));
  assert.match(h.shell.tabByKey(key('feat-b')).error, /no usable port/);
});

test('a spawn that throws is a tab error, not a crashed shell', async () => {
  const h = harness({ spawnFails: true });
  await h.shell.open();
  await flush();
  const dev = h.shell.tabByKey(key('dev'));
  assert.strictEqual(dev.started, false);
  assert.match(dev.error, /spawn exploded/);
  assert.strictEqual(dev.starting, false);
});

test('single mode reports a host that never comes up on the tab it returns', async () => {
  const h = harness({ mode: 'single' });
  h.failWait = true;
  const tab = await h.shell.open();
  assert.strictEqual(tab.started, false);
  assert.match(tab.error, /did not come up on port 7700/);
});

test('single mode: one tab on the given folder, started at once, never closable, never polled', async () => {
  const h = harness({ mode: 'single' });
  const tab = await h.shell.open();
  assert.strictEqual(tab.cwd, wt('dev'));
  assert.strictEqual(tab.started, true);
  const m = h.shell.model();
  assert.strictEqual(m.length, 1);
  assert.strictEqual(m[0].closable, false);
  assert.strictEqual(h.shell.tabmodeOf(tab), 'single');
  h.listText = porcelain(THREE);
  await h.shell.poll();
  assert.strictEqual(h.shell.model().length, 1, 'a single-tab window ignores worktrees');
  assert.strictEqual((await h.shell.closeTab(tab.key)).ok, false);
});

test('tabmodeOf: dev is dev, a worktree is a tab', async () => {
  const h = harness();
  await h.shell.open();
  assert.strictEqual(h.shell.tabmodeOf(h.shell.tabByKey(key('dev'))), 'dev');
  assert.strictEqual(h.shell.tabmodeOf(h.shell.tabByKey(key('feat-a'))), 'tab');
});

test('launching from a sibling selects THAT tab (criterion 8 / launcher)', async () => {
  const h = harness({ launchedFrom: path.join(wt('feat-b'), 'src') });
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'));
  assert.ok(h.shell.tabByKey(key('feat-b')).started, 'the selected tab starts');
  // BACKLOG #166 / P10: develop is in the launch set, so it follows the lane the window was opened from (it is not the selected tab).
  assert.ok(h.shell.tabByKey(key('dev')).started, 'dev follows in the launch set, though it is not selected');
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'), 'and the selection stays where the window was opened');
});

// --- the poller: W3 ----------------------------------------------------------

test('a worktree added while open becomes a tab on the next poll, not started (W3)', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.listText = porcelain([...THREE, ['feat-c', 'feat/c']]);
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b', 'feat/c']);
  assert.strictEqual(h.shell.tabByKey(key('feat-c')).started, false);
});

test('a worktree git no longer lists: its host is stopped and its tab closed', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.listText = porcelain([THREE[0], THREE[2]]);
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/b']);
  assert.deepStrictEqual(h.controls, [{ port: 7701, token: 'tok-7701', msg: { type: 'stop' } }]);
  assert.deepStrictEqual(h.viewsGone, [key('feat-a')]);
});

test('the selected tab going away moves the selection to a neighbour, never to nothing', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  await h.shell.select(key('feat-a'));
  h.listText = porcelain([THREE[0], THREE[2]]);
  await h.shell.poll();
  await flush();
  // 1B (BACKLOG #139): the neighbour is a tab you can see. feat-b has no session, so it is a Lanes row and is not started for you.
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'));
  assert.ok(!h.shell.tabByKey(key('feat-b')).started, 'feat-b stays a menu row');
});

test('a git failure is NO observation: every tab stays, and the notice says why', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.listFails = true;
  await h.shell.poll();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
  assert.match(h.shell.snapshot().notice, /can't list worktrees: git broke/);
  h.listFails = false;
  await h.shell.poll();
  assert.strictEqual(h.shell.snapshot().notice, null);
});

test('a poll whose list has no dev keeps every tab', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.listText = porcelain([['feat-a', 'feat/a']]);
  await h.shell.poll();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
  assert.deepStrictEqual(h.controls, []);
});

test('only one poll runs at a time: a tick that finds one running does nothing', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.gitMax = 0;
  await Promise.all([h.shell.poll(), h.shell.poll(), h.shell.poll()]);
  assert.strictEqual(h.gitMax, 1);
});

// --- hand close: criterion 5 -------------------------------------------------

test('hand close: confirm, then stop + close; the tab stays closed while git lists it', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  // (criterion 6, "dev has no close", was replaced by BACKLOG #160: test/tab-shell-develop.test.js)
  h.confirm = false;
  assert.strictEqual((await h.shell.closeTab(key('feat-a'))).cancelled, true);
  assert.deepStrictEqual(h.controls, []);
  assert.strictEqual(h.shell.model().length, 3);
  h.confirm = true;
  assert.strictEqual((await h.shell.closeTab(key('feat-a'))).ok, true);
  assert.deepStrictEqual(labels(h), ['develop', 'feat/b']);
  assert.deepStrictEqual(h.controls, [{ port: 7701, token: 'tok-7701', msg: { type: 'stop' } }]);
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/b'], 'git still lists it, so it stays closed');
});

test('closing the selected tab selects a neighbour', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  await h.shell.select(key('feat-a'));
  await h.shell.closeTab(key('feat-a'));
  // 1B (BACKLOG #139): the next tab you can see, not the next lane in the list (feat-b has no session: it is a Lanes row).
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'));
  assert.ok(!h.shell.tabByKey(key('feat-b')).started);
});

test('closing the selected tab selects its right-hand neighbour when that one has a tab', async () => {
  const h = harness({ running: { 7701: wt('feat-b') } });
  await h.shell.open();
  await flush();
  await h.shell.select(key('feat-a'));
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'));
});

test('a tab closed while it is still starting does not leave its host behind', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  const pending = h.shell.select(key('feat-a'));
  const closing = h.shell.closeTab(key('feat-a'));
  await Promise.all([pending, closing]);
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  const spawnedForA = h.spawns.filter(s => s.key === key('feat-a'));
  const stops = h.controls.filter(c => c.msg.type === 'stop');
  assert.strictEqual(stops.length, spawnedForA.length, 'every host spawned for the closed tab was stopped');
});

// --- Dexter, PR #75 F2: Retry after a timed-out spawn ---------------------------

test('F2: Retry after a timed-out start ATTACHES to the first host with its ORIGINAL token; one spawn total', async () => {
  const h = harness();
  h.spawnRegisters = false;            // the real host is not listening yet
  await h.shell.open();
  await flush();
  h.failWait = true;
  const before = h.spawns.length;
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.match(tab.error, /did not come up/);
  assert.strictEqual(h.spawns.length - before, 1);
  const first = h.spawns[h.spawns.length - 1];
  // The slow host finally binds, and writes ITS token file on 'listening'.
  h.failWait = false;
  h.running[first.port] = tab.cwd;
  h.tokenFiles[first.port] = first.token;
  await h.shell.select(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, first.token, 'the first host bound, so its token');
  assert.strictEqual(h.spawns.length - before, 1, 'Retry spawned nothing');
});

// --- Dexter, PR #75 R2-2: present the BOUND host's token -------------------------
// Since F2 only the host that wins the bind writes `hosts/<port>.token`, so that
// file names the token of whoever is actually listening. A token the shell kept
// is only a guess about who that is.

test('R2-2: Retry attaches with the token file of the host that bound, not the token it kept', async () => {
  const h = harness();
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-a'));
  const first = h.spawns[h.spawns.length - 1];
  // Another window's spawn for the same worktree won the port, with its own token.
  h.failWait = false;
  h.running[first.port] = wt('feat-a');
  h.tokenFiles[first.port] = 'T2-other-window';
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, 'T2-other-window');
});

test('R2-2: third Retry -- the FIRST host wins the bind while a new one is spawned: present the winner\'s token', async () => {
  const h = harness();
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-a'));      // spawn H1, wait fails
  await h.shell.select(key('feat-a'));      // waits again, fails, H1 forgotten
  const first = h.spawns[h.spawns.length - 1];
  h.failWait = false;
  h.spawnRegisters = true;
  // H2 is spawned, but H1 binds first; H2 loses and writes nothing.
  h.onSpawn = (s) => {
    if (s.token !== first.token) {
      h.running[s.port] = wt('feat-a'); h.tokenFiles[s.port] = first.token;
      h.identities[s.port] = { pid: 999, startedAt: h.clock };     // H1 wrote it: another pid than our child's
    }
  };
  h.spawnChild = () => childOf(4242);
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.notStrictEqual(h.spawns[h.spawns.length - 1].token, first.token, 'a second host was spawned');
  assert.strictEqual(tab.token, first.token, 'the tab speaks to H1, so it presents H1\'s token');
});

test('R2-2: our own spawn answers before its token file is written: present the token it was given', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  // It binds, but 'listening' hasn't written the file yet (`null` = unreadable).
  h.spawnRegisters = false;
  h.spawnChild = () => childOf(4242);                      // a real spawn always has a pid: this runs the proof path
  h.onSpawn = (s) => { h.running[s.port] = wt('feat-a'); h.tokenFiles[s.port] = null; };
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, h.spawns[h.spawns.length - 1].token);
});

test('R2-2 (legacy path): a spawn that returns no child cannot be proven, so the token file is used and the log says so', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.spawnRegisters = false;
  h.onSpawn = (s) => { h.running[s.port] = wt('feat-a'); h.tokenFiles[s.port] = 'T-file'; };
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).token, 'T-file');
  assert.ok(h.logs.some((a) => /no spawn pid or no hosts\.boundBy/.test(String(a[0]))), 'the silent fallback is logged');
});

test('#222: our own spawn answers while hosts/<port>.token still holds the PREVIOUS host\'s token: present the token it was given', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.spawnRegisters = false;
  h.spawnChild = () => childOf(4242);
  h.onSpawn = (s) => {
    h.running[s.port] = wt('feat-a');
    h.tokenFiles[s.port] = 'T-previous-host';
    h.identities[s.port] = { pid: 4242, startedAt: h.clock };       // our child wrote its identity; the token file is still the old one
  };
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, h.spawns[h.spawns.length - 1].token, 'the view must present the token its own host was spawned with');
});

test('#222: the identity file is not written yet (the host is still in its gap): keep our own token, and say so', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.spawnRegisters = false;
  h.spawnChild = () => childOf(4242);
  h.onSpawn = (s) => { h.running[s.port] = wt('feat-a'); h.tokenFiles[s.port] = 'T-previous-host'; };
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, h.spawns[h.spawns.length - 1].token);
  assert.ok(h.logs.some((a) => /no host identity proved/.test(String(a[0]))), 'the fallback is logged');
});

// A spawn the tests drive by hand: the port answers at once, the file holds the previous host's token, and `identity` decides what boundBy says.
async function ownSpawnAnswers(h, { identity, file = 'T-previous-host', pid = 4242 } = {}) {
  await h.shell.open();
  await flush();
  h.spawnRegisters = false;
  h.spawnChild = () => childOf(pid);
  h.onSpawn = (s) => {
    h.running[s.port] = wt('feat-a');
    h.tokenFiles[s.port] = file;
    if (identity !== undefined) h.identities[s.port] = identity;
  };
  await h.shell.select(key('feat-a'));
  return h.shell.tabByKey(key('feat-a'));
}
const lastSpawnToken = (h) => h.spawns[h.spawns.length - 1].token;

test('#222: an identity older than the spawn (a live leftover of another pid) proves nothing: our token stands', async () => {
  const h = harness();
  const tab = await ownSpawnAnswers(h, { identity: { pid: 999, startedAt: h.clock - 60000 } });
  assert.strictEqual(tab.token, lastSpawnToken(h));
});

test('#222 (Dexter 3): our own pid in an identity OLDER than the spawn is a reused pid, not proof: it does not return at once', async () => {
  const h = harness();
  const tab = await ownSpawnAnswers(h, { identity: { pid: 4242, startedAt: h.clock - 60000 } });
  // the reused pid is not enough to return at once: nothing fresh arrives, so it waits out the bound and keeps our token
  assert.strictEqual(tab.token, lastSpawnToken(h));
  assert.ok(h.logs.some((a) => /no host identity proved/.test(String(a[0]))), 'it polled for a fresh identity and found none');
});

test('#222 (Dexter 3): a FUTURE-dated identity of another pid (a clock that stepped back) is not proof either', async () => {
  const h = harness();
  const tab = await ownSpawnAnswers(h, { identity: { pid: 999, startedAt: h.clock + 3_600_000 } });
  assert.strictEqual(tab.token, lastSpawnToken(h));
});

test('#222 (Dexter 1): the stamp is taken BEFORE the port walk: a winner that wrote its identity during the walk is the winner', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.spawnRegisters = false;
  h.walk = (free) => {                                   // the walk probed `free`, then the winner bound and published, then the walk returned `spawn`
    h.running[free] = wt('feat-a'); h.tokenFiles[free] = 'T-winner';
    h.identities[free] = { pid: 999, startedAt: h.clock + 10 };
    h.clock += 120;
  };
  h.spawnChild = () => childOf(4242);
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).token, 'T-winner');
});

test('#222 (Dexter 1): our child exits (EADDRINUSE) with no identity written by the winner: another host holds the port, take its file', async () => {
  const h = harness();
  let child;
  h.spawnChild = () => { child = childOf(4242); return child; };
  await h.shell.open();
  await flush();
  h.spawnRegisters = false;
  h.onSpawn = (s) => { h.running[s.port] = wt('feat-a'); h.tokenFiles[s.port] = 'T-winner'; };
  h.onWait = () => child.emit('exit', 1);                // the child dies on EADDRINUSE while the window waits for the port
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).token, 'T-winner');
});

test('#222 (Dexter 6a): the identity appears on the 4th read: the loop waits for it (100 ms each) and then trusts it', async () => {
  const h = harness();
  let reads = 0;
  const tab = await ownSpawnAnswers(h, { identity: () => (++reads < 4 ? null : { pid: 4242, startedAt: h.clock }) });
  assert.strictEqual(tab.token, lastSpawnToken(h));
  assert.strictEqual(reads, 4);
  assert.deepStrictEqual(h.slept.filter((ms) => ms === 100), [100, 100, 100]);
});

test('#222 (Dexter 6a): the same late identity names ANOTHER host: its token file is taken', async () => {
  const h = harness();
  let reads = 0;
  const tab = await ownSpawnAnswers(h, { file: 'T-winner', identity: () => (++reads < 3 ? null : { pid: 999, startedAt: h.clock }) });
  assert.strictEqual(tab.token, 'T-winner');
});

test('#222 (Dexter 6a): boundBy throwing is read as "not proven yet", never a failed start', async () => {
  const h = harness();
  let reads = 0;
  const tab = await ownSpawnAnswers(h, { identity: () => { if (++reads < 3) throw new Error('EBUSY'); return { pid: 4242, startedAt: h.clock }; } });
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, lastSpawnToken(h));
});

test('#222 (Dexter 6a): another host won but its token file reads null: our own token, not a crash', async () => {
  const h = harness();
  const tab = await ownSpawnAnswers(h, { file: null, identity: { pid: 999, startedAt: h.clock } });
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, lastSpawnToken(h));
});

test('#222 (Dexter 2): Retry after a timed-out spawn, the host binds in its gap while the file is the PREVIOUS host\'s: present the token the pending host was given', async () => {
  const h = harness();
  h.spawnRegisters = false;
  h.spawnChild = () => childOf(4242);
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-a'));                   // H1 spawned, the wait fails: pending
  const first = h.spawns[h.spawns.length - 1];
  h.failWait = false;
  h.running[first.port] = wt('feat-a');                  // H1 binds; the file is still the previous host's
  h.tokenFiles[first.port] = 'T-previous-host';
  h.identities[first.port] = { pid: 4242, startedAt: h.clock };
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, first.token);
});

test('#222 (Dexter 2): the pending host\'s wait itself is re-run (spawn branch of Retry): same proof, same token', async () => {
  const h = harness();
  h.spawnRegisters = false;
  h.spawnChild = () => childOf(4242);
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-a'));
  const first = h.spawns[h.spawns.length - 1];
  h.failWait = false;
  h.walk = () => {                                       // the walk does not see H1 yet, so it says spawn; H1 binds before the pending wait answers
    h.running[first.port] = wt('feat-a'); h.tokenFiles[first.port] = 'T-previous-host';
    h.identities[first.port] = { pid: 4242, startedAt: h.clock };
    return first.port;
  };
  const before = h.spawns.length;
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.spawns.length, before, 'the pending branch spawns nothing');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).token, first.token);
});

test('F2: Retry while the first host is STILL not listening waits for it instead of spawning a second', async () => {
  const h = harness();
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  const before = h.spawns.length;
  await h.shell.select(key('feat-a'));
  const first = h.spawns[h.spawns.length - 1];
  h.failWait = false;                  // it comes up during the second wait
  await h.shell.select(key('feat-a'));
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(h.spawns.length - before, 1);
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, first.token);
});

test('Y1: a host that lands late, with ANOTHER tab asking for its port meanwhile, is still never spawned twice for its own tab', async () => {
  // The slow-host path the serialisation property no longer generates (its
  // wait always succeeds): wait gives up, the host lands later. The shell's
  // `pending` is per tab, so tab B asking for the same still-empty port is
  // handed it too (the bind arbitrates between the two hosts, PR #75 F2). What
  // the guard owes tab A is that ITS retry waits for the host it already
  // spawned instead of spawning another onto the port.
  const h = harness();
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  const before = h.spawns.length;
  await h.shell.select(key('feat-a'));                // wait gives up: pending
  const first = h.spawns[h.spawns.length - 1];
  await h.shell.select(key('feat-b'));                // the same empty port, offered to B
  assert.strictEqual(h.spawns[h.spawns.length - 1].port, first.port, 'B hashes to the same port');
  h.failWait = false;                                 // A's host comes up during A's retry wait
  await h.shell.select(key('feat-a'));
  const ours = h.spawns.slice(before).filter(x => x.key === key('feat-a'));
  assert.strictEqual(ours.length, 1, 'tab A was given a second spawn for the port its first host is still coming up on');
  const tab = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(tab.started, true);
  assert.strictEqual(tab.token, first.token);
});

test('F2: a host that never comes up is forgotten after one more wait, so the next Retry can spawn', async () => {
  const h = harness();
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  const before = h.spawns.length;
  await h.shell.select(key('feat-a'));
  await h.shell.select(key('feat-a'));     // waits again, still nothing
  assert.strictEqual(h.spawns.length - before, 1);
  h.failWait = false;
  await h.shell.select(key('feat-a'));     // gives up on it and spawns afresh
  assert.strictEqual(h.spawns.length - before, 2);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).started, true);
});

// --- Dexter, PR #75 F3: hand close must stop, and a failed stop is visible ----

test('F3: closing a tab that is still attaching stops the session it ends up presenting', async () => {
  const h = harness({ running: { 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  // A tab whose host is running but which has not been presented yet.
  const tab = h.shell.tabByKey(key('feat-b'));
  h.running[7702] = wt('feat-b');
  const pending = h.shell.select(key('feat-b'));      // choosePort resolves `attach` AFTER the close starts
  assert.strictEqual(tab.starting, true);
  const closing = h.shell.closeTab(key('feat-b'));
  await Promise.all([pending, closing]);
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-b')), null);
  assert.deepStrictEqual(h.controls.filter(c => c.port === 7702),
    [{ port: 7702, token: 'tok-7702', msg: { type: 'stop' } }], 'the attached session was stopped');
});

test('F3: a stop that is refused and cannot be ended by pid keeps the tab, and the strip notice names the branch and the error (#129)', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = () => ({ ok: false, error: 'closed before reply' });
  h.pidReply = () => 'failed';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.kept, true);
  assert.strictEqual(r.stopError, 'closed before reply');
  assert.ok(h.shell.tabByKey(key('feat-a')), 'the tab is NOT dropped: its host may still be running');
  assert.deepStrictEqual(h.pidStops, [7701], 'the stop was retried once, by pid');
  const notice = h.shell.snapshot().closeNotice;
  assert.strictEqual(notice, "Couldn't end the session in feat/a: closed before reply. It may still be running.");
  // The notice is cleared by the next selection; the Stop offer on the kept tab is not.
  await h.shell.select(key('dev'));
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'));
});

test('F3: a stop that throws is reported the same way, and keeps the tab', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = () => { throw new Error('socket gone'); };
  h.pidReply = () => { throw new Error('powershell gone'); };
  await h.shell.closeTab(key('feat-a'));
  assert.match(h.shell.snapshot().closeNotice, /feat\/a: socket gone\. It may still be running\./);
  assert.ok(h.shell.tabByKey(key('feat-a')));
});

test('#129: a refused stop that the pid retry ends closes the tab with no notice', async () => {
  for (const outcome of ['killed', 'gone']) {
    const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
    await h.shell.open();
    await flush();
    h.controlReply = () => ({ ok: false, error: 'no answer' });
    h.pidReply = () => outcome;
    const r = await h.shell.closeTab(key('feat-a'));
    assert.strictEqual(r.ok, true, outcome);
    assert.strictEqual(h.shell.tabByKey(key('feat-a')), null, outcome);
    assert.deepStrictEqual(h.pidStops, [7701], outcome);
    assert.strictEqual(h.shell.snapshot().closeNotice, null, outcome);
    assert.strictEqual(h.shell.snapshot().closeStuck, null, outcome);
  }
});

test('#129: a kept tab is not offered back by Reopen, and Stop on it ends it without asking again', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = () => ({ ok: false, error: 'no answer' });
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  assert.deepStrictEqual(h.shell.plusMenu().reopen, [], 'it never closed, so there is nothing to reopen');
  assert.strictEqual(h.confirms.length, 1);
  // Stop: the host answers this time.
  h.controlReply = null;
  const r = await h.shell.closeTab(key('feat-a'), { stop: true });     // the strip's Stop button
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.confirms.length, 1, 'the question was answered the first time');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.strictEqual(h.shell.snapshot().closeStuck, null);
  assert.strictEqual(h.shell.snapshot().closeNotice, null, 'the "may still be running" line goes with the tab it was about (found by verify/probe-tab-close-kept.js)');
});

test('#129: Stop that fails again leaves the tab kept, with the offer still up', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = () => ({ ok: false, error: 'no answer' });
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  const again = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(again.ok, false);
  assert.ok(h.shell.tabByKey(key('feat-a')));
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'));
  assert.deepStrictEqual(h.pidStops, [7701, 7701]);
});

test('#129: a kept tab is not written as closed in the layout file', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = () => ({ ok: false, error: 'no answer' });
  h.pidReply = () => 'failed';
  const before = h.shell.snapshot().lanes;
  await h.shell.closeTab(key('feat-a'));
  assert.deepStrictEqual(h.shell.snapshot().lanes, before, 'the lane is where it was');
  assert.ok(h.shell.snapshot().strip.some(e => e.key === key('feat-a')), 'still on the strip');
});

test('F3: a clean stop leaves no notice', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

// --- Dexter, PR #75 R2-3: a close is never silent about a session it left ---------

test('R2-3: closing a tab whose open-time attach is still QUEUED stops the running session', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7702: wt('feat-b') } });
  let release;
  h.hold = new Promise((r) => { release = r; });
  await h.shell.open();                              // every attach is queued behind the hold
  const tab = h.shell.tabByKey(key('feat-b'));
  assert.strictEqual(tab.started, false);
  assert.strictEqual(tab.starting, false, 'an attach never sets starting -- the case F3 missed');
  const closing = h.shell.closeTab(key('feat-b'));
  await settle();
  h.hold = null;
  release();
  const r = await closing;
  await flush();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.tabByKey(key('feat-b')), null);
  assert.deepStrictEqual(h.controls.filter(c => c.port === 7702),
    [{ port: 7702, token: 'tok-7702', msg: { type: 'stop' } }], 'the session found by the attach was stopped');
});

test('R2-3: closing a tab whose spawned host never answered twice says it may still be running', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-a'));
  await h.shell.select(key('feat-a'));               // second wait fails: no pending host any more
  h.pidReply = () => 'unknown';                      // and the pid retry cannot prove it either (#129: the tab is kept)
  h.controlReply = () => ({ ok: false, error: 'no answer' });
  const unconfirmedPort = h.shell.tabByKey(key('feat-a')).unconfirmed.port;
  const r = await h.shell.closeTab(key('feat-a'));
  assert.deepStrictEqual(h.pidStops, [unconfirmedPort], 'the host that never answered is retried by pid (Miguel Y4)');
  assert.strictEqual(r.ok, false);
  assert.ok(h.shell.tabByKey(key('feat-a')));
  assert.match(h.shell.snapshot().closeNotice, /feat\/a/);
  assert.match(h.shell.snapshot().closeNotice, /may still be running/);
});

test('R2-3: closing a never-started tab with no host anywhere is quiet and sends nothing', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
  assert.deepStrictEqual(h.controls, []);
});

// --- Dexter, PR #75 R2-4: back to a tab that already had the keyboard ---------------

test('R2-4: A (view) -> B (no view) -> A gives the keyboard back to A', async () => {
  const h = harness({ running: { 7700: wt('dev') }, spawnFails: true });
  await h.shell.open();
  await flush();
  await h.shell.select(key('feat-a'));               // its start fails: no view, the strip has the keys
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).view, null);
  await h.shell.select(key('dev'));
  await flush();
  assert.deepStrictEqual(focusTrace(h), [key('dev'), key('dev')]);
});

// --- Dexter F4 / Miguel M1, PR #75: a lazily created view gets the keyboard ------

test('F4: focusStep -- focus a selected view that lacks the keyboard, only while the window is focused', () => {
  const v = {};
  const w = {};
  assert.deepStrictEqual(focusStep(null, { windowFocused: true, selectedView: v }), { focus: true, lastFocused: v });
  assert.deepStrictEqual(focusStep(v, { windowFocused: true, selectedView: v }), { focus: false, lastFocused: v }, 'already has it');
  assert.deepStrictEqual(focusStep(w, { windowFocused: true, selectedView: v }), { focus: true, lastFocused: v }, 'a different view');
  assert.deepStrictEqual(focusStep(w, { windowFocused: false, selectedView: v }), { focus: false, lastFocused: w }, 'window not focused');
});

test('R2-4: focusStep -- a selection with no view leaves no view holding the keyboard; the strip page takes it if a view had it (Miguel Y4)', () => {
  const v = {};
  assert.deepStrictEqual(focusStep(v, { windowFocused: true, selectedView: null }), { focus: false, lastFocused: null, focusStrip: true },
    'the view that had the keyboard went: the strip page gets it, so Lanes ▾, + and Ctrl+Shift+T are reachable');
  assert.deepStrictEqual(focusStep(null, { windowFocused: true, selectedView: null }), { focus: false, lastFocused: null }, 'nothing had it: nothing to move');
  assert.deepStrictEqual(focusStep(v, { windowFocused: false, selectedView: null }), { focus: false, lastFocused: null });
  assert.deepStrictEqual(focusStep(undefined, { windowFocused: false, selectedView: v }), { focus: false, lastFocused: null });
});

test('R2-4: PROPERTY -- after any trace, the view last focused is the selected one whenever the window is focused', () => {
  const views = [{}, {}, {}];
  fc.assert(fc.property(
    fc.array(fc.record({ sel: fc.integer({ min: -1, max: 2 }), focused: fc.boolean() }), { maxLength: 30 }),
    (trace) => {
      let last = null;
      for (const s of trace) {
        const selectedView = s.sel < 0 ? null : views[s.sel];
        const r = focusStep(last, { windowFocused: s.focused, selectedView });
        last = r.lastFocused;
        if (s.focused && selectedView && last !== selectedView) return false;
        if (!selectedView && last !== null) return false;
      }
      return true;
    }));
});

// Drives focusStep over the shell's own snapshots the way main's applySelection does.
function focusTrace(h) {
  const focusedKeys = [];
  let last = null;
  for (const snap of h.changes) {
    const t = snap.tabs.find(x => x.key === snap.selectedKey);
    const view = t && t.view ? t.view : null;
    const r = focusStep(last, { windowFocused: true, selectedView: view });
    if (r.focus) focusedKeys.push(t.key);
    last = r.lastFocused;
  }
  return focusedKeys;
}

test('F4: the view created for the ALREADY-selected tab is focused when it appears (first launch, Ctrl+Tab onto an unstarted tab)', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  assert.deepStrictEqual(focusTrace(h), [key('dev')], 'dev was selected before it had a view, and is focused once it has one');
  await h.shell.select(key('feat-b'));      // unstarted: its view is created AFTER the selection changed
  await flush();
  assert.deepStrictEqual(focusTrace(h), [key('dev'), key('feat-b')]);
});

test('F4: presenting a NON-selected tab (reattach at open) does not steal focus', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  assert.deepStrictEqual(h.viewsMade.map(v => v.tab).sort(), [key('dev'), key('feat-a')].sort());
  assert.deepStrictEqual(focusTrace(h), [key('dev')], 'only the selected tab is ever focused');
});

// --- what a tab reports ------------------------------------------------------

test('report maps the sender to its tab, sanitises, and dedupes', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const aView = h.shell.tabByKey(key('feat-a')).view;
  assert.strictEqual(h.shell.report({}, { working: true }), false, 'a stranger is nobody');
  const n = h.changes.length;
  assert.strictEqual(h.shell.report(aView, { working: true, lock: 'blocked', health: '↓2', junk: 1 }), true);
  const e = h.shell.model().find(x => x.label === 'feat/a');
  assert.deepStrictEqual([e.working, e.lockGlyph, e.health], [true, 'blocked', '↓2']);
  const n2 = h.changes.length;
  assert.ok(n2 > n);
  h.shell.report(aView, { working: true, lock: 'blocked', health: '↓2' });
  assert.strictEqual(h.changes.length, n2, 'an unchanged status is not re-published');
  assert.strictEqual(h.shell.isTabView(devView), true);
  assert.strictEqual(h.shell.isTabView({}), false);
});

test('needsInput shows on a tab you are not looking at, and clears on selection', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const aView = h.shell.tabByKey(key('feat-a')).view;
  h.shell.report(aView, { needsInput: true });
  assert.strictEqual(h.shell.model().find(x => x.label === 'feat/a').needsInput, true);
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.shell.model().find(x => x.label === 'feat/a').needsInput, false);
  assert.ok(h.sent.some(([k, ch]) => k === key('feat-a') && ch === 'tab-selected'), 'the page is told, so it clears its own flag');
});

test('needsInput from the tab you are looking at (window focused) does not light the strip', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(devView, { needsInput: true });
  assert.strictEqual(h.shell.model().find(x => x.isDev).needsInput, false);
  const h2 = harness({ running: { 7700: wt('dev') }, focused: false });
  await h2.shell.open();
  await flush();
  h2.shell.report(h2.shell.tabByKey(key('dev')).view, { needsInput: true });
  assert.strictEqual(h2.shell.model().find(x => x.isDev).needsInput, true, 'window in the background: the strip shows it');
});

test('#31: a tab that finished pulses while unselected, and the pulse ends when it is selected', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const aView = h.shell.tabByKey(key('feat-a')).view;
  const pulseOf = () => h.shell.model().find(x => x.label === 'feat/a').pulse;
  assert.strictEqual(pulseOf(), null);
  h.shell.report(aView, { finished: true });
  assert.strictEqual(pulseOf(), 'done');
  h.shell.report(aView, { finished: true, needsInput: true });
  assert.strictEqual(pulseOf(), 'needs', 'the urgent look outranks the calm one');
  await h.shell.select(key('feat-a'));
  assert.strictEqual(pulseOf(), null);
  const status = h.shell.tabByKey(key('feat-a')).status;
  assert.strictEqual(status.finished, false, 'the shell also forgets it, so deselecting does not bring it back');
  await h.shell.select(key('dev'));
  assert.strictEqual(pulseOf(), null);
});

test('#31: finished from the tab you are looking at (window focused) never pulses', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  h.shell.report(h.shell.tabByKey(key('dev')).view, { finished: true });
  assert.strictEqual(h.shell.model().find(x => x.isDev).pulse, null);
  assert.strictEqual(h.shell.tabByKey(key('dev')).status.finished, false);
  assert.ok(h.sent.some(([k, ch]) => k === key('dev') && ch === 'tab-selected'), 'the page is told, so it clears its own flag');
  // Window in the background: still selected, so still no pulse (it is the tab on screen).
  const h2 = harness({ running: { 7700: wt('dev') }, focused: false });
  await h2.shell.open();
  await flush();
  h2.shell.report(h2.shell.tabByKey(key('dev')).view, { finished: true });
  assert.strictEqual(h2.shell.model().find(x => x.isDev).pulse, null);
});

test('#31 (Dexter F1): a tab you watched finish does not pulse once you leave it -- a look is selected + focused, whichever comes last', async () => {
  for (const flag of ['finished', 'needsInput']) {
    const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, focused: false });
    await h.shell.open();
    await flush();
    await h.shell.select(key('feat-a'));
    h.shell.report(h.shell.tabByKey(key('feat-a')).view, { [flag]: true });
    const sentBefore = h.sent.filter(([, ch]) => ch === 'tab-selected').length;
    h.focused = true;             // the window comes back; Ricardo reads the tab
    assert.strictEqual(h.shell.looked(), true, flag);
    assert.ok(h.sent.filter(([, ch]) => ch === 'tab-selected').length > sentBefore, 'the page is told, so it clears its own flag');
    await h.shell.select(key('dev'));
    const a = h.shell.model().find(x => x.label === 'feat/a');
    assert.strictEqual(a.pulse, null, flag);
    assert.strictEqual(a.needsInput, false, flag);
    assert.strictEqual(h.shell.tabByKey(key('feat-a')).status[flag], false, flag);
  }
});

test('#31: looked() touches only the selected tab, and says false when there was nothing to clear', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.looked(), false, 'no status yet');
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, { finished: true });
  assert.strictEqual(h.shell.looked(), false, 'dev is the selected one and has nothing pending');
  assert.strictEqual(h.shell.model().find(x => x.label === 'feat/a').pulse, 'done', 'the unselected tab keeps its pulse');
});

// BACKLOG #156 (PR #224, Miguel I1): the envelope count is cleared by a look exactly like the urgent dot, and it alone (no needsInput, no finished) is enough.
test('held messages: the count shows on an unselected tab and a SELECT clears it, the page is told', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const aView = h.shell.tabByKey(key('feat-a')).view;
  const countOf = () => h.shell.model().find(x => x.label === 'feat/a').messages;
  h.shell.report(aView, { messages: 2 });
  assert.strictEqual(countOf(), 2);
  await h.shell.select(key('feat-a'));
  assert.strictEqual(countOf(), 0);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).status.messages, 0, 'the shell forgets it, so deselecting does not bring it back');
});

test('held messages: a count reported by the tab you are looking at (selected + window focused) is cleared at once and the page told', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  const sentBefore = h.sent.filter(([, ch]) => ch === 'tab-selected').length;
  h.shell.report(h.shell.tabByKey(key('dev')).view, { messages: 1 });
  assert.strictEqual(h.shell.model().find(x => x.isDev).messages, 0);
  assert.ok(h.sent.filter(([, ch]) => ch === 'tab-selected').length > sentBefore, 'the page is told, so it clears its own count');
  const h2 = harness({ running: { 7700: wt('dev') }, focused: false });
  await h2.shell.open();
  await flush();
  h2.shell.report(h2.shell.tabByKey(key('dev')).view, { messages: 1 });
  assert.strictEqual(h2.shell.model().find(x => x.isDev).messages, 1, 'window in the background: it is not being looked at');
});

test('held messages: the window coming back to the front looks at the selected tab, and a count alone is enough for looked() to say so', async () => {
  const h = harness({ running: { 7700: wt('dev') }, focused: false });
  await h.shell.open();
  await flush();
  h.shell.report(h.shell.tabByKey(key('dev')).view, { messages: 3 });
  h.focused = true;
  assert.strictEqual(h.shell.looked(), true);
  assert.strictEqual(h.shell.model().find(x => x.isDev).messages, 0);
  assert.strictEqual(h.shell.looked(), false, 'nothing left to clear');
});

// PR #224 Dexter 4: "looking" is decided here, where both facts are known.
test('isLooked: only the SELECTED tab of a FOCUSED window is being looked at; a stranger is nobody', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const aView = h.shell.tabByKey(key('feat-a')).view;
  assert.strictEqual(h.shell.isLooked(devView), true);
  assert.strictEqual(h.shell.isLooked(aView), false, 'not selected');
  assert.strictEqual(h.shell.isLooked({}), false);
  h.focused = false;
  assert.strictEqual(h.shell.isLooked(devView), false, 'window in the background');
});

test('a raise and an attention click select the sender\'s tab and bring the window forward', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const aView = h.shell.tabByKey(key('feat-a')).view;
  assert.strictEqual(h.shell.raise({}), false);
  assert.strictEqual(h.focusCalls, 0);
  assert.strictEqual(h.shell.raise(aView), true);
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'));
  assert.strictEqual(h.focusCalls, 1);
  await h.shell.select(key('dev'));
  assert.strictEqual(h.shell.attentionClick(aView), true);
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'));
  assert.strictEqual(h.focusCalls, 2);
});

test('an attention click whose tab has closed still brings this window forward (#145)', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.attentionClick({}), false, 'no tab to select');
  assert.strictEqual(h.focusCalls, 1, 'the toast was this window\'s: the click still lands here');
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'));
});

// --- Jump to its tab (the Git panel, documentation/PLAN_GIT_TREE.md Task 10) ---

test('selectFolder: the tab whose worktree is that folder is selected, however the path is spelled', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const spelled = path.join(ROOT, 'feat-a').replace(/\\/g, '/').toUpperCase() + '/';
  assert.deepStrictEqual(await h.shell.selectFolder(devView, spelled), { kind: 'select-tab' });
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'));
});

test('selectFolder: no tab for that folder, a bad path, or a sender that is no tab view is explained, nothing moves', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const before = h.shell.snapshot().selectedKey;
  for (const [sender, p] of [[devView, path.join(ROOT, 'feat-zzz')], [devView, ''], [devView, 42], [{}, path.join(ROOT, 'feat-a')]]) {
    const r = await h.shell.selectFolder(sender, p);
    assert.strictEqual(r.kind, 'explain', String(p));
    assert.strictEqual(typeof r.text, 'string');
  }
  assert.strictEqual(h.shell.snapshot().selectedKey, before);
});

// --- the Git drawer (Enhancement #46): what a branch's tab is doing, and *Type /merged* ---

const idleStatus = { working: false, needsInput: false, finished: false, lock: 'held', health: null, turn: 'idle' };

test('tabStates: per folder, whether a tab is open, started, and what its session reported -- unknown stays unknown', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const aView = h.shell.tabByKey(key('feat-a')).view;
  const folders = [wt('feat-a'), wt('feat-b'), wt('feat-zzz'), ''];
  let got = h.shell.tabStates(devView, folders);
  const none = { working: null, needsInput: null, turn: null, lock: null };
  assert.deepStrictEqual(got[0], { folder: wt('feat-a'), open: true, started: true, known: false, ...none });
  assert.deepStrictEqual(got[1], { folder: wt('feat-b'), open: true, started: false, known: false, ...none });
  assert.deepStrictEqual(got[2], { folder: wt('feat-zzz'), open: false, started: false, known: false, ...none });
  assert.strictEqual(got.length, 3, 'a blank folder is dropped, not answered');
  h.shell.report(aView, { working: true });
  got = h.shell.tabStates(devView, [wt('feat-a')]);
  assert.deepStrictEqual(got[0], { folder: wt('feat-a'), open: true, started: true, known: true, working: true, needsInput: false, turn: null, lock: null });
  h.shell.report(aView, { working: false, turn: 'prompt', lock: 'held' });
  got = h.shell.tabStates(devView, [wt('feat-a')]);
  assert.deepStrictEqual([got[0].turn, got[0].lock], ['prompt', 'held'], "the host's turn and the lock reach the drawer");
});

// PR #93 Dexter F1 / F2: Type /merged's re-check reads the host's measure of the MAIN session.
test('Dexter F1: a main-session turn with an empty roster is working: nothing is typed, nothing moves', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const before = h.shell.snapshot().selectedKey;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, { ...idleStatus, working: false, turn: 'turn' });
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r.kind, 'explain');
  assert.match(r.text, /working/);
  assert.deepStrictEqual(h.controls, []);
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), []);
  assert.strictEqual(h.shell.snapshot().selectedKey, before);
});

test('Dexter F2: a dialog open in a tab that was looked at is still waiting for you', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const aView = h.shell.tabByKey(key('feat-a')).view;
  h.shell.report(aView, { ...idleStatus, needsInput: true, turn: 'prompt' });
  await h.shell.select(key('feat-a'));
  h.shell.looked();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).status.needsInput, false, 'the look cleared "needs you"');
  await h.shell.select(key('dev'));
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r.kind, 'explain');
  assert.match(r.text, /waiting for you/);
  assert.deepStrictEqual(h.controls, []);
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), []);
});

test('a session whose host has not said whether a turn is running is not idle: nothing is typed', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, { ...idleStatus, turn: null });
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r.kind, 'explain');
  assert.match(r.text, /can't tell whether/);
  assert.deepStrictEqual(h.controls, []);
});

test('tabStates: spelled however, answered with the folder as it was asked; a stranger gets nothing; junk is ignored', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const spelled = wt('feat-a').replace(/\\/g, '/').toUpperCase();
  assert.strictEqual(h.shell.tabStates(devView, [spelled])[0].open, true);
  assert.strictEqual(h.shell.tabStates(devView, [spelled])[0].folder, spelled);
  assert.deepStrictEqual(h.shell.tabStates({}, [wt('feat-a')]), []);
  assert.deepStrictEqual(h.shell.tabStates(devView, 'nope'), []);
  assert.deepStrictEqual(h.shell.tabStates(devView, [42, null, {}]), []);
  assert.strictEqual(h.shell.tabStates(devView, Array(500).fill(wt('feat-a'))).length, 200, 'a bounded answer');
});

// The target page answers a type-command the way app/renderer.js typeCommand does: synchronously here.
const answerTyping = (h, reply) => {
  h.typedAt = [];
  h.onSend = (tab, ch, p) => {
    if (ch !== 'type-command') return;
    h.typedAt.push(h.shell.snapshot().selectedKey);
    if (reply) h.shell.typed(tab.view, { id: p.id, ...reply });
  };
};

test('PR #93 Dexter F3: typeMerged switches to the tab and has ITS page type /merged -- never blind host input frames', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: true, box: '' });
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.deepStrictEqual(r, { kind: 'typed', branch: 'feat/a', cleared: false, submitted: false });
  assert.deepStrictEqual(h.typedAt, [key('feat-a')], "the tab is selected before its page types, so the person watches it happen");
  const asks = h.sent.filter(([, ch]) => ch === 'type-command');
  assert.strictEqual(asks.length, 1);
  assert.strictEqual(asks[0][0], key('feat-a'), "that branch's own page types it");
  assert.strictEqual(asks[0][2].command, '/merged');
  assert.deepStrictEqual(h.controls, [], 'nothing goes to the host as raw input: the page clears the line and reads it back');
});

test('#61 typeMerged asks the page to SUBMIT (submit: true), and reports whether the Enter went in', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: true, box: '', submitted: true, flash: 'sent' });
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.deepStrictEqual(r, { kind: 'typed', branch: 'feat/a', cleared: false, submitted: true });
  const asks = h.sent.filter(([, ch]) => ch === 'type-command');
  assert.strictEqual(asks[0][2].submit, true, 'the page is told to press Enter (its gate decides)');
  assert.strictEqual(asks[0][2].command, '/merged');
});

test('#61 only a literal true from the page counts as submitted (a string, a number, a missing field are "typed only")', async () => {
  for (const submitted of ['true', 1, 'yes', null, undefined]) {
    const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
    await h.shell.open();
    await flush();
    const devView = h.shell.tabByKey(key('dev')).view;
    h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
    answerTyping(h, { ok: true, box: '', submitted });
    const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
    assert.strictEqual(r.submitted, false, String(submitted));
  }
});

test('Dexter F3: a box that held text was cleared first, and the answer says so (Ctrl+Y brings a draft back)', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: true, box: 'also bump the version' });
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.deepStrictEqual(r, { kind: 'typed', branch: 'feat/a', cleared: true, submitted: false });
});

test('typeMerged: the page refusing (a dialog, a multi-line draft, the line changed before Enter) is explained with its reason', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: false, reason: 'a dialog is open in the terminal; answer it or press Esc first' });
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r.kind, 'explain');
  assert.match(r.text, /didn't send \/merged/i);
  assert.match(r.text, /dialog is open/);
});

test('typeMerged: a page that never answers is explained, and its late answer, or one from another page, changes nothing', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, null);
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r.kind, 'explain');
  assert.match(r.text, /couldn't confirm/i);
  const id = h.sent.filter(([, ch]) => ch === 'type-command')[0][2].id;
  assert.strictEqual(h.shell.typed(h.shell.tabByKey(key('feat-a')).view, { id, ok: true }), false, 'too late: already answered');
  // a reply for a live request, from the wrong page, is ignored
  h.onSend = (tab, ch, p) => { if (ch === 'type-command') assert.strictEqual(h.shell.typed(devView, { id: p.id, ok: true }), false); };
  const r2 = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r2.kind, 'explain');
  for (const junk of [null, 'x', { id: 'nope' }]) assert.strictEqual(h.shell.typed(devView, junk), false);
});

test('typeMerged: a session that is working, needs you, has not reported or has not started is told, nothing is typed, nothing moves', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const aView = h.shell.tabByKey(key('feat-a')).view;
  const before = h.shell.snapshot().selectedKey;
  const cases = [
    [null, /hasn't reported/, wt('feat-a'), 'feat/a'],
    [{ ...idleStatus, working: true }, /working/, wt('feat-a'), 'feat/a'],
    [{ ...idleStatus, needsInput: true }, /waiting for you/, wt('feat-a'), 'feat/a'],
    [idleStatus, /hasn't started/, wt('feat-b'), 'feat/b'],       // feat-b has a tab but no session yet
    [idleStatus, /no tab open/, wt('feat-zzz'), 'feat/zzz'],
  ];
  for (const [status, re, folder, branch] of cases) {
    if (status) h.shell.report(aView, status);
    const r = await h.shell.typeMerged(devView, folder, branch);
    assert.strictEqual(r.kind, 'explain');
    assert.match(r.text, re);
  }
  assert.deepStrictEqual(h.controls, []);
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), []);
  assert.strictEqual(h.shell.snapshot().selectedKey, before);
});

test('typeMerged: a stranger sender or a bad folder is explained and nothing is typed', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  for (const [sender, p] of [[{}, wt('feat-a')], [devView, ''], [devView, 42]]) {
    assert.strictEqual((await h.shell.typeMerged(sender, p, 'feat/a')).kind, 'explain', String(p));
  }
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), []);
});

test('PR #93 Dexter F4 / Miguel I1: a double click or a held Enter types /merged once; the second is told', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: true, box: '' });
  const [a, b] = await Promise.all([
    h.shell.typeMerged(devView, wt('feat-a'), 'feat/a'),
    h.shell.typeMerged(devView, wt('feat-a'), 'feat/a'),
  ]);
  assert.strictEqual(h.sent.filter(([, ch]) => ch === 'type-command').length, 1, 'never /merged/merged');
  assert.deepStrictEqual([a.kind, b.kind].sort(), ['explain', 'typed']);
  assert.match((a.kind === 'explain' ? a : b).text, /already sending/i);
  // once it has answered, the guard is gone (the session's own turn is what disables it next)
  const c = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(c.kind, 'typed');
});

test('PR #93 Dexter F5: a tab blocked by another session (no terminal) is told, and nothing is typed', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  answerTyping(h, { ok: true, box: '' });
  for (const [lock, re] of [['blocked', /another session holds/], ['pending', /hasn't taken/], [null, /can't tell whether it holds/]]) {
    h.shell.report(h.shell.tabByKey(key('feat-a')).view, { ...idleStatus, lock });
    const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
    assert.strictEqual(r.kind, 'explain', String(lock));
    assert.match(r.text, re);
  }
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), []);
});

test('PR #93 Dexter F6: the worktree switched branch since the drawer drew: refused, naming the branch it is on', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: true, box: '' });
  h.listText = porcelain([['dev', 'develop'], ['feat-a', 'feat/y'], ['feat-b', 'feat/b']]);
  await h.shell.poll();
  await flush();
  const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
  assert.strictEqual(r.kind, 'explain');
  assert.match(r.text, /on feat\/y now, not feat\/a/);
  assert.match((await h.shell.typeMerged(devView, wt('feat-a'), undefined)).text, /which branch/);
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), []);
});

test('PR #93 Miguel I3: main never runs /merged on an integration branch, and re-confirms the open PR with gh', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  h.shell.report(devView, idleStatus);
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, idleStatus);
  answerTyping(h, { ok: true, box: '' });
  const dev = await h.shell.typeMerged(devView, wt('dev'), 'develop');
  assert.strictEqual(dev.kind, 'explain');
  assert.match(dev.text, /never on develop/);
  for (const [answer, re] of [[false, /no open PR/], [null, /couldn't confirm/i]]) {
    h.openPr = answer;
    const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
    assert.strictEqual(r.kind, 'explain', String(answer));
    assert.match(r.text, re);
  }
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'type-command'), [], 'nothing typed without a confirmed open PR');
  h.openPr = true;
  assert.strictEqual((await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a')).kind, 'typed');
  assert.deepStrictEqual(h.prAsks.at(-1), [key('feat-a'), 'feat/a'], "gh is asked about THAT branch, in its worktree");
});

// PR #93 Dexter R2-1: no hook can say a turn is really over -- another Stop hook can block the first Stop, and the
// continuation calls only unhooked tools -- so an "idle" read can be wrong mid-turn. That left the Enter to the
// person. BACKLOG #61 (Ricardo's pick) changes the answer, not the fact: the CLI QUEUES a line submitted mid-turn
// (verify/probe-queued-skill.js), so a wrong idle read costs a queued command, never a lost one, and the page's
// submit gate presses Enter. This still pins Dexter's sequence through the real host/turn-state.js, and that the
// SHELL itself never writes an Enter: it asks the page (submit: true) and nothing goes to the host as raw input.
test('Dexter R2-1: UserPromptSubmit -> Stop -> (a blocked-Stop continuation, no events) -> Stop{stop_hook_active}: the shell never writes an Enter itself', async () => {
  const { createTurnState } = require('../host/turn-state');
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const aView = h.shell.tabByKey(key('feat-a')).view;
  answerTyping(h, { ok: true, box: '' });
  const ts = createTurnState();
  ts.handle({ event: 'SessionStart', payload: { source: 'startup' } });
  const steps = [
    ['UserPromptSubmit', { event: 'UserPromptSubmit', payload: { prompt: 'commit the fix' } }],
    ['Stop (blocked by another hook)', { event: 'Stop', payload: { background_tasks: [] } }],
    ['the continuation: Read/Edit, which reach no hook', null],
    ['Stop{stop_hook_active}', { event: 'Stop', payload: { stop_hook_active: true } }],
  ];
  const seen = [];
  for (const [, e] of steps) {
    if (e) ts.handle(e);
    seen.push(ts.snapshot());
    h.shell.report(aView, { ...idleStatus, turn: ts.snapshot() });
    const r = await h.shell.typeMerged(devView, wt('feat-a'), 'feat/a');
    assert.ok(r.kind === 'typed' || r.kind === 'explain', JSON.stringify(r));
  }
  // What turn-state CAN see: the turn, then "idle" from the first Stop on -- it can't see the continuation.
  // That is exactly why the Enter must be safe when the read is wrong: the CLI queues it (#61).
  assert.deepStrictEqual(seen, ['turn', 'idle', 'idle', 'idle']);
  const asks = h.sent.filter(([, ch]) => ch === 'type-command').map(([, , p]) => p);
  assert.ok(asks.length >= 1, 'it did type where the session read idle');
  for (const p of asks) {
    assert.deepStrictEqual(Object.keys(p).sort(), ['command', 'id', 'submit'], 'the page is asked to type (and submit through its gate), nothing more');
    assert.strictEqual(p.submit, true);
    assert.strictEqual(p.command, '/merged');
    assert.ok(!/[\r\n]/.test(p.command), 'no Enter in what is typed: the page\'s gate presses it, after the read-back');
  }
  assert.deepStrictEqual(h.controls, [], 'and nothing at all goes to the host as raw input');
});

// --- Go to that session ------------------------------------------------------

test('goTo: a tab in THIS window is selected', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const devView = h.shell.tabByKey(key('dev')).view;
  const r = await h.shell.goTo(devView, { pid: 5, port: 7701, install: 'C:/x' });
  assert.deepStrictEqual(r, { kind: 'select-tab' });
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'));
});

test('goTo: another install raises its window; windows 0 is explained, a refusal is explained', async () => {
  const holder = { pid: 4242, port: 7999, install: 'C:/other' };
  const calls = [];
  let reply = { ok: true, reply: { type: 'raised', windows: 2 } };
  const s = createShell({
    mode: 'tabs', container: ROOT, log: () => {},
    git: { list: async () => porcelain([THREE[0]]), marker: noMarker }, ops: NO_OPS,
    hosts: {
      choosePort: async () => ({ port: 7700, action: 'attach' }), probe: async () => 'listening',
      spawn: () => {}, wait: async () => true, tokenFor: () => 'tok', tokenFile: () => 'tok', newToken: () => 't',
      control: async (c) => { calls.push(c); return reply; },
      identity: ({ install, port }) => (install === 'C:/other' && port === 7999 ? { pid: 4242 } : null),
      readToken: (install, port) => (install === 'C:/other' ? 'secret' : null),
    },
    views: { create: () => ({ v: 1 }), destroy: () => {}, send: () => {}, owns: (t, s2) => t.view === s2 },
    ui: { confirmClose: async () => true, changed: () => {}, focusWindow: () => {}, isFocused: () => true },
  });
  await s.open();
  await flush();
  const view = s.tabByKey(key('dev')).view;
  assert.deepStrictEqual(await s.goTo(view, holder), { kind: 'raised' });
  assert.deepStrictEqual(calls, [{ port: 7999, token: 'secret', msg: { type: 'raise' } }]);
  reply = { ok: true, reply: { type: 'raised', windows: 0 } };
  assert.deepStrictEqual(await s.goTo(view, holder), { kind: 'explain', text: noWindowText(holder) });
  reply = { ok: false, error: 'connection refused' };
  const bad = await s.goTo(view, holder);
  assert.strictEqual(bad.kind, 'explain');
  assert.match(bad.text, /connection refused/);
  // A stale lock: the identity's pid is not the holder's -> no token, nothing sent.
  calls.length = 0;
  const stale = await s.goTo(view, { ...holder, pid: 1 });
  assert.strictEqual(stale.kind, 'explain');
  assert.deepStrictEqual(calls, []);
});

test('goTo from something that is not a tab view is refused with words', async () => {
  const h = harness();
  const r = await h.shell.goTo({}, { pid: 1, port: 7700 });
  assert.strictEqual(r.kind, 'explain');
  assert.deepStrictEqual(h.controls, []);
});

// --- PR 3: merged markers -> session ends -> remove (Contracts B, C) -------------

const phaseOf = (h, name) => (h.shell._state().tabs.find(t => normPath(t.path) === key(name)) || {}).phase;
const removes = (h) => h.opsCalls.filter(([op]) => op === 'remove');

// dev and feat-a running and started (feat-a selected once), feat-b never started.
async function startedA() {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  await h.shell.select(key('feat-a'));
  await flush();
  return h;
}

test('a marker for the branch of this poll marks the tab merged; a stale one never counts', async () => {
  const h = await startedA();
  h.markers[key('feat-b')] = 'feat/old-name';
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'finishing');
  assert.strictEqual(phaseOf(h, 'feat-b'), 'live');
  assert.ok(!h.markerReads.some(([k]) => k === key('dev')), 'dev is never read');
  const e = h.shell.model().find(x => x.key === key('feat-a'));
  assert.strictEqual(tabModel.badgeFor(e), 'merged');
  // What the strip paints, computed here: the strip decides nothing.
  assert.strictEqual(e.badge, 'merged');
  assert.strictEqual(e.phaseText, 'Merged. When its session ends, this worktree is removed.');
  const plain = h.shell.model().find(x => x.key === key('feat-b'));
  assert.strictEqual(plain.badge, null);
  assert.strictEqual(plain.phaseText, null);
});

test('criterion 3: merged, then its session ends (port refused) -> ONE remove, then the tab closes', async () => {
  const h = await startedA();
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(removes(h), [], 'still listening: nothing removed');
  delete h.running[7701];                  // the host exits with its claude
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(removes(h), [['remove', key('feat-a')]]);
  assert.ok(!h.shell.tabByKey(key('feat-a')), 'tab closed after a successful remove');
  assert.notStrictEqual(h.shell.snapshot().selectedKey, key('feat-a'));
  await h.shell.poll();
  await flush();
  assert.strictEqual(removes(h).length, 1, 'never removed twice');
});

test('criterion 9: no remove while the port answers or the probe can\u2019t tell (a timeout is not "gone")', async () => {
  const h = await startedA();
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  delete h.running[7701];
  h.probeOverride = () => 'unknown';
  for (let i = 0; i < 3; i++) { await h.shell.poll(); await flush(); }
  assert.deepStrictEqual(removes(h), []);
  assert.strictEqual(phaseOf(h, 'feat-a'), 'finishing');
  h.probeOverride = null;
  await h.shell.poll();
  await flush();
  assert.strictEqual(removes(h).length, 1);
});

test('a merged tab this window never started is not removed by its poll (left to the reaper)', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  h.markers[key('feat-b')] = 'feat/b';
  for (let i = 0; i < 3; i++) { await h.shell.poll(); await flush(); }
  assert.strictEqual(phaseOf(h, 'feat-b'), 'finishing');
  assert.deepStrictEqual(removes(h), []);
});

test('criterion 4: a failed remove keeps the tab and says why; exit 2 keeps it as kept, not an error', async () => {
  const h = await startedA();
  h.removeResult = { ok: false, error: 'C:\\x\\feat-a has uncommitted changes. Nothing was removed.' };
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  delete h.running[7701];
  await h.shell.poll();
  await flush();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'remove-failed');
  const e = h.shell.model().find(x => x.key === key('feat-a'));
  assert.match(tabModel.phaseText(e), /uncommitted changes/);
  assert.strictEqual(tabModel.badgeFor(e), 'warn');

  const k = await startedA();
  k.removeResult = { ok: false, kept: true, reason: 'feat/a still has a handoff brief' };
  k.markers[key('feat-a')] = 'feat/a';
  await k.shell.poll();
  delete k.running[7701];
  await k.shell.poll();
  await flush();
  assert.strictEqual(phaseOf(k, 'feat-a'), 'kept');
  const ke = k.shell.model().find(x => x.key === key('feat-a'));
  assert.strictEqual(tabModel.phaseText(ke), 'Merged, and kept: feat/a still has a handoff brief');
  assert.strictEqual(tabModel.badgeFor(ke), 'merged');
});

test('a remover that throws is a failed remove, never an unhandled rejection', async () => {
  const h = await startedA();
  h.removeResult = () => { throw new Error('spawn exploded'); };
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  delete h.running[7701];
  await h.shell.poll();
  await flush();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'remove-failed');
});

test('a remove that finishes after the window closed changes nothing and publishes nothing', async () => {
  const h = await startedA();
  let release;
  h.removeResult = () => new Promise(r => { release = r; });
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  delete h.running[7701];
  await h.shell.poll();
  await flush();
  h.shell.destroy();
  const published = h.changes.length;
  release({ ok: true, already: false });
  await flush();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'removing');
  assert.strictEqual(h.changes.length, published);
});

// --- PR 3: + -> New branch (Contract A), then setup (Contract E) ---------------------

test('createWorktree: a local refusal never runs the script', async () => {
  const h = harness();
  await h.shell.open();
  const r = await h.shell.createWorktree('-Base');
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(h.opsCalls, []);
  assert.strictEqual(h.shell.snapshot().create.phase, 'failed');
});

test('criterion 2: the script refusing shows its words and makes no tab', async () => {
  const h = harness();
  await h.shell.open();
  await flush();
  h.createResult = () => ({ ok: false, error: 'demo: a branch needs a prefix (feat/, fix/, ...)' });
  const r = await h.shell.createWorktree('demo');
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(h.shell.snapshot().create, { phase: 'failed', branch: 'demo', error: 'demo: a branch needs a prefix (feat/, fix/, ...)' });
  assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
});

test('criterion 2 + 10: a new branch gets a tab, selected, and its host starts only after setup', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  let release;
  h.setupHold = new Promise(r => { release = r; });
  const done = h.shell.createWorktree('feat/demo');
  for (let i = 0; i < 4; i++) await flush();
  assert.ok(labels(h).includes('feat/demo'));
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-demo'));
  assert.ok(!h.spawns.some(s => s.key === key('feat-demo')), 'no session while setup runs');
  h.onLine('added 512 packages');
  const during = h.shell.model().find(e => e.key === key('feat-demo'));
  assert.deepStrictEqual(during.setup, { running: true, line: 'added 512 packages', error: null, log: null });
  assert.strictEqual(h.shell.snapshot().create, null);
  release();
  await done;
  await flush();
  assert.ok(h.spawns.some(s => s.key === key('feat-demo')), 'started once setup finished');
  assert.ok(h.shell.tabByKey(key('feat-demo')).started);
  assert.strictEqual(h.shell.model().find(e => e.key === key('feat-demo')).setup, null);
  assert.deepStrictEqual(h.opsCalls.map(([op]) => op), ['create', 'setup']);
});

test('criterion 10: a failing setup still starts the session, and the error stays on the tab', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  h.setupResult = { ok: false, error: "run: 'npm ci' exited with 1 (output in L).", log: 'L' };
  await h.shell.createWorktree('feat/demo');
  await flush();
  assert.ok(h.shell.tabByKey(key('feat-demo')).started);
  const e = h.shell.model().find(x => x.key === key('feat-demo'));
  assert.strictEqual(tabModel.phaseText(e), "Setup failed: run: 'npm ci' exited with 1 (output in L).");
});

test('PR #265 Miguel G6: createWorktree\'s answer says a failed setup (setupError), so Home never reads it as a clean success', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  h.setupResult = { ok: false, error: "run: 'npm ci' exited with 1 (output in L).", log: 'L' };
  const r = await h.shell.createWorktree('feat/demo');
  assert.strictEqual(r.ok, true, 'the lane was made');
  assert.strictEqual(r.setupError, "run: 'npm ci' exited with 1 (output in L).");
  const h2 = harness({ running: { 7700: wt('dev') } });
  await h2.shell.open();
  await flush();
  const ok = await h2.shell.createWorktree('feat/demo');
  assert.strictEqual(ok.setupError, undefined, 'a setup that passed says nothing');
});

test('a tab closed by hand while its setup runs leaves no setup error behind for a reopen', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  let release;
  h.setupHold = new Promise(r => { release = r; });
  h.setupResult = { ok: false, error: 'late failure', log: null };
  const done = h.shell.createWorktree('feat/demo');
  for (let i = 0; i < 4; i++) await flush();
  await h.shell.closeTab(key('feat-demo'));
  release();
  await done;
  await h.shell.reopen(key('feat-demo'));
  await flush();
  const e = h.shell.model().find(x => x.key === key('feat-demo'));
  assert.strictEqual(e.setup, null);
  assert.strictEqual(tabModel.phaseText(e), null);
});

test('no setup script: the new tab starts at once, and Contract A\u2019s warning is shown', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  h.available = { create: true, setup: false, remove: true };
  await h.shell.open();
  await flush();
  h.createResult = (branch) => {
    h.addWorktree('feat-demo', branch);
    return { ok: true, path: wt('feat-demo'), branch, warning: 'Active Lanes row not added' };
  };
  await h.shell.createWorktree('feat/demo');
  await flush();
  assert.ok(h.shell.tabByKey(key('feat-demo')).started);
  assert.ok(!h.opsCalls.some(([op]) => op === 'setup'));
  const e = h.shell.model().find(x => x.key === key('feat-demo'));
  assert.strictEqual(tabModel.phaseText(e), 'Created, but: Active Lanes row not added');
});

test('one creation at a time; while it runs, a tab for that branch selected by hand does not start', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  let release;
  h.createResult = (branch) => new Promise((r) => {
    release = () => r({ ok: true, path: wt('feat-demo'), branch, warning: null });
    h.addWorktree('feat-demo', branch);    // git lists it before the script returns
  });
  h.available = { create: true, setup: false, remove: true };
  const first = h.shell.createWorktree('feat/demo');
  await flush();
  assert.strictEqual((await h.shell.createWorktree('feat/other')).error, 'already creating one');
  await h.shell.poll();
  await flush();
  await h.shell.select(key('feat-demo'));
  await flush();
  assert.ok(!h.spawns.some(s => s.key === key('feat-demo')), 'not started while its creation is pending');
  assert.strictEqual(h.shell.plusMenu().create.enabled, false);
  release();
  await first;
  await flush();
  assert.ok(h.shell.tabByKey(key('feat-demo')).started);
});

// --- PR #80 Dexter --------------------------------------------------------------

test('Dexter F1: closed and reopened while its setup runs, the tab still waits for setup', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  let release;
  h.setupHold = new Promise(r => { release = r; });
  const done = h.shell.createWorktree('feat/demo');
  for (let i = 0; i < 4; i++) await flush();
  await h.shell.closeTab(key('feat-demo'));
  await h.shell.reopen();
  for (let i = 0; i < 4; i++) await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-demo'));
  assert.ok(!h.spawns.some(s => s.key === key('feat-demo')), 'no session while npm ci still runs');
  release();
  await done;
  await flush();
  assert.ok(h.shell.tabByKey(key('feat-demo')).started, 'and it starts once setup ends');
});

test('Dexter F2: a host that later takes a dead tab’s port never vouches for that tab', async () => {
  const h = await startedA();                       // feat-a on 7701
  delete h.running[7701];                           // A /exits, NOT merged
  await h.shell.poll();
  await flush();
  // B starts and takes the freed 7701.
  await h.shell.select(key('feat-b'));
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-b')).port, 7701, 'the sequence needs B on A’s old port');
  h.markers[key('feat-a')] = 'feat/a';              // /merged lands for A
  await h.shell.poll();                             // 7701 answers -- for B
  await flush();
  delete h.running[7701];                           // B exits
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(removes(h), [], 'A ended before its merge: never removed automatically');
  assert.strictEqual(phaseOf(h, 'feat-a'), 'finishing');
});

test('Dexter F2: a tab started again after its session ended is watched again', async () => {
  const h = await startedA();
  delete h.running[7701];
  await h.shell.poll();
  await flush();
  h.shell.tabByKey(key('feat-a')).started = false;  // what a restart path resets...
  await h.shell.select(key('feat-a'));              // ...and starts again
  await flush();
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  await flush();
  delete h.running[h.shell.tabByKey(key('feat-a')).port];
  await h.shell.poll();
  await flush();
  assert.strictEqual(removes(h).length, 1);
});

test('BACKLOG #140: selecting a tab whose claude exited starts a fresh session in it', async () => {
  const h = await startedA();                       // feat-a on 7701
  const first = h.shell.tabByKey(key('feat-a'));
  delete h.running[7701];                           // A's claude exits and its host with it
  await h.shell.poll();
  await flush();
  assert.strictEqual(first.ended, true, 'the poll saw the session end');
  const spawnsBefore = h.spawns.filter(s => s.key === key('feat-a')).length;
  const viewsBefore = h.viewsMade.length;
  await h.shell.select(key('feat-a'));              // the click on the tab in the top bar
  await flush();
  assert.strictEqual(h.spawns.filter(s => s.key === key('feat-a')).length, spawnsBefore + 1, 'a new host is spawned');
  assert.ok(h.viewsGone.includes(key('feat-a')), 'the dead page is dropped');
  assert.strictEqual(h.viewsMade.length, viewsBefore + 1, 'and a new page is made');
  assert.strictEqual(first.started, true);
  assert.strictEqual(first.ended, false, 'watched again');
});

test('BACKLOG #140: selecting a tab whose session is still running starts nothing', async () => {
  const h = await startedA();
  const spawnsBefore = h.spawns.length;
  const viewsBefore = h.viewsMade.length;
  await h.shell.select(key('feat-a'));
  await flush();
  assert.strictEqual(h.spawns.length, spawnsBefore);
  assert.strictEqual(h.viewsMade.length, viewsBefore);
  assert.ok(!h.viewsGone.includes(key('feat-a')));
});

// An ended branch tab with its claude gone: feat-a started on 7701, then its host exits and the poll sees it.
async function endedA(opts = {}) {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, ...opts });
  await h.shell.open();
  await flush();
  await h.shell.select(key('feat-a'));
  await flush();
  delete h.running[7701];
  await h.shell.poll();
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).ended, true, 'the sequence needs an ended tab');
  return h;
}
const spawnsOfA = (h) => h.spawns.filter(s => s.key === key('feat-a')).length;

test('BACKLOG #140: the restart resets the old session (port, token, status) and the new one gets its own', async () => {
  const h = await endedA();
  const a = h.shell.tabByKey(key('feat-a'));
  const oldToken = a.token;
  a.status = { stale: true };
  await h.shell.select(key('feat-a'));
  await flush();
  assert.notStrictEqual(a.token, oldToken, 'a fresh token, not the dead host’s');
  assert.ok(/^fresh-/.test(a.token));
  assert.notStrictEqual(a.status && a.status.stale, true, 'the dead session’s status is gone');
  assert.strictEqual(a.port, 7701);
});

test('BACKLOG #140: a restart whose host never comes up stays retryable', async () => {
  const h = await endedA();
  const before = spawnsOfA(h);
  h.failWait = true;
  await h.shell.select(key('feat-a'));
  await flush();
  const a = h.shell.tabByKey(key('feat-a'));
  assert.strictEqual(spawnsOfA(h), before + 1);
  assert.strictEqual(a.started, false);
  assert.ok(a.error, 'the failure is shown on the tab');
  h.failWait = false;
  await h.shell.select(key('feat-a'));
  await flush();
  assert.strictEqual(a.started, true, 'the next click starts it');
  assert.strictEqual(a.error, null);
});

test('BACKLOG #140: only a person’s click restarts: a toast click, or a selection the shell makes, leaves the dead page', async () => {
  const h = await endedA();
  const a = h.shell.tabByKey(key('feat-a'));
  const before = spawnsOfA(h);
  await h.shell.select(key('feat-b'));                // away from A (a person's click on B: B starts)
  await flush();
  h.shell.attentionClick(a.view);                     // a stale toast of the dead page
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'), 'the toast still selects it');
  assert.strictEqual(spawnsOfA(h), before, 'but starts nothing');
  assert.ok(!h.viewsGone.includes(key('feat-a')));
  assert.strictEqual(a.started, true);
});

test('BACKLOG #140: no restart while its folder is being removed', async () => {
  const h = await startedA();
  let release;
  const gate = new Promise(r => { release = r; });
  h.removeResult = () => gate;
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();                               // merged, host seen
  await flush();
  delete h.running[7701];                             // it /exits
  await h.shell.poll();
  await flush();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'removing', 'the sequence needs a folder being removed');
  const before = spawnsOfA(h);
  await h.shell.select(key('feat-a'));
  await flush();
  assert.strictEqual(spawnsOfA(h), before);
  assert.ok(!h.viewsGone.includes(key('feat-a')));
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).started, true);
  release({ ok: true, already: false });
  await flush();
});

test('BACKLOG #140: no restart for a merged tab that is finishing (kept for a hand sweep)', async () => {
  const h = await startedA();
  delete h.running[7701];                             // A ended before its merge
  await h.shell.poll();
  await flush();
  h.markers[key('feat-a')] = 'feat/a';                // /merged lands
  await h.shell.poll();
  await flush();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'finishing');
  const before = spawnsOfA(h);
  await h.shell.select(key('feat-a'));
  await flush();
  assert.strictEqual(spawnsOfA(h), before);
  assert.ok(!h.viewsGone.includes(key('feat-a')));
});

test('BACKLOG #140: no restart while the dead page’s code reader holds an unsaved edit (#50)', async () => {
  const h = await endedA({ safety: { readerUnsaved: (t) => (t.key === key('feat-a') ? 'src/x.js' : null) } });
  const before = spawnsOfA(h);
  await h.shell.select(key('feat-a'));
  await flush();
  assert.strictEqual(spawnsOfA(h), before);
  assert.ok(!h.viewsGone.includes(key('feat-a')), 'the page and its text stay');
});

test('Dexter F3: a setup that fails before git lists the worktree keeps its error for the tab', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  h.createResult = (branch) => ({ ok: true, path: wt('feat-late'), branch, warning: null });   // not listed yet
  h.setupResult = { ok: false, error: "copy: '.env' failed: missing in dev", log: null };
  await h.shell.createWorktree('feat/late');
  h.addWorktree('feat-late', 'feat/late');
  await h.shell.poll();
  await flush();
  const e = h.shell.model().find(x => x.key === key('feat-late'));
  assert.ok(e, 'listed');
  assert.strictEqual(e.phaseText, "Setup failed: copy: '.env' failed: missing in dev");
});

test('Dexter F4: a tab whose folder is being removed cannot be closed (or reopened into it)', async () => {
  const h = await startedA();
  let release;
  h.removeResult = () => new Promise(r => { release = r; });
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.poll();
  delete h.running[7701];
  await h.shell.poll();
  await flush();
  assert.strictEqual(phaseOf(h, 'feat-a'), 'removing');
  assert.strictEqual(h.shell.model().find(e => e.key === key('feat-a')).closable, false);
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(h.shell.plusMenu().reopen, []);
  release({ ok: true, already: false });
  await flush();
});

test('Miguel G1: a new tab git lists late does not steal the selection from one picked meanwhile', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  h.available = { create: true, setup: false, remove: true };
  await h.shell.open();
  await flush();
  // The script answers, but git doesn't list the worktree until a later poll.
  h.createResult = (branch) => ({ ok: true, path: wt('feat-late'), branch, warning: null });
  await h.shell.createWorktree('feat/late');
  await h.shell.select(key('feat-b'));
  h.addWorktree('feat-late', 'feat/late');
  await h.shell.poll();
  await flush();
  assert.ok(labels(h).includes('feat/late'));
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'), 'the person chose feat-b; the late tab does not take it');
});

test('Miguel G3: menuText doubles & so a branch name is never read as a menu mnemonic', () => {
  assert.strictEqual(menuText('feat/r&d'), 'feat/r&&d');
  assert.strictEqual(menuText('feat/a&&b'), 'feat/a&&&&b');
  assert.strictEqual(menuText('feat/plain'), 'feat/plain');
  assert.strictEqual(menuText(null), '');
});

test('plusMenu: New branch is offered only with the scripts installed and nothing being created', async () => {
  const h = harness();
  await h.shell.open();
  assert.deepStrictEqual(h.shell.plusMenu().create, { enabled: true, why: null });
  h.available = { create: false, setup: false, remove: false };
  assert.deepStrictEqual(h.shell.plusMenu().create, { enabled: false, why: 'worktree scripts not installed' });
  const single = harness({ mode: 'single' });
  await single.shell.open();
  assert.strictEqual(single.shell.plusMenu().create.enabled, false);
});

test('openCreate / cancelCreate drive the strip form; a failure can be dismissed, a run cannot', async () => {
  const h = harness();
  await h.shell.open();
  assert.strictEqual(h.shell.openCreate(), true);
  assert.deepStrictEqual(h.shell.snapshot().create, { phase: 'input' });
  assert.strictEqual(h.shell.cancelCreate(), true);
  assert.strictEqual(h.shell.snapshot().create, null);
  await h.shell.createWorktree('');
  assert.strictEqual(h.shell.snapshot().create.phase, 'failed');
  assert.strictEqual(h.shell.cancelCreate(), true);
  assert.strictEqual(h.shell.cancelCreate(), false, 'nothing open');
});

// --- PR 3: reopen a tab closed by hand -------------------------------------------

test('a hand-closed tab is offered for reopening, and comes back selected', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  await h.shell.closeTab(key('feat-a'));
  await flush();
  assert.deepStrictEqual(h.shell.plusMenu().reopen, [{ key: key('feat-a'), label: 'feat/a' }]);
  await h.shell.poll();
  assert.ok(!labels(h).includes('feat/a'), 'still closed: a poll does not bring it back');
  const r = await h.shell.reopen();
  await flush();
  assert.strictEqual(r.ok, true);
  assert.ok(labels(h).includes('feat/a'));
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'));
  assert.deepStrictEqual(h.shell.plusMenu().reopen, []);
});

test('reopen lists the most recent first, and drops a worktree git no longer lists', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  await h.shell.closeTab(key('feat-a'));
  await h.shell.closeTab(key('feat-b'));
  assert.deepStrictEqual(h.shell.plusMenu().reopen.map(x => x.label), ['feat/b', 'feat/a']);
  h.listText = porcelain([['dev', 'develop'], ['feat-a', 'feat/a']]);
  await h.shell.poll();
  assert.deepStrictEqual(h.shell.plusMenu().reopen.map(x => x.label), ['feat/a']);
  assert.strictEqual((await h.shell.reopen(key('feat-b'))).ok, false);
  assert.strictEqual((await h.shell.reopen(key('feat-a'))).ok, true);
});

// --- menus, override, Ctrl+Tab -----------------------------------------------

test('the override is offered only for a blocked tab, and reaches only that view', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  assert.deepStrictEqual(h.shell.menuState(key('feat-a')), { key: key('feat-a'), override: false, close: true });
  assert.strictEqual(h.shell.override(key('feat-a')), false, 'not blocked: nothing is sent');
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, { lock: 'blocked' });
  assert.strictEqual(h.shell.menuState(key('feat-a')).override, true);
  assert.strictEqual(h.shell.override(key('feat-a')), true);
  assert.deepStrictEqual(h.sent.filter(([, ch]) => ch === 'lock-override'), [[key('feat-a'), 'lock-override', undefined]]);
  assert.deepStrictEqual(h.shell.menuState(key('dev')), { key: key('dev'), override: false, close: true }, 'dev closes too (#160)');
  assert.deepStrictEqual(h.shell.menuState('nope'), { key: 'nope', override: false, close: false });
});

test('next/previous cycle through every tab you can see and wrap, starting what they land on', async () => {
  // 1B (BACKLOG #139): only running lanes have a tab, so the other two are running before the cycle starts.
  const h = harness({ running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  await h.shell.open();
  await flush();
  const seen = [];
  for (let i = 0; i < 3; i++) { await h.shell.next(); seen.push(h.shell.snapshot().selectedKey); }
  assert.deepStrictEqual(seen, [key('feat-a'), key('feat-b'), key('dev')]);
  await h.shell.previous();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'));
  assert.ok(h.shell.tabByKey(key('feat-b')).started);
});

test('createShell refuses deps missing a host function, by name, instead of failing inside a start', () => {
  const base = {
    mode: 'tabs', container: ROOT, git: { list: async () => '', marker: noMarker }, ops: NO_OPS,
    views: { create: () => ({}), destroy: () => {}, send: () => {}, owns: () => false },
    ui: { confirmClose: async () => true, changed: () => {}, focusWindow: () => {}, isFocused: () => true },
  };
  const hosts = {
    choosePort: async () => null, probe: async () => 'unknown', spawn: () => {}, wait: async () => false,
    tokenFor: () => null, tokenFile: () => null, newToken: () => 't', control: async () => ({ ok: true }),
    identity: () => null, readToken: () => null,
  };
  assert.doesNotThrow(() => createShell({ ...base, hosts }));
  for (const k of Object.keys(hosts)) {
    const partial = { ...hosts };
    delete partial[k];
    assert.throws(() => createShell({ ...base, hosts: partial }), new RegExp(`hosts\\.${k}`), k);
  }
});

// --- the probe driver ----------------------------------------------------------

// The probe's shared secret: every line carries it (Miguel, PR #75 M4).
const PT = 'probe-token-0123456789abcdef';
const line = (o) => JSON.stringify({ ...o, token: PT });
const probeCmd = (l, api) => handleProbeCommand(l, api, PT);

test('handleProbeCommand dispatches known commands and refuses the rest by name, never throwing', async () => {
  const log = [];
  const api = {
    state: async () => ({ tabs: [1] }),
    select: async (l) => { log.push(['select', l]); return { ok: true }; },
    close: async (l) => { log.push(['close', l]); return { ok: true }; },
    screenshot: async (f) => { log.push(['shot', f]); return { ok: true, file: f }; },
    quit: async () => ({ ok: true }),
  };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'state' }), api), { ok: true, tabs: [1] });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'select', label: 'feat/a' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'close', label: 'feat/a' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'screenshot', file: 'x.png' }), api), { ok: true, file: 'x.png' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'quit' }), api), { ok: true });
  assert.deepStrictEqual(log, [['select', 'feat/a'], ['close', 'feat/a'], ['shot', 'x.png']]);
  assert.deepStrictEqual(await probeCmd('nope', api), { ok: false, error: 'not JSON' });
  assert.deepStrictEqual(await probeCmd(line({ x: 1 }), api), { ok: false, error: 'no cmd' });
  assert.deepStrictEqual(await probeCmd('null', api), { ok: false, error: 'no cmd' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'rm' }), api), { ok: false, error: 'unknown command: rm' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'screenshot' }), api), { ok: false, error: 'screenshot needs a .png file' });
  const boom = await probeCmd(line({ cmd: 'state' }), { state: async () => { throw new Error('kaput'); } });
  assert.deepStrictEqual(boom, { ok: false, error: 'kaput' });
});

test('handleProbeCommand: the ▾ list, and a stop by port (a real port only)', async () => {
  const seen = [];
  const api = {
    background: async () => ({ ok: true, items: [] }),
    backgroundStop: async (p) => { seen.push(p); return { ok: true, outcome: 'stopped' }; },
  };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'background' }), api), { ok: true, items: [] });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'background-stop', port: 7718 }), api), { ok: true, outcome: 'stopped' });
  for (const port of [undefined, 0, 65536, 1.5, '7718']) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'background-stop', port }), api),
      { ok: false, error: 'background-stop needs a port' }, String(port));
  }
  assert.deepStrictEqual(seen, [7718]);
});

test('handleProbeCommand: Open from the ▾ list, by port (a real port only)', async () => {
  const seen = [];
  const api = { backgroundOpen: async (p) => { seen.push(p); return { ok: true, pid: 5 }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'background-open', port: 7718 }), api), { ok: true, pid: 5 });
  for (const port of [undefined, 0, 65536, 1.5, '7718']) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'background-open', port }), api),
      { ok: false, error: 'background-open needs a port' }, String(port));
  }
  assert.deepStrictEqual(seen, [7718]);
});

test('handleProbeCommand: Stop all in this project, from the ▾ list (Windowless PR 3)', async () => {
  let asked = 0;
  const api = { backgroundStopAll: async () => { asked += 1; return { ok: true, ports: [7718] }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'background-stop-all' }), api), { ok: true, ports: [7718] });
  assert.strictEqual(asked, 1);
});

test('handleProbeCommand: strip-lean presses only the Lean button or Back to normal (#62)', async () => {
  const seen = [];
  const api = { stripLean: async (b) => { seen.push(b); return { ok: true, clicked: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'strip-lean', button: 'lean-btn' }), api), { ok: true, clicked: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'strip-lean', button: 'lean-back' }), api), { ok: true, clicked: true });
  for (const button of [undefined, 'plus', 'lean-btn; alert(1)', 5]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'strip-lean', button }), api),
      { ok: false, error: 'strip-lean needs lean-btn or lean-back' }, String(button));
  }
  assert.deepStrictEqual(seen, ['lean-btn', 'lean-back']);
});

test('handleProbeCommand: leanState is one of the named view actions (#62)', async () => {
  const seen = [];
  const api = { view: async (a) => { seen.push(a); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'view', action: 'leanState' }), api), { ok: true });
  assert.deepStrictEqual(seen, ['leanState']);
});

test('handleProbeCommand: chatState and chatDo are named view actions (#157)', async () => {
  const seen = [];
  const api = { view: async (a) => { seen.push(a); return { ok: true }; } };
  for (const action of ['chatState', 'chatDo']) assert.deepStrictEqual(await probeCmd(line({ cmd: 'view', action }), api), { ok: true });
  assert.deepStrictEqual(seen, ['chatState', 'chatDo']);
});

test('handleProbeCommand: key is dispatched with its name, and needs one', async () => {
  const seen = [];
  const api = { key: async (k, m) => { seen.push([k, m]); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'key', key: 'Tab', modifiers: ['control'] }), api), { ok: true });
  assert.deepStrictEqual(seen, [['Tab', ['control']]]);
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'key' }), api), { ok: false, error: 'key needs a key' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'key', key: 'Tab', modifiers: 'control' }), api),
    { ok: false, error: 'key modifiers must be a list' });
});

test('handleProbeCommand: strip-key (PR #236 Miguel Y4) goes to the strip page, with the same checks as key', async () => {
  const seen = [];
  const api = { stripKey: async (k, m) => { seen.push([k, m]); return { ok: true, stripFocused: true, windowFocused: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'strip-key', key: 'T', modifiers: ['control', 'shift'] }), api), { ok: true, stripFocused: true, windowFocused: true });
  assert.deepStrictEqual(seen, [['T', ['control', 'shift']]]);
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'strip-key' }), api), { ok: false, error: 'strip-key needs a key' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'strip-key', key: 'T', modifiers: 'shift' }), api), { ok: false, error: 'strip-key modifiers must be a list' });
});

// --- Miguel, PR #75 M4: the probe driver answers only the probe -------------------

test('M4: a line without the token, or with another one, is refused and runs nothing', async () => {
  const calls = [];
  const api = { state: async () => { calls.push('state'); return {}; }, quit: async () => { calls.push('quit'); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd('{"cmd":"quit"}', api), { ok: false, error: 'bad token' });
  assert.deepStrictEqual(await probeCmd(JSON.stringify({ cmd: 'quit', token: 'guess' }), api), { ok: false, error: 'bad token' });
  assert.deepStrictEqual(await probeCmd(JSON.stringify({ cmd: 'quit', token: PT + 'x' }), api), { ok: false, error: 'bad token' });
  assert.deepStrictEqual(await probeCmd(JSON.stringify({ cmd: 'quit', token: 7 }), api), { ok: false, error: 'bad token' });
  assert.deepStrictEqual(calls, []);
});

test('M4: a driver started without a real token refuses everything, even a line that carries one', async () => {
  const api = { quit: async () => ({ ok: true }) };
  for (const expected of [undefined, null, '', 'short']) {
    assert.deepStrictEqual(await handleProbeCommand(JSON.stringify({ cmd: 'quit', token: expected }), api, expected),
      { ok: false, error: 'probe driver has no token' }, String(expected));
  }
});

test('M4: screenshot writes only a .png', async () => {
  const api = { screenshot: async (f) => ({ ok: true, file: f }) };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'screenshot', file: 'C:\\Windows\\win.ini' }), api),
    { ok: false, error: 'screenshot needs a .png file' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'screenshot', file: 'shot.PNG' }), api), { ok: true, file: 'shot.PNG' });
});

test('#139 / #160 probe: menu writes only a .png, and names only the Lanes or + menu', async () => {
  const api = { menu: async (which, item, shot) => ({ ok: true, which, item, shot }) };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'window-shot', file: 'w.png' }), api), { ok: false, error: 'unknown command: window-shot' }, 'no screen capture command');
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'menu', which: 'tab' }), api), { ok: false, error: 'menu needs which: lanes or plus' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'menu', which: 'lanes', item: 3 }), api), { ok: false, error: 'menu item must be a label' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'menu', which: 'plus', shot: 'x.txt' }), api), { ok: false, error: 'menu shot needs a .png file' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'menu', which: 'plus', shot: 'm.png' }), api), { ok: true, which: 'plus', item: undefined, shot: 'm.png' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'menu', which: 'lanes', item: 'develop  (closed)' }), api), { ok: true, which: 'lanes', item: 'develop  (closed)', shot: undefined });
});

test('M4: the line reader splits on newlines and gives up on a line longer than its cap', () => {
  const r = probeLineReader(16);
  assert.deepStrictEqual(r.push('ab\ncd'), { lines: ['ab'], overflow: false });
  assert.deepStrictEqual(r.push('e\n\n'), { lines: ['cde'], overflow: false }, 'blank lines are dropped');
  assert.deepStrictEqual(r.push('x'.repeat(17)), { lines: [], overflow: true });
  const r2 = probeLineReader(16);
  assert.deepStrictEqual(r2.push('0123456789'), { lines: [], overflow: false });
  assert.deepStrictEqual(r2.push('0123456789'), { lines: [], overflow: true }, 'the cap counts what is buffered across chunks');
});

// --- keyboard shortcuts (no menu bar, so main owns them) -------------------------

const kd = (key, mods = {}) => ({ type: 'keyDown', key, control: false, shift: false, alt: false, meta: false, ...mods });

test('shortcutFor: Ctrl+Tab and Ctrl+Shift+Tab cycle tabs', () => {
  assert.strictEqual(shortcutFor(kd('Tab', { control: true })), 'next-tab');
  assert.strictEqual(shortcutFor(kd('Tab', { control: true, shift: true })), 'prev-tab');
});

test('shortcutFor: F12 and Ctrl+Shift+I (either case) toggle DevTools', () => {
  assert.strictEqual(shortcutFor(kd('F12')), 'devtools');
  assert.strictEqual(shortcutFor(kd('I', { control: true, shift: true })), 'devtools');
  assert.strictEqual(shortcutFor(kd('i', { control: true, shift: true })), 'devtools');
});

test('shortcutFor: bare F1 opens the shortcuts page; F1 with any modifier, and F10/F11, are left alone (#43)', () => {
  assert.strictEqual(shortcutFor(kd('F1')), 'shortcuts');
  assert.strictEqual(shortcutFor(kd('f1')), 'shortcuts');
  for (const mods of [{ control: true }, { shift: true }, { alt: true }, { meta: true }]) {
    assert.strictEqual(shortcutFor(kd('F1', mods)), null, JSON.stringify(mods));
  }
  assert.strictEqual(shortcutFor(kd('F10')), null);
  assert.strictEqual(shortcutFor(kd('F11')), null);
  assert.strictEqual(shortcutFor({ ...kd('F1'), type: 'keyUp' }), null);
});

test('shortcutFor: everything the terminal owns is left alone', () => {
  for (const [key, mods] of [
    ['c', { control: true }], ['v', { control: true }], ['Enter', { shift: true }],
    ['Tab', {}], ['Tab', { shift: true }], ['r', { control: true }], ['R', { control: true, shift: true }],
    ['i', { control: true }], ['i', { shift: true }], ['Tab', { control: true, alt: true }],
  ]) assert.strictEqual(shortcutFor(kd(key, mods)), null, `${key} ${JSON.stringify(mods)}`);
});

test('shortcutFor: only a keyDown counts, so a key cannot fire twice', () => {
  assert.strictEqual(shortcutFor({ ...kd('Tab', { control: true }), type: 'keyUp' }), null);
  assert.strictEqual(shortcutFor({ ...kd('F12'), type: 'keyUp' }), null);
  assert.strictEqual(shortcutFor({ ...kd('F12'), type: 'char' }), null);
});

test('shortcutFor: garbage in is null, never a throw', () => {
  for (const bad of [null, undefined, 5, 'x', {}, { type: 'keyDown' }, { type: 'keyDown', key: 7 }]) {
    assert.strictEqual(shortcutFor(bad), null);
  }
});

test('shortcutFor: Ctrl+Shift+T (either case) reopens the last closed tab, like a browser; nothing near it does', () => {
  assert.strictEqual(shortcutFor(kd('T', { control: true, shift: true })), 'reopen-tab');
  assert.strictEqual(shortcutFor(kd('t', { control: true, shift: true })), 'reopen-tab');
  assert.strictEqual(shortcutFor(kd('T', { control: true, shift: true, alt: true })), null);
  assert.strictEqual(shortcutFor(kd('T', { shift: true })), null);
  assert.strictEqual(shortcutFor({ ...kd('T', { control: true, shift: true }), type: 'keyUp' }), null);
});

// --- PR 3: the branch form keeps the keyboard ------------------------------------

test('focusStep: while the branch form is open, the keyboard stays with the strip', () => {
  const v = { id: 'v' };
  assert.deepStrictEqual(focusStep(null, { windowFocused: true, selectedView: v, stripBusy: true }),
    { focus: false, lastFocused: null });
  assert.deepStrictEqual(focusStep(v, { windowFocused: true, selectedView: v, stripBusy: true }),
    { focus: false, lastFocused: null }, 'so the view is focused again once the form closes');
  assert.deepStrictEqual(focusStep(null, { windowFocused: true, selectedView: v, stripBusy: false }),
    { focus: true, lastFocused: v });
});

test('handleProbeCommand: create, reopen and cancelCreate reach the driver; create needs a branch', async () => {
  const seen = [];
  const api = {
    create: async (b) => { seen.push(['create', b]); return { ok: true }; },
    reopen: async () => { seen.push(['reopen']); return { ok: true }; },
    cancelCreate: async () => { seen.push(['cancel']); return { ok: true }; },
  };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'create', branch: 'feat/demo' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'reopen' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'cancelCreate' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'create' }), api), { ok: false, error: 'create needs a branch' });
  assert.deepStrictEqual(seen, [['create', 'feat/demo'], ['reopen'], ['cancel']]);
});

test('handleProbeCommand: ctrlClick reaches the driver with a tab label (#77); it needs one', async () => {
  const seen = [];
  const api = { ctrlClick: async (l) => { seen.push(l); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'ctrlClick', label: 'feat/a' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'ctrlClick' }), api), { ok: false, error: 'ctrlClick needs a label' });
  assert.deepStrictEqual(seen, ['feat/a']);
});

test('handleProbeCommand: mouseMove reaches the driver with whole-number coordinates (#85); anything else is refused', async () => {
  const seen = [];
  const api = { mouseMove: async (x, y) => { seen.push([x, y]); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseMove', x: 10, y: 20 }), api), { ok: true });
  for (const bad of [{}, { x: 1 }, { x: 1.5, y: 2 }, { x: -1, y: 0 }, { x: '1', y: 2 }, { x: 10001, y: 0 }]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseMove', ...bad }), api), { ok: false, error: 'mouseMove needs whole-number x and y' });
  }
  assert.deepStrictEqual(seen, [[10, 20]]);
});

test('handleProbeCommand: mouseClick reaches the driver with whole-number coordinates (PR #225 Miguel I2); anything else is refused', async () => {
  const seen = [];
  const api = { mouseClick: async (x, y) => { seen.push([x, y]); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseClick', x: 10, y: 20 }), api), { ok: true });
  for (const bad of [{}, { x: 1 }, { x: 1.5, y: 2 }, { x: -1, y: 0 }, { x: '1', y: 2 }, { x: 10001, y: 0 }]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseClick', ...bad }), api), { ok: false, error: 'mouseClick needs whole-number x and y' });
  }
  assert.deepStrictEqual(seen, [[10, 20]]);
});

test('handleProbeCommand: mouseWheel (PR #233 F14) reaches the driver with whole-number coordinates and delta, Ctrl only when asked; anything else is refused', async () => {
  const seen = [];
  const api = { mouseWheel: async (x, y, dy, ctrl) => { seen.push([x, y, dy, ctrl]); return { ok: true, zoomFactor: 1 }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseWheel', x: 10, y: 20, deltaY: -100, ctrl: true }), api), { ok: true, zoomFactor: 1 });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseWheel', x: 10, y: 20, deltaY: 100, ctrl: 'yes' }), api), { ok: true, zoomFactor: 1 });
  for (const bad of [{ deltaY: 1 }, { x: 1.5, y: 2, deltaY: 1 }, { x: -1, y: 0, deltaY: 1 }]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseWheel', ...bad }), api), { ok: false, error: 'mouseWheel needs whole-number x and y' });
  }
  for (const dy of [undefined, 1.5, '100', 5000]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'mouseWheel', x: 1, y: 1, deltaY: dy }), api), { ok: false, error: 'mouseWheel needs a whole-number deltaY' });
  }
  assert.deepStrictEqual(seen, [[10, 20, -100, true], [10, 20, 100, false]]);
});

test('handleProbeCommand: mark reaches the driver with a branch and an id (null clears)', async () => {
  const seen = [];
  const api = { mark: async (b, id) => { seen.push([b, id]); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mark', branch: 'develop', id: 'star' }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mark', branch: 'develop', id: null }), api), { ok: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mark', id: 'star' }), api), { ok: false, error: 'mark needs a branch' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'mark', branch: 'develop' }), api),
    { ok: false, error: 'mark needs an id (or null)' });
  assert.deepStrictEqual(seen, [['develop', 'star'], ['develop', null]]);
});

test('handleProbeCommand: windowFocus is the window coming back to the front (#31 probe)', async () => {
  const api = { windowFocus: async () => ({ ok: true, looked: true }) };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'windowFocus' }), api), { ok: true, looked: true });
});

test('handleProbeCommand: markMenu builds the real menu for a branch (Dexter #87 F2)', async () => {
  const api = { markMenu: async (b) => ({ ok: true, branch: b }) };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'markMenu', branch: 'develop' }), api), { ok: true, branch: 'develop' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'markMenu' }), api), { ok: false, error: 'markMenu needs a branch' });
});

// --- properties ----------------------------------------------------------------

test('PROPERTY: an input with no control/meta and a key other than F12 is never intercepted', () => {
  fc.assert(fc.property(
    fc.string(), fc.boolean(), fc.boolean(), fc.constantFrom('keyDown', 'keyUp', 'char'), fc.boolean(),
    (key, shift, alt, type, isAutoRepeat) => {
      fc.pre(key.toLowerCase() !== 'f12' && !(key.toLowerCase() === 'f1' && !shift && !alt));
      assert.strictEqual(shortcutFor({ type, key, shift, alt, control: false, meta: false, isAutoRepeat }), null);
    }));
});

test('PROPERTY: spawns are serialised -- tabs that hash to one port never both get it', async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 2, max: 6 }),
    fc.array(fc.integer({ min: 0, max: 12 }), { minLength: 6, maxLength: 6 }),
    async (n, delays) => {
      const occupied = new Map();          // port -> cwd
      const granted = [];
      const landing = new Map();           // port -> the spawn that will occupy it
      // NOT generated here: a wait that gives up while the host lands later. Then
      // two tabs CAN be handed one port (pending is per tab; the host bind
      // arbitrates, PR #75 F2), so "never both get it" is not the contract on that
      // path. The Y1 test below covers it, and the guard it needs, on logical time.
      const names = Array.from({ length: n }, (_, i) => `t${i}`);
      // Logical time: "ms" is a number of event-loop turns, not milliseconds. The
      // property is about the ORDER the generated delays put events in, and that
      // order is the same here with none of a real timer's dependence on load
      // (this took 3.5 s of wall clock for 25 runs, and no more than the machine
      // would allow).
      const turns = (n) => new Promise(r => { let left = n; const step = () => (left-- <= 0 ? r() : setImmediate(step)); step(); });
      const sleep = turns;
      const shell = createShell({
        mode: 'tabs', container: ROOT, log: () => {},
        git: { list: async () => porcelain([['dev', 'develop'], ...names.map(x => [x, `feat/${x}`])]), marker: noMarker },
        ops: NO_OPS,
        hosts: {
          // Every tab "hashes" to 7700; the walk is resolvePort's.
          choosePort: async (tab) => {
            await sleep(delays[0]);
            for (let p = 7700; p < 7800; p++) {
              const occ = occupied.get(p);
              if (occ === undefined) return { port: p, action: 'spawn' };
              if (normPath(occ) === tab.key) return { port: p, action: 'attach' };
            }
            return null;
          },
          probe: async (p) => (occupied.has(p) ? 'listening' : 'refused'),
          spawn: ({ tab, port }) => { granted.push(port); landing.set(port, turns(delays[1]).then(() => occupied.set(port, tab.cwd))); },
          // The host answers once it has come up: wait is not given up on before
          // the spawn lands. (On real timers that held only by the slack of
          // elapsed time -- a 4 ms spawn against a 3 ms wait passed on a quiet
          // machine and granted the port twice on a loaded one.)
          wait: async (port) => { await sleep(delays[2] + 3); await landing.get(port); return occupied.has(port); },
          tokenFor: () => 't', tokenFile: () => 't', newToken: () => 't',
          control: async () => ({ ok: true }), identity: () => null, readToken: () => null,
        },
        views: { create: () => ({}), destroy: () => {}, send: () => {}, owns: () => false },
        ui: { confirmClose: async () => true, changed: () => {}, focusWindow: () => {}, isFocused: () => true },
      });
      await shell.open();
      await sleep(40);
      // Start every tab at once.
      await Promise.all(names.map(x => shell.select(normPath(wt(x)))));
      const ports = [...shell._tabs.values()].filter(t => t.started).map(t => t.port);
      return new Set(ports).size === ports.length && new Set(granted).size === granted.length;
    }), { numRuns: 25 });
});

test('PROPERTY: listening is false only for a started, not-starting tab whose port refused', async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.record({
      started: fc.boolean(), starting: fc.boolean(), port: fc.option(fc.integer({ min: 1, max: 65535 }), { nil: null }),
      answer: fc.constantFrom('listening', 'refused', 'unknown', undefined, 'throw'),
    }), { maxLength: 8 }),
    async (specs) => {
      const tabs = specs.map((s, i) => ({ key: `k${i}`, ...s }));
      const answers = new Map(tabs.map(t => [t.port, t.answer]));
      const out = await captureListening(tabs, async (p) => {
        const a = answers.get(p);
        if (a === 'throw') throw new Error('boom');
        return a;
      });
      for (const [k, v] of Object.entries(out)) {
        const t = tabs.find(x => x.key === k);
        if (!t.started || t.starting || t.port === null) return false;
        if (v === false && answers.get(t.port) !== 'refused') return false;
        if (v === true && answers.get(t.port) !== 'listening') return false;
      }
      return true;
    }), { numRuns: 200 });
});

test('PROPERTY: a poll with no dev keeps every tab, whatever git lists', async () => {
  await fc.assert(fc.asyncProperty(
    fc.subarray(['feat-a', 'feat-b', 'feat-c', 'other'], { maxLength: 4 }),
    async (names) => {
      const h = harness();
      await h.shell.open();
      await flush();
      const before = labels(h);
      h.listText = porcelain(names.map(x => [x, `feat/${x}`]));
      await h.shell.poll();
      const noStop = h.controls.length === 0;
      return noStop && JSON.stringify(labels(h)) === JSON.stringify(before);
    }), { numRuns: 20 });
});

test('shortcutFor: Ctrl+Alt+T opens New branch…; plain Ctrl+T stays the CLI task-list key (#35)', () => {
  assert.strictEqual(shortcutFor(kd('t', { control: true, alt: true })), 'new-branch');
  assert.strictEqual(shortcutFor(kd('T', { control: true, alt: true })), 'new-branch');
  assert.strictEqual(shortcutFor(kd('t', { control: true })), null, 'Ctrl+T toggles the task list of the CLI');
  assert.strictEqual(shortcutFor(kd('t', { control: true, shift: true, alt: true })), null);
  assert.strictEqual(shortcutFor(kd('t', { alt: true })), null);
  assert.strictEqual(shortcutFor(kd('t', {})), null, 'a plain t is typed');
  assert.strictEqual(shortcutFor({ ...kd('t', { control: true, alt: true }), type: 'keyUp' }), null);
});

test('shortcutFor: Ctrl+Alt+N focuses the indexing field (#66); Ctrl+N and Ctrl+Shift+Alt+N stay the terminal\'s', () => {
  assert.strictEqual(shortcutFor(kd('n', { control: true, alt: true })), 'index-note');
  assert.strictEqual(shortcutFor(kd('N', { control: true, alt: true })), 'index-note');
  assert.strictEqual(shortcutFor(kd('n', { control: true })), null);
  assert.strictEqual(shortcutFor(kd('n', { control: true, shift: true, alt: true })), null);
  assert.strictEqual(shortcutFor(kd('n', { alt: true })), null);
  assert.strictEqual(shortcutFor({ ...kd('n', { control: true, alt: true }), type: 'keyUp' }), null);
});

test('shortcutWillAct: New branch… claims its key only when the form will open (#35)', async () => {
  const tabs = harness();
  await tabs.shell.open();
  assert.strictEqual(shortcutWillAct('new-branch', tabs.shell), true);
  tabs.available = { create: false, setup: false, remove: false };
  assert.strictEqual(shortcutWillAct('new-branch', tabs.shell), false, 'scripts missing: the key reaches the terminal');
  tabs.available = { create: true, setup: true, remove: true };
  const gate = new Promise(() => {});
  tabs.createResult = () => gate;
  tabs.shell.createWorktree('feat/x');
  await flush();
  assert.strictEqual(shortcutWillAct('new-branch', tabs.shell), false, 'a creation is running');
  const single = harness({ mode: 'single' });
  await single.shell.open();
  assert.strictEqual(shortcutWillAct('new-branch', single.shell), false, 'single mode');
  for (const a of ['next-tab', 'prev-tab', 'reopen-tab', 'focus-mode', 'devtools']) {
    assert.strictEqual(shortcutWillAct(a, single.shell), true, `${a} is always the app's`);
  }
});

test('openCreate follows the + menu\'s greyed-out rule: no scripts, no form (#35)', async () => {
  const h = harness();
  await h.shell.open();
  h.available = { create: false, setup: false, remove: false };
  assert.strictEqual(h.shell.openCreate(), false);
  assert.strictEqual(h.shell.snapshot().create, null);
  h.available = { create: true, setup: true, remove: true };
  assert.strictEqual(h.shell.openCreate(), true);
  const single = harness({ mode: 'single' });
  await single.shell.open();
  assert.strictEqual(single.shell.openCreate(), false);
  assert.strictEqual(single.shell.snapshot().create, null);
});

test('shortcutFor: Ctrl+Shift+F (either case) is focus mode; plain Ctrl+F and Alt stay the terminal\'s', () => {
  // Layout pass L1, #1. Main's, so it works from any tab view and never reaches the pty.
  assert.strictEqual(shortcutFor(kd('F', { control: true, shift: true })), 'focus-mode');
  assert.strictEqual(shortcutFor(kd('f', { control: true, shift: true })), 'focus-mode');
  assert.strictEqual(shortcutFor(kd('f', { control: true })), null);
  assert.strictEqual(shortcutFor(kd('f', { control: true, shift: true, alt: true })), null);
  assert.strictEqual(shortcutFor({ ...kd('f', { control: true, shift: true }), type: 'keyUp' }), null);
});

// --- #40 tab marks ---------------------------------------------------------------

test('each strip entry carries its branch\'s mark, null when it has none', async () => {
  const M = { id: 'waiting', emoji: 'W', meaning: 'Waiting on a merge' };
  const h = harness({ marks: { markFor: b => (b === 'feat/a' ? M : null) } });
  await h.shell.open();
  const byLabel = Object.fromEntries(h.shell.snapshot().model.map(e => [e.label, e.mark]));
  assert.deepStrictEqual(byLabel, { develop: null, 'feat/a': M, 'feat/b': null });
});

test('no marks reader: every mark is null', async () => {
  const h = harness();
  await h.shell.open();
  assert.ok(h.shell.model().every(e => e.mark === null));
});

test('a marks reader that throws draws no mark and never breaks the strip', async () => {
  const h = harness({ marks: { markFor: () => { throw new Error('boom'); } } });
  await h.shell.open();
  assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
  assert.ok(h.shell.model().every(e => e.mark === null));
});

test('a tab whose worktree switched branch shows, and offers, the NEW branch\'s mark (Dexter #87 F1)', async () => {
  const M = { id: 'urgent', emoji: 'U', meaning: 'Urgent / do next' };
  const h = harness({ marks: { markFor: b => (b === 'feat/a' ? M : null) } });
  await h.shell.open();
  assert.deepStrictEqual(h.shell.model().find(e => e.key === key('feat-a')).mark, M);
  assert.strictEqual(h.shell.branchOf(key('feat-a')), 'feat/a');
  // `git switch feat/c` in that worktree.
  h.listText = porcelain([['dev', 'develop'], ['feat-a', 'feat/c'], ['feat-b', 'feat/b']]);
  await h.shell.poll();
  const e = h.shell.model().find(x => x.key === key('feat-a'));
  assert.strictEqual(e.label, 'feat/c');
  assert.strictEqual(e.mark, null, 'feat/c has no mark; feat/a\'s must not follow the folder');
  assert.strictEqual(h.shell.branchOf(key('feat-a')), 'feat/c', 'the Mark menu writes to the branch on the label');
  assert.strictEqual(h.shell.branchOf('nope'), null);
});

test('refresh publishes a new snapshot (a mark was set)', async () => {
  let M = null;
  const h = harness({ marks: { markFor: b => (b === 'develop' ? M : null) } });
  await h.shell.open();
  const before = h.changes.length;
  M = { id: 'star', emoji: 'S', meaning: 'Favourite / keep an eye on' };
  h.shell.refresh();
  assert.strictEqual(h.changes.length, before + 1);
  assert.deepStrictEqual(h.changes.at(-1).model.find(e => e.label === 'develop').mark, M);
});

test('handleProbeCommand: window-state minimises or restores, nothing else (#34 probe)', async () => {
  const seen = [];
  const api = { windowState: async (s) => { seen.push(s); return { ok: true, state: s }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'window-state', state: 'minimize' }), api), { ok: true, state: 'minimize' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'window-state', state: 'restore' }), api), { ok: true, state: 'restore' });
  for (const state of [undefined, 'close', 'hide', 1, null]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'window-state', state }), api),
      { ok: false, error: 'window-state needs minimize or restore' }, String(state));
  }
  assert.deepStrictEqual(seen, ['minimize', 'restore']);
});

test('handleProbeCommand: reduced-motion takes a real boolean (#34 probe)', async () => {
  const seen = [];
  const api = { reducedMotion: async (on) => { seen.push(on); return { ok: true, on }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'reduced-motion', on: true }), api), { ok: true, on: true });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'reduced-motion', on: false }), api), { ok: true, on: false });
  for (const on of [undefined, 'true', 1, null]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'reduced-motion', on }), api),
      { ok: false, error: 'reduced-motion needs true or false' }, String(on));
  }
  assert.deepStrictEqual(seen, [true, false]);
});

test('the probe may drive the background view actions, by name only (#34)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['bgState', 'bgStyle', 'bgMatch']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

test('the probe may drive the dock tree\'s actions, by name only (dockable panels D1)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['state', 'select', 'move', 'boxes', 'layout', 'dock', 'hide', 'show', 'foldAll', 'drag', 'tabClick', 'gutter', 'gutterRace', 'abortedDrag', 'menuTick', 'menuButton', 'squeeze']) {
    assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
  }
  assert.ok(!VIEW_PROBE_ACTIONS.has('dragDrop'), 'the HTML5 strip drop is gone');
});

test('the probe may switch the page Interface font by name (#85 follow-up), to see the rail names refit', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  assert.ok(VIEW_PROBE_ACTIONS.has('uiFont'));
  assert.ok(VIEW_PROBE_ACTIONS.has('leanClass'));
  assert.ok(VIEW_PROBE_ACTIONS.has('focusMode'));
});

test('the probe may drive the floating panels\' actions, by name only (dockable panels D2)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['floatDrag', 'floatPress', 'secretField', 'floatSecret']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

test('the probe may drive the collapse, popover, keyboard and settle actions, by name only (dockable panels D4)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['collapse', 'railClick', 'settleProbe', 'dblclick', 'focus', 'key', 'outsidePress', 'reducedMotion', 'tabMenu']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

test('the probe may press the Pin button, by name only (#85); the dead dock-rail hover action is gone (#138)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['pinClick', 'isHovered', 'menuCheck', 'railScroll']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
  assert.ok(!VIEW_PROBE_ACTIONS.has('hover'));
});

test('the probe may read and operate the wand, by name only (#51)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['wandState', 'wandClick', 'wandSetField', 'wandDrag']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

test('the probe may focus a wand control and press keys on it, by name only (#51 I3)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['wandFocus', 'wandKey']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

// Here, not in test/occupancy-wiring.test.js: that file reads sources as text, so it stays out of Stryker's
// command, and a test outside the command must not be the only one that loads a mutated module.
test('the probe may drive the occupancy page actions, by name only (#44 + #47)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['occState', 'occKey', 'occClick', 'occTurn']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

test('the probe may drive the terminal bar page actions, by name only (#49 + #52)', () => {
  const { VIEW_PROBE_ACTIONS } = require('../app/tab-shell');
  for (const a of ['barState', 'barScroll', 'barClick', 'barClear', 'barLook', 'barSelection']) assert.ok(VIEW_PROBE_ACTIONS.has(a), a);
});

// --- Ctrl+click close (backlog #77): merged + clean + pushed + unoccupied + at rest closes with no confirm ----

const GIT_OK = { branch: 'feat/a', dirtyCount: 0, unpushedCount: 0, headInDevelop: true };
const AT_REST = { working: false, needsInput: false, lock: 'held', turn: 'idle' };
const nobody = () => ({ claims: () => [], known: () => true });

// feat-a: started (attached), reporting an idle session, merged, clean, pushed, nobody else in it.
async function mergedHarness(over = {}) {
  const h = harness({
    running: { 7700: wt('dev'), 7701: wt('feat-a') },
    safety: { facts: async () => h.facts },
    occupancy: nobody(),
    ...over,
  });
  h.facts = { ...GIT_OK };
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.open();
  await flush();
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, AT_REST);
  return h;
}
const RULE = "Ctrl+click only closes a tab that's merged, saved and pushed.";
const asked = (h) => h.confirms.map(c => c && c.reason);
const said = (...sentences) => `${RULE} ${sentences.join(' ')}`;
async function ctrlClose(h, name = 'feat-a') {
  h.confirm = false;   // would cancel, if asked
  return h.shell.closeTab(key(name), { ifSafe: true });
}

test('ctrl-close: a merged, clean, pushed, unoccupied tab at rest closes and stops with no confirm', async () => {
  const h = await mergedHarness();
  const r = await ctrlClose(h);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.confirms, [], 'no dialog');
  assert.deepStrictEqual(labels(h), ['develop', 'feat/b']);
  assert.deepStrictEqual(h.controls, [{ port: 7701, token: 'tok-7701', msg: { type: 'stop' } }]);
  assert.deepStrictEqual(h.shell.plusMenu().reopen.map(x => x.key), [key('feat-a')], 'the closed-tabs list has it');
});

test('ctrl-close: a tab with no session at all (never started, nothing running) closes with no confirm', async () => {
  const h = harness({ running: { 7700: wt('dev') }, safety: { facts: async () => GIT_OK }, occupancy: nobody() });
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).started, false);
  assert.strictEqual((await ctrlClose(h)).ok, true);
  assert.deepStrictEqual(h.confirms, []);
});

test('ctrl-close: not merged (no marker) asks, and the confirm says why', async () => {
  const h = await mergedHarness();
  delete h.markers[key('feat-a')];
  const r = await ctrlClose(h);
  assert.strictEqual(r.cancelled, true);
  assert.deepStrictEqual(h.confirms, [{ reason: said("This one isn't merged.") }]);
  assert.strictEqual(h.shell.model().length, 3);
  assert.deepStrictEqual(h.controls, []);
});

test('ctrl-close: uncommitted files, unpushed commits and an agent each ask, naming the reason', async () => {
  const h = await mergedHarness({ occupancy: { claims: () => [claimIn('feat-a')], known: () => true } });
  h.facts = { ...GIT_OK, dirtyCount: 2, unpushedCount: 3 };
  await ctrlClose(h);
  assert.deepStrictEqual(asked(h), [said('This one has 2 uncommitted files.', 'This one has 3 unpushed commits.', 'An agent is working here.')]);
});

test('ctrl-close: asking and then saying yes still ends the session', async () => {
  const h = await mergedHarness();
  h.facts = { ...GIT_OK, dirtyCount: 1 };
  h.confirm = true;
  const r = await h.shell.closeTab(key('feat-a'), { ifSafe: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.confirms.length, 1);
  assert.deepStrictEqual(labels(h), ['develop', 'feat/b']);
});

test('ctrl-close: git unknown, a throwing reader, or no reader at all is NOT safe', async () => {
  for (const safety of [
    { facts: async () => ({ ...GIT_OK, dirtyCount: null }) },
    { facts: async () => { throw new Error('git broke'); } },
    { facts: async () => 'junk' },
    null,
  ]) {
    const h = await mergedHarness({ safety });
    const r = await ctrlClose(h);
    assert.strictEqual(r.cancelled, true, JSON.stringify(safety));
    assert.strictEqual(h.confirms.length, 1);
    assert.ok(h.confirms[0].reason.length > 0);
  }
});

test('ctrl-close: a plain close (no ifSafe) still asks once, with no reason, even for a safe tab', async () => {
  const h = await mergedHarness();
  await h.shell.closeTab(key('feat-a'));
  assert.deepStrictEqual(h.confirms, [null]);
});

test('ctrl-close on dev (#160): it is never merged, so it asks why before it closes', async () => {
  const h = await mergedHarness();
  h.facts = { ...GIT_OK, branch: 'develop' };
  const r = await ctrlClose(h, 'dev');
  assert.strictEqual(r.cancelled, true, 'asked, and the answer was no');
  assert.deepStrictEqual(asked(h), [said("This one isn't merged.")]);
  assert.ok(h.shell.tabByKey(key('dev')), 'still open');
});

// Ricardo, 2026-10-09 (design round 2): the tab's OWN session no longer asks. Ctrl+click closes a merged, saved,
// pushed tab even mid-turn; the stop ends the running turn. (Supersedes Dexter D1 / F1 / R1 of PR #137 / #139.)
test("ctrl-close: the tab's own session mid-turn, waiting, on a /bedtime night or unreported closes with no confirm and a stop", async () => {
  for (const status of [
    { ...AT_REST, working: true, turn: 'turn' },
    { ...AT_REST, working: true },   // a teammate / agent of its own (the roster)
    { ...AT_REST, turn: 'turn' },
    { ...AT_REST, needsInput: true },
    { ...AT_REST, turn: 'prompt' },
    { ...AT_REST, lock: 'blocked' },
    { ...AT_REST, turn: null },
    { ...AT_REST, night: true },
    null,                           // started but has not reported yet
  ]) {
    const h = await mergedHarness();
    if (status === null) h.shell.tabByKey(key('feat-a')).status = null;
    else h.shell.report(h.shell.tabByKey(key('feat-a')).view, status);
    const r = await ctrlClose(h);
    assert.strictEqual(r.ok, true, JSON.stringify(status));
    assert.deepStrictEqual(h.confirms, [], JSON.stringify(status));
    assert.deepStrictEqual(h.controls, [{ port: 7701, token: 'tok-7701', msg: { type: 'stop' } }], JSON.stringify(status));
  }
});

test('ctrl-close: a turn that only just went idle closes with no 10-second wait', async () => {
  const h = await mergedHarness();
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, { ...AT_REST, turn: 'turn' });
  h.shell.report(h.shell.tabByKey(key('feat-a')).view, AT_REST);   // idle this very instant: no clock advance
  assert.strictEqual((await ctrlClose(h)).ok, true);
  assert.deepStrictEqual(h.confirms, []);
});

// Dexter D2 + Miguel 1: occupancy that can't be read is UNKNOWN, never "no agents".
test("ctrl-close D2: occupancy that can't be read is not 'no agents' (throws, absent, not known, a non-list)", async () => {
  const cases = {
    throws: { claims: () => { throw new Error('x'); }, known: () => true },
    notAList: { claims: () => 'junk', known: () => true },
    unreadable: { claims: () => [], known: () => false },   // the service couldn't look: an unreadable folder, an unproven claim, no pass yet
    knownThrows: { claims: () => [], known: () => { throw new Error('y'); } },
    absent: null,
  };
  for (const [name, occupancy] of Object.entries(cases)) {
    const h = await mergedHarness(occupancy === null ? { occupancy: null } : { occupancy });
    const r = await ctrlClose(h);
    assert.strictEqual(r.cancelled, true, name);
    assert.deepStrictEqual(asked(h), [said("Couldn't check for agents.")], name);
  }
});

test('ctrl-close D2: a reader with no known() is believed when claims() answers', async () => {
  const h = await mergedHarness({ occupancy: { claims: () => [] } });
  assert.strictEqual((await ctrlClose(h)).ok, true);
});

// Dexter D5: the marker is the word about a past tip; the commit checked out now has to be in origin/develop.
test('ctrl-close D5: a commit after the merge, a switched branch, a detached HEAD or an unknown HEAD is not merged', async () => {
  for (const [facts, why] of [
    [{ ...GIT_OK, headInDevelop: false }, ["This one isn't merged."]],
    [{ ...GIT_OK, headInDevelop: null }, ["Couldn't check whether this one is merged."]],
    [{ ...GIT_OK, branch: 'feat/a2' }, ["This one isn't merged."]],     // the marker is for feat/a, the folder is on feat/a2
    [{ ...GIT_OK, branch: null, unpushedCount: null }, ["Couldn't check whether this one is merged.", "Couldn't check for unpushed commits."]],
  ]) {
    const h = await mergedHarness();
    h.facts = facts;
    await ctrlClose(h);
    assert.deepStrictEqual(asked(h), [said(...why)], JSON.stringify(facts));
  }
});

// Miguel 3 + Dexter D7: one gesture, one question.
test('ctrl-close D7: a second Ctrl+click while one is in flight is ignored (no second confirm)', async () => {
  const h = await mergedHarness();
  delete h.markers[key('feat-a')];
  h.confirm = false;
  const [first, second] = await Promise.all([
    h.shell.closeTab(key('feat-a'), { ifSafe: true }),
    h.shell.closeTab(key('feat-a'), { ifSafe: true }),
  ]);
  assert.strictEqual(h.confirms.length, 1);
  assert.strictEqual(first.cancelled, true);
  assert.strictEqual(second.error, 'already closing');
  // and the lock is released: a later close works
  await h.shell.closeTab(key('feat-a'), { ifSafe: true });
  assert.strictEqual(h.confirms.length, 2);
});

// Dexter D6: the verdict ages while the close waits for a host to find; re-read what is cheap before the stop.
test('ctrl-close D6: an agent arriving while the close waits for its host to be found turns the silent close into a confirm', async () => {
  const claims = [];
  const h = harness({ running: { 7700: wt('dev') }, safety: { facts: async () => GIT_OK }, occupancy: { claims: () => claims, known: () => true } });
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.open();
  await flush();
  let release;
  h.hold = new Promise(r => { release = r; });
  h.confirm = false;
  const closing = h.shell.closeTab(key('feat-a'), { ifSafe: true });
  await flush();
  assert.deepStrictEqual(h.confirms, [], 'judged safe, still waiting for its host');
  claims.push(claimIn('feat-a'));
  release();
  const r = await closing;
  assert.strictEqual(r.cancelled, true);
  assert.deepStrictEqual(asked(h), [said('An agent is working here.')]);
  assert.deepStrictEqual(h.controls, []);
  assert.strictEqual(h.shell.model().length, 3, 'the tab is still there');
});

test('ctrl-close D6: a session found while it waits is stopped with no confirm (its state is not a fact)', async () => {
  const h = harness({ running: { 7700: wt('dev') }, safety: { facts: async () => GIT_OK }, occupancy: nobody() });
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.open();
  await flush();
  let release;
  h.hold = new Promise(r => { release = r; });
  h.confirm = false;
  const closing = h.shell.closeTab(key('feat-a'), { ifSafe: true });
  await flush();
  h.running[7701] = wt('feat-a');   // a host for it came up meanwhile
  release();
  assert.strictEqual((await closing).ok, true);
  assert.deepStrictEqual(h.confirms, []);
  assert.deepStrictEqual(h.controls.map(c => c.msg), [{ type: 'stop' }]);
});

test('ctrl-close D6: a re-check that finds nothing new closes with no confirm', async () => {
  const h = harness({ running: { 7700: wt('dev') }, safety: { facts: async () => GIT_OK }, occupancy: nobody() });
  h.markers[key('feat-a')] = 'feat/a';
  await h.shell.open();
  await flush();
  let release;
  h.hold = new Promise(r => { release = r; });
  const closing = h.shell.closeTab(key('feat-a'), { ifSafe: true });
  await flush();
  release();
  assert.strictEqual((await closing).ok, true);
  assert.deepStrictEqual(h.confirms, []);
});

// BACKLOG #77 R2: an unprovable claim in one folder doubts that folder, not every tab.
test('ctrl-close R2: known() is asked about the tab\'s own folder, so a doubt in feat-b leaves feat-a silent', async () => {
  const asked_ = [];
  const occupancy = { claims: () => [], known: (folder) => { asked_.push(folder); return folder !== wt('feat-b'); } };
  const h = await mergedHarness({ occupancy });
  h.markers[key('feat-b')] = 'feat/a';
  h.shell.report(h.shell.tabByKey(key('feat-b')).view, AT_REST);
  assert.strictEqual((await ctrlClose(h, 'feat-a')).ok, true);
  assert.deepStrictEqual(h.confirms, []);
  assert.ok(asked_.includes(wt('feat-a')), JSON.stringify(asked_));
  const r = await ctrlClose(h, 'feat-b');
  assert.strictEqual(r.cancelled, true);
  assert.deepStrictEqual(asked(h), [said("Couldn't check for agents.")]);
});

// BACKLOG #77 R4: the commit that lands while the git reads run is seen by the re-check.
test('ctrl-close R4: an unpushed commit that appears after the first git read asks', async () => {
  let reads = 0;
  const h = await mergedHarness({ safety: { facts: async () => { reads += 1; return reads === 1 ? { ...GIT_OK } : { ...GIT_OK, unpushedCount: 1 }; } } });
  const r = await ctrlClose(h);
  assert.strictEqual(r.cancelled, true);
  assert.deepStrictEqual(asked(h), [said('This one has 1 unpushed commit.')]);
  assert.deepStrictEqual(h.controls, []);
});

test('ctrl-close R4: a re-check whose git read throws asks, and an unchanged one closes silently', async () => {
  let reads = 0;
  const h = await mergedHarness({ safety: { facts: async () => { reads += 1; if (reads > 1) throw new Error('git broke'); return { ...GIT_OK }; } } });
  assert.strictEqual((await ctrlClose(h)).cancelled, true);
  assert.strictEqual(asked(h).length, 1);
  const ok = await mergedHarness();
  assert.strictEqual((await ctrlClose(ok)).ok, true);
  assert.deepStrictEqual(ok.confirms, []);
});

// --- worktree occupancy (#44 + #47) -----------------------------------------------

const OCC_NOW = 1_000_000_000;
const claimIn = (name, over = {}) => ({
  agentId: 'a1', agent: 'electron-pro', worktree: wt(name), also: [], fromBranch: 'develop', fromRoot: wt('dev'),
  hostPid: 4242, hostStartedAt: '1', firstAt: OCC_NOW - 4 * 60000, lastAt: OCC_NOW - 1000, count: 3,
  wroteAt: OCC_NOW - 1000, ...over,     // a writer: only a writer marks a tab (PR #275 Dexter F4/F7)
});

test('occupancy: a tab a live claim sits in carries the strip mark; every other tab carries null', async () => {
  const h = harness({ occupancy: { claims: () => [claimIn('feat-a')] } });
  await h.shell.open();
  const byLabel = Object.fromEntries(h.shell.model().map(e => [e.label, e.occupancy]));
  assert.deepStrictEqual(byLabel.develop, null);
  assert.deepStrictEqual(byLabel['feat/b'], null);
  assert.deepStrictEqual(byLabel['feat/a'].tags, ['EP']);
  assert.deepStrictEqual(byLabel['feat/a'].lines, ['electron-pro · from develop · 4 min']);
  assert.strictEqual(byLabel['feat/a'].warn, false);
});

test('occupancy: no reader, or a reader that throws, draws nothing and never breaks the strip', async () => {
  const none = harness();
  await none.shell.open();
  assert.ok(none.shell.model().every(e => e.occupancy === null));
  const bad = harness({ occupancy: { claims: () => { throw new Error('boom'); } } });
  await bad.shell.open();
  assert.deepStrictEqual(labels(bad), ['develop', 'feat/a', 'feat/b']);
  assert.ok(bad.shell.model().every(e => e.occupancy === null));
  const junk = harness({ occupancy: { claims: () => 'not a list' } });
  await junk.shell.open();
  assert.ok(junk.shell.model().every(e => e.occupancy === null));
});

test("occupancy: the tab's own session reporting a turn is the two-writers warning; idle is not", async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, occupancy: { claims: () => [claimIn('feat-a')] } });
  await h.shell.open();
  await flush();
  const aView = h.shell.tabByKey(key('feat-a')).view;
  const mark = () => h.shell.model().find(e => e.label === 'feat/a').occupancy;
  assert.strictEqual(mark().warn, false, 'no report yet: unknown is not a warning');
  h.shell.report(aView, { turn: 'turn' });
  assert.strictEqual(mark().warn, true);
  assert.ok(mark().lines.includes("this tab's own session is writing too"));
  h.shell.report(aView, { turn: 'idle' });
  assert.strictEqual(mark().warn, false);
  h.shell.report(aView, { turn: 'prompt' });
  assert.strictEqual(mark().warn, false);
});

// Backlog #39: the shell works out the hover card's lines for a tab's local-model summary (the strip only draws them).
test("summary: a tab whose page reported a summary carries the hover lines, aged from the shell's clock; others carry none", async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  const aView = h.shell.tabByKey(key('feat-a')).view;
  const lines = () => Object.fromEntries(h.shell.model().map(e => [e.label, e.summaryLines]));
  assert.ok(Object.values(lines()).every(l => Array.isArray(l) && l.length === 0), 'nothing reported: no lines');
  h.shell.report(aView, { summary: { text: 'Working on: x\nNext: y', model: 'llama3.2:3b', at: 1_000_000_000 - 4 * 60_000, stale: false, note: null } });
  assert.deepStrictEqual(lines()['feat/a'], ["Where we're at (local model · llama3.2:3b · 4 min ago):", 'Working on: x', 'Next: y']);
  assert.deepStrictEqual(lines().develop, []);
  h.shell.report(aView, { summary: { text: 'Working on: x', model: 'llama3.2:3b', at: 1_000_000_000 - 4 * 60_000, stale: true, note: "Local summary off: Ollama isn't running" } });
  assert.strictEqual(lines()['feat/a'][0], "Where we're at (local model · llama3.2:3b · 4 min ago · not refreshed yet):");
  assert.strictEqual(lines()['feat/a'].slice(-1)[0], "Local summary off: Ollama isn't running");
  h.shell.report(aView, { summary: { text: '', model: 'x', at: 1 } });
  assert.deepStrictEqual(lines()['feat/a'], [], 'an unusable summary is none');
  // Miguel I1: Ollama off and nothing ever summarised: the hover card says so, alone
  h.shell.report(aView, { summaryNote: "Local summary off: Ollama isn't running" });
  assert.deepStrictEqual(lines()['feat/a'], ["Local summary off: Ollama isn't running"]);
  assert.deepStrictEqual(lines().develop, []);
});

test("occupancy: each started tab's page is pushed what is in it and what it launched, only when that changed", async () => {
  let claims = [];
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, occupancy: { claims: () => claims } });
  await h.shell.open();
  await flush();
  const sentOcc = () => h.sent.filter(([, ch]) => ch === 'occupancy');
  assert.strictEqual(sentOcc().length, 0, 'nothing to say yet: no chatter');
  claims = [claimIn('feat-a')];
  h.shell.refresh();
  const first = sentOcc();
  assert.deepStrictEqual(first.map(([k]) => k).sort(), [key('dev'), key('feat-a')].sort());
  const toA = first.find(([k]) => k === key('feat-a'))[2];
  const toDev = first.find(([k]) => k === key('dev'))[2];
  assert.deepStrictEqual(toA.here.map(c => c.agentId), ['a1']);
  assert.deepStrictEqual(toA.launched, []);
  assert.deepStrictEqual(toDev.here, []);
  assert.deepStrictEqual(toDev.launched.map(c => c.agentId), ['a1'], 'the launching session is told where its agent is');
  h.shell.refresh();
  assert.strictEqual(sentOcc().length, first.length, 'unchanged: not sent again');
  claims = [];
  h.shell.refresh();
  const cleared = sentOcc().slice(first.length);
  assert.deepStrictEqual(cleared.map(([, , p]) => p), [{ here: [], launched: [], writing: [] }, { here: [], launched: [], writing: [] }]);
});

test("occupancy: a tab with no page yet is not pushed to, and occupancyFor answers a page's own question", async () => {
  const h = harness({ running: { 7700: wt('dev') }, occupancy: { claims: () => [claimIn('feat-a')] } });
  await h.shell.open();
  await flush();
  h.shell.refresh();
  assert.ok(h.sent.every(([k, ch]) => !(ch === 'occupancy' && k === key('feat-a'))), 'feat-a has no view');
  const devView = h.shell.tabByKey(key('dev')).view;
  assert.deepStrictEqual(h.shell.occupancyFor(devView).launched.map(c => c.agentId), ['a1']);
  assert.strictEqual(h.shell.occupancyFor({}), null, 'a stranger is nobody');
});

test("occupancy: a reopened tab's fresh page is pushed again even though nothing changed", async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, occupancy: { claims: () => [claimIn('feat-a')] } });
  await h.shell.open();
  await flush();
  h.shell.refresh();
  const before = h.sent.filter(([k, ch]) => ch === 'occupancy' && k === key('feat-a')).length;
  assert.strictEqual(before, 1);
  await h.shell.closeTab(key('feat-a'));
  await h.shell.reopen();
  await flush();
  h.shell.refresh();
  assert.strictEqual(h.sent.filter(([k, ch]) => ch === 'occupancy' && k === key('feat-a')).length, 2);
});

// --- #63 resource warning chip ---------------------------------------------------

test('each strip entry carries its CPU warning ({ pct, level }) or null', async () => {
  const warn = { pct: 52.4, level: 'amber' };
  const h = harness({ resources: { warnFor: k => (k === key('feat-a') ? warn : null) } });
  await h.shell.open();
  const byLabel = Object.fromEntries(h.shell.snapshot().model.map(e => [e.label, e.resourceWarn]));
  assert.deepStrictEqual(byLabel, { develop: null, 'feat/a': warn, 'feat/b': null });
});

test('no resources reader: no tab has a warning', async () => {
  const h = harness();
  await h.shell.open();
  assert.ok(h.shell.model().every(e => e.resourceWarn === null));
});

test('a warning reader that throws, or answers oddly, draws none and never breaks the strip', async () => {
  for (const answer of [() => { throw new Error('boom'); }, () => ({ pct: 'x', level: 'amber' }), () => ({ pct: 50, level: 'purple' }), () => 7, () => null]) {
    const h = harness({ resources: { warnFor: answer } });
    await h.shell.open();
    assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
    assert.ok(h.shell.model().every(e => e.resourceWarn === null));
  }
});

// #70 (Mortimer survivor 9): the reader's guard and its log line, pinned.
const warnLogs = h => h.logs.filter(a => /warnFor/.test(String(a[0])));

test('no resources, or resources without warnFor: no warning, and nothing is logged (the reader is not called)', async () => {
  for (const resources of [undefined, {}, { warnFor: 'not a function' }]) {
    const h = harness({ resources });
    await h.shell.open();
    assert.deepStrictEqual(labels(h), ['develop', 'feat/a', 'feat/b']);
    assert.ok(h.shell.model().every(e => e.resourceWarn === null));
    assert.deepStrictEqual(warnLogs(h), [], JSON.stringify(resources));
  }
});

test('a warnFor that throws is logged with its message only, and one that throws a non-Error still never breaks the strip', async () => {
  const h = harness({ resources: { warnFor: () => { throw new Error('x'); } } });
  await h.shell.open();
  const lines = warnLogs(h);
  assert.ok(lines.length >= 1);
  for (const a of lines) assert.deepStrictEqual(a, ['[shell] resources.warnFor threw:', 'x']);
  const n = harness({ resources: { warnFor: () => { throw null; } } });  // eslint-disable-line no-throw-literal
  await n.shell.open();
  assert.deepStrictEqual(labels(n), ['develop', 'feat/a', 'feat/b']);
  assert.ok(warnLogs(n).length >= 1 && warnLogs(n).every(a => a[1] === null));
});

test('refresh() republishes the strip, so a warning that came or went reaches it', async () => {
  let warn = null;
  const h = harness({ resources: { warnFor: () => warn } });
  await h.shell.open();
  const before = h.changes.length;
  warn = { pct: 61, level: 'red' };
  h.shell.refresh();
  assert.ok(h.changes.length > before);
  assert.deepStrictEqual(h.changes.at(-1).model[0].resourceWarn, { pct: 61, level: 'red' });
});

test('handleProbeCommand: canvas (#71) is inspect or a click at whole-number coordinates, never a string of code', async () => {
  const seen = [];
  const api = { canvas: async (action, args) => { seen.push([action, args]); return { ok: true, action }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'canvas', action: 'inspect' }), api), { ok: true, action: 'inspect' });
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'canvas', action: 'click', x: 30, y: 40 }), api), { ok: true, action: 'click' });
  for (const bad of [{ action: 'eval', code: '1' }, { action: 'click' }, { action: 'click', x: 1.5, y: 2 }, { action: 'click', x: -1, y: 2 },
    { action: 'click', x: 1, y: 100000 }, { action: 'click', x: '1', y: 2 }, { action: undefined }, { action: 7 }]) {
    const r = await probeCmd(line({ cmd: 'canvas', ...bad }), api);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
  }
  assert.deepStrictEqual(seen, [['inspect', {}], ['click', { x: 30, y: 40 }]]);
});

// Dexter F3 (PR #139): the git re-read is an await; the tab may be gone when it returns.
test('ctrl-close F3: a tab that leaves during the git re-read is not stopped again, with no notice', async () => {
  let reads = 0;
  let h = null;
  h = await mergedHarness({ safety: { facts: async () => {
    reads += 1;
    if (reads === 2) { h.listText = porcelain([THREE[0], THREE[2]]); await h.shell.poll(); }   // git stops listing feat-a
    return { ...GIT_OK };
  } } });
  const r = await ctrlClose(h);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.controls, [{ port: 7701, token: 'tok-7701', msg: { type: 'stop' } }], 'only the poll\'s own stop');
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

// PR #231 round 2, Dexter L3: the closing state starts before the targets are read, not after the silent close's second check.
test('ctrl-close L3: during the git re-read the tab is already closing: a poll attaches no host to it, so none is presented after the targets were read', async () => {
  let reads = 0;
  let startedDuring = null;
  let h = null;
  h = await mergedHarness({ safety: { facts: async (cwd) => {
    if (cwd === wt('feat-b')) {
      reads += 1;
      if (reads === 2) {                                      // the re-read: a host for feat-b appears and a poll looks again
        h.running[7702] = wt('feat-b');
        await h.shell.poll();
        await flush();
        startedDuring = h.shell.tabByKey(key('feat-b')).started;
      }
    }
    return { branch: 'feat/b', dirtyCount: 0, unpushedCount: 0, headInDevelop: true };
  } } });
  h.markers[key('feat-b')] = 'feat/b';
  assert.strictEqual(h.shell.tabByKey(key('feat-b')).started, false, 'feat-b has no host yet');
  const r = await ctrlClose(h, 'feat-b');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(reads, 2, 'the close was silent and re-read once');
  assert.strictEqual(startedDuring, false, 'nothing was attached to a tab that is closing');
});

// Dexter F4 (PR #139): one rule for doubt and count -- a folder an agent touched earlier (`also`) blocks a silent close.
test('ctrl-close F4: a live claim whose `also` names the tab\'s folder asks, like the unprovable one', async () => {
  const claim = claimIn('feat-b', { also: [wt('feat-a')] });
  const live = await mergedHarness({ occupancy: { claims: () => [claim], known: () => true } });
  assert.strictEqual((await ctrlClose(live)).cancelled, true);
  assert.deepStrictEqual(asked(live), [said('An agent is working here.')]);
  const unproven = await mergedHarness({ occupancy: { claims: () => [], known: (f) => f !== wt('feat-a') } });
  assert.strictEqual((await ctrlClose(unproven)).cancelled, true);
  assert.deepStrictEqual(asked(unproven), [said("Couldn't check for agents.")]);
});

test('handleProbeCommand: windowBlur reaches the driver (lean video rule, #62)', async () => {
  let n = 0;
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'windowBlur' }), { windowBlur: async () => { n += 1; return { ok: true }; } }), { ok: true });
  assert.strictEqual(n, 1);
});

// #50: a tab whose code reader holds unsaved edits is never closed silently by Ctrl+click.
test('ctrl-close: unsaved edits in the file reader make an otherwise safe tab ASK, naming them', async () => {
  const h = await mergedHarness({ safety: { facts: async () => h.facts, readerUnsaved: () => 'src/app.js' } });
  const r = await ctrlClose(h);
  assert.strictEqual(r.cancelled, true);
  assert.strictEqual(h.confirms.length, 1);
  assert.match(h.confirms[0].reason, /unsaved edits to src\/app\.js in the file reader/);
});

test('ctrl-close: with nothing unsaved (null) or a reader that throws, the safe tab still closes silently', async () => {
  for (const readerUnsaved of [() => null, () => '']) {
    const h = await mergedHarness({ safety: { facts: async () => h.facts, readerUnsaved } });
    const r = await ctrlClose(h);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(h.confirms.length, 0);
  }
  const h = await mergedHarness({ safety: { facts: async () => h.facts, readerUnsaved: () => { throw new Error('x'); } } });
  assert.strictEqual((await ctrlClose(h)).ok, true, 'a broken hook is not a reason to refuse');
});

// --- usage counters (audit move 2): fire and forget ---------------------------

test('usage: tab:new-worktree counts on a successful create only; a shell without usage still works', async () => {
  const seen = [];
  const h = harness({ usage: (k) => seen.push(k) });
  await h.shell.open();
  await flush();
  h.createResult = () => ({ ok: false, error: 'boom' });
  await h.shell.createWorktree('feat/bad');
  assert.deepStrictEqual(seen, []);
  h.createResult = null;
  const r = await h.shell.createWorktree('feat/demo');
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(seen, ['tab:new-worktree']);

  const plain = harness();
  await plain.shell.open();
  await flush();
  assert.strictEqual((await plain.shell.createWorktree('feat/demo')).ok, true);
});

test('usage: a throwing counter never aborts the tab setup', async () => {
  const h = harness({ usage: () => { throw new Error('counter exploded'); } });
  await h.shell.open();
  await flush();
  const r = await h.shell.createWorktree('feat/demo');
  assert.strictEqual(r.ok, true);
});

test('usage: tab:merged-close counts a removal, not an already-removed row, a kept one or a failure', async () => {
  const run = async (result) => {
    const seen = [];
    const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, usage: (k) => seen.push(k) });
    await h.shell.open();
    await flush();
    h.removeResult = result;
    h.markers[key('feat-a')] = 'feat/a';
    await h.shell.poll();
    delete h.running[7701];
    await h.shell.poll();
    await flush();
    return seen;
  };
  assert.deepStrictEqual(await run({ ok: true, already: false }), ['tab:merged-close']);
  assert.deepStrictEqual(await run({ ok: true, already: true }), []);
  assert.deepStrictEqual(await run({ ok: false, kept: true, reason: 'brief' }), []);
  assert.deepStrictEqual(await run({ ok: false, error: 'x' }), []);
});

// OSC 7501 (BACKLOG #116): a renderer may say what the CLI reports, cut down to the known fields; garbage is none.
test('sanitizeStatus keeps a usable program state and drops an unusable one', () => {
  assert.deepStrictEqual(
    sanitizeStatus({ program: { state: 'blocked', kind: 'question', msg: 'Which?', progress: null, secret: 'x', title: 't' } }).program,
    { state: 'blocked', kind: 'question', msg: 'Which?', progress: null });
  for (const bad of [null, undefined, 'blocked', { state: 'busy' }, [], 5]) assert.strictEqual(sanitizeStatus({ program: bad }).program, null, JSON.stringify(bad));
});

test('handleProbeCommand: the tray ops (BACKLOG #119 A8), with a known setting key and a real boolean only', async () => {
  const seen = [];
  const api = {
    tray: async () => ({ ok: true, what: 'state' }),
    trayClick: async () => { seen.push('click'); return { ok: true }; },
    trayMenu: async (label) => { seen.push(['menu', label]); return { ok: true }; },
    traySetting: async (k, v) => { seen.push(['set', k, v]); return { ok: true }; },
    winClose: async () => { seen.push('close'); return { ok: true }; },
  };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'tray' }), api), { ok: true, what: 'state' });
  await probeCmd(line({ cmd: 'tray-click' }), api);
  await probeCmd(line({ cmd: 'tray-menu' }), api);
  await probeCmd(line({ cmd: 'tray-menu', label: 'Hide all windows' }), api);
  await probeCmd(line({ cmd: 'tray-setting', key: 'minimiseOnClose', value: true }), api);
  await probeCmd(line({ cmd: 'win-close' }), api);
  assert.deepStrictEqual(seen, ['click', ['menu', undefined], ['menu', 'Hide all windows'], ['set', 'minimiseOnClose', true], 'close']);
  for (const bad of [{ key: 'statusInHeader', value: true }, { key: 'trayIcon', value: 'false' }, { key: 'trayIcon' }, {}]) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'tray-setting', ...bad }), api),
      { ok: false, error: 'tray-setting needs a tray key and true or false' }, JSON.stringify(bad));
  }
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'tray-menu', label: 4 }), api), { ok: false, error: 'tray-menu label must be text' });
  assert.strictEqual(seen.length, 5);
});

test('handleProbeCommand: tray-image saves a PNG only', async () => {
  const seen = [];
  const api = { trayImage: async (f) => { seen.push(f); return { ok: true }; } };
  assert.deepStrictEqual(await probeCmd(line({ cmd: 'tray-image', file: 'a.png' }), api), { ok: true });
  for (const file of [undefined, 'a.txt', 3, 'a.exe']) {
    assert.deepStrictEqual(await probeCmd(line({ cmd: 'tray-image', file }), api), { ok: false, error: 'tray-image needs a .png file' }, String(file));
  }
  assert.deepStrictEqual(seen, ['a.png']);
});

// --- PR #231 review: the proof binds to THIS tab's host, and a tab is never dropped while its host may be live ------------------

const refuse = (error) => () => ({ ok: false, error });

test('Dexter 1 / Miguel B1: closing an ENDED tab whose port another folder\'s host holds now sends nothing and kills nothing', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  delete h.running[7701];                       // feat-a's claude exits, and its host with it
  await h.shell.poll();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).ended, true);
  h.running[7701] = wt('feat-b');               // folder b's host bound the freed port
  h.controlReply = refuse('handshake refused (HTTP 403)');
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.pidStops, [], 'a pid kill aimed at port 7701 would be feat-b\'s host');
  assert.deepStrictEqual(h.controls, [], 'an ended tab is sent no stop: its port may be another host\'s by now');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null, 'and it closes');
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

test('Dexter 1: a stop whose token is REFUSED at the handshake is a stranger\'s host: no retry by pid, the tab goes without a notice', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('handshake refused (HTTP 403)');     // the host died between two polls and another took its port
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.pidStops, []);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

test('Dexter 1: the pid retry is asked for THIS tab\'s folder and kind; a file that names another host comes back a stranger and the tab goes', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'stranger';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.pidStops, [7701]);
  assert.deepStrictEqual(h.pidWho, [{ cwd: wt('feat-a'), side: false, shell: false }]);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

test('Dexter 2: no identity file is NOT proof of death for a host still starting: the tab is kept, and the host is stopped once it binds', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  h.spawnRegisters = false;
  await h.shell.open();
  await flush();
  h.failWait = true;
  await h.shell.select(key('feat-a'));                 // the host's wait times out: a pending host that has not bound yet
  const pending = h.shell.tabByKey(key('feat-a')).pending;
  assert.ok(pending, 'a pending host');
  h.pidReply = () => 'nofile';
  h.controlReply = refuse('connection refused');       // nothing listens yet
  // (a) it never comes up within the start's own wait
  const kept = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(kept.ok, false);
  assert.ok(h.shell.tabByKey(key('feat-a')), 'kept: dropping it would leave a host that binds a moment later with no tab');
  assert.match(h.shell.snapshot().closeNotice, /hasn't come up yet/);
  // (b) it binds during the wait: it is stopped, with the token it was started with
  h.failWait = false;
  h.controls.length = 0;
  h.controlReply = (c) => (h.controls.length === 1 ? { ok: false, error: 'connection refused' } : { ok: true, reply: null });
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.controls.map(c => [c.port, c.token]), [[pending.port, pending.token], [pending.port, pending.token]], 'the stop is sent again once it is up');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
});

test('Dexter M2: a pending host whose spawned child has EXITED is dead: the tab closes, nothing is sent or killed; one still alive keeps the tab', async () => {
  const { EventEmitter } = require('node:events');
  const h = harness({ running: { 7700: wt('dev') } });
  h.spawnRegisters = false;
  const child = new EventEmitter();
  h.spawnChild = () => child;
  await h.shell.open();
  await flush();
  h.failWait = true;                                   // the wait always fails: the host never bound its port
  await h.shell.select(key('feat-a'));
  assert.ok(h.shell.tabByKey(key('feat-a')).pending, 'a pending host');
  h.pidReply = () => 'nofile';
  h.controlReply = refuse('connection refused');
  const alive = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(alive.ok, false, 'its process may still be starting: kept');
  child.emit('exit', 1, null);                         // the host crashed while starting
  h.controls.length = 0;
  h.pidStops.length = 0;
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true, 'the window spawned it and saw it die: nothing is left to stop');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.deepStrictEqual(h.controls, [], 'no stop sent to a port a stranger may hold now');
  assert.deepStrictEqual(h.pidStops, []);
});

test('Dexter 2: a host that WAS listening and has no file now (nothing starting) is gone: the tab goes', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('connection refused');
  h.pidReply = () => 'nofile';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

test('Dexter L4: a started tab dropped because its host has no identity file is logged, with the stop failure that led there', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'nofile';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  const line = h.logs.map(a => a.join(' ')).find(l => /7701/.test(l) && /no identity file/.test(l));
  assert.ok(line, `a line names the port and the missing file: ${JSON.stringify(h.logs)}`);
  assert.match(line, /closed before reply/);
});

test('Dexter 5: a tab with BOTH a pending and an unconfirmed host stops and retries both, not only the pending one', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  const tab = h.shell.tabByKey(key('feat-a'));
  tab.pending = { port: 7761, token: 'pending-tok' };
  tab.unconfirmed = { port: 7760, token: 'unconfirmed-tok' };
  h.controlReply = refuse('no answer');
  h.pidReply = () => 'failed';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(h.controls.map(c => [c.port, c.token]).sort(), [[7760, 'unconfirmed-tok'], [7761, 'pending-tok']]);
  assert.deepStrictEqual([...h.pidStops].sort(), [7760, 7761]);
  assert.ok(h.shell.tabByKey(key('feat-a')));
});

test('Miguel Y4: an attach whose token cannot be read is retried by pid, as THIS folder\'s host', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  h.tokenFiles[7701] = null;                            // the token file can't be read: the open-time attach doesn't present it
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).started, false);
  h.pidReply = () => 'failed';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(h.controls, [], 'no token, so no stop frame');
  assert.deepStrictEqual(h.pidStops, [7701]);
  assert.deepStrictEqual(h.pidWho, [{ cwd: wt('feat-a'), side: false, shell: false }]);
  assert.match(h.shell.snapshot().closeNotice, /token can't be read/);
});

test('Dexter 6: a start-time MISMATCH means the file is stale and that host is dead: the tab goes, nothing was killed', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('connection refused');
  h.pidReply = () => 'mismatch';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
});

test('Dexter 7: a stop that timed out gets the host\'s own shutdown bound to finish; a host that goes quiet is never killed', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('timed out after 3000ms');
  let probes = 0;
  h.probeOverride = (port) => (port === 7701 && ++probes > 3 ? 'refused' : 'listening');
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.pidStops, [], 'it was ending: a kill mid-shutdown would leave its lock and identity file behind');
  assert.ok(h.slept.length >= 3, 'it waited');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
});

test('Dexter 7: a host still listening after its whole shutdown bound is ended by pid; a stop that ANSWERED ok is never followed by a kill', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('timed out after 3000ms');
  h.probeOverride = () => 'listening';
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(h.pidStops, [7701]);
  assert.ok(h.slept.length >= 90, `it waited the whole bound (${h.slept.length} steps of 500 ms)`);
  const ok = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await ok.shell.open();
  await flush();
  await ok.shell.closeTab(key('feat-a'));
  assert.deepStrictEqual(ok.pidStops, []);
  assert.deepStrictEqual(ok.slept, []);
});

test('Miguel R5: a window closed during the wait for a host to go quiet stops waiting, and kills nothing', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('timed out after 3000ms');
  h.probeOverride = (port) => { if (h.slept.length >= 2) h.shell.destroy(); return 'listening'; };
  await h.shell.closeTab(key('feat-a'));
  assert.ok(h.slept.length <= 3, `it stopped waiting (${h.slept.length} steps of 500 ms)`);
  assert.deepStrictEqual(h.pidStops, [], 'a host still ending is not killed by a window that is gone');
});

test('Dexter 7: any other failure goes to the pid retry at once, with no wait', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  await h.shell.closeTab(key('feat-a'));
  assert.deepStrictEqual(h.pidStops, [7701]);
  assert.deepStrictEqual(h.slept, []);
});

// --- PR #231 Miguel R3 (Ricardo, 2026-11-05: "Q2: A"): a dead port plus a file that proves nothing is an ended host ----------------

const DEAD_PORT_NOTICE = "Closed feat/a: its host no longer listens on its port, and its process couldn't be confirmed ended.";

for (const outcome of ['unknown', 'failed']) {
  test(`Miguel R3: a started tab whose stop is refused, whose pid retry says ${outcome}, and whose port refuses a fresh probe closes with a notice, killing nothing`, async () => {
    const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
    await h.shell.open();
    await flush();
    h.controlReply = refuse('connection refused');
    const probed = [];
    h.pidReply = () => { delete h.running[7701]; return outcome; };     // nothing listens on 7701 any more; the file proves nothing
    h.probeOverride = (port) => { probed.push(port); return h.running[port] !== undefined ? 'listening' : 'refused'; };
    const r = await h.shell.closeTab(key('feat-a'));
    assert.strictEqual(r.ok, true, 'the tab closes');
    assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
    assert.deepStrictEqual(h.pidStops, [7701], 'one pid retry, which killed nothing (its outcome is not a kill)');
    assert.ok(probed.includes(7701), 'the refusal is a fresh probe of the port, not read from the error text');
    const snap = h.shell.snapshot();
    assert.strictEqual(snap.closeNotice, DEAD_PORT_NOTICE);
    assert.strictEqual(snap.closeStuck, null, 'no Stop offer is left behind: the tab is gone');
    const line = h.logs.map(a => a.join(' ')).find(l => /^\[shell\]/.test(l) && /7701/.test(l) && /connection refused/.test(l) && l.includes(outcome));
    assert.ok(line, `one [shell] line names the port, the failure and the outcome: ${JSON.stringify(h.logs)}`);
    // It clears the way the other notices do: the next selection.
    await h.shell.select(key('dev'));
    assert.strictEqual(h.shell.snapshot().closeNotice, null);
  });
}

for (const answer of ['unknown', 'listening']) {
  test(`Miguel R3: a probe that answers ${answer} after a non-kill outcome is no proof: the tab is kept with its Stop offer, as before`, async () => {
    const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
    await h.shell.open();
    await flush();
    h.controlReply = refuse('connection refused');
    h.pidReply = () => 'unknown';
    h.probeOverride = (port) => (port === 7701 ? answer : 'listening');
    const r = await h.shell.closeTab(key('feat-a'));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.kept, true);
    assert.ok(h.shell.tabByKey(key('feat-a')));
    assert.strictEqual(h.shell.snapshot().closeNotice, "Couldn't end the session in feat/a: connection refused. It may still be running.");
    assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'));
  });
}

test('Miguel R3: a BOOTING host whose port refuses is unchanged: a refusal proves nothing while it may still bind, so the tab is kept', async () => {
  const h = harness({ running: { 7700: wt('dev') } });
  await h.shell.open();
  await flush();
  const tab = h.shell.tabByKey(key('feat-a'));
  tab.pending = { port: 7761, token: 'pending-tok' };      // a host still starting: nothing listens on 7761 yet
  h.controlReply = refuse('connection refused');
  h.pidReply = () => 'unknown';
  const probed = [];
  h.probeOverride = (port) => { probed.push(port); return 'refused'; };
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.kept, true);
  assert.ok(h.shell.tabByKey(key('feat-a')));
  assert.deepStrictEqual(h.pidStops, [7761]);
  assert.ok(!probed.includes(7761), 'a booting host\'s port is not probed for this rule');
  assert.strictEqual(h.shell.snapshot().closeNotice, "Couldn't end the session in feat/a: connection refused. It may still be running.");
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'));
});

test('Miguel R3: a window destroyed before the probe closes nothing and waits on nothing', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('connection refused');
  h.pidReply = () => { delete h.running[7701]; h.shell.destroy(); return 'unknown'; };
  const probed = [];
  h.probeOverride = (port) => { probed.push(port); return 'refused'; };
  const r = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(r.ok, false, 'no close from a window that is gone');
  assert.ok(h.shell.tabByKey(key('feat-a')));
  assert.deepStrictEqual(probed, [], 'no probe after the window went');
  assert.deepStrictEqual(h.slept, [], 'no timer');
  assert.notStrictEqual(h.shell.snapshot().closeNotice, DEAD_PORT_NOTICE);
});

// --- PR #231 Dexter 3 / Miguel Y1: the Stop license is for THAT kept tab's Stop button, and nothing else ----------------------------

async function keptFeatA() {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.confirms.length, 1);
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'));
  return h;
}

test('Dexter 3: a plain x on a kept tab is a NEW close: it asks again, whatever happened to the Stop offer', async () => {
  const h = await keptFeatA();
  const r = await h.shell.closeTab(key('feat-a'));          // the tab's own x, not the strip's Stop button
  assert.strictEqual(h.confirms.length, 2, 'asked again');
  assert.strictEqual(r.ok, false);
  h.confirm = false;                                        // ...and "no" cancels it
  const no = await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(no.cancelled, true);
  assert.ok(h.shell.tabByKey(key('feat-a')));
});

test('Dexter 3: the Stop button\'s own click (stop: true) is the only close that skips the question', async () => {
  const h = await keptFeatA();
  h.controlReply = null;
  h.pidReply = null;
  const r = await h.shell.closeTab(key('feat-a'), { stop: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.confirms.length, 1, 'not asked a second time');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
});

test('Dexter 3: stop: true on a tab that was never kept is an ordinary close and asks', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  await h.shell.closeTab(key('feat-a'), { stop: true });
  assert.strictEqual(h.confirms.length, 1);
});

test('Dexter 3 / Miguel Y1: a kept tab that leaves, and a NEW tab under the same key, inherit nothing', async () => {
  const h = await keptFeatA();
  const listed = h.listText;
  h.listText = porcelain([['dev', 'develop'], ['feat-b', 'feat/b']]);     // git stops listing feat-a: its folder was removed
  await h.shell.poll();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  // (the poll that removed it published, and the snapshot purged the offer right there; the record comparison in stuckValid is a second
  // line of defence that no sequence through the public API can reach alone: PR #231 Miguel R2)
  h.listText = listed;                                                    // the lane is made again under the same name
  await h.shell.poll();
  assert.ok(h.shell.tabByKey(key('feat-a')), 'a new tab with the same key');
  assert.strictEqual(h.shell.snapshot().closeStuck, null, 'the new tab did not fail anything');
  h.controlReply = null;
  h.pidReply = null;
  await h.shell.closeTab(key('feat-a'), { stop: true });
  assert.strictEqual(h.confirms.length, 2, 'its first close asks, even from a Stop click');
});

test('Dexter 3: a kept tab whose host then ends has no Stop offer any more', async () => {
  const h = await keptFeatA();
  delete h.running[7701];
  await h.shell.poll();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).ended, true);
  assert.strictEqual(h.shell.snapshot().closeStuck, null);
  await h.shell.closeTab(key('feat-a'), { stop: true });
  assert.strictEqual(h.confirms.length, 2, 'a stale offer licenses nothing');
});

test('Dexter 3: a second kept tab does not take the first one\'s offer away', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a'), 7702: wt('feat-b') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  await h.shell.closeTab(key('feat-b'));
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-b'), 'the strip shows the newest');
  h.controlReply = null;
  h.pidReply = null;
  assert.strictEqual((await h.shell.closeTab(key('feat-b'), { stop: true })).ok, true);
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'), 'and the older one is still offered');
  assert.strictEqual((await h.shell.closeTab(key('feat-a'), { stop: true })).ok, true);
  assert.strictEqual(h.confirms.length, 2, 'each asked once');
});

// --- PR #231 round 2, Dexter M1: a selection of the kept tab withdraws the Stop offer ---------------------------------------

test('Dexter M1: selecting the kept tab withdraws the Stop offer, so a later Stop is a new close and asks (an unsaved reader edit is not lost)', async () => {
  let unsaved = null;
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') }, safety: { readerUnsaved: () => unsaved } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.confirms.length, 1);
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'));
  await h.shell.select(key('feat-a'));                      // Ricardo goes back to the tab and works in it
  assert.strictEqual(h.shell.snapshot().closeStuck, null, 'the offer is withdrawn');
  unsaved = 'src/x.js';                                     // ...and leaves an edit in its reader
  h.controlReply = null;
  h.pidReply = null;
  const r = await h.shell.closeTab(key('feat-a'), { stop: true });
  assert.strictEqual(h.confirms.length, 2, 'asked: the Stop click no longer licenses a close without the question');
  assert.strictEqual(r.ok, true);
});

test('Miguel R4: a kept tab that fails again becomes the newest offer (it moves to the end of the Map), not behind an older one', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a'), 7702: wt('feat-b') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  await h.shell.closeTab(key('feat-b'));
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-b'));
  await h.shell.closeTab(key('feat-a'));                    // a again, and it fails again
  assert.strictEqual(h.shell.snapshot().closeStuck.key, key('feat-a'), 'the strip shows the latest failure');
});

// --- PR #231 round 2, Miguel R1: the long stop ends, and the key now names a NEW tab record --------------------------------

test('Miguel R1: a close whose long stop fails after its tab was removed and made again keeps and blames nothing on the NEW tab', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  let release;
  h.pidReply = () => new Promise((resolve) => { release = () => resolve('failed'); });
  const listed = h.listText;
  const closing = h.shell.closeTab(key('feat-a'));
  await settle();
  const old = h.shell.tabByKey(key('feat-a'));
  h.listText = porcelain([['dev', 'develop'], ['feat-b', 'feat/b']]);      // git stops listing feat-a during the stop...
  await h.shell.poll();
  h.listText = listed;                                                       // ...and lists it again: a new record under the same key
  await h.shell.poll();
  const fresh = h.shell.tabByKey(key('feat-a'));
  assert.ok(fresh && fresh !== old, 'a new tab record');
  release();
  const r = await closing;
  assert.strictEqual(r.ok, true, 'the old tab is gone: nothing to keep');
  assert.strictEqual(h.shell.snapshot().closeStuck, null, 'no Stop offer for the new tab');
  assert.strictEqual(h.shell.snapshot().closeNotice, null);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), fresh, 'and the new tab is left alone');
  h.controlReply = null;
  h.pidReply = null;
  await h.shell.closeTab(key('feat-a'), { stop: true });
  assert.strictEqual(h.confirms.length, 2, 'a Stop click on the new tab asks: it never failed anything');
});

// --- PR #231 Dexter 4 / Miguel G3: while a host is being ended its tab is in a closing state ---------------------------------

test('Dexter 4: during the stop and the retry the tab is greyed and says so, can\'t be selected, and nothing is started or attached for it', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  h.tokenFiles[7701] = null;                              // not started: the attach couldn't read its token
  await h.shell.open();
  await flush();
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).started, false);
  let release;
  h.pidReply = () => new Promise((resolve) => { release = () => resolve('killed'); });
  const closing = h.shell.closeTab(key('feat-a'));
  await settle();
  const e = h.shell.model().find(x => x.key === key('feat-a'));
  assert.strictEqual(e.ending, true, 'the model says its host is being ended');
  assert.match(e.phaseText, /Ending its session/);
  const selectedBefore = h.shell.snapshot().selectedKey;
  const spawnsBefore = h.spawns.length;
  const walksBefore = h.resolveCalls.filter(k => k === key('feat-a')).length;
  await h.shell.select(key('feat-a'));                    // a click on the tab being closed
  await h.shell.poll();                                    // and the poll's look for a host of a lane that has none
  assert.strictEqual(h.shell.snapshot().selectedKey, selectedBefore, 'not selectable');
  assert.strictEqual(h.spawns.length, spawnsBefore, 'no host spawned for a tab being closed');
  assert.strictEqual(h.resolveCalls.filter(k => k === key('feat-a')).length, walksBefore, 'no walk for a port on its behalf');
  assert.strictEqual(h.shell.tabByKey(key('feat-a')).starting, false, 'nothing started');
  release();
  const r = await closing;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.tabByKey(key('feat-a')), null);
  assert.strictEqual(h.spawns.length, spawnsBefore, 'and no host was left running with no tab');
  assert.strictEqual(h.shell.model().some(x => x.ending), false, 'the state ends with the close');
});

test('Dexter 4: the closing state also ends when the tab is kept, and when the close throws or is cancelled', async () => {
  const h = harness({ running: { 7700: wt('dev'), 7701: wt('feat-a') } });
  await h.shell.open();
  await flush();
  h.controlReply = refuse('closed before reply');
  h.pidReply = () => 'failed';
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.shell.model().find(x => x.key === key('feat-a')).ending, false, 'kept: selectable again');
  h.pidReply = () => { throw new Error('boom'); };
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.shell.model().find(x => x.key === key('feat-a')).ending, false);
  h.confirm = false;
  await h.shell.closeTab(key('feat-a'));
  assert.strictEqual(h.shell.model().find(x => x.key === key('feat-a')).ending, false);
  await h.shell.select(key('feat-a'));
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'), 'and it can be selected');
});
