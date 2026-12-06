'use strict';
/**
 * The tab shell's half of the strip redesign (BACKLOG #139, #141, #151; documentation/DESIGN_TAB_STRIP.md): which lanes
 * have a tab and which are rows in the Lanes menu (1B), the drag order and the lanes closed by hand surviving a restart,
 * develop never wearing the agent stripes, and Ctrl+Tab / close landing only on tabs you can see. Every effect is a
 * recording fake (see test/tab-shell.test.js for the long form of this harness).
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');

const { createShell } = require('../app/tab-shell');
const { normPath } = require('../host/project-layout');
const tabLanesApi = require('../app/tab-lanes');

const ROOT = path.join(os.tmpdir(), 'cc-tabshell-lanes');
const wt = (name) => path.join(ROOT, name);
const key = (name) => normPath(wt(name));
const porcelain = (entries) => entries.map(([name, branch]) =>
  `worktree ${wt(name).replace(/\\/g, '/')}\nHEAD 0123456789012345678901234567890123456789\n` +
  (branch ? `branch refs/heads/${branch}\n` : 'detached\n')).join('\n') + '\n';

const FOUR = [['dev', 'develop'], ['feat-a', 'feat/a'], ['feat-b', 'feat/b'], ['feat-c', 'feat/c']];
const NO_OPS = {
  available: () => ({ create: false, setup: false, remove: false }),
  create: async () => ({ ok: false, error: 'no' }), setup: async () => ({ ok: false, error: 'no' }),
  remove: async () => ({ ok: true }),
};
const settle = () => new Promise(r => setImmediate(r));
const flush = async () => { for (let i = 0; i < 6; i++) await settle(); };

/** An in-memory layout store: `saved` is what was last saved; `seed` what a restart would load. */
function memoryLayout(seed = { order: [], closed: [] }) {
  const l = { saved: [], load: () => ({ order: [...seed.order], closed: seed.closed.map(c => ({ ...c })), error: null }) };
  l.save = (v) => { l.saved.push(JSON.parse(JSON.stringify(v))); return { ok: true }; };
  return l;
}

function harness({ list = porcelain(FOUR), running = {}, layout, occupancy, markers = {}, laneHosts, briefs } = {}) {
  const h = {
    running: { ...running }, spawns: [], controls: [], looks: [], logs: [], listText: list, markers: { ...markers }, clock: 1_000_000_000, layout, confirm: true,
  };
  const base = 7700;
  const tokenOf = (port) => (h.running[port] === undefined ? null : `tok-${port}`);
  const deps = {
    mode: 'tabs', container: ROOT, cwd: wt('dev'), launchedFrom: null, log: (...a) => h.logs.push(a.join(' ')),
    git: {
      list: async () => { await settle(); if (h.failList) throw new Error('git is busy'); return h.listText; },
      marker: (p, branch) => (h.markers[normPath(p)] === branch ? { branch, pr: 1, mergedAt: '2026-10-29T00:00:00Z' } : null),
    },
    ops: NO_OPS,
    hosts: {
      choosePort: async (tab) => {
        h.looks.push(tab.key);
        if (h.blind) return { port: base + 49, action: 'spawn' };   // a walk that saw nothing
        let free = null;
        for (let p = base; p < base + 50; p++) {
          const occ = h.running[p];
          if (occ === undefined) { if (free === null) free = p; continue; }
          if (normPath(occ) === tab.key) return { port: p, action: 'attach' };
        }
        return free === null ? null : { port: free, action: 'spawn' };
      },
      probe: async (port) => (h.running[port] !== undefined ? 'listening' : 'refused'),
      spawn: ({ tab, port }) => { h.spawns.push(tab.key); h.running[port] = tab.cwd; },
      wait: async () => { if (h.waitFails > 0) { h.waitFails--; return false; } return true; },
      tokenFor: tokenOf, tokenFile: tokenOf, newToken: () => 'fresh',
      control: async (c) => { h.controls.push(c); return { ok: true, reply: null }; },
      identity: () => null, readToken: () => null,
    },
    views: {
      create: (tab) => ({ tab: tab.key }), destroy: () => {}, send: () => {}, owns: (tab, sender) => tab.view === sender,
    },
    ui: { confirmClose: async () => h.confirm, changed: () => {}, focusWindow: () => {}, isFocused: () => true },
    now: () => h.clock,
  };
  if (laneHosts) deps.hosts.laneHosts = laneHosts;
  if (layout) deps.layout = layout;
  if (occupancy) deps.occupancy = occupancy;
  if (briefs) deps.briefs = briefs;
  h.shell = createShell(deps);
  h.endSession = (name) => { for (const [p, cwd] of Object.entries(h.running)) if (normPath(cwd) === key(name)) delete h.running[p]; };
  return h;
}

const stripKeys = (h) => h.shell.snapshot().strip.map(e => e.key);
const menuKeys = (h, group) => h.shell.snapshot().lanes[group].map(r => r.key);

async function opened(opts) {
  const h = harness(opts);
  await h.shell.open();
  await flush();
  return h;
}

// --- 1B: only running lanes have a tab -----------------------------------------------------------

test('1B: on open only develop (selected and started) has a tab; every other lane is a Not started row', async () => {
  const h = await opened();
  assert.deepStrictEqual(stripKeys(h), [key('dev')]);
  assert.deepStrictEqual(menuKeys(h, 'notStarted'), [key('feat-a'), key('feat-b'), key('feat-c')]);
  assert.deepStrictEqual(menuKeys(h, 'merged'), []);
  assert.strictEqual(h.shell.snapshot().model.length, 4, 'the full model still lists every lane');
});

test('1B: a lane with a session already running (from before this window) has its tab', async () => {
  const h = await opened({ running: { 7701: wt('feat-b') } });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-b')]);
  assert.deepStrictEqual(menuKeys(h, 'notStarted'), [key('feat-a'), key('feat-c')]);
});

test('1B: choosing a lane (a click on its menu row) starts its session and gives it a tab, which it keeps when you switch away', async () => {
  const h = await opened();
  await h.shell.select(key('feat-a'));
  await flush();
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-a')]);
  await h.shell.select(key('dev'));
  await flush();
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-a')], 'running: it stays');
  assert.deepStrictEqual(menuKeys(h, 'notStarted'), [key('feat-b'), key('feat-c')]);
});

test('an ended session stays on the strip while it is selected and moves to the menu when you switch away (open question 1)', async () => {
  const h = await opened();
  await h.shell.select(key('feat-a'));
  await flush();
  h.endSession('feat-a');
  await h.shell.poll();
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-a')], 'selected: stays, so its click-to-restart works in place');
  await h.shell.select(key('dev'));
  await flush();
  assert.deepStrictEqual(stripKeys(h), [key('dev')]);
  assert.deepStrictEqual(h.shell.snapshot().lanes.notStarted.find(r => r.key === key('feat-a')).state, 'ended');
});

test('a merged lane with no session is a Merged row; once its session is running it has its tab (with the merged badge)', async () => {
  const h = await opened({ markers: { [key('feat-a')]: 'feat/a' } });
  assert.deepStrictEqual(menuKeys(h, 'merged'), [key('feat-a')]);
  assert.deepStrictEqual(stripKeys(h), [key('dev')]);
  await h.shell.select(key('feat-a'));
  await flush();
  assert.deepStrictEqual(menuKeys(h, 'merged'), []);
  assert.strictEqual(h.shell.snapshot().strip.find(e => e.key === key('feat-a')).badge, 'merged');
});

test('#210 A: the shell asks the brief reader about a merged lane: no brief is unlisted, a brief is "merged, more work"', async () => {
  const asked = [];
  const has = { 'feat/a': false, 'feat/b': true };
  const h = await opened({
    markers: { [key('feat-a')]: 'feat/a', [key('feat-b')]: 'feat/b' },
    briefs: { has: (branch, folder) => { asked.push([branch, normPath(folder)]); return has[branch]; } },
  });
  assert.deepStrictEqual(menuKeys(h, 'merged'), [key('feat-b')]);
  assert.strictEqual(h.shell.snapshot().lanes.merged[0].state, 'merged, more work');
  assert.ok(!menuKeys(h, 'notStarted').includes(key('feat-a')), 'feat-a is listed nowhere');
  assert.deepStrictEqual(h.shell.lanesMenu([]).map(r => r.label), ['Not started', 'feat/c', 'Merged', 'feat/b']);
  assert.ok(asked.some(([b, f]) => b === 'feat/a' && f === key('feat-a')), 'asked with the branch and its folder');
  assert.ok(!asked.some(([b]) => b === 'feat/c'), 'a lane that is not merged is never asked about');
});

test('#210 A: a brief reader that throws or answers junk says "not known": the merged lane stays listed', async () => {
  const h = await opened({
    markers: { [key('feat-a')]: 'feat/a', [key('feat-b')]: 'feat/b' },
    briefs: { has: (branch) => { if (branch === 'feat/a') throw new Error('disk'); return 'yes'; } },
  });
  assert.deepStrictEqual(menuKeys(h, 'merged'), [key('feat-a'), key('feat-b')]);
  assert.deepStrictEqual(h.shell.snapshot().lanes.merged.map(r => r.state), ['merged', 'merged']);
});

test('PR #276 Miguel L3: the brief reader is asked once per merged lane per git refresh, not on every model() / publish', async () => {
  const asked = [];
  const h = await opened({
    markers: { [key('feat-a')]: 'feat/a' },
    briefs: { has: (branch) => { asked.push(branch); return false; } },
  });
  const afterOpen = asked.length;
  assert.ok(afterOpen >= 1, 'asked at least once');
  for (let i = 0; i < 5; i++) { h.shell.snapshot(); h.shell.lanesMenu([]); }
  assert.strictEqual(asked.length, afterOpen, 'snapshots and menus read the cached answer: no disk work');
  await h.shell.poll();
  await flush();
  assert.ok(asked.length > afterOpen, 'a git refresh asks again (a brief written or removed since is seen)');
});

test('PR #276 Miguel L2: the shell asks about the merged phases tab-lanes names, from ONE list', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'tab-shell.js'), 'utf8');
  assert.deepStrictEqual(tabLanesApi.MERGED_PHASES, ['finishing', 'kept']);
  assert.ok(Object.isFrozen(tabLanesApi.MERGED_PHASES), 'nobody can add a phase to it by accident');
  assert.doesNotMatch(src, /BRIEF_PHASES|\['finishing', 'kept'\]/, 'tab-shell keeps no copy of its own');
  assert.match(src, /tabLanes\.MERGED_PHASES\.includes\(e\.phase\)/);
});

test('Ctrl+Tab steps through the tabs you can see, and never starts a lane that is only a menu row', async () => {
  const h = await opened({ running: { 7701: wt('feat-b') } });
  await h.shell.next();
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'));
  await h.shell.next();
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'), 'wraps over the strip, past feat-a and feat-c');
  assert.ok(!h.spawns.includes(key('feat-a')) && !h.spawns.includes(key('feat-c')));
  await h.shell.previous();
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'));
});

test('closing the selected tab lands on a tab you can see, not on the next lane in the list', async () => {
  const h = await opened({ running: { 7701: wt('feat-a') } });
  await h.shell.select(key('feat-a'));
  await flush();
  const r = await h.shell.closeTab(key('feat-a'));
  await flush();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'));
  assert.ok(!h.spawns.includes(key('feat-b')), 'feat-b was not started by the close');
});

// --- the menu ------------------------------------------------------------------------------------

test('lanesMenu: the rows for the native menu, with the tabs the strip reports as hidden first', async () => {
  const h = await opened({ running: { 7701: wt('feat-b') } });
  const rows = h.shell.lanesMenu([key('feat-b'), 'not-a-tab', 7]);
  assert.deepStrictEqual(rows.map(r => [r.type, r.label, r.action || null]), [
    ['header', 'Hidden tabs', null], ['row', 'feat/b', 'select'],
    ['header', 'Not started', null], ['row', 'feat/a', 'select'], ['row', 'feat/c', 'select'],
  ]);
  assert.deepStrictEqual(h.shell.lanesMenu(null).filter(r => r.label === 'Hidden tabs'), []);
  assert.deepStrictEqual(h.shell.lanesMenu([key('dev')]).filter(r => r.label === 'Hidden tabs'), [], 'develop is never hidden');
});

test('lanesMenu: a lane closed by hand is a row that reopens it, labelled with the shortcut for the most recent', async () => {
  const h = await opened({ running: { 7701: wt('feat-a') } });
  await h.shell.closeTab(key('feat-a'));
  await flush();
  const closed = h.shell.lanesMenu([]).filter(r => r.action === 'reopen');
  assert.deepStrictEqual(closed.map(r => [r.key, r.label, r.state, r.shortcut]), [[key('feat-a'), 'feat/a', 'closed', 'Ctrl+Shift+T']]);
});

test('lanesMenu: only the most recent closed lane carries the shortcut, and Ctrl+Shift+T reopens exactly that one', async () => {
  const h = await opened({ running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  await h.shell.closeTab(key('feat-a'));
  await h.shell.closeTab(key('feat-b'));
  await flush();
  const closed = h.shell.lanesMenu([]).filter(r => r.action === 'reopen');
  assert.deepStrictEqual(closed.map(r => [r.label, r.shortcut || null]), [['feat/b', 'Ctrl+Shift+T'], ['feat/a', null]]);
  await h.shell.reopen();
  assert.ok(h.shell.model().some(e => e.key === key('feat-b')) && !h.shell.model().some(e => e.key === key('feat-a')));
});

test('reopenFolder: a lane closed by hand is reopened and selected from its folder (what Open on its background host does)', async () => {
  const h = await opened({ running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  await h.shell.closeTab(key('feat-a'));
  await flush();
  assert.ok(!h.shell.model().some(e => e.key === key('feat-a')));
  const r = await h.shell.reopenFolder(wt('feat-a'));
  assert.deepStrictEqual([r.ok, r.key], [true, key('feat-a')]);
  await flush();
  assert.ok(h.shell.model().some(e => e.key === key('feat-a')), 'the tab is back');
});

test('reopenFolder: a folder INSIDE the closed lane finds it; a lane that is not closed, or an unknown folder, is { ok: false } and changes nothing', async () => {
  const h = await opened({ running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  await h.shell.closeTab(key('feat-a'));
  await flush();
  assert.strictEqual((await h.shell.reopenFolder(wt('feat-b'))).ok, false, 'feat-b is open: nothing to reopen');
  assert.strictEqual((await h.shell.reopenFolder(wt('feat-zzz'))).ok, false);
  assert.strictEqual((await h.shell.reopenFolder(undefined)).ok, false);
  assert.ok(!h.shell.model().some(e => e.key === key('feat-a')), 'still closed');
  const r = await h.shell.reopenFolder(path.join(wt('feat-a'), 'app'));
  assert.strictEqual(r.ok, true);
});

// --- #141: drag order, saved ----------------------------------------------------------------------

test('reorder: a lane dropped before another moves there; develop stays first; the order is saved', async () => {
  const layout = memoryLayout();
  const h = await opened({ layout, running: { 7701: wt('feat-a'), 7702: wt('feat-b'), 7703: wt('feat-c') } });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-a'), key('feat-b'), key('feat-c')]);
  assert.deepStrictEqual(h.shell.reorder(key('feat-c'), key('feat-a')), { ok: true });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-c'), key('feat-a'), key('feat-b')]);
  h.shell.reorder(key('feat-c'), key('dev'));
  assert.deepStrictEqual(stripKeys(h)[0], key('dev'), 'dropped on develop: it goes first among the others, develop stays first');
  h.shell.reorder(key('feat-a'), null);
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-c'), key('feat-b'), key('feat-a')], 'no target: the end');
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].order.slice(0, 3), [key('feat-c'), key('feat-b'), key('feat-a')]);
});

test('reorder refuses develop, a side tab, a key that is no tab, and a drop on itself changes nothing', async () => {
  const layout = memoryLayout();
  const h = await opened({ layout, running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  const before = stripKeys(h);
  assert.strictEqual(h.shell.reorder(key('dev'), key('feat-a')).ok, false);
  assert.strictEqual(h.shell.reorder('nope', key('feat-a')).ok, false);
  assert.strictEqual(h.shell.reorder(7, key('feat-a')).ok, false);
  assert.strictEqual(h.shell.reorder(key('feat-a'), key('feat-a')).ok, true);
  assert.deepStrictEqual(stripKeys(h), before);
});

test('the saved order survives a restart: a new shell on the same layout draws the lanes where they were dragged', async () => {
  const layout = memoryLayout();
  const a = await opened({ layout, running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  a.shell.reorder(key('feat-b'), key('feat-a'));
  const saved = layout.saved[layout.saved.length - 1];
  const b = await opened({ layout: memoryLayout(saved), running: { 7701: wt('feat-a'), 7702: wt('feat-b') } });
  assert.deepStrictEqual(stripKeys(b), [key('dev'), key('feat-b'), key('feat-a')]);
});

test('a layout that throws on load or save never takes the strip down', async () => {
  const bad = { load: () => { throw new Error('boom'); }, save: () => { throw new Error('boom'); } };
  const h = await opened({ layout: bad, running: { 7701: wt('feat-a') } });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-a')]);
  assert.doesNotThrow(() => h.shell.reorder(key('feat-a'), null));
  await h.shell.closeTab(key('feat-a'));
});

// --- closed stays closed -------------------------------------------------------------------------

test('a lane closed by hand is saved, and stays closed after a restart (a Lanes row, not a tab)', async () => {
  const layout = memoryLayout();
  const a = await opened({ layout, running: { 7701: wt('feat-a') } });
  await a.shell.select(key('feat-a'));
  await a.shell.closeTab(key('feat-a'));
  await flush();
  const saved = layout.saved[layout.saved.length - 1];
  assert.deepStrictEqual(saved.closed.map(c => [c.key, c.branch]), [[key('feat-a'), 'feat/a']]);

  const b = await opened({ layout: memoryLayout(saved) });
  assert.ok(!b.shell.model().some(e => e.key === key('feat-a')), 'no tab for it, not even a dim one');
  assert.deepStrictEqual(b.shell.snapshot().lanes.notStarted.filter(r => r.closed).map(r => [r.key, r.label, r.state]), [[key('feat-a'), 'feat/a', 'closed']]);
  const r = await b.shell.reopen(key('feat-a'));
  assert.strictEqual(r.ok, true);
  await flush();
  assert.ok(b.shell.model().some(e => e.key === key('feat-a')));
  assert.deepStrictEqual(layout.saved.length > 0 && b.shell.snapshot().lanes.notStarted.filter(r2 => r2.closed), []);
});

test('reopening it saves that too: it is not closed after the next restart', async () => {
  const layout = memoryLayout({ order: [], closed: [{ key: key('feat-a'), path: wt('feat-a'), branch: 'feat/a' }] });
  const h = await opened({ layout });
  await h.shell.reopen(key('feat-a'));
  await flush();
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].closed, []);
});

test('a closed lane that git no longer lists is forgotten, in the menu and on disk', async () => {
  const layout = memoryLayout({ order: [], closed: [{ key: key('feat-gone'), path: wt('feat-gone'), branch: 'feat/gone' }] });
  const h = await opened({ layout });
  assert.deepStrictEqual(h.shell.snapshot().lanes.notStarted.filter(r => r.closed), []);
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].closed, []);
});

// --- #151: develop never stripes -------------------------------------------------------------------

test('#151: an agent writing into develop\'s folder draws no stripes on develop, while another lane\'s still do', async () => {
  const claim = (name) => ({
    agentId: `a-${name}`, agent: 'electron-pro', worktree: wt(name), also: [], fromBranch: 'develop', fromRoot: wt('dev'),
    hostPid: 4242, hostStartedAt: '1', firstAt: 1_000_000_000 - 4 * 60000, lastAt: 1_000_000_000 - 1000, count: 3, wroteAt: 1_000_000_000 - 1000,
  });
  const claims = [claim('dev'), claim('feat-a')];
  const h = await opened({ running: { 7701: wt('feat-a') }, occupancy: { claims: () => claims, known: () => true } });
  const m = h.shell.model();
  assert.strictEqual(m.find(e => e.isDev).occupancy, null);
  assert.notStrictEqual(m.find(e => e.key === key('feat-a')).occupancy, null, 'a branch lane keeps its mark');
});

// --- #223: a lane an agent works in has its tab, session or not --------------------------------------

test('#223: a lane with no session that an agent works in is on the strip with its mark; it goes back to the menu when the agent leaves', async () => {
  const claim = (name) => ({
    agentId: `a-${name}`, agent: 'electron-pro', worktree: wt(name), also: [], fromBranch: 'develop', fromRoot: wt('dev'),
    hostPid: 4242, hostStartedAt: '1', firstAt: 1_000_000_000 - 4 * 60000, lastAt: 1_000_000_000 - 1000, count: 3, wroteAt: 1_000_000_000 - 1000,
  });
  let claims = [claim('feat-b')];
  const h = await opened({ occupancy: { claims: () => claims, known: () => true } });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-b')], 'the builder\'s lane has its tab (#47), not only a menu row');
  const tab = h.shell.snapshot().strip.find(e => e.key === key('feat-b'));
  assert.deepStrictEqual(tab.occupancy.tags, ['EP']);
  assert.strictEqual(tab.started, false, 'it is still a lane with no session of its own (drawn dim)');
  assert.deepStrictEqual(menuKeys(h, 'notStarted'), [key('feat-a'), key('feat-c')]);
  assert.deepStrictEqual(h.spawns, [key('dev')], 'an agent\'s claim never starts a session');
  claims = [];
  assert.deepStrictEqual(stripKeys(h), [key('dev')]);
  assert.deepStrictEqual(menuKeys(h, 'notStarted'), [key('feat-a'), key('feat-b'), key('feat-c')]);
});

// PR #275 Dexter F1 (High): a lane on the strip only because an agent works there is not a tab the shell may pick by itself. A close
// or Ctrl+Tab next to it never selects it, so it never spawns a session in the builder's worktree (the two-writers case #47 warns of).
const builderClaim = (name, over = {}) => ({
  agentId: `a-${name}`, agent: 'electron-pro', worktree: wt(name), also: [], fromBranch: 'develop', fromRoot: wt('dev'),
  hostPid: 4242, hostStartedAt: '1', firstAt: 1_000_000_000 - 4 * 60000, lastAt: 1_000_000_000 - 1000, count: 3,
  wroteAt: 1_000_000_000 - 1000, ...over,
});

test('Dexter F1: closing the selected lane next to a claim-only lane lands on develop, and starts no session in the claimed lane', async () => {
  const claims = [builderClaim('feat-b')];
  const h = await opened({ running: { 7701: wt('feat-a') }, occupancy: { claims: () => claims, known: () => true } });
  await h.shell.select(key('feat-a'));
  await flush();
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-a'), key('feat-b')], 'the setup: feat-b is on the strip by its claim alone');
  const r = await h.shell.closeTab(key('feat-a'));
  await flush();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'));
  assert.ok(!h.spawns.includes(key('feat-b')), 'no session was started in the builder\'s worktree');
});

test('Dexter F1: Ctrl+Tab steps over a claim-only lane both ways, and starts no session there', async () => {
  const claims = [builderClaim('feat-b')];
  const h = await opened({ running: { 7701: wt('feat-a') }, occupancy: { claims: () => claims, known: () => true } });
  await h.shell.select(key('feat-a'));
  await flush();
  await h.shell.next();
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('dev'), 'from feat-a, past feat-b, wraps to develop');
  await h.shell.previous();
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-a'), 'and back, past feat-b again');
  assert.ok(!h.spawns.includes(key('feat-b')));
});

test('Dexter F1: a click on the dim claim-only tab does what a click on its Lanes row did before: it selects and starts the lane', async () => {
  const claims = [builderClaim('feat-b')];
  const h = await opened({ occupancy: { claims: () => claims, known: () => true } });
  await h.shell.select(key('feat-b'));
  await flush();
  assert.strictEqual(h.shell.snapshot().selectedKey, key('feat-b'));
  assert.ok(h.spawns.includes(key('feat-b')), 'the person asked for it: same as a menu row click');
});

// PR #275 Dexter F2: #151 holds for the roster too: develop's page lists no visitor, though lane builders write their briefs into dev\.
test('Dexter F2: develop\'s page is sent no visitors (#151), while a lane\'s page gets the builder that writes there', async () => {
  const claims = [
    builderClaim('dev', { agentId: 'brief', fromBranch: 'feat/a', fromRoot: wt('feat-a') }),
    builderClaim('feat-a', { agentId: 'lane' }),
  ];
  const h = await opened({ running: { 7701: wt('feat-a') }, occupancy: { claims: () => claims, known: () => true } });
  await h.shell.select(key('feat-a'));
  await flush();
  const pageOf = (name) => h.shell.snapshot().tabs.find(t => t.key === key(name)).view;
  assert.deepStrictEqual(h.shell.occupancyFor(pageOf('dev')).writing, []);
  assert.deepStrictEqual(h.shell.occupancyFor(pageOf('feat-a')).writing.map(c => c.agentId), ['lane']);
  assert.strictEqual(h.shell.occupancyFor(pageOf('dev')).here.length, 1, 'the bar chip and the confirm still see it (unchanged)');
});

// PR #275 Dexter F4/F7: one rule for strip and roster: only an agent that WROTE in a lane puts that lane on the strip.
test('Dexter F7: a reader, or an agent that only read a lane, never puts it on the strip', async () => {
  const claims = [
    builderClaim('feat-b', { role: 'reader', wroteAt: undefined }),
    builderClaim('feat-c', { agentId: 'peek', wroteAt: undefined }),
  ];
  const h = await opened({ occupancy: { claims: () => claims, known: () => true } });
  assert.deepStrictEqual(stripKeys(h), [key('dev')]);
});

test('Dexter F4: a builder that wrote in feat-b and then reads feat-c keeps feat-b on the strip, and feat-c stays a menu row', async () => {
  const claims = [builderClaim('feat-c', { wroteAt: undefined, also: [wt('feat-b')], wroteIn: wt('feat-b'), wroteInAt: 1_000_000_000 - 5000 })];
  const h = await opened({ occupancy: { claims: () => claims, known: () => true } });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-b')]);
  assert.deepStrictEqual(h.shell.snapshot().strip.find(e => e.key === key('feat-b')).occupancy.tags, ['EP']);
});

test('Dexter F7: a merged lane kept on disk stays a Merged row, whoever is in it', async () => {
  const claims = [builderClaim('feat-b')];
  const h = await opened({ markers: { [key('feat-b')]: 'feat/b' }, occupancy: { claims: () => claims, known: () => true } });
  assert.ok(!stripKeys(h).includes(key('feat-b')), 'not a strip tab');
  assert.ok(menuKeys(h, 'merged').includes(key('feat-b')), 'still the Merged row it was');
});

// --- the probe driver's two new commands (verify/probe-tab-strip-lanes.js) -------------------------

test('handleProbeCommand: drag-tab needs two labels and a half; window-size needs a sane whole width', async () => {
  const { handleProbeCommand } = require('../app/tab-shell');
  const PT = 'probe-token-0123456789abcdef';
  const run = (o, api) => handleProbeCommand(JSON.stringify({ ...o, token: PT }), api, PT);
  const seen = [];
  const api = {
    dragTab: async (a, b, c) => { seen.push(['drag', a, b, c]); return { ok: true }; },
    windowSize: async (w) => { seen.push(['size', w]); return { ok: true }; },
  };
  assert.deepStrictEqual(await run({ cmd: 'drag-tab', label: 'feat/c', onLabel: 'feat/a', half: 'left' }, api), { ok: true });
  assert.deepStrictEqual(await run({ cmd: 'window-size', width: 900 }, api), { ok: true });
  for (const bad of [{ label: '', onLabel: 'a', half: 'left' }, { label: 'a', onLabel: 5, half: 'left' }, { label: 'a', onLabel: 'b', half: 'middle' }, { label: 'a', onLabel: 'b' }]) {
    assert.strictEqual((await run({ cmd: 'drag-tab', ...bad }, api)).ok, false, JSON.stringify(bad));
  }
  for (const w of [299, 8001, 900.5, '900', null, undefined]) assert.strictEqual((await run({ cmd: 'window-size', width: w }, api)).ok, false, String(w));
  assert.deepStrictEqual(seen, [['drag', 'feat/c', 'feat/a', 'left'], ['size', 900]]);
});

// --- PR #227 Dexter 1 + 6: the saved order is the person's data ------------------------------------

test('Dexter 1: order [b, a, c], close a, reopen a: a keeps its slot, on screen and on disk', async () => {
  const layout = memoryLayout({ order: [key('feat-b'), key('feat-a'), key('feat-c')], closed: [] });
  const h = await opened({ layout, running: { 7701: wt('feat-a'), 7702: wt('feat-b'), 7703: wt('feat-c') } });
  assert.deepStrictEqual(stripKeys(h), [key('dev'), key('feat-b'), key('feat-a'), key('feat-c')]);
  await h.shell.select(key('feat-a'));
  await h.shell.closeTab(key('feat-a'));
  await flush();
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].order, [key('feat-b'), key('feat-a'), key('feat-c')], 'closing keeps its place');
  await h.shell.reopen(key('feat-a'));
  await flush();
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].order, [key('feat-b'), key('feat-a'), key('feat-c')], 'reopening keeps it too');
  assert.deepStrictEqual(h.shell.model().map(e => e.key), [key('dev'), key('feat-b'), key('feat-a'), key('feat-c')]);
});

test('Dexter 1: a reopen before the first poll keeps the whole saved order', async () => {
  const layout = memoryLayout({
    order: [key('feat-b'), key('feat-a'), key('feat-c')],
    closed: [{ key: key('feat-d'), path: wt('feat-d'), branch: 'feat/d' }],
  });
  const h = harness({ layout });          // not opened: state.tabs is empty, as before the first git answer
  await h.shell.reopen(key('feat-d'));
  assert.ok(layout.saved.length > 0, 'the reopen was saved');
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].order, [key('feat-b'), key('feat-a'), key('feat-c')]);
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].closed, []);
});

test('Dexter 1: a lane that is really gone is still pruned from the saved order once git has answered', async () => {
  const layout = memoryLayout({ order: [key('feat-gone'), key('feat-b')], closed: [{ key: key('feat-x'), path: wt('feat-x'), branch: 'feat/x' }] });
  const h = await opened({ layout, running: { 7702: wt('feat-b') } });
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].order, [key('feat-b')]);
  assert.ok(h);
});

test('Dexter 6: a drag while a lane is closed moves only the dragged lane; the closed one keeps its slot', async () => {
  const layout = memoryLayout({ order: [key('feat-a'), key('feat-b'), key('feat-c')], closed: [{ key: key('feat-a'), path: wt('feat-a'), branch: 'feat/a' }] });
  const h = await opened({ layout, running: { 7702: wt('feat-b'), 7703: wt('feat-c') } });
  assert.deepStrictEqual(h.shell.reorder(key('feat-c'), key('feat-b')), { ok: true });
  assert.deepStrictEqual(layout.saved[layout.saved.length - 1].order, [key('feat-a'), key('feat-c'), key('feat-b')]);
});

// --- PR #227 Dexter 4: a miss at open is not final ---------------------------------------------------

test('Dexter 4: a lane whose host the first look missed gets its tab on a later poll', async () => {
  const h = harness({ running: { 7701: wt('feat-a') } });
  h.blind = true;                       // the port walk times out under load: it sees no host
  await h.shell.open();
  await flush();
  assert.deepStrictEqual(stripKeys(h), [key('dev')], 'the first look missed it');
  h.blind = false;
  await h.shell.poll();
  await flush();
  assert.ok(stripKeys(h).includes(key('feat-a')), 'the next poll looked again, found the host and gave the lane its tab');
});

test('Dexter 4: the looks are bounded: a lane with no host is not walked on every poll for ever', async () => {
  const h = await opened({});
  for (let i = 0; i < 12; i++) { await h.shell.poll(); await flush(); }
  const looksAtFeatA = h.looks.filter(k => k === key('feat-a')).length;
  assert.ok(looksAtFeatA >= 2, 'it was looked for again at least once: ' + looksAtFeatA);
  assert.ok(looksAtFeatA <= 4, 'and a handful of times at most: ' + looksAtFeatA);
});

test('Miguel S4: a layout file that cannot be read says so in the log, once, instead of every save quietly refusing', async () => {
  const layout = { load: () => ({ order: [], closed: [], error: "can't read F: busy" }), save: () => ({ ok: false, error: 'busy' }) };
  const h = await opened({ layout });
  assert.ok(h.logs.some(l => /layout: can't read F: busy/.test(l)), h.logs.join(' | '));
});

test('Dexter 4: with the identity files read, only a folder one of them names is looked for again', async () => {
  const none = await opened({ laneHosts: () => [] });
  const before = none.looks.length;
  for (let i = 0; i < 5; i++) { await none.shell.poll(); await flush(); }
  assert.strictEqual(none.looks.length, before, 'no identity file names a lane: no port walk on the polls');

  const h = harness({ running: { 7701: wt('feat-a') }, laneHosts: () => [{ port: 7701, cwd: wt('feat-a') }] });
  h.blind = true;
  await h.shell.open();
  await flush();
  h.looks.length = 0;
  h.blind = false;
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual([...new Set(h.looks)], [key('feat-a')], 'only the folder an identity file names was walked');
  assert.ok(stripKeys(h).includes(key('feat-a')));
});

// --- PR #227 Dexter r2 D: the retry attach leaves no half-finished start behind --------------------------------

test('Dexter r2 D: a host that came up after a timed-out spawn is attached clean: no stale error, and the next restart spawns', async () => {
  const h = await opened();
  h.waitFails = 1;                                       // the first spawn's wait times out; the host binds a moment later
  await h.shell.select(key('feat-a'), true);
  await flush();
  const spawnsOfA = () => h.spawns.filter(k => k === key('feat-a')).length;
  assert.strictEqual(spawnsOfA(), 1);
  const entryOf = () => h.shell.snapshot().model.find(e => e.key === key('feat-a'));
  assert.match(entryOf().startError || '', /did not come up/, 'the timed-out start says so');
  await h.shell.poll();                                  // the retry look finds the host and attaches it
  await flush();
  assert.strictEqual(entryOf().started, true, 'attached');
  assert.strictEqual(entryOf().startError, null, 'no stale error on a running tab');
  h.endSession('feat-a');
  await h.shell.poll();
  await flush();
  await h.shell.select(key('feat-a'), true);             // a click on the ended tab restarts it
  await flush();
  assert.strictEqual(spawnsOfA(), 2, 'the restart spawned (a stale pending record would have waited and spawned nothing)');
  assert.strictEqual(entryOf().startError, null);
});

test('Dexter r2 A: a lane reopened while git cannot list keeps its slot through a drag made before the next good poll', async () => {
  const FIVE = [...FOUR, ['feat-d', 'feat/d']];
  const closedA = { key: key('feat-a'), path: wt('feat-a'), branch: 'feat/a' };
  const layout = memoryLayout({ order: [key('feat-b'), key('feat-a'), key('feat-c'), key('feat-d')], closed: [closedA] });
  const h = await opened({ list: porcelain(FIVE), layout });
  h.failList = true;                                     // git cannot list on the reopen's poll
  await h.shell.reopen(key('feat-a'));
  h.shell.reorder(key('feat-d'), key('feat-b'));
  h.failList = false;
  await h.shell.poll();
  await flush();
  assert.deepStrictEqual(layout.saved.at(-1).order, [key('feat-d'), key('feat-b'), key('feat-a'), key('feat-c')], 'the reopened lane kept its slot on disk');
});
