'use strict';
/**
 * The pure helpers main wires app/worktree-cleanup.js with: which projects a scan covers, the sessions' shape, and the probe's folder
 * guard. Fakes only.
 */
const test = require('node:test');
const assert = require('node:assert');
const { cleanupProjects, cleanupSessions, allowedUnder, recentsForIdle, cleanupFence } = require('../app/worktree-cleanup');

test('Dexter 12: ANY probe or headless switch fences the cleanup to the temp folder; only a run with none may clean anywhere', () => {
  const keyOf2 = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').toLowerCase() : null);
  const real = 'C:\\Users\\ricar\\VibeCode\\viral\\feat-done';
  const scratch = 'C:\\Temp\\cc-probe-x\\omega\\feat-done';
  for (const k of ['CLAUDE_CUSTOM_TABS_PROBE', 'CLAUDE_CUSTOM_SCREENSHOT', 'CLAUDE_CUSTOM_VAULT_PROBE', 'CLAUDE_CUSTOM_TRAY_PROBE', 'CLAUDE_CUSTOM_ONE_WINDOW_PROBE', 'CLAUDE_CUSTOM_CANVAS_PROBE_HOSTS', 'CLAUDE_CUSTOM_SINGLE_INSTANCE_PROBE']) {
    const allowed = cleanupFence({ [k]: '1' }, 'C:\\Temp', keyOf2);
    assert.strictEqual(allowed(real), false, `${k}: never a real worktree`);
    assert.strictEqual(allowed(scratch), true, `${k}: its own temp folder`);
  }
  assert.strictEqual(cleanupFence({ CLAUDE_CUSTOM_SCREENSHOT: '' }, 'C:\\Temp', keyOf2)(real), true, 'an empty switch is no switch');
  assert.strictEqual(cleanupFence({ CLAUDE_CUSTOM_CONPTY: 'builtin' }, 'C:\\Temp', keyOf2)(real), true, 'a user setting is no probe');
  assert.strictEqual(cleanupFence({}, 'C:\\Temp', keyOf2)(real), true);
});

test('Miguel Y3: recentsForIdle: not read yet is null; a list cut at its limit whose oldest row is inside the idle window is null', () => {
  const DAY = 86_400_000;
  const NOW = Date.UTC(2026, 10, 29);
  const rows = (n, ageDays) => Array.from({ length: n }, (_, i) => ({ path: `C:\\r${i}`, lastUsed: NOW - ageDays * DAY - i }));
  assert.strictEqual(recentsForIdle(null, 50, NOW, 14 * DAY), null, 'never read');
  assert.deepStrictEqual(recentsForIdle(rows(3, 1), 50, NOW, 14 * DAY).length, 3, 'a short list is the whole history');
  assert.strictEqual(recentsForIdle(rows(50, 2), 50, NOW, 14 * DAY), null, 'full, and even its oldest is 2 days old: sessions may be cut off');
  assert.strictEqual(recentsForIdle(rows(50, 20), 50, NOW, 14 * DAY).length, 50, 'full, but it reaches past the window: complete enough');
  assert.strictEqual(recentsForIdle('x', 50, NOW, 14 * DAY), null);
});

test('PR #270 Dexter N1 B: a row whose folder could not be told (approximate) inside the idle window makes the list unknown', () => {
  const DAY = 86_400_000;
  const NOW = Date.UTC(2026, 10, 29);
  const known = { path: 'C:\\a', lastUsed: NOW - DAY };
  assert.strictEqual(recentsForIdle([known, { path: 'C--x-spike-y', approximate: true, lastUsed: NOW - 2 * DAY }], 50, NOW, 14 * DAY), null);
  assert.strictEqual(recentsForIdle([known, { path: 'C--x-old', approximate: true, lastUsed: NOW - 30 * DAY }], 50, NOW, 14 * DAY).length, 2,
    'an approximate row older than the window cannot hide an idle spike\'s activity');
});

test('Miguel Y3: main hands the cleanup recentsForIdle on Home\'s last read, cut at HOME_RECENTS', () => {
  const MAIN = require('./main-source').mainOnly({ strip: true });
  assert.match(MAIN, /recents: \(\) => recentsForIdle\(homeController\.recentsNow\(\), HOME_RECENTS, Date\.now\(\), IDLE_SPIKE_MS\),/);
});

const keyOf = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase() : null);
const projectOf = (p) => {
  if (typeof p !== 'string' || !p) return null;
  if (/^c:\\flat/i.test(p)) return { kind: 'flat', root: p };
  const m = /^(.*?)\\(dev|feat-[^\\]+)(\\.*)?$/i.exec(p);
  return m ? { kind: 'container', root: m[1] } : { kind: 'container', root: p };
};

test('cleanupProjects: the record\'s projects and pins that are containers, once each, never a removed one or a flat repo', () => {
  const record = {
    projects: [{ root: 'C:\\a' }, { root: 'C:\\a\\dev' }, { root: 'C:\\flat' }, { root: 'C:\\gone' }, null, { root: 5 }],
    pins: ['C:\\b\\feat-x', 'C:\\A\\'], removed: ['C:\\gone'],
  };
  assert.deepStrictEqual(cleanupProjects(record, projectOf, keyOf), [{ key: 'c:\\a', container: 'C:\\a' }, { key: 'c:\\b', container: 'C:\\b' }]);
  assert.deepStrictEqual(cleanupProjects(null, projectOf, keyOf), []);
  assert.deepStrictEqual(cleanupProjects({ projects: [{ root: 'C:\\x' }] }, () => { throw new Error('disk'); }, keyOf), []);
});

test('cleanupSessions: every tab\'s folder, every host\'s, and the doubts; an unverified read with no doubt named is a folderless doubt', () => {
  const tabs = [{ cwd: 'C:\\a\\feat-x' }, { cwd: null }, { cwd: 'C:\\b\\dev' }];
  assert.deepStrictEqual(cleanupSessions({ rows: [{ cwd: 'C:\\a\\feat-y' }, { cwd: 3 }], verified: true, doubts: [] }, tabs),
    { tabs: ['C:\\a\\feat-x', 'C:\\b\\dev'], hosts: { ok: true, rows: ['C:\\a\\feat-y'], doubts: [] } });
  assert.deepStrictEqual(cleanupSessions({ rows: [], verified: false, doubts: [{ cwd: 'C:\\z\\dev' }, { cwd: null }] }, []).hosts.doubts, ['C:\\z\\dev', null]);
  assert.deepStrictEqual(cleanupSessions({ rows: [], verified: false, doubts: [] }, []).hosts.doubts, [null], 'nothing to go on');
  assert.strictEqual(cleanupSessions(null, []).hosts.ok, false, 'no list: the sessions could not be checked');
  assert.strictEqual(cleanupSessions({ verified: true }, []).hosts.ok, false);
});

test('PR #270 tail: liveSessionTabs keeps only a tab record whose host runs or may run; a lane with no session is no session', () => {
  const { liveSessionTabs } = require('../app/worktree-cleanup');
  const rec = (over) => ({ cwd: 'C:\\a\\feat-x', closed: false, started: false, starting: false, ended: false, pending: null, unconfirmed: null, attachBusy: false, ...over });
  const live = (over) => liveSessionTabs([rec(over)]).length === 1;
  assert.strictEqual(live({}), false, 'a lane the strip lists, never started: no session (it was "has a running session")');
  assert.strictEqual(live({ started: true }), true, 'presented, not ended');
  assert.strictEqual(live({ started: true, ended: true }), false, 'its host refused: ended');
  assert.strictEqual(live({ starting: true }), true, 'a start in flight');
  assert.strictEqual(live({ pending: { port: 7 } }), true, 'a spawned host that has not answered yet may still come up');
  assert.strictEqual(live({ unconfirmed: { port: 7 } }), true, 'a host given up on may still be running');
  assert.strictEqual(live({ attachBusy: true }), true, 'the port walk may still find a host');
  assert.strictEqual(live({ started: true, closed: true }), false, 'a closed record');
  assert.strictEqual(live({ error: 'start failed' }), false, 'a failed start with nothing pending');
  assert.deepStrictEqual(liveSessionTabs(null), []);
  assert.deepStrictEqual(liveSessionTabs([null, 3, rec({ started: true })]).length, 1);
});

test('main wires the cleanup: the record\'s containers, fresh sessions, the real removers, and in a probe ONLY the temp folder', () => {
  const MAIN = require('./main-source').mainOnly({ strip: true });
  assert.match(MAIN, /const worktreeCleanup = createWorktreeCleanup\(\{/);
  assert.match(MAIN, /projects: \(\) => cleanupProjects\(homeRecord\.readFresh\(\), homePaths\.projectOf, normPath\),/);
  assert.match(MAIN, /list: \(container\) => listProjectWorktrees\(container\),/);
  assert.match(MAIN, /facts: \(row, dev\) => readWorktreeFacts\(\{ path: row\.path, branch: row\.branch, dev \}\),/);
  // every tab of every window, and a host list read AFTER the ask (never the tray's read in flight)
  // ... only the tab records whose host runs or may run (PR #270 tail: every lane of an open window has a record)
  assert.match(MAIN, /sessions: async \(\) => cleanupSessions\(await sharedBackground\.refresh\(\{ fresh: true \}\)\.catch\(\(\) => null\), liveSessionTabs\(registry\.list\(\)\.flatMap\(\(p\) => \(p\.tabShell \? p\.tabShell\.snapshot\(\)\.tabs : \[\]\)\)\)\),/);
  assert.match(MAIN, /remove: \(p\) => cleanupOps\.remove\(\{ path: p \}\),/);
  // PR #270 Dexter 1-3, Miguel B1: an idle spike goes through the skill's guards (host/remove-idle-spike.ps1) and the removal gate
  assert.match(MAIN, /removeSpike: \(o\) => cleanupOps\.removeSpike\(\{ path: o\.path, branch: o\.branch \}\),/);
  assert.doesNotMatch(MAIN, /removeSpikeWorktree/, 'never a plain git worktree remove');
  // any probe or headless switch (PR #270 Dexter 12) fences the cleanup to the temp folder: never a real worktree
  assert.match(MAIN, /allowed: cleanupFence\(process\.env, os\.tmpdir\(\), normPath\),/);
  assert.doesNotMatch(MAIN, /allowed: PROBE_PORT/);
  assert.match(MAIN, /cleanup: worktreeCleanup,/);
  // Dexter N3: the folders that hold the running app are never removed
  assert.match(MAIN, /ownFolders: \(\) => \[app\.getAppPath\(\), __dirname, path\.dirname\(process\.execPath\)\],/);
  // Miguel G5: the kept spikes are trimmed to those that still exist
  assert.match(MAIN, /pruneKeep: \(keys, containers\) => uiStore\.update\(CLEANUP_KEY, \{\}, \(prev\) => \(\{ \.\.\.\(prev && typeof prev === 'object' \? prev : \{\}\), keptSpikes: keepOnly\(prev && prev\.keptSpikes, keys, containers\) \}\)\),/);
  // PR #270 Dexter 10: sessions are matched to folders with the STRICT real-path key (null on an error, never the spelling)
  assert.match(MAIN, /now: \(\) => Date\.now\(\), keyOf: normPath, matchKeyOf: \(p\) => strictKeyOf\(p\),/);
  // the scan moments (design §3 default): Home shown (its Removed lines go first), a project window opened
  // PR #270 Miguel Y3: the scan runs once Home's forced refresh has landed, so the idle offers use recents read now
  assert.match(MAIN, /function showHome\(\{ hidden = false \} = \{\}\) \{\s*homeWindow\.show\(\{ hidden \}\);\s*worktreeCleanup\.clearRemoved\(\);\s*homeController\.refresh\(\{ force: true \}\)\.catch\(\(\) => \{\}\)\.then\(\(\) => worktreeCleanup\.scan\(\)\)\.catch\(\(\) => \{\}\);\s*\}/);
  assert.match(MAIN, /function windowCreated\(pw\) \{ giveUiFont\(pw\); watchPlayback\(pw\); worktreeCleanup\.scan\(\)\.catch\(\(\) => \{\}\); \}/);
});

test('allowedUnder: only a path inside the folder (the probe\'s scratch folder); anything else, or no folder, is refused', () => {
  const ok = allowedUnder('C:\\Temp\\cc-probe-home-x', keyOf);
  assert.ok(ok('C:\\Temp\\cc-probe-home-x\\alpha\\feat-done'));
  assert.ok(!ok('C:\\Users\\ricar\\VibeCode\\claude-custom\\feat-home-open-cleanup'));
  assert.ok(!ok('C:\\Temp\\cc-probe-home-xy\\alpha\\feat-done'), 'a sibling with a longer name');
  assert.ok(!allowedUnder(null, keyOf)('C:\\Temp\\x'), 'no folder: nothing is allowed');
});
