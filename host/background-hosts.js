'use strict';
/**
 * Every running claude-custom host, from every build, for the strip's ▾ menu
 * (Windowless sessions PR 2; the 2026-09-25 #19 design). A host is detached on
 * purpose, so it outlives its window; this is how a person finds one again.
 *
 *   listBackgroundHosts({ ownInstall }, deps) -> { rows, verified, doubts }
 *   rows: { install, build, own, port, pid, cwd, startedAt, processStartedAt, exact, windows }
 *
 * Read from each build's identity files (`<install>/.harness/hosts/<port>.json`,
 * host/host-identity.js). A file outlives its host, and Windows reuses pids, so
 * a file is only a claim. A row is shown only once it is PROVEN, two ways:
 *
 *   exact  the file carries the host's OS start time (`processStartedAt`,
 *          written since PR 2) and the live pid's OS start time is that one.
 *          No clock is involved, so nothing can fake it.
 *   wall   an older build's file has no start time: the pid is alive and the
 *          OS says it started no later than the file was written (`startedAt`,
 *          Date.now()). True while the clock never steps back -- and only then
 *          (Dexter, PR 2 F1: set it back an hour and a process that took a dead
 *          host's pid "started before the write"). So a wall-proven row is
 *          `exact: false`, and host/stop-holder.js stopHost never kills one by
 *          pid: it is stopped only by its own token-checked controls, which an
 *          impostor can't answer. The reverse clock step can drop a live old
 *          host from the list (F4); that only hides, never stops.
 *
 * An unproven file is never displayed (dead or reused), never deleted either.
 * `processStartedAt` is the OS start time read here: a later stop re-proves
 * the pid against exactly that, as PR 1 did with a lock's.
 *
 * ONE ROW PER PID (Miguel Y3, Dexter F3). A copied build folder carries the
 * live host's file too, and which build wrote it can't be told: shown once,
 * and `own` only when every file naming it is this build's -- Open is never
 * offered on a guess.
 *
 * `verified: false` means some host may be missing: the OS couldn't be asked,
 * a live pid's start time couldn't be read (unless it runs in another Windows
 * session: a reused pid, #240), or an install couldn't be listed.
 * `windows` is the OS's count (host/window-count.js), null when it couldn't
 * tell -- NEVER 0 for "unknown".
 *
 * deps: installs() -> [path], identities(install) -> [{ port, parsed }],
 *       startTimes(pids) -> Map|null, windowCounts([{pid, port}]) -> Map|null,
 *       sessions(pids) -> { own, of: Map }|null (optional; without it, every unreadable start stays a doubt)
 */

const fs = require('fs');
const path = require('path');
const { samePath } = require('./project-layout');

const validPid = n => Number.isInteger(n) && n > 0;
const validPort = n => Number.isInteger(n) && n > 0 && n < 65536;
const FILETIME_EPOCH_MS = 11644473600000n;   // 1601-01-01 to 1970-01-01

/** A FILETIME string (100 ns ticks since 1601, UTC) as epoch ms, or null. */
function filetimeToMs(ft) {
  if (typeof ft !== 'string' || !/^\d+$/.test(ft)) return null;
  return Number(BigInt(ft) / 10000n - FILETIME_EPOCH_MS);
}

// The identity's claim, or null when it can't even be a claim.
function claimOf(install, port, parsed) {
  if (!validPort(port)) return null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (typeof parsed.cwd !== 'string' || !parsed.cwd.trim()) return null;
  if (!validPid(parsed.pid)) return null;
  if (parsed.port !== port) return null;               // moved or hand-edited
  if (typeof parsed.startedAt !== 'number' || !Number.isFinite(parsed.startedAt)) return null;
  // Present but not a FILETIME is no proof of anything: dropped, not downgraded.
  const exactStart = parsed.processStartedAt;
  if (exactStart !== undefined && filetimeToMs(exactStart) === null) return null;
  const claudePid = validPid(parsed.claudePid) ? parsed.claudePid : null;
  const claim = { install, port, pid: parsed.pid, cwd: parsed.cwd, startedAt: parsed.startedAt, exactStart, claudePid };
  // #81: a tab's read-only side session; only a real true, and only then does the row carry it.
  if (parsed.side === true) claim.side = true;
  if (parsed.kind === 'shell') claim.kind = 'shell';
  return claim;
}

/**
 * The image names (lower case, no `.exe`) a host of ours can run as: it is spawned with the window process's own
 * `process.execPath` (app/project-window.js spawnHost), so node, electron, that exe's own name, and the names a packaged
 * build would take from package.json (`productName`, `name`).
 */
function hostImageNames({ execPath = process.execPath, pkg = {} } = {}) {
  const names = new Set(['node', 'electron']);
  const add = (s) => { if (typeof s === 'string' && s.trim()) names.add(s.trim().toLowerCase()); };
  if (typeof execPath === 'string') add(path.win32.basename(execPath).replace(/\.exe$/i, ''));
  if (pkg && typeof pkg === 'object') { add(pkg.productName); add(pkg.name); }
  return names;
}

/**
 * The claims whose live pid had an unreadable start that are STILL doubts (#240). Measured 2026-12-06: a dead dev host's
 * pid 2552, now a svchost in session 0 with an unreadable start, kept every read unverified for the whole boot.
 * A drop needs TWO facts (PR #272 Dexter M1): the pid runs in another Windows session than ours, AND its image is one a
 * host of ours can never be. Another session alone is not enough: a host started elevated or as SYSTEM (a scheduled task)
 * runs in session 0 with an unreadable start, and dropping it made `--stop` say nobody serves while it ran.
 * Anything it can't tell (no `deps.sessions` or `deps.hostImages`, a failed or thrown query, a session that isn't an
 * integer, an image that isn't a non-empty string) keeps the doubt. A pid ABSENT from `of` stays a doubt on purpose
 * (PR #272 Miguel G2): it exited between the two queries, or the query missed it; "not running" is startTimes' word only.
 * GAP LEFT (Miguel Y3): an elevated host of ours in another session whose image name can't be read stays a doubt, which
 * is safe; one named outside the set (a renamed exe not in package.json) would be dropped.
 *   deps.sessions(pids) -> { own: int, of: Map pid -> int, names: Map pid -> string } | null   (proc-start sessionIds)
 *   deps.hostImages     -> Set of lower-case image names (hostImageNames)
 */
async function notReusedElsewhere(unreadable, deps) {
  if (unreadable.length === 0 || typeof deps.sessions !== 'function') return unreadable;
  const ours = deps.hostImages;
  if (!(ours instanceof Set) || ours.size === 0) return unreadable;
  let s;
  try { s = await deps.sessions([...new Set(unreadable.map(c => c.pid))]); } catch { return unreadable; }
  if (!s || !Number.isInteger(s.own) || !(s.of instanceof Map) || !(s.names instanceof Map)) return unreadable;
  return unreadable.filter((c) => {
    const sid = s.of.get(c.pid);
    const name = s.names.get(c.pid);
    const otherSession = Number.isInteger(sid) && sid !== s.own;
    const neverOurs = typeof name === 'string' && name.trim() !== '' && !ours.has(name.trim().toLowerCase());
    return !(otherSession && neverOurs);
  });
}

async function listBackgroundHosts({ ownInstall } = {}, deps = {}) {
  // What it couldn't check, by folder (null: an install it couldn't list, which
  // could be serving anything). `verified` is "no doubts"; a caller asking about
  // one folder (host/stop-folder.js, PR 3) weighs only the doubts that touch it.
  const doubts = [];
  const claims = [];
  // A file it can't use (Dexter, PR #83 F3) is a doubt, naming the file so
  // someone can clear it (R2-2) -- but only when it could be a live host's:
  //   - one it can't READ (locked, denied): about any folder;
  //   - one that reads but isn't a claim: about its folder, while its pid runs.
  // A file that won't parse, or names no pid, is junk: identities are written
  // atomically (tmp + rename), so it's never a host mid-write, and junk that
  // never goes away must not block every --stop forever (R2-2).
  const unusable = [];
  let installs;
  try { installs = deps.installs(); } catch { installs = [ownInstall]; doubts.push({ install: null, cwd: null }); }
  for (const install of installs) {
    let entries;
    try { entries = deps.identities(install); } catch { doubts.push({ install, cwd: null }); continue; }
    for (const { port, parsed, unreadable } of entries) {
      const file = path.join(hostsDir(install), `${port}.json`);
      if (unreadable === true) { doubts.push({ install, cwd: null, file }); continue; }
      const c = claimOf(install, port, parsed);
      if (c) { claims.push(c); continue; }
      const named = parsed && typeof parsed === 'object' && !Array.isArray(parsed);
      if (!named || !validPid(parsed.pid)) continue;                       // junk
      unusable.push({ install, file, pid: parsed.pid,
        cwd: typeof parsed.cwd === 'string' && parsed.cwd.trim() ? parsed.cwd : null });
    }
  }
  if (claims.length === 0 && unusable.length === 0) return { rows: [], verified: doubts.length === 0, doubts };

  const pids = new Set([...claims.map(c => c.pid), ...unusable.map(u => u.pid)]);
  const starts = await deps.startTimes([...pids]);
  if (starts === null) {
    const all = [...claims.map(c => ({ install: c.install, cwd: c.cwd })),
      ...unusable.map(u => ({ install: u.install, cwd: u.cwd, file: u.file }))];
    return { rows: [], verified: false, doubts: [...doubts, ...all] };
  }
  for (const u of unusable) {
    if (starts.has(u.pid)) doubts.push({ install: u.install, cwd: u.cwd, file: u.file });
  }

  const byPid = new Map();
  const unreadableStart = [];
  for (const c of claims) {
    if (!starts.has(c.pid)) continue;                  // not running
    const os = starts.get(c.pid);
    const osMs = filetimeToMs(os);
    if (osMs === null) { unreadableStart.push(c); continue; }    // running, start unreadable: settled below
    const exact = c.exactStart !== undefined;
    if (exact ? os !== c.exactStart : osMs > c.startedAt) continue;   // a reused pid
    const own = samePath(c.install, ownInstall);
    const seen = byPid.get(c.pid);
    if (!seen) { byPid.set(c.pid, { ...c, processStartedAt: os, exact, own }); continue; }
    // The newest file speaks for it; own only if every file is this build's.
    const keep = c.startedAt > seen.startedAt ? { ...c, processStartedAt: os, exact } : seen;
    byPid.set(c.pid, { ...keep, own: seen.own && own });
  }
  const proven = [...byPid.values()];
  // Both are a powershell.exe run: in parallel (PR #272 Miguel Y1), and the window count only for proven hosts.
  const [stillDoubts, counts] = await Promise.all([
    notReusedElsewhere(unreadableStart, deps),
    proven.length === 0 ? null : deps.windowCounts(proven.map(c => ({ pid: c.pid, port: c.port }))),
  ]);
  doubts.push(...stillDoubts.map(c => ({ install: c.install, cwd: c.cwd })));
  if (proven.length === 0) return { rows: [], verified: doubts.length === 0, doubts };

  const windowsOf = (pid) => {
    const n = counts ? counts.get(pid) : null;
    return Number.isInteger(n) && n >= 0 ? n : null;
  };

  const rows = proven.map(c => ({
    install: c.install,
    build: path.basename(c.install),
    own: c.own,
    port: c.port,
    pid: c.pid,
    cwd: c.cwd,
    claudePid: c.claudePid,
    startedAt: c.startedAt,
    processStartedAt: c.processStartedAt,
    exact: c.exact,
    windows: windowsOf(c.pid),
    ...(c.side === true ? { side: true } : {}),
    ...(c.kind === 'shell' ? { kind: 'shell' } : {}),
  }));
  // This build's own first (they can be opened), then newest first.
  rows.sort((a, b) => (b.own - a.own) || (b.startedAt - a.startedAt));
  return { rows, verified: doubts.length === 0, doubts };
}

const hostsDir = install => path.join(install, '.harness', 'hosts');
// true or false, or null when the stat failed for any reason but "not there" (#236: EBUSY while `git rebase` rewrites it).
const NOT_THERE = new Set(['ENOENT', 'ENOTDIR']);
const statIs = (stat, p, kind) => {
  try { return stat(p)[kind](); } catch (err) { return err && NOT_THERE.has(err.code) ? false : null; }
};

/**
 * This build and every sibling build (the worktree layout puts each branch's
 * checkout beside `dev\`) that has ever run a host. A sibling counts only with
 * `host/host.js` too: a `.harness\hosts` dir alone is not a claude-custom build.
 * A sibling it can't RULE OUT (a stat failed, not "not there": #236, PR #265 Dexter R3-1) is kept: its files are then
 * read and proven like any other's, and a hosts dir that can't be listed is a doubt (identitiesIn throws). Dropping
 * it made a verified list miss a running host. `opts.stat` is for tests.
 * TRADE-OFF (PR #272 Dexter L2): a failure that never goes away (a sibling denied with EPERM, a delete-pending folder,
 * a dangling junction) keeps that sibling, and its hosts dir then can't be listed, so every read stays unverified until
 * someone clears the folder. Chosen on purpose: a permanent doubt is visible; a dropped live host is not.
 */
function installsBeside(ownInstall, { stat = fs.statSync } = {}) {
  const parent = path.dirname(ownInstall);
  // A parent it can't read throws (Dexter, PR #83 F3): the list falls back to
  // this build AND says it couldn't check the rest, rather than look complete.
  const names = fs.readdirSync(parent);
  const found = names
    .map(n => path.join(parent, n))
    .filter(dir => !samePath(dir, ownInstall)
      && statIs(stat, hostsDir(dir), 'isDirectory') !== false
      && statIs(stat, path.join(dir, 'host', 'host.js'), 'isFile') !== false);
  return [ownInstall, ...found];
}

/**
 * `<install>/.harness/hosts/<port>.json`, each parsed (null when half-written
 * or unreadable). Only `<digits>.json` is opened: never a token, never a tmp.
 * No dir is no hosts (a build that never ran one). Any other failure to list
 * it throws, which the list reads as unverified.
 */
function identitiesIn(install) {
  const dir = hostsDir(install);
  let names;
  try { names = fs.readdirSync(dir); } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
  return names
    .filter(n => /^\d+\.json$/.test(n))
    .map((n) => {
      const port = Number(n.slice(0, -'.json'.length));
      let text;
      // Can't READ it (locked, denied): it may be a live host's (R2-2).
      try { text = fs.readFileSync(path.join(dir, n), 'utf8'); } catch { return { port, parsed: null, unreadable: true }; }
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      return { port, parsed };
    });
}

/**
 * The list without the row of one host, matched by pid, port AND the OS start it was proven by (a reused pid is another host):
 * for a list kept after that host was stopped (host/shared-read.js forget, PR #267 Dexter 2). A new list; the one given is unchanged.
 * Anything that is no list, or a row that names no proven host, gives the list back as it was.
 */
function withoutHost(list, row) {
  if (!list || typeof list !== 'object' || !Array.isArray(list.rows)) return list;
  if (!row || !validPid(row.pid) || !validPort(row.port) || typeof row.processStartedAt !== 'string') return list;
  const same = r => r && r.pid === row.pid && r.port === row.port && r.processStartedAt === row.processStartedAt;
  return { ...list, rows: list.rows.filter(r => !same(r)) };
}

module.exports = { listBackgroundHosts, filetimeToMs, installsBeside, identitiesIn, withoutHost, hostImageNames };
