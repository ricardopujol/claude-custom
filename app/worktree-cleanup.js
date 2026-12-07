'use strict';
/**
 * W-PR2's effects (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md W1-W5, §2): finished worktrees leave the disk by themselves, blocked
 * ones are listed with their reason, idle spikes are offered Remove / Keep. The decisions are app/worktree-cleanup-model.js's; this
 * reads the facts, calls the removers, and keeps each project's lines for Home's card. No Electron: main hands in every fact and
 * effect, so no test here can reach a real worktree.
 *
 *   createWorktreeCleanup(deps) -> { scan(), linesFor(key), clearRemoved(), spike(key, path, action) }
 *     scan()          every project main lists (the Home record's containers): its worktrees, their facts, one plan; then each
 *                     finished worktree, ONE AT A TIME, is checked AGAIN (its facts and every session, read fresh) and only then
 *                     handed to the remover (remove-worktree.ps1, which checks again under its own lock). A scan asked while one
 *                     runs runs once more after it. A project whose worktree list could not be read keeps its lines.
 *     linesFor(key)   { removed: [text], blocked: [text], spikes: [{ branch, path, idleDays, text }] } | null
 *     clearRemoved()  the "Removed ..." lines go (Home shown again: the design's default); blocked lines and spikes stay
 *     spike(key, path, 'keep' | 'remove')
 *                     only a spike this project is offering, by its exact path. keep: remembered (setKeep), the offer goes.
 *                     remove: the folder listed and planned AGAIN (the same branch, still idle: PR #270 Dexter 5), unsaved files
 *                     and sessions checked, then its folder only, through the skill's guards (removeSpike: host/worktree-ops.js
 *                     removeSpike, host/remove-idle-spike.ps1: directory links unlinked first, ignored files and nested worktrees
 *                     refused, the folder-in-use check under the folder's lock; the branch stays: PR #270 Dexter 1-3, Miguel B1)
 *
 * NEVER: a dev folder (the model's flag and name rule, and again here), a path `allowed()` refuses (in a probe, main allows nothing
 * outside the temp folder: PR #270 Miguel G2), two removals at once (one chain here, and host/worktree-ops.js's process-wide gate for
 * every remover), a removal on facts older than the removal.
 *
 * deps: projects() -> [{ key, container }], list(container) -> Promise<rows | null> (host/worktree-facts.js listProjectWorktrees),
 * facts(row, dev) -> Promise<facts> (readWorktreeFacts), sessions() -> Promise<{ tabs, hosts }>, recents() -> rows, keep() -> {},
 * setKeep(key, at), remove(path, { precheck }) -> Promise<host/worktree-ops.js parseRemove's answer, or { ok: false, precheck: reason }>,
 * removeSpike({ dev, path, branch, precheck }) -> Promise<{ ok }> (precheck: the last session look, run inside the removal gate),
 * allowed(path) -> bool, now(), keyOf, log, onChange(); optional matchKeyOf, pruneKeep(spikeKeys) (Miguel G5), plan (the model; a
 * test seam).
 */

const path = require('path');
const { planCleanup: planModel, rowsAt, blockersOf, sessionsState, insideFolder } = require('./worktree-cleanup-model');
const tabLanes = require('./tab-lanes');     // isOccupied: the Lanes menu's own "an agent writes here" rule (PR #270 tail R1)

const isDevPath = (p) => typeof p !== 'string' || /[\\/]dev[\\/]?$/i.test(p);
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

function createWorktreeCleanup(deps) {
  const { projects, list, facts, sessions, recents, keep, setKeep, remove, removeSpike, allowed, now, keyOf } = deps;
  const log = deps.log || (() => {});
  // PR #270 Dexter 10: the STRICT key that matches sessions to folders (host/worktree-facts.js strictKeyOf); keyOf by default
  const matchKeyOf = typeof deps.matchKeyOf === 'function' ? deps.matchKeyOf : keyOf;
  // PR #270 Dexter N3: a folder that holds the RUNNING Jiandu (main's ownFolders: its app path, its code, its exe) is never removed,
  // whatever the process's working folder is; a list that cannot be read holds everything
  const holdsJiandu = (folder) => {
    let own;
    try { own = typeof deps.ownFolders === 'function' ? deps.ownFolders() : []; } catch { return true; }
    if (!Array.isArray(own)) return true;
    return own.some((o) => typeof o === 'string' && o && insideFolder(o, folder, matchKeyOf));
  };
  // the model (app/worktree-cleanup-model.js); a test hands in a wrong one to prove the guards below hold on their own
  const planCleanup = typeof deps.plan === 'function' ? deps.plan : planModel;
  const changed = () => { try { deps.onChange(); } catch (err) { log(`[main] cleanup: onChange threw: ${err && err.message}`); } };
  const lines = new Map();      // project key -> { blocked, spikes }: what the LAST scan of that project found
  // PR #270 Dexter 9, Miguel G6: the "Removed ..." lines live on their own, written when a removal succeeds. A scan never copies
  // them (so clearRemoved() during a scan cannot bring old ones back) and a line never repeats.
  const removedLines = new Map(); // project key -> [text]
  const pending = new Set();      // keyOf(spike path) with a Remove or Keep running (Miguel Y2): one action per spike at a time
  // PR #270 Dexter N4: each spike removal gets a number; a scan notes the last one when it lists, and drops the offers of spikes
  // removed after that (its list is older than the removal)
  let removals = 0;
  const removedAt = new Map();    // keyOf(spike path) -> the removal's number
  let scanning = null;
  let again = false;
  let chain = Promise.resolve(); // EVERY removal goes through it: never two at once

  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const addRemoved = (key, text) => {
    const list = removedLines.get(key) || [];
    if (!list.includes(text)) list.push(text);
    removedLines.set(key, list);
  };
  // a recents list that is not known (null, a throw, any other shape) is null: the model offers no spike on it (PR #270 Miguel Y3)
  const safeRecents = () => { try { const r = recents(); return Array.isArray(r) ? r : null; } catch { return null; } };
  const safeKeep = () => { try { const k = keep(); return k && typeof k === 'object' ? k : {}; } catch { return {}; } };
  const readSessions = async () => { try { return await sessions(); } catch { return null; } };
  const readFacts = async (r, dev) => { try { return await facts(r, dev); } catch { return null; } };

  // one worktree's plan, on facts and sessions read NOW. `same` is EVERY row of the list at r's folder (rowsAt), so the model's
  // "named twice" rule holds here as in the scan (PR #270 tail Dexter F3): two rows plan nothing.
  async function freshPlan(r, dev, same) {
    const [f, s] = await Promise.all([readFacts(r, dev), readSessions()]);
    const key = keyOf(r.path);
    const plan = planCleanup({ worktrees: same, facts: f ? { [key]: f } : {}, sessions: s, recents: safeRecents(), keep: safeKeep(), now: now(), keyOf, matchKeyOf });
    return { plan: plan.find((x) => x && x.path === r.path) || null, f, s };
  }

  // PR #270 tail R2: the last look, run by host/worktree-ops.js INSIDE the removal gate (after an earlier removal, before the script):
  // the sessions (and the occupancy marks) read again, so a session started after the plan read them refuses the removal. A reason
  // ("has a running session", "its sessions could not be checked") or null.
  const lastLook = (p) => async () => {
    const s = await readSessions();
    const { known, running } = sessionsState(s, p, matchKeyOf);
    return blockersOf({ dirty: 0, running, sessionsKnown: known, locked: false })[0] || null;
  };

  async function removeOne(r, dev, out, key, rows) {
    const { plan } = await freshPlan(r, dev, rowsAt(rows, r.path, keyOf));
    if (!plan || plan.kind !== 'remove') {
      if (plan && plan.kind === 'blocked') out.blocked.push(`${r.branch} is merged but ${plan.reason}.`);
      return;
    }
    let ok = false;
    try { ok = allowed(r.path) === true; } catch { ok = false; }
    if (holdsJiandu(r.path)) {
      out.blocked.push(`${r.branch} is merged but was not removed: it holds the running Jiandu.`);
      return;
    }
    if (!ok || isDevPath(r.path)) {
      out.blocked.push(`${r.branch} is merged but was not removed: it is outside the folders this Jiandu may clean.`);
      return;
    }
    let res;
    try { res = await remove(r.path, { precheck: lastLook(r.path) }); } catch (err) { res = { ok: false, error: String((err && err.message) || err) }; }
    if (res && typeof res.precheck === 'string' && res.precheck) {
      out.blocked.push(`${r.branch} is merged but ${res.precheck}.`);
      log(`[main] cleanup: ${r.path} not removed: ${res.precheck} (the last look, inside the removal gate)`);
      return;
    }
    if (res && res.ok === true) {
      // "already removed": another remover got there first; this one removed nothing, so it says nothing (Miguel G6)
      if (res.already !== true) addRemoved(key, `Removed ${r.branch}: merged, nothing unsaved.`);
      log(`[main] cleanup: ${res.already === true ? 'already removed' : 'removed'} ${r.path} (${r.branch})`);
      return;
    }
    const why = res && typeof res.reason === 'string' && res.reason ? res.reason : res && typeof res.error === 'string' && res.error ? res.error : 'the remover gave no answer';
    out.blocked.push(sentence(`${r.branch} is merged but was not removed: ${why.replace(/\.+$/, '')}`));
    log(`[main] cleanup: ${r.path} not removed: ${why}`);
  }

  async function scanProject(p, sessionsOnce, seen) {
    const listedAfter = removals;
    const rows = await Promise.resolve().then(() => list(p.container)).catch(() => null);
    if (!Array.isArray(rows)) return;
    seen.read.add(keyOf(p.container));
    for (const r of rows) if (r && typeof r.branch === 'string' && r.branch.startsWith('spike/') && typeof r.path === 'string') seen.spikes.add(keyOf(r.path));
    const dev = path.join(p.container, 'dev');
    const fs = {};
    for (const r of rows) {
      if (!r || r.isDev === true || isDevPath(r.path) || typeof r.branch !== 'string') continue;
      const f = await readFacts(r, dev);
      if (f) fs[keyOf(r.path)] = f;
    }
    // PR #270 Miguel Y4: the sessions (two powershell.exe runs) are read once per scan, and only when a merged worktree needs them;
    // each removal still reads them fresh right before it
    const s = Object.values(fs).some((f) => f && f.marker === true) ? await sessionsOnce() : null;
    const plan = planCleanup({ worktrees: rows, facts: fs, sessions: s, recents: safeRecents(), keep: safeKeep(), now: now(), keyOf, matchKeyOf });
    const out = { blocked: [], spikes: [] };
    for (const item of plan) {
      if (item.kind === 'blocked') out.blocked.push(`${item.branch} is merged but ${item.reason}.`);
      if (item.kind === 'spike') out.spikes.push({ branch: item.branch, path: item.path, dev, container: p.container, idleDays: item.idleDays, text: `Remove ${item.branch}? (idle ${item.idleDays} day${item.idleDays === 1 ? '' : 's'})` });
    }
    for (const item of plan) {
      if (item.kind !== 'remove') continue;
      const r = rows.find((x) => x.path === item.path);
      await serial(() => removeOne(r, dev, out, p.key, rows));
    }
    out.spikes = out.spikes.filter((x) => !(removedAt.get(keyOf(x.path)) > listedAfter));
    lines.set(p.key, out);
    changed();
  }

  async function runScan() {
    let list0 = [];
    try { list0 = projects(); } catch { list0 = []; }
    let read = null;
    const sessionsOnce = () => { if (!read) read = readSessions(); return read; };
    const seen = { read: new Set(), spikes: new Set() };
    for (const p of Array.isArray(list0) ? list0 : []) {
      if (!p || typeof p.key !== 'string' || typeof p.container !== 'string') continue;
      try { await scanProject(p, sessionsOnce, seen); } catch (err) { seen.read.delete(keyOf(p.container)); log(`[main] cleanup: the scan of ${p.container} failed: ${err && err.message}`); }
    }
    // PR #270 Miguel G5, Dexter N5: a Keep is dropped only when ITS project's list was read in this scan and the spike is gone; a
    // project not scanned this time (unpinned for a while) or whose list failed keeps every Keep
    if (typeof deps.pruneKeep === 'function') { try { deps.pruneKeep([...seen.spikes], [...seen.read]); } catch (err) { log(`[main] cleanup: the kept spikes were not trimmed: ${err && err.message}`); } }
  }

  function scan() {
    if (scanning) { again = true; return scanning; }
    scanning = (async () => {
      do { again = false; await runScan(); } while (again);
    })().finally(() => { scanning = null; });
    return scanning;
  }

  function linesFor(key) {
    const l = lines.get(key);
    const removed = (removedLines.get(key) || []).slice();
    if (!l && removed.length === 0) return null;
    const spikes = l ? l.spikes.map(({ dev, container, ...rest }) => (pending.has(keyOf(rest.path)) ? { ...rest, pending: true } : rest)) : [];
    return { removed, blocked: l ? l.blocked.slice() : [], spikes };
  }

  function clearRemoved() { removedLines.clear(); }

  // the CURRENT offer for this path (a scan may have replaced the project's lines meanwhile: Dexter 9 B), and its removal from them
  const offerOf = (key, p) => { const l = lines.get(key); return l && typeof p === 'string' ? l.spikes.find((x) => x.path === p) || null : null; };
  const dropOffer = (key, p) => { const l = lines.get(key); if (l) l.spikes = l.spikes.filter((x) => x.path !== p); };

  async function spike(key, p, action) {
    if (action !== 'keep' && action !== 'remove') return { ok: false, error: 'no such spike action' };
    const offer = offerOf(key, p);
    if (!offer) return { ok: false, error: 'no such spike offer' };
    // Miguel Y2: one Remove or Keep per spike at a time (a double click, Keep pressed while Remove runs)
    const pk = keyOf(offer.path);
    if (pending.has(pk)) return { ok: false, error: 'a Remove or Keep is already running for it' };
    pending.add(pk);
    changed();
    try {
      if (action === 'keep') {
        try { setKeep(pk, now()); } catch (err) { return { ok: false, error: `the Keep was not saved: ${err && err.message}` }; }
        dropOffer(key, offer.path);
        return { ok: true };
      }
      return await serial(() => removeSpikeNow(key, offer));
    } finally {
      pending.delete(pk);
      changed();
    }
  }

  // PR #270 G3, Miguel N4: a spike refusal is the reason only, about "it": the page says "<branch> was not removed: <reason>.", so the
  // reason names neither the branch, nor the full path, nor "not removed". The log keeps the path.
  async function removeSpikeNow(key, offer) {
    const res = await removeSpikeTry(key, offer);
    if (!res.ok) log(`[main] cleanup: ${offer.path} (${offer.branch}) not removed: ${res.error}`);
    return res;
  }

  async function removeSpikeTry(key, offer) {
    // PR #270 Dexter 5: the offer is as old as the scan that made it. The folder is listed AGAIN (the branch it holds now: another
    // one, or a detached HEAD with commits, is not this spike) and the model planned again on facts read now: still the same idle
    // spike, or nothing is removed. host/remove-idle-spike.ps1 checks the branch once more under the folder's lock.
    const rows = await Promise.resolve().then(() => list(offer.container)).catch(() => null);
    const same = rowsAt(rows, offer.path, keyOf);
    const r = same[0] || null;
    if (!r) return { ok: false, error: 'it is no longer a worktree of this project' };
    const { plan: again, f, s } = await freshPlan(r, offer.dev, same);
    if (!again || again.kind !== 'spike' || r.branch !== offer.branch) return { ok: false, error: 'it is not idle now (it changed since the offer)' };
    const { known, running } = sessionsState(s, offer.path, matchKeyOf);
    const reasons = blockersOf({ dirty: f ? f.dirty : null, running, sessionsKnown: known, locked: false });
    if (reasons.length > 0) return { ok: false, error: reasons[0].startsWith('its ') ? reasons[0] : `it ${reasons[0]}` };
    let ok = false;
    try { ok = allowed(offer.path) === true; } catch { ok = false; }
    if (holdsJiandu(offer.path)) return { ok: false, error: 'it holds the running Jiandu' };
    if (!ok || isDevPath(offer.path)) return { ok: false, error: 'it is outside the folders this Jiandu may clean' };
    let res;
    try { res = await removeSpike({ dev: offer.dev, path: offer.path, branch: offer.branch, precheck: lastLook(offer.path) }); } catch (err) { res = { ok: false, error: String((err && err.message) || err) }; }
    if (res && typeof res.precheck === 'string' && res.precheck) return { ok: false, error: res.precheck.startsWith('its ') ? res.precheck : `it ${res.precheck}` };
    if (!res || res.ok !== true) return { ok: false, error: res && typeof res.error === 'string' && res.error ? res.error : 'the remover gave no reason' };
    dropOffer(key, offer.path);
    removals += 1;
    removedAt.set(keyOf(offer.path), removals);
    if (res.already !== true) addRemoved(key, `Removed ${offer.branch}: idle, nothing unsaved. Its branch stays.`);
    log(`[main] cleanup: removed the idle spike ${offer.path} (${offer.branch}); its branch stays`);
    return { ok: true };
  }

  return { scan, linesFor, clearRemoved, spike };
}

/**
 * The projects a scan covers: the Home record's projects and pins that are worktree containers (projectOf), once each by keyOf,
 * never one Removed from the list, never a flat repo (it has no siblings to clean).
 */
function cleanupProjects(record, projectOf, keyOf) {
  const rec = record && typeof record === 'object' ? record : {};
  const roots = [
    ...(Array.isArray(rec.projects) ? rec.projects : []).map((p) => (p && typeof p === 'object' ? p.root : null)),
    ...(Array.isArray(rec.pins) ? rec.pins : []),
  ].filter((p) => typeof p === 'string' && p);
  const containerOf = (p) => { try { const pr = projectOf(p); return pr && pr.kind === 'container' && typeof pr.root === 'string' ? pr.root : null; } catch { return null; } };
  const removed = new Set((Array.isArray(rec.removed) ? rec.removed : []).filter((p) => typeof p === 'string').map(containerOf).filter(Boolean).map(keyOf));
  const out = [];
  const seen = new Set();
  for (const p of roots) {
    const container = containerOf(p);
    if (!container) continue;
    const key = keyOf(container);
    if (!key || seen.has(key) || removed.has(key)) continue;
    seen.add(key);
    out.push({ key, container });
  }
  return out;
}

/**
 * The sessions the model weighs: every tab's folder, every running host's, and the host list's doubts (a doubt that names no folder
 * is null; an unverified read that names none is one null doubt: nothing to go on). No list at all: the sessions could not be checked.
 */
function cleanupSessions(list, tabs) {
  const cwds = (rows) => (Array.isArray(rows) ? rows : []).map((r) => (r && typeof r.cwd === 'string' && r.cwd ? r.cwd : null)).filter(Boolean);
  const ok = !!list && typeof list === 'object' && Array.isArray(list.rows);
  let doubts = [];
  if (ok && list.verified !== true) {
    const ds = Array.isArray(list.doubts) ? list.doubts : [];
    doubts = ds.length === 0 ? [null] : ds.map((d) => (d && typeof d.cwd === 'string' && d.cwd ? d.cwd : null));
  }
  return { tabs: cwds(tabs), hosts: { ok, rows: ok ? cwds(list.rows) : [], doubts } };
}

/**
 * The tab records that are a session (PR #270 tail, Dexter's unchecked point): app/tab-shell.js keeps a record for EVERY lane git
 * lists, with or without a session, so a record alone is not one. A record counts while its host runs or may run: presented and
 * not ended, a start in flight, a spawned host not answering yet (`pending`), one given up on (`unconfirmed`), or a port walk that
 * may still find one (`attachBusy`). A closed record does not. One-sided: anything that may hold the folder counts.
 */
function liveSessionTabs(records) {
  return (Array.isArray(records) ? records : []).filter((t) => t && typeof t === 'object' && t.closed !== true && (
    (t.started === true && t.ended !== true) || t.starting === true || !!t.pending || !!t.unconfirmed || t.attachBusy === true));
}

/**
 * The session folders of the open windows, from ONE `tabShell.snapshot()` each (PR #270 tail re-check R1): the live tab records
 * (liveSessionTabs), plus every lane an agent WRITES in, by the Lanes menu's own rule (app/tab-lanes.js isOccupied: a builder in
 * feat-x working from dev's session has no record of its own running and no host there, and the remover's busy check cannot see
 * it). An occupied lane is spelled as its record has it, else by its key. Returns `{ cwd }` rows for cleanupSessions.
 */
function sessionTabsOf(snapshots) {
  const out = [];
  for (const snap of Array.isArray(snapshots) ? snapshots : []) {
    if (!snap || typeof snap !== 'object') continue;
    const records = Array.isArray(snap.tabs) ? snap.tabs : [];
    out.push(...liveSessionTabs(records));
    for (const e of Array.isArray(snap.model) ? snap.model : []) {
      if (!e || typeof e !== 'object' || typeof e.key !== 'string' || !e.key || !tabLanes.isOccupied(e)) continue;
      const rec = records.find((t) => t && t.key === e.key && typeof t.cwd === 'string' && t.cwd);
      out.push({ cwd: rec ? rec.cwd : e.key });
    }
  }
  return out;
}

/** The probe's guard: only a path inside `folder` may be cleaned; no folder, nothing. */
function allowedUnder(folder, keyOf) {
  return (p) => typeof folder === 'string' && folder !== '' && insideFolder(p, folder, keyOf);
}

/**
 * The recents the idle offer may trust (PR #270 Miguel Y3): null when none was read, and null when the list is cut at its `limit` and
 * even its oldest row is inside the idle window (a spike's session may be among the rows cut off). Else the list.
 */
function recentsForIdle(list, limit, now, idleMs) {
  if (!Array.isArray(list)) return null;
  // PR #270 Dexter N1 B: a row whose folder could not be told (`approximate`: no cwd line) inside the idle window may be a spike's
  // session that cannot be matched: the list is not known
  if (list.some((r) => r && r.approximate === true && !(typeof r.lastUsed === 'number' && Number.isFinite(r.lastUsed) && now - r.lastUsed >= idleMs))) return null;
  if (list.length < limit) return list;
  const times = list.map((r) => (r && typeof r.lastUsed === 'number' && Number.isFinite(r.lastUsed) ? r.lastUsed : null));
  if (times.some((t) => t === null)) return null;
  return now - Math.min(...times) >= idleMs ? list : null;
}

/**
 * Where the cleanup may remove anything (PR #270 Dexter 12): a run with ANY probe or headless switch (a non-empty
 * CLAUDE_CUSTOM_*PROBE* or CLAUDE_CUSTOM_*SCREENSHOT* variable: the tabs, tray, vault, canvas, one-window and single-instance probes,
 * the screenshot run) may clean nothing outside the temp folder, so a probe on real user data can never reach a real worktree. A run
 * with none may clean anywhere.
 */
const PROBE_SWITCH = /^CLAUDE_CUSTOM_[A-Z0-9_]*(PROBE|SCREENSHOT)[A-Z0-9_]*$/;
function cleanupFence(env, tempDir, keyOf) {
  const e = env && typeof env === 'object' ? env : {};
  const probe = Object.keys(e).some((k) => PROBE_SWITCH.test(k) && typeof e[k] === 'string' && e[k] !== '');
  return probe ? allowedUnder(tempDir, keyOf) : () => true;
}

/**
 * The kept spikes (key -> when Keep was pressed) to keep (PR #270 Miguel G5, Dexter N5): a Keep goes only when its spike's project
 * (a container in `containers`, the projects read in this scan) no longer lists it (`keys`); any other project keeps its Keeps.
 */
function keepOnly(kept, keys, containers) {
  const k = kept && typeof kept === 'object' ? kept : {};
  const live = new Set(Array.isArray(keys) ? keys : []);
  const read = (Array.isArray(containers) ? containers : []).filter((c) => typeof c === 'string' && c);
  const readProject = (key) => read.some((c) => key.startsWith(`${c}\\`) || key.startsWith(`${c}/`));
  return Object.fromEntries(Object.entries(k).filter(([key]) => live.has(key) || !readProject(key)));
}

module.exports = { createWorktreeCleanup, cleanupProjects, cleanupSessions, liveSessionTabs, sessionTabsOf, allowedUnder, recentsForIdle, cleanupFence, keepOnly };
