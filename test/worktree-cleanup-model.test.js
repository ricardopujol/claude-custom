'use strict';
/**
 * app/worktree-cleanup-model.js (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md W1-W5, §2): which worktrees leave the disk. Pure: every
 * fact is handed in, so no test here touches git, a folder or a real worktree. DESTRUCTIVE: each check has its own test, and each
 * test fails if that check is taken out.
 */
const test = require('node:test');
const assert = require('node:assert');
const fc = require('fast-check');
const { planCleanup, blockersOf, insideFolder, IDLE_SPIKE_MS } = require('../app/worktree-cleanup-model');

const keyOf = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() : null);
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 29, 12);
const wt = (name, over = {}) => ({ path: `C:\\p\\${name}`, branch: name.replace('-', '/'), isDev: false, locked: false, prunable: false, ...over });
const done = { marker: true, brief: false, dirty: 0, lastCommitAt: NOW - DAY };
const idleHosts = { ok: true, rows: [], doubts: [] };
const plan = (worktrees, facts, over = {}) => planCleanup({
  worktrees, facts, sessions: { tabs: [], hosts: idleHosts }, recents: [], keep: {}, now: NOW, keyOf, ...over,
});
const factsFor = (pairs) => Object.fromEntries(pairs.map(([w, f]) => [keyOf(w.path), f]));

test('a merged worktree whose brief is archived, with nothing unsaved and no session, is removed', () => {
  const w = wt('feat-x');
  assert.deepStrictEqual(plan([w], factsFor([[w, done]])), [{ path: w.path, branch: 'feat/x', kind: 'remove' }]);
});

test('a folder the list names twice (once as dev, or twice at all) is not known: nothing is planned for it', () => {
  const asDev = wt('feat-a', { isDev: true });
  const asLane = wt('feat-a');
  assert.deepStrictEqual(plan([asDev, asLane], factsFor([[asLane, done]])), [], 'the property test\'s counterexample (seed -1845897333)');
  assert.deepStrictEqual(plan([asLane, { ...asLane, path: 'C:\\P\\FEAT-A\\' }], factsFor([[asLane, done]])), [], 'the same folder, spelled two ways');
  const other = wt('feat-b');
  assert.deepStrictEqual(plan([asLane, asLane, other], factsFor([[asLane, done], [other, done]])), [{ path: other.path, branch: 'feat/b', kind: 'remove' }]);
});

test('dev is never a candidate, whatever its facts say', () => {
  const d = wt('dev', { branch: 'develop', isDev: true });
  assert.deepStrictEqual(plan([d], factsFor([[d, done]])), []);
  const named = wt('dev', { branch: 'feat/x' });      // a folder named dev that is not flagged: still never
  assert.deepStrictEqual(plan([named], factsFor([[named, done]])), []);
  const flagged = wt('main', { branch: 'develop', isDev: true });   // flagged dev whatever its folder is called: still never
  assert.deepStrictEqual(plan([flagged], factsFor([[flagged, done]])), []);
});

test('not merged (no marker, or a marker that could not be read): nothing, not even a line', () => {
  const w = wt('feat-x');
  for (const marker of [false, null, undefined, 'yes', 1]) {
    assert.deepStrictEqual(plan([w], factsFor([[w, { ...done, marker }]])), [], String(marker));
  }
});

test('W3: a merged branch whose brief is still kept (or could not be checked) is not finished: nothing', () => {
  const w = wt('feat-x');
  for (const brief of [true, null, undefined, 0]) {
    assert.deepStrictEqual(plan([w], factsFor([[w, { ...done, brief }]])), [], String(brief));
  }
});

test('W5: uncommitted or untracked files block, with the count; a count that could not be read blocks too (never read as 0)', () => {
  const w = wt('feat-x');
  assert.deepStrictEqual(plan([w], factsFor([[w, { ...done, dirty: 1 }]])), [{ path: w.path, branch: 'feat/x', kind: 'blocked', reason: 'has 1 unsaved file' }]);
  assert.strictEqual(plan([w], factsFor([[w, { ...done, dirty: 3 }]]))[0].reason, 'has 3 unsaved files');
  for (const dirty of [null, undefined, '0', -1, 1.5]) {
    assert.deepStrictEqual(plan([w], factsFor([[w, { ...done, dirty }]]))[0].kind, 'blocked', String(dirty));
  }
});

test('W5: a running session blocks: a tab in the folder or below it, a host in it, a doubt naming it', () => {
  const w = wt('feat-x');
  const facts = factsFor([[w, done]]);
  const reason = (sessions) => plan([w], facts, { sessions })[0];
  assert.strictEqual(reason({ tabs: ['C:\\P\\feat-x\\'], hosts: idleHosts }).reason, 'has a running session');
  assert.strictEqual(reason({ tabs: ['C:\\p\\feat-x\\src'], hosts: idleHosts }).reason, 'has a running session');
  assert.strictEqual(reason({ tabs: [], hosts: { ok: true, rows: ['C:\\p\\feat-x'], doubts: [] } }).reason, 'has a running session');
  assert.strictEqual(reason({ tabs: [], hosts: { ok: true, rows: [], doubts: ['C:\\p\\feat-x'] } }).reason, 'has a running session');
  // a sibling whose name starts the same is another folder
  assert.strictEqual(reason({ tabs: ['C:\\p\\feat-xy'], hosts: idleHosts }).kind, 'remove');
});

test('W5: sessions that could not be read, or a doubt that names no folder, block every removal', () => {
  const w = wt('feat-x');
  const facts = factsFor([[w, done]]);
  assert.strictEqual(plan([w], facts, { sessions: { tabs: [], hosts: { ok: false, rows: [], doubts: [] } } })[0].reason, 'its sessions could not be checked');
  assert.strictEqual(plan([w], facts, { sessions: { tabs: [], hosts: { ok: true, rows: [], doubts: [null] } } })[0].reason, 'its sessions could not be checked');
  assert.strictEqual(plan([w], facts, { sessions: null })[0].reason, 'its sessions could not be checked');
});

test('a locked or prunable worktree, or one with no branch, is never removed', () => {
  assert.strictEqual(plan([wt('feat-x', { locked: true })], factsFor([[wt('feat-x'), done]]))[0].reason, 'is locked');
  assert.deepStrictEqual(plan([wt('feat-x', { prunable: true })], factsFor([[wt('feat-x'), done]])), []);
  assert.deepStrictEqual(plan([wt('feat-x', { branch: null })], factsFor([[wt('feat-x'), done]])), []);
});

test('a worktree with no facts at all is left alone', () => {
  assert.deepStrictEqual(plan([wt('feat-x')], {}), []);
});

test('W4: an idle spike (no commit and no Claude session for 14 days) is offered, with its idle days', () => {
  const s = wt('spike-a');
  const f = { marker: false, brief: false, dirty: 0, lastCommitAt: NOW - 17 * DAY, createdAt: NOW - 60 * DAY };
  assert.strictEqual(IDLE_SPIKE_MS, 14 * DAY);
  assert.deepStrictEqual(plan([s], factsFor([[s, f]])), [{ path: s.path, branch: 'spike/a', kind: 'spike', idleDays: 17 }]);
  assert.deepStrictEqual(plan([s], factsFor([[s, { ...f, lastCommitAt: NOW - 13 * DAY }]])), [], 'a commit 13 days ago');
  const recents = [{ path: 'C:\\p\\spike-a\\sub', lastUsed: NOW - 2 * DAY }];
  assert.deepStrictEqual(plan([s], factsFor([[s, f]]), { recents }), [], 'a Claude session 2 days ago is activity');
  assert.deepStrictEqual(plan([s], factsFor([[s, { ...f, lastCommitAt: null }]])), [], 'no time known: never offered on a guess');
  assert.deepStrictEqual(plan([wt('feat-old')], factsFor([[wt('feat-old'), f]])), [], 'only spike/*: other unmerged lanes stay');
});

test('W4: Keep hides the offer until the spike is active again and idle again', () => {
  const s = wt('spike-a');
  const f = { marker: false, brief: false, dirty: 0, lastCommitAt: NOW - 20 * DAY, createdAt: NOW - 60 * DAY };
  const kept = { [keyOf(s.path)]: NOW - 5 * DAY };
  assert.deepStrictEqual(plan([s], factsFor([[s, f]]), { keep: kept }), [], 'kept after its last activity');
  const again = { ...f, lastCommitAt: NOW - 15 * DAY };     // a commit after the Keep... then 15 idle days
  assert.deepStrictEqual(plan([s], factsFor([[s, again]]), { keep: { [keyOf(s.path)]: NOW - 18 * DAY } })[0].kind, 'spike');
});

test('a spike that was merged is a finished worktree like any other', () => {
  const s = wt('spike-a');
  assert.strictEqual(plan([s], factsFor([[s, done]]))[0].kind, 'remove');
});

test('blockersOf: the reasons that stop a removal, [] when nothing does', () => {
  assert.deepStrictEqual(blockersOf({ dirty: 0, running: false, sessionsKnown: true, locked: false }), []);
  assert.deepStrictEqual(blockersOf({ dirty: 2, running: true, sessionsKnown: true, locked: true }), ['is locked', 'has 2 unsaved files', 'has a running session']);
});

test('insideFolder: the folder itself or below it, any spelling keyOf folds; never a sibling with a longer name', () => {
  assert.ok(insideFolder('C:\\p\\feat-x', 'c:\\P\\FEAT-X\\', keyOf));
  assert.ok(insideFolder('C:/p/feat-x/a/b', 'C:\\p\\feat-x', keyOf));
  assert.ok(!insideFolder('C:\\p\\feat-xy', 'C:\\p\\feat-x', keyOf));
  assert.ok(!insideFolder(null, 'C:\\p\\feat-x', keyOf));
});

// --- the destructive promise as a property -----------------------------------------------------------------------------------
const arbFacts = fc.record({
  marker: fc.constantFrom(true, false, null), brief: fc.constantFrom(true, false, null),
  dirty: fc.constantFrom(0, 1, 3, null), lastCommitAt: fc.constantFrom(null, NOW - DAY, NOW - 30 * DAY),
});
const arbWorktree = fc.record({
  name: fc.constantFrom('feat-a', 'feat-b', 'spike-c', 'dev', 'fix-d'), isDev: fc.boolean(), locked: fc.boolean(), prunable: fc.boolean(),
});
const arbSessions = fc.record({
  tabs: fc.array(fc.constantFrom('C:\\p\\feat-a', 'C:\\p\\spike-c\\x', 'C:\\q'), { maxLength: 2 }),
  hosts: fc.record({ ok: fc.boolean(), rows: fc.array(fc.constantFrom('C:\\p\\feat-b', 'C:\\q'), { maxLength: 2 }), doubts: fc.array(fc.constantFrom('C:\\p\\fix-d', null), { maxLength: 1 }) }),
});

test('property: a removal is planned ONLY for a non-dev, unlocked, merged, brief-archived, clean worktree with no session anywhere near', () => {
  fc.assert(fc.property(fc.array(fc.tuple(arbWorktree, arbFacts), { maxLength: 5 }), arbSessions, (pairs, sessions) => {
    const worktrees = pairs.map(([w]) => wt(w.name, { isDev: w.isDev, locked: w.locked, prunable: w.prunable }));
    const facts = Object.fromEntries(pairs.map(([w, f], i) => [keyOf(worktrees[i].path), f]));
    for (const r of plan(worktrees, facts, { sessions })) {
      if (r.kind !== 'remove') continue;
      const w = worktrees.find((x) => x.path === r.path);
      const f = facts[keyOf(r.path)];
      assert.ok(!w.isDev && !/\\dev$/i.test(w.path) && !w.locked && !w.prunable, JSON.stringify(w));
      assert.strictEqual(f.marker, true);
      assert.strictEqual(f.brief, false);
      assert.strictEqual(f.dirty, 0);
      assert.ok(sessions.hosts.ok && !sessions.hosts.doubts.includes(null));
      for (const c of [...sessions.tabs, ...sessions.hosts.rows, ...sessions.hosts.doubts]) assert.ok(!insideFolder(c, r.path, keyOf), c);
    }
  }));
});

// ---- PR #270 Miguel Y3, Dexter 4, 6: an absence is never "no activity" ------------------------------------------------------
const idleSpike = { marker: false, brief: false, dirty: 0, lastCommitAt: NOW - 20 * DAY, createdAt: NOW - 60 * DAY };

test('Miguel Y3 / Dexter 4: recents not known (never read, failed, or an incomplete list: null) offer NO spike', () => {
  const s = wt('spike-a');
  assert.strictEqual(plan([s], factsFor([[s, idleSpike]]))[0].kind, 'spike', 'recents known and empty: offered');
  assert.deepStrictEqual(plan([s], factsFor([[s, idleSpike]]), { recents: null }), []);
  assert.deepStrictEqual(plan([s], factsFor([[s, idleSpike]]), { recents: undefined }), []);
});

test('Dexter 6 A: a last commit time that could not be read offers no spike, whatever the recents say', () => {
  const s = wt('spike-a');
  const recents = [{ path: 'C:\\p\\spike-a', lastUsed: NOW - 30 * DAY }];
  assert.deepStrictEqual(plan([s], factsFor([[s, { ...idleSpike, lastCommitAt: null }]]), { recents }), []);
});

test('Dexter 6 B: a spike is never idle for longer than it exists: one made 3 days ago on an old base is not offered; an unknown creation time offers nothing', () => {
  const s = wt('spike-a');
  assert.deepStrictEqual(plan([s], factsFor([[s, { ...idleSpike, createdAt: NOW - 3 * DAY }]])), []);
  assert.deepStrictEqual(plan([s], factsFor([[s, { ...idleSpike, createdAt: null }]])), []);
  assert.strictEqual(plan([s], factsFor([[s, { ...idleSpike, createdAt: NOW - 16 * DAY }]]))[0].idleDays, 16, 'idle since it was made');
});

test('property (Dexter 4): adding recents rows never turns a non-offer into an offer; an unknown list never offers', () => {
  const arbRow = fc.record({ path: fc.constantFrom('C:\\p\\spike-a', 'C:\\p\\spike-a\\x', 'C:\\q'), lastUsed: fc.integer({ min: NOW - 40 * DAY, max: NOW }) });
  const arbF = fc.record({ lastCommitAt: fc.oneof(fc.constant(null), fc.integer({ min: NOW - 40 * DAY, max: NOW })), createdAt: fc.oneof(fc.constant(null), fc.integer({ min: NOW - 60 * DAY, max: NOW })) });
  fc.assert(fc.property(fc.array(arbRow, { maxLength: 4 }), fc.array(arbRow, { maxLength: 3 }), arbF, (base, more, f) => {
    const s = wt('spike-a');
    const facts = factsFor([[s, { marker: false, brief: false, dirty: 0, ...f }]]);
    const offered = (recents) => plan([s], facts, { recents }).some((r) => r.kind === 'spike');
    if (!offered(base)) assert.ok(!offered([...base, ...more]), 'more activity never makes it idle');
    assert.ok(!offered(null));
  }));
});

// ---- PR #270 Dexter 10: a session's folder whose real path could not be read is never "no session" --------------------------
test('Dexter 10 A: a session whose real key could not be made (matchKeyOf null) makes the sessions unknown: blocked, never removed', () => {
  const w = wt('feat-x');
  const sessions = { tabs: ['C:\\Users\\ricar\\p\\feat-x'], hosts: idleHosts };
  const matchKeyOf = (p) => (/ricar/.test(p) ? null : keyOf(p));          // EPERM on the junction spelling
  const r = plan([w], factsFor([[w, done]]), { sessions, matchKeyOf });
  assert.deepStrictEqual(r, [{ path: w.path, branch: 'feat/x', kind: 'blocked', reason: 'its sessions could not be checked' }]);
});

test('Dexter 10 B: a session below a junction INSIDE the folder is in it by its spelling, even when its real key is elsewhere', () => {
  const w = wt('feat-x');
  const sessions = { tabs: ['C:\\p\\feat-x\\node_modules\\pkg'], hosts: idleHosts };
  const matchKeyOf = (p) => (/node_modules/.test(p) ? 'c:\\p\\dev\\node_modules\\pkg' : keyOf(p));   // the junction points into dev
  assert.strictEqual(plan([w], factsFor([[w, done]]), { sessions, matchKeyOf })[0].reason, 'has a running session');
});

test('Dexter 10: either spelling of the junction matches when the real keys agree', () => {
  const w = { ...wt('feat-x'), path: 'C:\\Users\\Ricardo Pujol\\p\\feat-x' };
  const real = (p) => keyOf(String(p).replace(/\\ricar\\/i, '\\Ricardo Pujol\\'));
  for (const cwd of ['C:\\Users\\ricar\\p\\feat-x', 'C:\\Users\\Ricardo Pujol\\p\\feat-x\\src']) {
    const r = plan([w], factsFor([[w, done]]), { sessions: { tabs: [cwd], hosts: idleHosts }, matchKeyOf: real, keyOf: real });
    assert.strictEqual(r[0].reason, 'has a running session', cwd);
  }
});
