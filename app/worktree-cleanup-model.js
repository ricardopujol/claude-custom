'use strict';
/**
 * Which worktrees leave the disk (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md W1-W5, §2). Pure: every fact is handed in.
 *
 *   planCleanup({ worktrees, facts, sessions, recents, keep, now, keyOf, idleMs }) -> [{ path, branch, kind, reason?, idleDays? }]
 *     worktrees  host/worktree-list.js tabWorktrees rows, plus `locked` / `prunable` from the porcelain: [{ path, branch, isDev, ... }]
 *     facts      { [keyOf(path)]: { marker, brief, dirty, lastCommitAt } }: the claude-merged.json marker is valid (true), the branch's
 *                CURRENT-<branch>.md brief is still there (true) or archived (false), the count of uncommitted and untracked files,
 *                the last commit's time (ms)
 *     sessions   { tabs: [cwd], hosts: { ok, rows: [cwd], doubts: [cwd | null] } }: every tab of every window, every running host,
 *                and the host list's doubts (app/home-controller.js sessionFacts' rule: a doubt counts against the folder it names)
 *     recents    Claude Code's history rows [{ path, lastUsed }] (host/recent.js): a session in a spike is activity
 *     keep       { [keyOf(path)]: when Keep was pressed } (uiStore)
 *     matchKeyOf a STRICT real-path key for matching sessions to folders (null when the real path could not be read: PR #270
 *                Dexter 10; then the sessions are "could not be checked"); defaults to keyOf
 *   kind
 *     'remove'   finished (W1, W3, W5): merged (the marker), brief archived, nothing unsaved, no session, not locked
 *     'blocked'  finished but something stops the removal: `reason` ("has 1 unsaved file", "has a running session", ...). Never removed.
 *     'spike'    W4: a spike/* worktree with no commit and no Claude session for `idleMs` (14 days): `idleDays`, offered Remove / Keep
 *
 * ONE-SIDED, as host/merged-marker.js: anything not known for sure is "not finished" (no marker, an unreadable brief state) or
 * "blocked" (a count or a session list that could not be read). Never remove on a guess. dev is never a candidate (its flag, and its
 * folder name). The remover (remove-worktree.ps1) checks again under its own lock and refuses on its own; this model only decides
 * what to ask it.
 */

const IDLE_SPIKE_MS = 14 * 86_400_000;
const DAY_MS = 86_400_000;
const isTime = (t) => typeof t === 'number' && Number.isFinite(t) && t > 0;
const isCount = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const listOf = (v) => (Array.isArray(v) ? v : []);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** `p` is the folder itself or inside it, by keyOf (junctions, case, separators); never a sibling with a longer name. */
// as spelled, with no disk call: case and separators folded, a trailing separator dropped (PR #270 Dexter 10 B: a cwd below a
// junction INSIDE the folder is in it by its spelling, whatever its real path)
const spelled = (p) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const under = (k, f) => k === f || k.startsWith(`${f}\\`) || k.startsWith(`${f}/`);
function insideFolder(p, folder, keyOf) {
  if (typeof p !== 'string' || !p || typeof folder !== 'string' || !folder) return false;
  if (under(spelled(p), spelled(folder))) return true;
  let k; let f;
  try { k = keyOf(p); f = keyOf(folder); } catch { return false; }
  if (typeof k !== 'string' || typeof f !== 'string' || !k || !f) return false;
  return under(k, f);
}
// a path whose real key could not be made (PR #270 Dexter 10 A: an EPERM on the junction spelling): it could be inside anything
const unkeyed = (p, keyOf) => { try { const k = keyOf(p); return typeof k !== 'string' || !k; } catch { return true; } };

/** The reasons that stop a removal, in this order; [] when nothing does. */
function blockersOf({ dirty, running, sessionsKnown, locked } = {}) {
  const out = [];
  if (locked === true) out.push('is locked');
  if (!isCount(dirty)) out.push('could not be checked for unsaved files');
  else if (dirty > 0) out.push(`has ${plural(dirty, 'unsaved file')}`);
  if (sessionsKnown !== true) out.push('its sessions could not be checked');
  else if (running === true) out.push('has a running session');
  return out;
}

function sessionsState(sessions, path, keyOf) {
  const s = sessions && typeof sessions === 'object' ? sessions : null;
  const hosts = s && s.hosts && typeof s.hosts === 'object' ? s.hosts : null;
  const doubts = hosts ? listOf(hosts.doubts) : [];
  // a host list that could not be read, or a doubt that names no folder, could be about this one
  const cwds = s ? [...listOf(s.tabs), ...(hosts ? listOf(hosts.rows) : []), ...doubts].filter((c) => typeof c === 'string' && c) : [];
  // ...and a session folder, or this folder, whose real key could not be made, and that is not inside it by its spelling
  const known = !!hosts && hosts.ok === true && doubts.every((d) => typeof d === 'string' && d)
    && !unkeyed(path, keyOf) && !cwds.some((c) => unkeyed(c, keyOf) && !insideFolder(c, path, () => null));
  const near = (c) => insideFolder(c, path, keyOf);
  const running = known && (listOf(s.tabs).some(near) || listOf(hosts.rows).some(near) || doubts.some(near));
  return { known, running };
}

// The spike's last activity: the newest of its last commit, its creation (a spike made today on an old base is not idle: PR #270
// Dexter 6 B) and its Claude sessions. ONE-SIDED (Miguel Y3, Dexter 4, 6 A): an unknown commit time, creation time or recents list
// (null: never read, a read that failed, a list cut short) is null, never "no activity", and null offers nothing.
function lastActive(path, f, recents, keyOf) {
  if (!isTime(f.lastCommitAt) || !isTime(f.createdAt) || !Array.isArray(recents)) return null;
  let t = Math.max(f.lastCommitAt, f.createdAt);
  for (const r of recents) {
    if (!r || !isTime(r.lastUsed) || !insideFolder(r.path, path, keyOf)) continue;
    t = t === null ? r.lastUsed : Math.max(t, r.lastUsed);
  }
  return t;
}

// a row's folder key, or null (no path, or a key that cannot be made)
function rowKey(w, keyOf) {
  if (!w || typeof w.path !== 'string' || !w.path) return null;
  try { const k = keyOf(w.path); return k === undefined ? null : k; } catch { return null; }
}

/**
 * Every row of `rows` at folder `p`, by key (PR #270 tail Dexter F3). A re-check plans on THESE rows, never on one picked from them,
 * so planCleanup's "named twice" rule holds in the re-check as in the scan. [] when `p` cannot be keyed.
 */
function rowsAt(rows, p, keyOf) {
  let k;
  try { k = keyOf(p); } catch { k = null; }
  if (k === null || k === undefined) return [];
  return listOf(rows).filter((w) => rowKey(w, keyOf) === k);
}

function planCleanup({ worktrees, facts, sessions, recents, keep, now, keyOf, matchKeyOf = keyOf, idleMs = IDLE_SPIKE_MS } = {}) {
  const out = [];
  const fs = facts && typeof facts === 'object' ? facts : {};
  const kept = keep && typeof keep === 'object' ? keep : {};
  // A folder the list names more than once (once as dev, or with two branches) is not known: nothing is planned for it. Its facts
  // are keyed by folder, so they could belong to either row. (Found by the planning property test, seed -1845897333.)
  const seen = new Map();
  for (const w of listOf(worktrees)) {
    const k = rowKey(w, keyOf);
    if (k !== null) seen.set(k, (seen.get(k) || 0) + 1);
  }
  for (const w of listOf(worktrees)) {
    if (!w || typeof w.path !== 'string' || !w.path || typeof w.branch !== 'string' || !w.branch) continue;
    if (w.isDev === true || /[\\/]dev[\\/]?$/i.test(w.path) || w.prunable === true) continue;   // dev is never a candidate
    let key;
    try { key = keyOf(w.path); } catch { key = null; }
    if (key !== null && seen.get(key) > 1) continue;
    const f = key !== null && fs[key] && typeof fs[key] === 'object' ? fs[key] : null;
    if (!f) continue;
    if (f.marker === true) {
      if (f.brief !== false) continue;                     // W3: a kept brief means more work on it (or it could not be told)
      const { known, running } = sessionsState(sessions, w.path, matchKeyOf);
      const reasons = blockersOf({ dirty: f.dirty, running, sessionsKnown: known, locked: w.locked });
      out.push(reasons.length === 0 ? { path: w.path, branch: w.branch, kind: 'remove' }
        : { path: w.path, branch: w.branch, kind: 'blocked', reason: reasons[0] });
      continue;
    }
    if (!w.branch.startsWith('spike/') || !isTime(now)) continue;
    const active = lastActive(w.path, f, recents, keyOf);
    if (active === null || now - active < idleMs) continue;
    const keptAt = kept[key];
    if (isTime(keptAt) && keptAt >= active) continue;      // Keep: hidden until it is active again, then idle again
    out.push({ path: w.path, branch: w.branch, kind: 'spike', idleDays: Math.floor((now - active) / DAY_MS) });
  }
  return out;
}

module.exports = { planCleanup, rowsAt, blockersOf, insideFolder, sessionsState, IDLE_SPIKE_MS };
