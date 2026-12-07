'use strict';
/**
 * app/worktree-cleanup.js: W-PR2's effects with EVERY fact and effect faked. No test here runs git, touches a folder, or can reach a
 * real worktree: remove() and removeSpike() are recorders.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createWorktreeCleanup } = require('../app/worktree-cleanup');

const keyOf = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() : null);
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 29, 12);
const done = { marker: true, brief: false, dirty: 0, lastCommitAt: NOW - DAY };
const row = (name, over = {}) => ({ path: `C:\\p\\${name}`, branch: name === 'dev' ? 'develop' : name.replace('-', '/'), isDev: name === 'dev', locked: false, prunable: false, ...over });
const flush = () => new Promise((r) => setImmediate(r));

function rig(over = {}) {
  const s = {
    rows: [row('dev'), row('feat-a'), row('feat-b')],
    facts: { 'c:\\p\\feat-a': { ...done }, 'c:\\p\\feat-b': { ...done, dirty: 2 } },
    sessions: { tabs: [], hosts: { ok: true, rows: [], doubts: [] } },
    removed: [], spikesRemoved: [], kept: {}, changes: 0, removeAnswer: () => ({ ok: true }), inFlight: 0, maxInFlight: 0,
  };
  const c = createWorktreeCleanup({
    projects: () => [{ key: 'c:\\p', container: 'C:\\p' }],
    list: async () => s.rows.map((r) => ({ ...r })),
    facts: async (r) => ({ ...(s.facts[keyOf(r.path)] || { marker: false, brief: false, dirty: 0, lastCommitAt: null }) }),
    sessions: async () => s.sessions,
    recents: () => [],
    keep: () => s.kept,
    setKeep: (k, at) => { s.kept = { ...s.kept, [k]: at }; },
    // as host/worktree-ops.js's gate: the precheck runs first, and a reason refuses with nothing removed (PR #270 tail R2)
    remove: async (p, opts) => {
      const why = opts && typeof opts.precheck === 'function' ? await opts.precheck() : null;
      if (why) return { ok: false, precheck: why };
      s.inFlight++; s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
      await flush();
      s.inFlight--;
      s.removed.push(p);
      return s.removeAnswer(p);
    },
    removeSpike: async ({ path, branch, dev, precheck }) => {
      const why = typeof precheck === 'function' ? await precheck() : null;
      if (why) return { ok: false, precheck: why };
      s.spikesRemoved.push(path); s.spikeAsks = [...(s.spikeAsks || []), { path, branch, dev }]; return { ok: true }; },
    allowed: () => true,
    now: () => NOW, keyOf, log: () => {}, onChange: () => { s.changes++; },
    ...over,
  });
  return { c, s };
}

test('a scan removes the finished worktree and lists the blocked one with its reason; dev is never asked', async () => {
  const t = rig();
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, ['C:\\p\\feat-a']);
  assert.deepStrictEqual(t.c.linesFor('c:\\p'), {
    removed: ['Removed feat/a: merged, nothing unsaved.'],
    blocked: ['feat/b is merged but has 2 unsaved files.'],
    spikes: [],
  });
  assert.ok(t.s.changes > 0, 'Home is told');
});

test('removals run ONE at a time, never two at once', async () => {
  const t = rig();
  t.s.rows = [row('dev'), row('feat-a'), row('feat-b'), row('feat-c')];
  t.s.facts = { 'c:\\p\\feat-a': done, 'c:\\p\\feat-b': done, 'c:\\p\\feat-c': done };
  await t.c.scan();
  assert.strictEqual(t.s.removed.length, 3);
  assert.strictEqual(t.s.maxInFlight, 1);
});

test('each worktree is checked AGAIN right before its removal: a file saved or a session started meanwhile stops it', async () => {
  const t = rig();
  t.s.rows = [row('dev'), row('feat-a'), row('feat-c')];
  t.s.facts = { 'c:\\p\\feat-a': done, 'c:\\p\\feat-c': done };
  let calls = 0;
  t.c = createWorktreeCleanup({
    projects: () => [{ key: 'c:\\p', container: 'C:\\p' }],
    list: async () => t.s.rows,
    facts: async (r) => (keyOf(r.path) === 'c:\\p\\feat-c' && ++calls > 1 ? { ...done, dirty: 1 } : { ...done }),
    sessions: async () => t.s.sessions, recents: () => [], keep: () => ({}), setKeep() {},
    remove: async (p) => { t.s.removed.push(p); return { ok: true }; }, removeSpike: async () => ({ ok: true }),
    allowed: () => true, now: () => NOW, keyOf, log: () => {}, onChange() {},
  });
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, ['C:\\p\\feat-a'], 'feat-c got an unsaved file between the plan and its removal');
  assert.deepStrictEqual(t.c.linesFor('c:\\p').blocked, ['feat/c is merged but has 1 unsaved file.']);
});

test('the remover\'s own refusal is a blocked line with its words; its failure or timeout too; nothing is retried at once', async () => {
  const t = rig();
  t.s.removeAnswer = () => ({ ok: false, kept: true, reason: 'kept: the branch still has a handoff brief' });
  await t.c.scan();
  assert.deepStrictEqual(t.c.linesFor('c:\\p').blocked, ['feat/b is merged but has 2 unsaved files.', 'feat/a is merged but was not removed: kept: the branch still has a handoff brief.']);
  const u = rig();
  u.s.removeAnswer = () => ({ ok: false, error: "remove-worktree.ps1 didn't finish in time; it may still be running, and the tab closes if it removes the folder." });
  await u.c.scan();
  assert.match(u.c.linesFor('c:\\p').blocked[1], /^feat\/a is merged but was not removed: remove-worktree\.ps1 didn't finish in time/);
  assert.deepStrictEqual(u.c.linesFor('c:\\p').removed, []);
});

test('a path the guard does not allow is never handed to the remover (the probe allows only its own scratch folder)', async () => {
  const t = rig({ allowed: () => false });
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, []);
  assert.deepStrictEqual(t.c.linesFor('c:\\p').blocked, ['feat/b is merged but has 2 unsaved files.', 'feat/a is merged but was not removed: it is outside the folders this Jiandu may clean.']);
});

test('a dev folder is never handed to the remover, even with facts that say finished and no isDev flag', async () => {
  const t = rig();
  t.s.rows = [row('dev', { isDev: false, branch: 'feat/x' })];
  t.s.facts = { 'c:\\p\\dev': done };
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, []);
});

test('a project whose worktree list could not be read is left as it was', async () => {
  const t = rig({ list: async () => null });
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, []);
  assert.strictEqual(t.c.linesFor('c:\\p'), null);
});

test('a scan asked while one runs runs once more after it, not twice at once', async () => {
  const t = rig();
  const a = t.c.scan();
  const b = t.c.scan();
  const c = t.c.scan();
  await Promise.all([a, b, c]);
  assert.strictEqual(t.s.maxInFlight, 1);
  assert.deepStrictEqual(t.s.removed, ['C:\\p\\feat-a', 'C:\\p\\feat-a'], 'the second scan asks again (the remover answers "already removed" in real life)');
});

test('clearRemoved: the Removed lines go (Home shown again: the design default); blocked and spikes stay', async () => {
  const t = rig();
  await t.c.scan();
  t.c.clearRemoved();
  assert.deepStrictEqual(t.c.linesFor('c:\\p').removed, []);
  assert.strictEqual(t.c.linesFor('c:\\p').blocked.length, 1);
});

// ---- W4: the idle spike offer --------------------------------------------------------------------------------------------------
function spikeRig(over = {}) {
  const t = rig(over);
  t.s.rows = [row('dev'), row('spike-z')];
  t.s.facts = { 'c:\\p\\spike-z': { marker: false, brief: false, dirty: 0, lastCommitAt: NOW - 17 * DAY, createdAt: NOW - 60 * DAY } };
  return t;
}

test('W4: an idle spike is offered "Remove spike/z? (idle 17 days)"; nothing is removed by itself', async () => {
  const t = spikeRig();
  await t.c.scan();
  assert.deepStrictEqual(t.c.linesFor('c:\\p').spikes, [{ branch: 'spike/z', path: 'C:\\p\\spike-z', idleDays: 17, text: 'Remove spike/z? (idle 17 days)' }]);
  assert.deepStrictEqual(t.s.removed, []);
  assert.deepStrictEqual(t.s.spikesRemoved, []);
});

test('W4: Keep remembers the spike (uiStore) and hides the offer', async () => {
  const t = spikeRig();
  await t.c.scan();
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'keep'), { ok: true });
  assert.deepStrictEqual(t.s.kept, { 'c:\\p\\spike-z': NOW });
  assert.deepStrictEqual(t.c.linesFor('c:\\p').spikes, []);
  await t.c.scan();
  assert.deepStrictEqual(t.c.linesFor('c:\\p').spikes, [], 'still hidden at the next scan');
});

test('W4: Remove checks again first: unsaved files or a running session refuse it, with the reason; nothing is removed', async () => {
  const t = spikeRig();
  await t.c.scan();
  t.s.facts['c:\\p\\spike-z'] = { ...t.s.facts['c:\\p\\spike-z'], dirty: 1 };
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it has 1 unsaved file' });
  t.s.facts['c:\\p\\spike-z'].dirty = 0;
  t.s.sessions = { tabs: ['C:\\p\\spike-z'], hosts: { ok: true, rows: [], doubts: [] } };
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it has a running session' });
  assert.deepStrictEqual(t.s.spikesRemoved, []);
});

test('W4: Remove on a clean, quiet spike removes its folder (the branch stays) and says so', async () => {
  const t = spikeRig();
  await t.c.scan();
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: true });
  assert.deepStrictEqual(t.s.spikesRemoved, ['C:\\p\\spike-z']);
  assert.deepStrictEqual(t.c.linesFor('c:\\p').spikes, []);
  assert.deepStrictEqual(t.c.linesFor('c:\\p').removed, ['Removed spike/z: idle, nothing unsaved. Its branch stays.']);
  assert.deepStrictEqual(t.s.spikeAsks, [{ path: 'C:\\p\\spike-z', branch: 'spike/z', dev: 'C:\\p\\dev' }], 'the guarded remover, told the branch it must hold');
});

test('Dexter 5: the click checks the folder AGAIN: a new commit, another branch, or a detached HEAD refuses it; nothing is removed', async () => {
  const fresh = spikeRig();
  await fresh.c.scan();
  fresh.s.facts['c:\\p\\spike-z'] = { ...fresh.s.facts['c:\\p\\spike-z'], lastCommitAt: NOW - DAY };
  assert.deepStrictEqual(await fresh.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it is not idle now (it changed since the offer)' });
  const other = spikeRig();
  await other.c.scan();
  other.s.rows = [row('dev'), row('spike-z', { branch: 'feat/real' })];
  assert.deepStrictEqual(await other.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it is not idle now (it changed since the offer)' });
  const detached = spikeRig();
  await detached.c.scan();
  detached.s.rows = [row('dev'), row('spike-z', { branch: null })];
  assert.deepStrictEqual((await detached.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove')).ok, false);
  const gone = spikeRig();
  await gone.c.scan();
  gone.s.rows = [row('dev')];
  assert.deepStrictEqual(await gone.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it is no longer a worktree of this project' });
  for (const t of [fresh, other, detached, gone]) assert.deepStrictEqual(t.s.spikesRemoved, []);
});

test('PR #270 tail Dexter F3: the spike click applies the "named twice" rule too: a re-list naming the folder twice removes nothing', async () => {
  const t = spikeRig();
  await t.c.scan();
  t.s.rows = [row('dev'), row('spike-z'), row('spike-z', { path: 'C:/p/spike-z/', branch: 'feat/b' })];
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it is not idle now (it changed since the offer)' });
  const same = spikeRig();
  await same.c.scan();
  same.s.rows = [row('dev'), row('spike-z'), row('spike-z')];
  assert.strictEqual((await same.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove')).ok, false, 'even two rows with the same branch');
  for (const x of [t, same]) assert.deepStrictEqual(x.s.spikesRemoved, []);
});

test('PR #270 tail Dexter F3: rowsAt is the one helper: every row of the list at that folder, by key', () => {
  const { rowsAt } = require('../app/worktree-cleanup-model');
  const rows = [row('dev'), row('spike-z'), row('spike-z', { path: 'C:/p/spike-z/' }), null, { branch: 'x' }];
  assert.strictEqual(rowsAt(rows, 'C:\\P\\SPIKE-Z', keyOf).length, 2);
  assert.deepStrictEqual(rowsAt(rows, 'C:\\p\\nope', keyOf), []);
  assert.deepStrictEqual(rowsAt(null, 'C:\\p\\spike-z', keyOf), []);
  assert.deepStrictEqual(rowsAt(rows, 'C:\\p\\spike-z', () => { throw new Error('x'); }), []);
});

test('W4: only a spike Home offered, by its exact path; anything else is refused', async () => {
  const t = spikeRig();
  await t.c.scan();
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\feat-a', 'remove'), { ok: false, error: 'no such spike offer' });
  assert.deepStrictEqual(await t.c.spike('c:\\q', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'no such spike offer' });
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'delete'), { ok: false, error: 'no such spike action' });
  assert.deepStrictEqual(t.s.spikesRemoved, []);
});

test('the guards hold on their own: a WRONG plan that says "remove dev" still never reaches the remover', async () => {
  const wrong = ({ worktrees }) => worktrees.map((w) => ({ path: w.path, branch: w.branch, kind: 'remove' }));
  const t = rig({ plan: wrong });
  t.s.rows = [row('dev'), row('dev', { isDev: false, branch: 'feat/x', path: 'C:\\p\\dev\\' })];
  t.s.facts = { 'c:\\p\\dev': done };
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, []);
});

test('dev\'s facts are never even read for a cleanup (its flag, or its folder name)', async () => {
  const read = [];
  const t = rig({ facts: async (r) => { read.push(r.path); return { ...done }; } });
  t.s.rows = [row('dev'), row('dev', { isDev: false, branch: 'feat/x', path: 'C:\\p\\dev\\' }), row('feat-a')];
  await t.c.scan();
  assert.ok(read.every((p) => !/[\\/]dev[\\/]?$/i.test(p)), JSON.stringify(read));
  assert.ok(read.includes('C:\\p\\feat-a'));
});

// ---- PR #270 Miguel Y2, G6, Dexter 9: one action per spike, and lines that cannot alias ---------------------------------------
const held = () => { let release; const p = new Promise((r) => { release = r; }); return { p, release }; };

test('Miguel Y2: a double click on Remove runs ONE removal; the second answers that one is running; one Removed line', async () => {
  const gate = held();
  const t = spikeRig({ removeSpike: async ({ path }) => { await gate.p; t.s.spikesRemoved.push(path); return { ok: true }; } });
  await t.c.scan();
  const a = t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove');
  const b = await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove');
  assert.deepStrictEqual(b, { ok: false, error: 'a Remove or Keep is already running for it' });
  assert.strictEqual(t.c.linesFor('c:\\p').spikes[0].pending, true, 'the page hides its buttons meanwhile');
  gate.release();
  assert.deepStrictEqual(await a, { ok: true });
  assert.deepStrictEqual(t.s.spikesRemoved, ['C:\\p\\spike-z']);
  assert.deepStrictEqual(t.c.linesFor('c:\\p').removed, ['Removed spike/z: idle, nothing unsaved. Its branch stays.']);
});

test('Miguel Y2: Keep pressed while Remove runs is refused: nothing is saved, and the spike is removed once', async () => {
  const gate = held();
  const t = spikeRig({ removeSpike: async ({ path }) => { await gate.p; t.s.spikesRemoved.push(path); return { ok: true }; } });
  await t.c.scan();
  const a = t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove');
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'keep'), { ok: false, error: 'a Remove or Keep is already running for it' });
  gate.release();
  await a;
  assert.deepStrictEqual(t.s.kept, {});
});

test('Dexter 9 A: clearRemoved() during a scan does not bring the old Removed lines back', async () => {
  let gate = null;
  const t = rig({ remove: async (p) => { if (gate) await gate.p; t.s.removed.push(p); return { ok: true }; } });
  await t.c.scan();                                   // feat/a removed: one line
  t.s.rows = [row('dev'), row('feat-c')];
  t.s.facts = { 'c:\\p\\feat-c': done };
  gate = held();
  const scanning = t.c.scan();
  for (let i = 0; i < 20 && t.s.removed.length < 1; i++) await flush();
  for (let i = 0; i < 5; i++) await flush();          // the scan is now inside feat/c's removal, its lines already begun
  t.c.clearRemoved();                                 // Home shown meanwhile
  gate.release();
  await scanning;
  assert.deepStrictEqual(t.c.linesFor('c:\\p').removed, ['Removed feat/c: merged, nothing unsaved.'], 'feat/a\'s old line does not come back');
});

test('Dexter 9 B: a spike removed while a scan replaced the lines leaves the CURRENT lines right: no offer, its Removed line', async () => {
  const gate = held();
  const t = spikeRig({ removeSpike: async ({ path }) => { await gate.p; t.s.spikesRemoved.push(path); return { ok: true }; } });
  await t.c.scan();
  const a = t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove');
  await flush();
  const s2 = t.c.scan();                              // replaces the project's lines while the removal waits
  await flush(); await flush();
  gate.release();
  await a;
  await s2;
  const l = t.c.linesFor('c:\\p');
  assert.ok(l.removed.includes('Removed spike/z: idle, nothing unsaved. Its branch stays.'), JSON.stringify(l));
});

test('Miguel Y4: a scan reads the sessions ONCE, and only when some worktree is merged; each removal still reads them fresh', async () => {
  let reads = 0;
  const projects = () => [{ key: 'c:\\p', container: 'C:\\p' }, { key: 'c:\\q', container: 'C:\\q' }];
  const quiet = rig({ projects, sessions: async () => { reads++; return { tabs: [], hosts: { ok: true, rows: [], doubts: [] } }; } });
  quiet.s.facts = {};                                 // nothing merged anywhere
  await quiet.c.scan();
  assert.strictEqual(reads, 0, 'no merged worktree: no powershell for the sessions');
  reads = 0;
  const busy = rig({
    projects,
    list: async (container) => [row('dev'), { ...row('feat-a'), path: `${container}\\feat-a` }],
    sessions: async () => { reads++; return { tabs: [], hosts: { ok: true, rows: [], doubts: [] } }; },
  });
  busy.s.facts = { 'c:\\p\\feat-a': done, 'c:\\q\\feat-a': done };
  await busy.c.scan();
  assert.strictEqual(busy.s.removed.length, 2);
  assert.strictEqual(reads, 1 + 2 * 2, 'one for the scan; per removal, one fresh for its plan and one inside the gate (PR #270 tail R2)');
});

test('PR #270 tail R2: a session that starts AFTER the removal planned (a Lanes-menu start) is seen inside the gate: nothing removed, a blocked line', async () => {
  let reads = 0;
  const live = { tabs: ['C:\\p\\feat-a'], hosts: { ok: true, rows: [], doubts: [] } };
  const quiet = { tabs: [], hosts: { ok: true, rows: [], doubts: [] } };
  // read 1: the scan; read 2: the removal's plan; read 3 (inside the gate): the session has started
  const t = rig({ sessions: async () => { reads++; return reads >= 3 ? live : quiet; } });
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, []);
  assert.ok(t.c.linesFor('c:\\p').blocked.includes('feat/a is merged but has a running session.'), JSON.stringify(t.c.linesFor('c:\\p').blocked));
  // the same for a spike click
  let sr = 0;
  const sp = spikeRig({ sessions: async () => { sr++; return sr >= 2 ? { tabs: ['C:\\p\\spike-z'], hosts: { ok: true, rows: [], doubts: [] } } : quiet; } });
  await sp.c.scan();
  sr = 0;
  assert.deepStrictEqual(await sp.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: false, error: 'it has a running session' });
  assert.deepStrictEqual(sp.s.spikesRemoved, []);
  // sessions that cannot be read inside the gate refuse too
  let ur = 0;
  const un = rig({ sessions: async () => { ur++; if (ur >= 3) throw new Error('powershell'); return quiet; } });
  await un.c.scan();
  assert.deepStrictEqual(un.s.removed, []);
  assert.ok(un.c.linesFor('c:\\p').blocked.includes('feat/a is merged but its sessions could not be checked.'));
});

test('Dexter 10 A: the cleanup matches sessions with its STRICT key (matchKeyOf): a session folder it cannot key blocks the removal', async () => {
  const t = rig({ matchKeyOf: (p) => (/feat-a\\src/.test(p) ? null : keyOf(p)) });
  t.s.sessions = { tabs: ['C:\\Users\\ricar\\elsewhere\\feat-a\\src'], hosts: { ok: true, rows: [], doubts: [] } };
  await t.c.scan();
  assert.deepStrictEqual(t.s.removed, []);
  assert.ok(t.c.linesFor('c:\\p').blocked.includes('feat/a is merged but its sessions could not be checked.'), JSON.stringify(t.c.linesFor('c:\\p')));
});

test('Miguel G5: after a scan that read EVERY project\'s list, the kept spikes are trimmed to the spike folders that still exist', async () => {
  const pruned = [];
  const t = spikeRig({ pruneKeep: (keys, containers) => pruned.push([keys, containers]) });
  await t.c.scan();
  assert.deepStrictEqual(pruned, [[['c:\\p\\spike-z'], ['c:\\p']]], 'the spikes seen, and the projects whose list was read');
  const failing = spikeRig({ pruneKeep: (keys, containers) => pruned.push([keys, containers]), list: async () => null });
  pruned.length = 0;
  await failing.c.scan();
  assert.deepStrictEqual(pruned, [[[], []]], 'a list that could not be read: its project is not among those read, so nothing of it is trimmed');
});

test('Miguel G5, Dexter N5: keepOnly drops a Keep only when ITS project was read and the spike is gone; any other project keeps its Keeps', () => {
  const { keepOnly } = require('../app/worktree-cleanup');
  const kept = { 'c:\\p\\spike-a': 1, 'c:\\p\\spike-b': 2, 'c:\\q\\spike-c': 3 };
  assert.deepStrictEqual(keepOnly(kept, ['c:\\p\\spike-a'], ['c:\\p']), { 'c:\\p\\spike-a': 1, 'c:\\q\\spike-c': 3 },
    'q was not in this scan (unpinned for a while): its Keep stays');
  assert.deepStrictEqual(keepOnly(kept, [], []), kept, 'nothing read: nothing trimmed');
  assert.deepStrictEqual(keepOnly(kept, [], ['c:\\pp']), kept, 'a container with a longer name is another project');
  assert.deepStrictEqual(keepOnly(null, ['a'], ['c:\\p']), {});
});

test('Dexter N4: a scan that listed BEFORE a spike removal does not put the offer back after it', async () => {
  let gate = null;
  const t = spikeRig({ facts: async (r) => { if (gate) await gate.p; return { ...(t.s.facts[keyOf(r.path)] || {}) }; } });
  await t.c.scan();                                    // the offer is there
  gate = held();
  const s2 = t.c.scan();                               // lists spike-z, then waits on its facts
  for (let i = 0; i < 5; i++) await flush();
  const done2 = gate;
  gate = null;                                         // the click's own fresh reads are not held
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'), { ok: true });
  done2.release();
  await s2;
  assert.deepStrictEqual(t.c.linesFor('c:\\p').spikes, [], 'the removed spike is not offered again');
  assert.ok(t.c.linesFor('c:\\p').removed.includes('Removed spike/z: idle, nothing unsaved. Its branch stays.'));
});

test('Dexter N3: a folder that holds the RUNNING Jiandu (its app path, its code, its exe) is never removed, spike or finished', async () => {
  const t = spikeRig({ ownFolders: () => ['C:\\p\\spike-z\\app', 'C:\\Program Files\\x'] });
  await t.c.scan();
  assert.deepStrictEqual(await t.c.spike('c:\\p', 'C:\\p\\spike-z', 'remove'),
    { ok: false, error: 'it holds the running Jiandu' });
  assert.deepStrictEqual(t.s.spikesRemoved, []);
  const u = rig({ ownFolders: () => ['C:\\P\\feat-a'] });
  await u.c.scan();
  assert.deepStrictEqual(u.s.removed, [], 'a finished worktree that Jiandu runs from');
  assert.ok(u.c.linesFor('c:\\p').blocked.includes('feat/a is merged but was not removed: it holds the running Jiandu.'), JSON.stringify(u.c.linesFor('c:\\p')));
});

test('Miguel G6: "already removed" adds no Removed line, and a line never repeats', async () => {
  const t = rig();
  t.s.removeAnswer = () => ({ ok: true, already: true });
  await t.c.scan();
  assert.deepStrictEqual(t.c.linesFor('c:\\p').removed, []);
  const u = rig();
  await u.c.scan();
  await u.c.scan();
  assert.deepStrictEqual(u.c.linesFor('c:\\p').removed, ['Removed feat/a: merged, nothing unsaved.']);
});
