'use strict';
/**
 * The Home window's card list (documentation/DESIGN_PROJECT_HUB.md §3; plan documentation/PLAN_PROJECT_HUB.md H-PR1). Pure: every
 * fact that needs the disk (projectOf, exists, keyOf = normPath) is handed in.
 *
 *   homeCards({ record, recents, windows, windowless, filter, openOrder, holding, projectOf, exists, keyOf, labelOf }) -> { cards, summary }
 *   filterCards(cards, text) -> the cards whose label or any root spelling holds the text (any case), in the same order
 *   nextOpenOrder(prev, cards, held) -> the entry order of Open now that main hands the next build as `openOrder`
 *
 *   openOrder   O1 (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md): the card keys of Open now in their order of entry, kept by main
 *               (app/home-controller.js) from build to build. No clock: the order is the input, never a time.
 *   holding     card keys whose window just closed while main reads whether their sessions run on (app/home-controller.js): such
 *               a card stays in its Open now slot, with a closed card's state and actions, until main lets it go. It never brings
 *               back a card that is left out.
 *   section     'open' (Open now: a window, windowless sessions, or held) | 'other' (Other projects). Open now comes first, in
 *               openOrder (a card it does not hold joins the end); Other projects keep H7. This changes H7 for the live cards only.
 *
 *   record      app/home-record.js read(): { projects: [{ root, lastOpened }], pins: [root], removed: [root] }
 *   recents     host/recent.js rows [{ path, approximate, lastUsed }] (Claude Code's history), or null (not read yet)
 *   windows     this process's project windows: [{ root, label, tabs, needs, lanes: [{ key, label, path, needs }] }]
 *   windowless  sessions with no window: [{ cwd }]
 *
 * One card per project. Its sources: a window, a record entry, a PIN (PR #262 Dexter 1: a pin made by hand keeps its card even
 * when the project left Claude Code's recents, or before they are read), a windowless session, a recent. Every path (pins and the
 * removed set included: Miguel G1) is folded to its project root by projectOf (a path it cannot place is its own root), and roots
 * are compared by keyOf. The card's root is spelled as its first source spells it (a window, then the record, then the rest);
 * `roots` holds every spelling the sources gave (the junction: `C:\Users\Ricardo Pujol` and `C:\Users\ricar` are one folder), and
 * the filter matches any of them, so a window opening never changes the match (Dexter 6).
 *
 *   lanes    an open card: its window's lanes. Any other: the worktree folders of a container that the recents ran in. A recent in
 *            a subfolder counts for the worktree that holds it (Dexter 2); a flat repo has no lanes; a lane whose folder is gone
 *            does not show.
 *   state    'open' (a window here) | 'windowless' (sessions, no window) | 'closed'
 *   actions  open: go-to, close-window · windowless: open, stop-sessions · closed: open; then pin | unpin, show-in-explorer,
 *            new-lane; and remove only on a card that is not live (a live project always shows: Remove would not hold)
 *
 * Left out: a root whose folder is gone, and a removed root, unless the project is live (a window must stay reachable from Home).
 * Every number is strict (app/home-values.js): `Number(null)` is 0, and an absence is never shown as a zero.
 */

const path = require('path');
const { timeOf, countOf, isPath } = require('./home-values');

const later = (a, b) => (a === null ? b : b === null ? a : Math.max(a, b));
const listOf = (v) => (Array.isArray(v) ? v : []);

function actionsOf(state, pinned) {
  const lead = state === 'open' ? ['go-to', 'close-window'] : state === 'windowless' ? ['open', 'stop-sessions'] : ['open'];
  return [...lead, pinned ? 'unpin' : 'pin', 'show-in-explorer', 'new-lane', ...(state === 'closed' ? ['remove'] : [])];
}

/** The card a path belongs to: the key of its project root (projectOf; a path it cannot place is its own root). The ONE rule a card
 *  counts its windowless sessions by, and the one its Stop selects them by (app/home-actions.js selectRows; PR #265 Dexter 2). */
function sessionKeyOf(p, { projectOf, keyOf }) {
  let root = p;
  try {
    const pr = projectOf(p);
    if (pr && isPath(pr.root)) root = pr.root;
  } catch { root = p; }
  try { return keyOf(root); } catch { return null; }
}

function homeCards({ record, recents, windows, windowless, filter, openOrder, holding, projectOf, exists, keyOf, labelOf } = {}) {
  const placeOf = (p) => {
    try {
      const pr = projectOf(p);
      return pr && isPath(pr.root) ? pr : null;
    } catch { return null; }
  };
  const rootOf = (p) => { const pr = placeOf(p); return pr ? pr.root : p; };
  const there = (p) => { try { return exists(p) === true; } catch { return false; } };
  const byKey = new Map();
  const entry = (root) => {
    const key = keyOf(root);
    if (key === null) return null;
    let e = byKey.get(key);
    if (!e) {
      e = { key, root, roots: new Map(), lastUsed: null, lanes: new Map(), window: null, sessions: 0 };
      byKey.set(key, e);
    }
    if (!e.roots.has(root)) e.roots.set(root, true);
    return e;
  };
  // The worktree folder of a container that holds `p`: climbed up as spelled until the next folder up IS the root. Null for the
  // root itself, a flat repo, a path projectOf cannot place, and a path that never reaches the root.
  const laneOf = (p, rootKey) => {
    const pr = placeOf(p);
    if (!pr || pr.kind !== 'container') return null;
    for (let cur = path.resolve(p); ;) {
      const up = path.dirname(cur);
      if (up === cur) return null;
      if (keyOf(up) === rootKey) return cur;
      cur = up;
    }
  };
  const keySet = (list) => new Set(listOf(list).filter(isPath).map((p) => keyOf(rootOf(p))).filter((k) => k !== null));

  for (const w of listOf(windows)) {
    if (!w || !isPath(w.root)) continue;
    const e = entry(w.root);
    if (e && e.window === null) e.window = w;
  }
  const rec = record && typeof record === 'object' ? record : {};
  for (const p of listOf(rec.projects)) {
    if (!p || !isPath(p.root)) continue;
    const e = entry(rootOf(p.root));
    if (e) e.lastUsed = later(e.lastUsed, timeOf(p.lastOpened));
  }
  for (const p of listOf(rec.pins)) if (isPath(p)) entry(rootOf(p));
  for (const s of listOf(windowless)) {
    if (!s || !isPath(s.cwd)) continue;
    // the card is sessionKeyOf's (the rule Stop selects by): rootOf, then keyOf, exactly as below
    const e = entry(rootOf(s.cwd));
    if (e) e.sessions += 1;
  }
  for (const r of listOf(recents)) {
    if (!r || r.approximate === true || !isPath(r.path)) continue;
    const e = entry(rootOf(r.path));
    if (!e) continue;
    e.lastUsed = later(e.lastUsed, timeOf(r.lastUsed));
    const lanePath = laneOf(r.path, e.key);
    const laneKey = lanePath === null ? null : keyOf(lanePath);
    if (laneKey !== null && laneKey !== e.key && !e.lanes.has(laneKey)) {
      e.lanes.set(laneKey, { key: laneKey, label: labelOf(lanePath), path: lanePath, needs: false });
    }
  }

  const pins = keySet(rec.pins);
  const removed = keySet(rec.removed);
  const holds = new Set(listOf(holding).filter((k) => typeof k === 'string'));
  const cards = [];
  for (const e of byKey.values()) {
    const state = e.window !== null ? 'open' : e.sessions > 0 ? 'windowless' : 'closed';
    if (state === 'closed' && (removed.has(e.key) || !there(e.root))) continue;
    const pinned = pins.has(e.key);
    const w = e.window;
    const lanes = w === null ? [...e.lanes.values()].filter((l) => there(l.path))
      : listOf(w.lanes).filter((l) => l && isPath(l.path)).map((l) => ({
        key: keyOf(l.path), label: typeof l.label === 'string' && l.label ? l.label : labelOf(l.path), path: l.path, needs: l.needs === true,
      }));
    cards.push({
      key: e.key, root: e.root, roots: [...e.roots.keys()], label: labelOf(e.root), pinned, state,
      section: state !== 'closed' || holds.has(e.key) ? 'open' : 'other',
      tabs: w === null ? null : countOf(w.tabs),
      needs: w === null ? 0 : (countOf(w.needs) || 0),
      sessions: state === 'windowless' ? e.sessions : null,
      lastUsed: e.lastUsed, lanes, actions: actionsOf(state, pinned),
    });
  }
  // O1: Open now (live cards) in their order of entry, then Other projects by H7. A live card openOrder does not hold yet joins the
  // end: the ones with a window in the windows' order (a restart's restored windows), then the windowless ones by H7.
  const entered = new Map();
  for (const k of listOf(openOrder)) if (typeof k === 'string' && !entered.has(k)) entered.set(k, entered.size);
  const winAt = new Map();
  for (const w of listOf(windows)) {
    if (!w || !isPath(w.root)) continue;
    const k = keyOf(w.root);
    if (k !== null && !winAt.has(k)) winAt.set(k, winAt.size);
  }
  const openFirst = (a, b) => {
    const ia = entered.has(a.key) ? entered.get(a.key) : null;
    const ib = entered.has(b.key) ? entered.get(b.key) : null;
    if (ia !== null || ib !== null) return ia === null ? 1 : ib === null ? -1 : ia - ib;
    const wa = winAt.has(a.key) ? winAt.get(a.key) : null;
    const wb = winAt.has(b.key) ? winAt.get(b.key) : null;
    if (wa !== null || wb !== null) return wa === null ? 1 : wb === null ? -1 : wa - wb;
    return byOrder(a, b);
  };
  const open = cards.filter((c) => c.section === 'open').sort(openFirst);
  const other = cards.filter((c) => c.section === 'other').sort(byOrder);
  cards.length = 0;
  cards.push(...open, ...other);
  const shown = filterCards(cards, filter);
  const summary = {
    open: cards.filter((c) => c.state === 'open').length,
    needs: cards.reduce((n, c) => n + c.needs, 0),
    total: cards.length, shown: shown.length,
  };
  return { cards: shown, summary };
}

/**
 * Pure, and run on a list already built (Miguel G3: a keystroke in the filter box needs no projectOf, exists or keyOf). A card is
 * kept when its label, or ANY spelling of its root the sources gave (`roots`, else `root`), holds the trimmed text, any case.
 */
function filterCards(cards, text) {
  const list = listOf(cards);
  const t = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (t === '') return list.slice();
  const holds = (s) => typeof s === 'string' && s.toLowerCase().includes(t);
  return list.filter((c) => c && (holds(c.label) || (Array.isArray(c.roots) ? c.roots : [c.root]).some(holds)));
}

/**
 * H7: pinned first, then the most recent (no time last), then the key, so the order is total and stable. Nothing live is read here:
 * a card that needs you does not move (its border shows it), and the property tests hold that.
 */
function byOrder(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.lastUsed !== b.lastUsed) {
    if (a.lastUsed === null) return 1;
    if (b.lastUsed === null) return -1;
    return b.lastUsed - a.lastUsed;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * O1: the entry order main keeps for the next build. The keys of `prev` whose card is still in Open now (or that are `held`: a window
 * that just closed while its sessions are being read again, app/home-controller.js), in their earlier order; then the Open now keys
 * `prev` did not hold, in the cards' order (homeCards put them there). Junk and repeats are dropped.
 */
function nextOpenOrder(prev, cards, held = []) {
  const open = listOf(cards).filter((c) => c && c.section === 'open' && typeof c.key === 'string').map((c) => c.key);
  const keep = new Set([...open, ...listOf(held).filter((k) => typeof k === 'string')]);
  const out = [];
  const seen = new Set();
  const add = (k) => { if (typeof k === 'string' && keep.has(k) && !seen.has(k)) { seen.add(k); out.push(k); } };
  listOf(prev).forEach(add);
  open.forEach(add);
  return out;
}

module.exports = { homeCards, filterCards, sessionKeyOf, nextOpenOrder };
