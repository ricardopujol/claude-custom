'use strict';
/**
 * The decisions behind the tab strip's Lanes menu and its overflow (BACKLOG #139, #141;
 * documentation/DESIGN_TAB_STRIP.md, Ricardo's picks 1B and 2A), as pure functions so they can be tested and
 * property-tested without a window.
 *
 *   1B  A branch tab is on the strip only while its lane has a running session, or it is the selected tab. Every other
 *       lane (not started, merged, closed by hand) is a row in the Lanes menu: placeLanes. A lane an agent works in (#47's
 *       occupancy mark, as tab-shell's model fills it in) keeps its tab too, session or not (#223: 1B had made a builder's
 *       lane a menu row, so its mark was never drawn).
 *   2A  Tabs shrink to MIN_TAB; the ones that still do not fit go to the same menu as "Hidden tabs", shown as +N. The
 *       selected tab, develop and every pinned lane (#167) always stay: splitOverflow, capacityFor.
 *   Pins (#167): a pinned lane is on the strip even when idle (placeLanes) and is never +N (splitOverflow).
 *   Drag to reorder: develop is first and never moves; every other lane has a place in a saved order: applyOrder, moveKey.
 *
 * Entries are the strip model's (app/tab-model.js, as app/tab-shell.js fills them in): `{ key, label, isDev, selected,
 * started, starting, ended, phase, badge, setup, briefing, brief, side, shell, parentKey }`. A side or shell tab (`side` /
 * `shell`, with a `parentKey`) is a companion: it follows its lane and is never a menu row of its own.
 *
 * WRAPPED IN AN IIFE (every plain <script> page shares one global scope). One name leaves it: `tabLanes`.
 */
(function (root) {

/** The narrowest a tab shrinks to (px), and so how many fit: floor(width / MIN_TAB). */
const MIN_TAB = 112;

const isString = s => typeof s === 'string';
const isEntry = e => !!e && typeof e === 'object' && isString(e.key);
const isCompanion = e => e.side === true || e.shell === true;
const MERGED_PHASES = Object.freeze(['finishing', 'kept']);   // tab-shell asks the brief reader about exactly these (PR #276 L2)

/** A session is running, starting, or the tab is being made ready: it keeps its tab. Only real `true`s count. */
function isRunning(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.starting === true) return true;
  if (e.started === true && e.ended !== true) return true;
  if (e.setup && typeof e.setup === 'object' && e.setup.running === true) return true;
  return e.briefing === true;
}

/** A tab holding cross-session messages for approval (#156, tab-model's `messages`: a whole number) needs you too. Strict: no coercion. */
function hasMessages(e) { return !!e && typeof e === 'object' && Number.isInteger(e.messages) && e.messages > 0; }

/** A tab that needs the person (a real needsInput, or messages): under 2A it stays on the strip like the selected one. */
function needsYou(e) {
  return !!e && typeof e === 'object' && (e.needsInput === true || hasMessages(e));
}

/**
 * A pinned lane (BACKLOG #167; documentation/DESIGN_TABS_SESSIONS.md 3.2) is always on the strip, running or not, and is must-keep
 * under overflow (never +N). Only a real `true` on a lane counts; a companion is never pinned.
 */
const isPinned = e => !!e && typeof e === 'object' && e.pinned === true && !isCompanion(e);

// A lane whose folder is going, or failed to go, has something to say on the strip; it can't slip into a menu quietly.
const needsEye = e => e.phase === 'removing' || e.badge === 'warn';

// #223: a lane an agent WRITES in (#47) shows it on its tab, whether or not the lane runs a session of its own. Strict: only a mark
// with at least one tag and a whole number of writers above zero (app/occupancy-display.js tabOccupancy `count`) counts. A mark of
// readers only (#81), null, {} or an empty tag list is nobody here (PR #275 Dexter F7, Miguel Y4).
const isOccupied = e => !!e.occupancy && typeof e.occupancy === 'object' && Array.isArray(e.occupancy.tags) && e.occupancy.tags.length > 0
  && Number.isInteger(e.occupancy.count) && e.occupancy.count > 0;
// The mark is drawn by tab-shell from the WRITERS in the lane only (PR #275 Dexter F4/F7). A merged lane kept on disk stays a Merged
// row whoever is in it (F7: an idle teammate's claim must not bring it back as a tab).
const occupiesStrip = e => isOccupied(e) && !MERGED_PHASES.includes(e.phase);
// On the strip only by an agent's claim: no session of its own, not picked, not pinned, nothing to say (PR #275 Dexter F1, F3).
const claimOnly = e => occupiesStrip(e) && !isRunning(e) && e.selected !== true && !isPinned(e) && !needsEye(e) && e.isDev !== true;

const rowOf = (e, state) => ({ key: e.key, label: isString(e.label) && e.label !== '' ? e.label : e.key, state, closed: false });

/**
 * placeLanes(entries, closedRows) -> { strip: entries[], menu: { develop: row | null, notStarted: row[], merged: row[] } }
 * `closedRows` are the lanes closed by hand (`{ key, label, isDev? }`), which are not entries at all. A row is
 * `{ key, label, state: '' | 'ended' | 'merged' | 'merged, more work' | 'closed', closed }` ('' is a lane with no session
 * yet: #210 dropped its "(not started)"). Every entry is in `strip` or is a menu row, exactly once, except a merged lane
 * whose `brief` is `false` (#210 A: nothing left on it, so it waits for its removal unlisted). `brief` is the shell's
 * brief reader's answer for a merged lane: true, false, or absent/null for "not known" (then listed, as before #210).
 * A closed row never repeats a lane that has an entry. A closed develop (BACKLOG #160) is
 * `menu.develop`, never a Not started row: the menus list it first.
 */
function placeLanes(entries, closedRows) {
  const list = Array.isArray(entries) ? entries.filter(isEntry) : [];
  const hasCompanion = new Set(list.filter(isCompanion).map(e => e.parentKey));
  const onStrip = new Set();
  for (const e of list) {
    if (isCompanion(e)) continue;
    if (e.isDev === true || e.selected === true || isPinned(e) || isRunning(e) || needsEye(e) || occupiesStrip(e) || hasCompanion.has(e.key)) onStrip.add(e.key);
  }
  const strip = [];
  const notStarted = [];
  const merged = [];
  for (const e of list) {
    if (isCompanion(e)) {
      if (onStrip.has(e.parentKey)) strip.push(e);
      continue;
    }
    if (onStrip.has(e.key)) { strip.push(e); continue; }
    if (MERGED_PHASES.includes(e.phase)) {
      // #210 A (Ricardo, 2026-12-06): a merged lane with no brief has nothing left; it waits for its removal, unlisted.
      // An agent still WRITING in it keeps it a Merged row, brief or not (PR #275 F7, PR #276 Dexter F4): someone works there.
      if (e.brief === false && !isOccupied(e)) continue;
      // A brief means more work on the branch. 'kept' is the remover keeping the folder for its brief, so it says so too.
      merged.push(rowOf(e, e.brief === true || e.phase === 'kept' ? 'merged, more work' : 'merged'));
    } else notStarted.push(rowOf(e, e.started === true ? 'ended' : ''));   // #210: no "(not started)": no session is no dot
  }
  const known = new Set(list.map(e => e.key));
  let develop = null;
  for (const c of Array.isArray(closedRows) ? closedRows : []) {
    if (!c || typeof c !== 'object' || !isString(c.key) || c.key === '' || known.has(c.key)) continue;
    known.add(c.key);
    const row = { key: c.key, label: isString(c.label) && c.label !== '' ? c.label : c.key, state: 'closed', closed: true };
    if (c.isDev === true) develop = row;
    else notStarted.push(row);
  }
  return { strip, menu: { develop, notStarted, merged } };
}

/** How many tabs fit in `width` px: whole MIN_TAB-wide ones, at least one. A width that isn't a number is no limit. */
function capacityFor(width, minTab = MIN_TAB) {
  if (typeof width !== 'number' || !Number.isFinite(width)) return Infinity;
  return Math.max(1, Math.floor(width / minTab));
}

/**
 * splitOverflow(stripEntries, capacity) -> { shown: entries[], hidden: laneEntries[] }
 * A lane and its companions are one unit (the units' sizes add up to the entries). Develop and the unit holding the
 * selected tab are always shown, whatever the capacity; the rest are shown from the left while they fit, and from the
 * first that doesn't, it and everything after it is hidden. `hidden` lists the LANES, so "+N" counts lanes.
 */
function splitOverflow(stripEntries, capacity) {
  const list = Array.isArray(stripEntries) ? stripEntries.filter(isEntry) : [];
  const cap = typeof capacity === 'number' && !Number.isNaN(capacity) ? capacity : Infinity;
  const units = [];
  const byLane = new Map();
  for (const e of list) {
    if (isCompanion(e) && byLane.has(e.parentKey)) { byLane.get(e.parentKey).entries.push(e); continue; }
    const u = { lane: e, entries: [e] };
    units.push(u);
    byLane.set(e.key, u);
  }
  const must = (u) => u.lane.isDev === true || isPinned(u.lane) || u.entries.some(x => x.selected === true || needsYou(x));
  let budget = cap - units.filter(must).reduce((n, u) => n + u.entries.length, 0);
  const shownUnits = new Set(units.filter(must));
  // Two passes: the lanes that run a session first, then the lanes on the strip only by an agent's claim (#223), so a claim-only
  // tab never pushes a running one into +N (PR #275 Dexter F3). Each pass: from the left while they fit, then nothing more.
  const claimUnit = (u) => u.entries.length === 1 && claimOnly(u.lane);
  for (const pass of [false, true]) {
    let full = false;
    for (const u of units) {
      if (must(u) || full || claimUnit(u) !== pass) continue;
      if (u.entries.length <= budget) { budget -= u.entries.length; shownUnits.add(u); } else full = true;
    }
  }
  const shown = [];
  const hidden = [];
  for (const u of units) {
    if (shownUnits.has(u)) shown.push(...u.entries); else hidden.push(u.lane);
  }
  return { shown, hidden };
}

/**
 * The items in saved order: those the order names first, in its order (a key it names twice, or that matches no item,
 * counts once or not at all); the rest after them, in the order they came. `keyOf(item)` names an item's key. Develop is
 * not this function's business: it stays first by the caller putting it there.
 */
function applyOrder(items, order, keyOf = (x) => x.key) {
  const list = Array.isArray(items) ? items : [];
  const rank = new Map();
  for (const k of Array.isArray(order) ? order : []) if (isString(k) && !rank.has(k)) rank.set(k, rank.size);
  const named = list.filter(x => rank.has(keyOf(x))).sort((a, b) => rank.get(keyOf(a)) - rank.get(keyOf(b)));
  return [...named, ...list.filter(x => !rank.has(keyOf(x)))];
}

/**
 * moveKey(order, key, beforeKey) -> the saved order with `key` moved to just before `beforeKey`, or to the end when
 * `beforeKey` is null or isn't in the order. A key the order doesn't have yet is added. Junk (a key that isn't a
 * non-empty string) moves nothing. The result never repeats a key.
 */
function moveKey(order, key, beforeKey) {
  const base = [];
  for (const k of Array.isArray(order) ? order : []) if (isString(k) && k !== '' && !base.includes(k)) base.push(k);
  if (!isString(key) || key === '') return base;
  if (key === beforeKey) return base.includes(key) ? base : [...base, key];
  const rest = base.filter(k => k !== key);
  const at = isString(beforeKey) ? rest.indexOf(beforeKey) : -1;
  if (at < 0) return [...rest, key];
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

/**
 * launchSet({ lanes, devKey, pinned, order, dismissed, first }) -> the lane keys whose sessions start when the window opens
 * (documentation/DESIGN_TABS_SESSIONS.md 3.1; Ricardo's picks P1 and P10), in the order they start:
 *   1. `first`, the lane the window was opened from, when it is listed;
 *   2. develop (`devKey`), when it is listed;
 *   3. the pinned lanes, in strip order (the saved `order`, then the lanes it doesn't name, as git lists them).
 * `lanes` are the keys git lists (develop's among them); a key that isn't listed (a pin whose worktree is gone) is never in it, and
 * neither is one in `dismissed` (closed by hand: closed stays closed). A subset of `lanes`, no key twice, junk ignored.
 */
function launchSet(args) {
  const { lanes, devKey, pinned, order, dismissed, first } = args && typeof args === 'object' ? args : {};
  const keysOf = (v) => (Array.isArray(v) ? v : []).filter(k => isString(k) && k !== '');
  const listed = new Set(keysOf(lanes));
  const closed = new Set(keysOf(dismissed));
  const ok = (k) => isString(k) && listed.has(k) && !closed.has(k);
  const out = [];
  const add = (k) => { if (ok(k) && !out.includes(k)) out.push(k); };
  add(first);
  add(devKey);
  const pins = new Set(keysOf(pinned));
  for (const k of applyOrder(keysOf(lanes).filter(k => k !== devKey), order, (x) => x)) if (pins.has(k)) add(k);
  return out;
}

/**
 * dropBefore(stripEntries, draggedKey, overKey, leftHalf) -> { ok: true, before: key | null } | { ok: false }
 * Where a dragged lane tab lands when dropped on the tab `overKey`: the left half drops before that lane, the right half
 * before the lane after it (null: the end). Over a companion counts as over its lane; over develop is "first of the
 * others" (before: develop's key, which the shell turns into that). Pass the WHOLE strip, hidden lanes included, so
 * "after the last tab you can see" lands before the first hidden one. Develop, a companion, a stranger, or a drop on the
 * tab itself is { ok: false }.
 */
function dropBefore(stripEntries, draggedKey, overKey, leftHalf) {
  const list = Array.isArray(stripEntries) ? stripEntries.filter(isEntry) : [];
  const lanes = list.filter(e => !isCompanion(e));
  const dragged = lanes.find(e => e.key === draggedKey);
  if (!dragged || dragged.isDev === true) return { ok: false };
  const over = list.find(e => e.key === overKey);
  const lane = over ? (isCompanion(over) ? lanes.find(e => e.key === over.parentKey) : over) : null;
  if (!lane || lane.key === dragged.key) return { ok: false };
  if (lane.isDev === true) return { ok: true, before: lane.key };
  if (leftHalf === true) return { ok: true, before: lane.key };
  const next = lanes[lanes.indexOf(lane) + 1];
  return { ok: true, before: next ? next.key : null };
}

/**
 * The keys that were on the strip and are not now, for the short fade: not the ones overflow merely moved into the
 * menu (`hiddenKeys`), because a window that got narrower is not a lane leaving.
 */
function leaving(prevKeys, nextKeys, hiddenKeys) {
  const keep = new Set([...(Array.isArray(nextKeys) ? nextKeys : []), ...(Array.isArray(hiddenKeys) ? hiddenKeys : [])]);
  return (Array.isArray(prevKeys) ? prevKeys : []).filter(k => !keep.has(k));
}

/**
 * The Lanes menu as plain rows for the native menu (main maps them to its template):
 * `{ type: 'header', label }` | `{ type: 'separator' }` | `{ type: 'row', label, key, state, action: 'select' | 'reopen' }`.
 * A closed develop first (BACKLOG #160), with a separator after it when anything follows; then Hidden tabs, Not started,
 * Merged; a group with nothing in it has no header.
 */
function lanesMenuRows(menu, hiddenEntries) {
  const m = menu && typeof menu === 'object' ? menu : {};
  const out = [];
  const dev = isEntry(m.develop) ? m.develop : null;
  if (dev) out.push({ type: 'row', label: isString(dev.label) && dev.label !== '' ? dev.label : dev.key, key: dev.key, state: 'closed', action: 'reopen' });
  const hidden = (Array.isArray(hiddenEntries) ? hiddenEntries : []).filter(isEntry)
    // A claim-only lane (#223) runs no session: it is not "running" (PR #275 Dexter F3), and no "not started" suffix either (#210).
    .map(e => ({ type: 'row', label: isString(e.label) && e.label !== '' ? e.label : e.key, key: e.key, state: claimOnly(e) ? '' : 'running', action: 'select' }));
  const asRows = (rows) => (Array.isArray(rows) ? rows : []).filter(isEntry)
    .map(r => ({ type: 'row', label: isString(r.label) && r.label !== '' ? r.label : r.key, key: r.key, state: isString(r.state) ? r.state : '', action: r.closed === true ? 'reopen' : 'select' }));
  const rest = [];
  const group = (title, rows) => { if (rows.length > 0) rest.push({ type: 'header', label: title }, ...rows); };
  group('Hidden tabs', hidden);
  group('Not started', asRows(m.notStarted));
  group('Merged', asRows(m.merged));
  if (dev && rest.length > 0) out.push({ type: 'separator' });
  out.push(...rest);
  return out;
}

const api = { MIN_TAB, MERGED_PHASES, isRunning, isOccupied, needsYou, hasMessages, placeLanes, capacityFor, splitOverflow, applyOrder, moveKey, launchSet, dropBefore, leaving, lanesMenuRows };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
} else {
  root.tabLanes = api;
}

})(typeof window !== 'undefined' ? window : globalThis);
