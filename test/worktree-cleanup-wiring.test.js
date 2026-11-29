'use strict';
/**
 * The pure helpers main wires app/worktree-cleanup.js with: which projects a scan covers, the sessions' shape, and the probe's folder
 * guard. Fakes only.
 */
const test = require('node:test');
const assert = require('node:assert');
const { cleanupProjects, cleanupSessions, allowedUnder } = require('../app/worktree-cleanup');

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

test('main wires the cleanup: the record\'s containers, fresh sessions, the real removers, and in a probe ONLY the temp folder', () => {
  const MAIN = require('./main-source').mainOnly({ strip: true });
  assert.match(MAIN, /const worktreeCleanup = createWorktreeCleanup\(\{/);
  assert.match(MAIN, /projects: \(\) => cleanupProjects\(homeRecord\.readFresh\(\), homePaths\.projectOf, normPath\),/);
  assert.match(MAIN, /list: \(container\) => listProjectWorktrees\(container\),/);
  assert.match(MAIN, /facts: \(row, dev\) => readWorktreeFacts\(\{ path: row\.path, branch: row\.branch, dev \}\),/);
  // every tab of every window, and a host list read AFTER the ask (never the tray's read in flight)
  assert.match(MAIN, /sessions: async \(\) => cleanupSessions\(await sharedBackground\.refresh\(\{ fresh: true \}\)\.catch\(\(\) => null\), registry\.list\(\)\.flatMap\(\(p\) => \(p\.tabShell \? p\.tabShell\.snapshot\(\)\.tabs : \[\]\)\)\),/);
  assert.match(MAIN, /remove: \(p\) => cleanupOps\.remove\(\{ path: p \}\),/);
  // PR #270 Dexter 1-3, Miguel B1: an idle spike goes through the skill's guards (host/remove-idle-spike.ps1) and the removal gate
  assert.match(MAIN, /removeSpike: \(o\) => cleanupOps\.removeSpike\(\{ path: o\.path, branch: o\.branch \}\),/);
  assert.doesNotMatch(MAIN, /removeSpikeWorktree/, 'never a plain git worktree remove');
  // a probe (PROBE_PORT) may clean nothing outside the temp folder: never a real worktree
  assert.match(MAIN, /allowed: PROBE_PORT \? allowedUnder\(os\.tmpdir\(\), normPath\) : \(\) => true,/);
  assert.match(MAIN, /cleanup: worktreeCleanup,/);
  // the scan moments (design §3 default): Home shown (its Removed lines go first), a project window opened
  assert.match(MAIN, /function showHome\(\{ hidden = false \} = \{\}\) \{\s*homeWindow\.show\(\{ hidden \}\);\s*homeController\.refresh\(\{ force: true \}\)\.catch\(\(\) => \{\}\);\s*worktreeCleanup\.clearRemoved\(\);\s*worktreeCleanup\.scan\(\)\.catch\(\(\) => \{\}\);\s*\}/);
  assert.match(MAIN, /function windowCreated\(pw\) \{ giveUiFont\(pw\); watchPlayback\(pw\); worktreeCleanup\.scan\(\)\.catch\(\(\) => \{\}\); \}/);
});

test('allowedUnder: only a path inside the folder (the probe\'s scratch folder); anything else, or no folder, is refused', () => {
  const ok = allowedUnder('C:\\Temp\\cc-probe-home-x', keyOf);
  assert.ok(ok('C:\\Temp\\cc-probe-home-x\\alpha\\feat-done'));
  assert.ok(!ok('C:\\Users\\ricar\\VibeCode\\claude-custom\\feat-home-open-cleanup'));
  assert.ok(!ok('C:\\Temp\\cc-probe-home-xy\\alpha\\feat-done'), 'a sibling with a longer name');
  assert.ok(!allowedUnder(null, keyOf)('C:\\Temp\\x'), 'no folder: nothing is allowed');
});
