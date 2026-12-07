'use strict';
/**
 * Jiandu Home's main-side logic (documentation/DESIGN_PROJECT_HUB.md §2-3; plan documentation/PLAN_PROJECT_HUB.md H-PR2). No Electron:
 * main hands in every fact and effect, so each path is behaviour under plain node (app/app-lifecycle.js is the model).
 *
 *   createHomeController(deps) -> { sync(), syncSoon(), track(), refresh({ force }), act(msg), model(), closed() }
 *     sync()      build the cards (app/home-model.js homeCards) from the record, the cached recents, the windows and the cached windowless
 *                 sessions, and push the page its payload. Main calls it at every shell change (windowsChanged) while Home is open.
 *                 O1 (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md): every build carries Open now's order of entry to the next. A
 *                 card whose window closed stays in its slot, closed, while the sessions are read again (every LEAVE_HOLD_MS, at
 *                 most LEAVE_HOLD_MAX_MS), so a project that runs on windowless never jumps to the end (nor out of Open now and back).
 *     track()     Home is not open: the same build, to keep the order of entry, with no push and no sessions read.
 *                 The limit (PR #269 Miguel Y3, a design question): while Home is closed or hidden nothing is held, so a project
 *                 whose window closes then and whose sessions run on joins the END of Open now when Home is shown again.
 *     syncSoon()  sync() once in the next turn, however many times it is asked in this one (`defer`, setImmediate). Main calls it at the
 *                 tray's other sync moment, every strip push, so "needs you" and the tab counts are live (PR #263 Miguel Y1).
 *     refresh()   read Claude Code's recents and the windowless sessions again when they are older than RECENTS_MAX_AGE_MS (or `force`);
 *                 then sync(). The windowless read starts a powershell, so it is never on a 30 s beat (Miguel G2). One refresh in flight
 *                 is shared; a forced one asked during an unforced one runs after it (Miguel G3). A failed read keeps the last list.
 *                 A read whose lists differ from the last, or a forced one, calls onSourcesChanged() (main clears its cached disk facts:
 *                 app/home-paths.js, Miguel Y2).
 *     act(msg)    one ask from the page, validated here (the page decides nothing): { action, key, lane?, text? }
 *                   filter        { text } at most 200 characters: filterCards on the LAST built list, no rebuild (Miguel G3)
 *                   choose-folder no key: the folder dialog, then the open path
 *                   lane          { key, lane }: the lane must be one of that card's lanes, by the exact path main sent (no disk call
 *                                 on page input: Miguel G8); opens the lane's folder
 *                   any other     the key must be a card's (ALL the cards, not only the shown ones) and the card must offer it
 *                   stop-ask      { key } (H-PR3, H8): a windowless card only; main reads that card's sessions now -> a Promise of
 *                                 { ok: true, token, count } (the question's number) | { ok: false, error }
 *                   stop-sessions { key, token }: the token of that card's question, once; ends only the sessions it named
 *                                 (app/home-actions.js) -> a Promise of { ok, asked, stopped, kept, error? }. One stop per card at a
 *                                 time; the card offers no Stop while one runs.
 *                   spike-remove, spike-keep { key, lane: the spike's path } (W-PR2): to deps.cleanup.spike -> a Promise of { ok, error? }
 *                   new-lane      { key, branch } (H-PR3): checkBranch first (no git call for a bad name), then the strip's + in
 *                                 the project's window -> a Promise of { ok: true, branch } | { ok: false, error }
 *                 -> { ok: true } | { ok: false, error }. A pin or remove the record refused (it answers null) is
 *                 { ok: false, error: 'the record was not written' } (PR #263 Miguel Y3).
 *     model()     the last payload (built now if none was).
 *     closed()    the Home window closed: its filter goes, so a new Home shows every card under an empty box (PR #263 Dexter 1).
 *
 *   pagePayload(model, filter, now) -> { cards, summary, filter, empty, now }: the shown cards with only the wired actions
 *   (WIRED_ACTIONS), `empty` the empty-state line or null.
 *   windowFacts(projectWindows, needsYouKeys) -> the model's windows: each LIVE project window's tabs, needs and lanes. A registered
 *   window whose BrowserWindow is gone is left out, so its card is closed and offers Open (PR #263 Dexter 8).
 *
 * The record is read with readFresh(): a read that failed just now (EBUSY / EPERM) keeps the last good record, so one bad read never
 * flips the pins and the order (PR #262 Dexter 5).
 *
 * deps: record { readFresh, pin, remove } (app/home-record.js), readRecents() -> Promise<list | null>, windows() -> the model's windows,
 * windowless({ force }) -> Promise<[{ cwd }] | { windowless: [{ cwd }], running: [{ cwd }], unknown: [{ cwd }], told }> (sessionFacts;
 * force: a read that starts after the ask, never one in flight: PR #267 Dexter 1; an answer that is not `told` changes nothing),
 * projectOf, exists, keyOf, labelOf, push(payload), effects { open(cwd), goTo(root),
 * closeWindow(root), showInExplorer(root), chooseFolder(), askStop(key), stopSessions(key, token), newLane(root, branch)
 * (app/home-actions.js) }, now(), log; optional defer(fn), later(ms, fn) (an unref'd setTimeout), onSourcesChanged().
 */

const path = require('path');
const { homeCards, filterCards, nextOpenOrder, sessionKeyOf } = require('./home-model');
const { checkBranch } = require('../host/worktree-ops');
const { createLeaveHold } = require('./home-leave-hold');

const RECENTS_MAX_AGE_MS = 60_000;
// PR #270 Dexter N1 C: a recents list read longer ago than this is not "now" for the idle offer (every re-read since failed, or Home
// was not shown): app/worktree-cleanup.js offers no spike on it
const RECENTS_FOR_IDLE_MS = 15 * 60_000;
// O1: a card whose window closed keeps its Open now slot while main reads whether its sessions run on. A host lists itself
// windowless 3 to over 10 s after its window went (measured in a real window, verify/probe-home.js 4b and O1), so the sessions are
// read every LEAVE_HOLD_MS while a card is held (never at once: each read costs two powershell.exe runs), at most LEAVE_HOLD_MAX_MS.
const LEAVE_HOLD_MS = 10_000;
const LEAVE_HOLD_MAX_MS = 60_000;
// PR #269 Dexter R2-2: how long a doubted project keeps its last proven rows after the read that proved them (a design default:
// a host that died windowless, whose pid a protected process took, would else show "1 session" until a reboot)
const KEPT_FACTS_MAX_MS = 5 * 60_000;
const MAX_FILTER = 200;
const EMPTY_TEXT = 'No projects yet. Choose a folder to open one.';
const WIRED_ACTIONS = Object.freeze(['open', 'go-to', 'close-window', 'pin', 'unpin', 'remove', 'show-in-explorer', 'stop-sessions', 'new-lane']);
const NOT_WRITTEN = 'the record was not written';
const MAX_BRANCH = 120;
const isCount = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const errText = (err) => String((err && err.message) || err);
const EMPTY_RECORD = () => ({ projects: [], pins: [], removed: [] });

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function pagePayload(model, filter, now, stopping = new Set(), cleanupOf = () => null) {
  const all = model && Array.isArray(model.cards) ? model.cards : [];
  const shown = filterCards(all, filter);
  const summary = { ...(model && model.summary), shown: shown.length };
  const text = typeof filter === 'string' ? filter : '';
  let empty = null;
  if (all.length === 0) empty = EMPTY_TEXT;
  else if (shown.length === 0) empty = `No project matches "${text.trim()}".`;
  const cards = shown.map((c) => ({
    key: c.key, root: c.root, label: c.label, pinned: c.pinned, state: c.state, section: c.section, tabs: c.tabs, needs: c.needs, sessions: c.sessions,
    lastUsed: c.lastUsed, lanes: c.lanes,
    // W-PR2: the card's cleanup lines (app/worktree-cleanup.js linesFor), or null
    cleanup: (() => { try { return cleanupOf(c.key) || null; } catch { return null; } })(),
    // a card whose stop runs offers no second one (Dexter 6, Miguel Y3), and says it is stopping
    actions: c.actions.filter((a) => WIRED_ACTIONS.includes(a) && !(a === 'stop-sessions' && stopping.has(c.key))),
    ...(stopping.has(c.key) ? { stopping: true } : {}),
  }));
  return { cards, summary, filter: text, empty, now };
}

/** What a project window tells Home: its tabs, how many need you, and its lanes (the tabs of its worktrees, not side or shell tabs). */
function windowFacts(projectWindows, needsYouKeys) {
  const out = [];
  for (const p of Array.isArray(projectWindows) ? projectWindows : []) {
    if (!p || !p.win || typeof p.win.isDestroyed !== 'function' || p.win.isDestroyed()) continue;
    const tabs = p.tabShell ? p.tabShell.snapshot().tabs : [];
    const needing = new Set(needsYouKeys(tabs));
    const lanes = tabs.filter((t) => t && typeof t.cwd === 'string' && t.cwd && t.side !== true && t.shell !== true)
      .map((t) => ({ key: t.key, label: typeof t.branch === 'string' && t.branch ? t.branch : path.basename(t.cwd), path: t.cwd, needs: needing.has(t.key) }));
    out.push({ root: p.root, label: p.label, tabs: tabs.length, needs: needing.size, lanes });
  }
  return out;
}

/**
 * The sessions facts one host-list read gives Home (main's homeSessionRows): { windowless, running, unknown, told }, each row { cwd }.
 * `running` is every host, with a window or not (O1's hold). PR #269 Dexter 1: what the read is unsure of keeps its last facts, by
 * the rule Stop already uses (app/home-actions.js: a doubt counts against the folder it names):
 *   unknown   the folders of the read's doubts (host/background-hosts.js), and of every row whose window count could not be read
 *             (null, never a 0): those projects keep the cards' last facts, everything else follows the read
 *   told      false only when there is no list at all. A doubt that names no folder tells nothing about ANY card (PR #269 Dexter
 *             R2-3, Stop's rule): it is left out, and every card follows the read.
 * Measured on Raider: every read carried one doubt about another install's host, so "unverified means nothing" froze Home.
 *   list         listBackground()'s { rows, verified, doubts }
 *   modelOf      list -> { items: [{ row }] } (main's backgroundModelOf)
 *   windowlessOf model -> the windowless items (app/tray-model.js windowlessItems)
 */
function sessionFacts(list, modelOf, windowlessOf) {
  if (!isObj(list)) return { windowless: [], running: [], unknown: [], told: false };
  const rows = Array.isArray(list.rows) ? list.rows : [];
  const doubts = Array.isArray(list.doubts) ? list.doubts : [];
  const named = (d) => isObj(d) && typeof d.cwd === 'string' && d.cwd;
  const told = true;
  const m = modelOf(list);
  const cwds = (items) => (Array.isArray(items) ? items : []).filter((it) => it && isObj(it.row) && typeof it.row.cwd === 'string')
    .map((it) => ({ cwd: it.row.cwd }));
  const unknown = [
    ...(list.verified === true ? [] : doubts.filter(named).map((d) => ({ cwd: d.cwd }))),
    ...rows.filter((r) => isObj(r) && typeof r.cwd === 'string' && !isCount(r.windows)).map((r) => ({ cwd: r.cwd })),
  ];
  return { windowless: cwds(windowlessOf(m)), running: cwds(m && m.items), unknown, told };
}

const pathsOf = (list, field) => JSON.stringify((Array.isArray(list) ? list : []).map((x) => (isObj(x) ? x[field] : null)));

function createHomeController(deps) {
  const { record, readRecents, windows, windowless, projectOf, exists, keyOf, labelOf, push, effects } = deps;
  const now = deps.now || Date.now;
  // O1's hold runs on a MONOTONIC clock (PR #269 Dexter 6): a wall clock moving back never stretches it. Never now() (Miguel G-R2-3:
  // main handing in now: Date.now must not turn the hold back to the wall clock); a test hands in its own clock.
  const clock = deps.clock || (() => performance.now());
  // Home showing: not closed (closed() until the next sync() or refresh() from main) and, when main says, visible (Dexter 2). A
  // MINIMIZED Home counts as visible (Electron's isVisible(), as the 30 s refresh): its hold reads go on, bounded by LEAVE_HOLD_MAX_MS
  // (PR #269 Miguel G-R2-4, a note, not a limit lifted)
  const visible = typeof deps.visible === 'function' ? deps.visible : () => true;
  const log = deps.log || (() => {});
  const defer = deps.defer || ((fn) => setImmediate(fn));
  const later = deps.later || ((ms, fn) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); });
  const sourcesChanged = () => { try { if (typeof deps.onSourcesChanged === 'function') deps.onSourcesChanged(); } catch (err) { log(`[main] home: onSourcesChanged threw: ${err && err.message}`); } };
  let lastGood = null;
  let recents = null;
  let recentsAt = null;
  let sessions = [];
  let sessionsAt = null;
  let built = null;            // { cards, summary } with no filter: what every key is checked against
  let filter = '';
  let payload = null;
  let inFlight = null;
  let inFlightForced = false;
  let again = null;            // a forced refresh waiting for an unforced one in flight (Miguel G3)
  let soon = false;
  const stopping = new Set();  // card keys with a stop in flight
  let openOrder = [];          // O1: Open now's card keys in their order of entry
  let sessionsDirty = false;   // the next refresh reads the sessions, fresh or not
  let sessionsReadFrom = null; // when the last sessions read that answered a list started
  let runningKeys = null;      // the card keys with a running host at that read, or null (not told)
  const provenAt = new Map();  // card key -> clock() at the start of the last read that proved its windowless rows (Dexter R2-2)
  let shown = true;            // false from closed() until main syncs or refreshes again
  let stopReads = 0;           // a Stop's own host-list reads in flight (an ask, a stop): the hold reads none meanwhile (Dexter 3)

  function readRecord() {
    let r = null;
    try { r = record.readFresh(); } catch { r = null; }
    if (r !== null && isObj(r)) lastGood = r;
    return lastGood || EMPTY_RECORD();
  }

  // The card keys of host rows ([{ cwd }]), by the rule the cards count windowless sessions by (sessionKeyOf).
  const keysOfRows = (rows) => new Set((Array.isArray(rows) ? rows : []).filter((s) => isObj(s) && typeof s.cwd === 'string' && s.cwd)
    .map((s) => sessionKeyOf(s.cwd, { projectOf, keyOf })).filter((k) => k !== null));

  // A sessions read once the refresh in flight (if any) is done; `sessionsDirty` makes it read the sessions whatever their age.
  // the hold's read: its timer calls it only when no read is in flight (canRead), so it never chains after one (Miguel G1)
  const readSessionsSoon = () => { sessionsDirty = true; doRefresh().catch(() => {}); };
  const homeUp = () => { try { return shown && visible() === true; } catch { return false; } };
  // O1's hold (app/home-leave-hold.js). A read in flight settles a held card itself (its build queues the next timer): never a second
  // read chained after it, which would meet a Stop's own read (two powershell.exe runs each, 5 s timeouts: verify/probe-home.js 4b).
  const leaveHold = createLeaveHold({
    now: clock, later, read: readSessionsSoon, canRead: () => !inFlight && stopReads === 0, holdMs: LEAVE_HOLD_MS, maxMs: LEAVE_HOLD_MAX_MS,
    // Home closed or hidden: the hold stops (Miguel R2-2, Dexter 2); a card let go by the cap alone is pushed
    active: homeUp, onChange: () => { if (homeUp()) doSync(); },
  });

  // O1: Open now's order of entry, from build to build (homeCards takes it, nextOpenOrder gives the next). A windows read that threw
  // shows every card closed for that build, so it changes neither the order nor the windowed set.
  // `hold` (Home is open): a card whose window just closed may run on windowless, which the cached sessions do not know yet (a host
  // lists itself windowless 3 to over 10 s after its window went, measured). It is held from the build that sees the window gone: it
  // stays in its Open now slot, closed (homeCards `holding`), and the sessions are read every LEAVE_HOLD_MS while anything is held.
  // It is let go (to Other projects) when it is live again, when a read that started after the close lists no running host of its
  // project (its sessions ended with the window), or LEAVE_HOLD_MAX_MS after the close.
  function build({ hold = true } = {}) {
    let wins = [];
    let winsRead = true;
    try { wins = windows(); } catch (err) { winsRead = false; log(`[main] home: could not list the windows: ${err && err.message}`); }
    if (winsRead) {
      const nowWindowed = new Set();
      for (const w of Array.isArray(wins) ? wins : []) {
        if (!w || typeof w.root !== 'string' || !w.root) continue;
        const k = keyOf(w.root);
        if (k !== null) nowWindowed.add(k);
      }
      leaveHold.saw(nowWindowed, { hold: hold && homeUp() });
      // let go: live again (a window, or a windowless session by the rule the cards count by), its sessions ended, or the limit
      leaveHold.settle({ live: new Set([...nowWindowed, ...keysOfRows(sessions)]), running: runningKeys, readFrom: sessionsReadFrom });
      if (hold && homeUp()) leaveHold.queue();
    }
    built = homeCards({
      record: readRecord(), recents, windows: wins, windowless: sessions, filter: '', openOrder, holding: leaveHold.keys(),
      projectOf, exists, keyOf, labelOf,
    });
    if (winsRead) {
      // a held key with no card (removed from the list, its folder gone) leaves the hold and the order: if it comes back, it is a new
      // entry, at the end (Dexter 5)
      const shownKeys = new Set(built.cards.map((c) => c.key));
      for (const k of leaveHold.keys()) if (!shownKeys.has(k)) leaveHold.forget(k);
      openOrder = nextOpenOrder(openOrder, built.cards, leaveHold.keys());
    }
    return built;
  }

  // Home is not open: keep the order of entry (no push, no read: a sessions read starts a powershell).
  function track() {
    try { build({ hold: false }); } catch (err) { log(`[main] home: a track failed: ${err && err.message}`); }
  }

  const cleanupOf = (key) => (deps.cleanup && typeof deps.cleanup.linesFor === 'function' ? deps.cleanup.linesFor(key) : null);

  function publish() {
    payload = pagePayload(built, filter, now(), stopping, cleanupOf);
    try { push(payload); } catch (err) { log(`[main] home: the push failed: ${err && err.message}`); }
    return payload;
  }

  function doSync() {
    build();
    return publish();
  }

  // main's sync: Home is open
  function sync() {
    shown = true;
    return doSync();
  }

  function syncSoon() {
    if (soon) return;
    soon = true;
    defer(() => {
      soon = false;
      try { doSync(); } catch (err) { log(`[main] home: a sync failed: ${err && err.message}`); }
    });
  }

  const stale = (at) => at === null || now() - at >= RECENTS_MAX_AGE_MS;

  // main's refresh: Home is shown
  function refresh(opts) {
    shown = true;
    return doRefresh(opts);
  }

  function doRefresh({ force = false } = {}) {
    if (inFlight) {
      if (!force || inFlightForced) return inFlight;
      if (!again) again = inFlight.then(() => { again = null; return doRefresh({ force: true }); });
      return again;
    }
    inFlightForced = force === true;
    inFlight = (async () => {
      const before = pathsOf(recents, 'path') + pathsOf(sessions, 'cwd');
      const reads = [];
      if (force || stale(recentsAt)) {
        reads.push(Promise.resolve().then(readRecents).then((r) => {
          if (Array.isArray(r)) { recents = r; recentsAt = now(); }
        }, (err) => log(`[main] home: the recents read failed: ${err && err.message}`)));
      }
      if (force || stale(sessionsAt) || sessionsDirty) {
        sessionsDirty = false;
        const from = clock();
        // a held slot is weighed against when the read STARTED (build); a failed read keeps the last list and releases nothing
        // a list (the windowless rows), or { windowless, running } (O1: every running host too, so a hold knows a session ended)
        // `force` goes down: the read is shared with the tray, and a forced one must never be a read that started before (PR #267 Dexter 1).
        // PR #269 Miguel Y4: while a card is held, the read is fresh too, so `from` (taken here) is never later than the data's own
        // start: a shared read from before the close could miss a host that started a moment before, and let the card go early.
        const fresh = force === true || leaveHold.size() > 0;
        reads.push(Promise.resolve().then(() => windowless({ force: fresh })).then((w) => {
          // PR #269 Dexter 1: a read that tells nothing (sessionFacts `told` false) is a failed read: the last facts stand. A project the
          // read is unsure of (`unknown`: a doubt names it, or its window count timed out) keeps its last facts: its windowless rows
          // stay, and it counts as running, so no card changes its place and no hold is let go on a guess.
          if (isObj(w) && w.told !== true) { log('[main] home: the sessions read told nothing; the last facts stand'); return; }
          const list = Array.isArray(w) ? w : isObj(w) && Array.isArray(w.windowless) ? w.windowless : null;
          if (list === null) return;
          const unsure = isObj(w) ? keysOfRows(w.unknown) : new Set();
          const keyOfRow = (r) => (isObj(r) && typeof r.cwd === 'string' && r.cwd ? sessionKeyOf(r.cwd, { projectOf, keyOf }) : null);
          // PR #269 Dexter R2-1: a doubt only ADDS "maybe running" for its folder; it never hides a row the read PROVES (a doubt is about
          // one claim, one pid). Every proven row is used as read; a doubted project keeps its last rows only where no proven row of it is.
          const proven = new Set(list.map(keyOfRow).filter((k) => k !== null));
          // ...and only for KEPT_FACTS_MAX_MS after the read that proved them (Dexter R2-2); then it follows the read
          const kept = (k) => unsure.has(k) && !proven.has(k) && provenAt.has(k) && from - provenAt.get(k) < KEPT_FACTS_MAX_MS;
          sessions = [...list, ...sessions.filter((r) => kept(keyOfRow(r)))];
          for (const k of proven) provenAt.set(k, from);
          for (const k of [...provenAt.keys()]) if (!proven.has(k) && !kept(k)) provenAt.delete(k);
          runningKeys = isObj(w) && Array.isArray(w.running) ? new Set([...keysOfRows(w.running), ...unsure]) : null;
          sessionsAt = now();
          sessionsReadFrom = from;
        }, (err) => log(`[main] home: the windowless sessions read failed: ${err && err.message}`)));
      }
      await Promise.all(reads);
      if (force || pathsOf(recents, 'path') + pathsOf(sessions, 'cwd') !== before) sourcesChanged();
      doSync();
    })().finally(() => { inFlight = null; inFlightForced = false; });
    return inFlight;
  }

  const run = (fn) => {
    try { return fn() === false ? { ok: false, error: NOT_WRITTEN } : { ok: true }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  };
  // a record edit answers null when the store refused it (busy lock, damaged or newer file): that is no success (Miguel Y3)
  const edited = (r) => { doSync(); return r !== null && r !== undefined; };

  function act(msg) {
    if (!isObj(msg) || typeof msg.action !== 'string') return { ok: false, error: 'not an act' };
    const { action } = msg;
    if (action === 'filter') {
      if (typeof msg.text !== 'string' || msg.text.length > MAX_FILTER) return { ok: false, error: 'a filter is text' };
      filter = msg.text;
      if (!built) build();
      publish();
      return { ok: true };
    }
    if (action === 'choose-folder') return run(() => { effects.chooseFolder(); });
    if (typeof msg.key !== 'string') return { ok: false, error: 'no card key' };
    if (!built) build();
    const card = built.cards.find((c) => c.key === msg.key);
    if (!card) return { ok: false, error: 'no such card' };
    if (action === 'lane') {
      const lane = typeof msg.lane === 'string' ? card.lanes.find((l) => l.path === msg.lane) : null;
      if (!lane) return { ok: false, error: 'no such lane' };
      return run(() => { effects.open(lane.path); });
    }
    if (action === 'spike-remove' || action === 'spike-keep') return spikeAct(card, msg, action === 'spike-remove' ? 'remove' : 'keep');
    if (action === 'stop-ask') {
      if (!card.actions.includes('stop-sessions')) return { ok: false, error: 'that card does not offer stop-sessions' };
      return askStop(card);
    }
    if (action === 'stop-sessions' && stopping.has(card.key)) return Promise.resolve({ ok: false, error: 'a stop is already running for this project' });
    if (!WIRED_ACTIONS.includes(action) || !card.actions.includes(action)) return { ok: false, error: `that card does not offer ${action}` };
    switch (action) {
      case 'open': return run(() => { effects.open(card.root); });
      case 'go-to': return run(() => { effects.goTo(card.root); });
      case 'close-window': return run(() => { effects.closeWindow(card.root); });
      case 'show-in-explorer': return run(() => { effects.showInExplorer(card.root); });
      case 'pin': case 'unpin': return run(() => edited(record.pin(card.root, action === 'pin')));
      case 'remove': return run(() => edited(record.remove(card.root)));
      case 'stop-sessions': return stopSessions(card, msg);
      case 'new-lane': return newLane(card, msg);
      default: return { ok: false, error: `that card does not offer ${action}` };
    }
  }

  // W-PR2: an idle spike's Remove / Keep, handed to the cleanup (app/worktree-cleanup.js spike validates the offer by its exact path
  // and checks again before a removal); the card is drawn again with its answer
  async function spikeAct(card, msg, action) {
    if (!deps.cleanup || typeof deps.cleanup.spike !== 'function' || typeof msg.lane !== 'string' || !msg.lane) return { ok: false, error: 'no such spike offer' };
    let r;
    try { r = await deps.cleanup.spike(card.key, msg.lane, action); } catch (err) { r = { ok: false, error: errText(err) }; }
    doSync();
    return isObj(r) && r.ok === true ? { ok: true } : { ok: false, error: isObj(r) && typeof r.error === 'string' && r.error ? r.error : 'no answer' };
  }

  // H8, made in main (PR #265 Dexter 3, 5): the card's first click asks main, which reads the sessions now and answers how many with a
  // one-time token bound to this card and those sessions (app/home-actions.js). Only a stop that carries that token runs, and it ends
  // only those sessions. This guards against a page path that skips the question, a replay, and a count that changed under the
  // question; it is not a guard against a page that both asks and confirms on one click (the page's two buttons are).
  async function askStop(card) {
    if (stopping.has(card.key)) return { ok: false, error: 'a stop is already running for this project' };
    let r;
    stopReads += 1;
    try { r = await effects.askStop(card.key); } catch (err) { return { ok: false, error: errText(err) }; } finally { stopReads -= 1; }
    if (!isObj(r) || r.ok !== true || typeof r.token !== 'string' || !isCount(r.count) || r.count < 1) {
      return { ok: false, error: isObj(r) && typeof r.error === 'string' && r.error ? r.error : 'the sessions could not be read' };
    }
    return { ok: true, token: r.token, count: r.count };
  }

  // One stop per card at a time (Dexter 6, Miguel Y3): its button leaves the card while it runs. The cards are read again (forced) on
  // every way out, and that read is awaited, so the answer lands on the fresh card (Miguel G1).
  async function stopSessions(card, msg) {
    if (stopping.has(card.key)) return { ok: false, error: 'a stop is already running for this project' };
    if (typeof msg.token !== 'string' || !msg.token) return { ok: false, error: 'a stop needs its question first' };
    stopping.add(card.key);
    publish();
    let rep = null;
    let thrown = null;
    stopReads += 1;
    try { rep = await effects.stopSessions(card.key, msg.token); } catch (err) { thrown = err; }
    finally {
      stopReads -= 1;
      stopping.delete(card.key);
      await doRefresh({ force: true }).catch(() => {});
    }
    if (thrown) return { ok: false, asked: 0, stopped: 0, kept: 0, error: errText(thrown) };
    if (isObj(rep) && rep.ok === false && typeof rep.error === 'string' && !isCount(rep.asked)) return { ok: false, error: rep.error };
    if (!isObj(rep) || !isCount(rep.asked) || !isCount(rep.stopped) || !isCount(rep.kept)) {
      return { ok: false, asked: 0, stopped: 0, kept: 0, error: 'the stop gave no answer' };
    }
    const texts = Array.isArray(rep.texts) ? rep.texts.filter((s) => typeof s === 'string' && s) : [];
    if (rep.ok === true && rep.kept === 0) return { ok: true, asked: rep.asked, stopped: rep.stopped, kept: 0 };
    // every reason, so the card's words follow the counts ("Stopped 1 of 2 sessions. 1 now has a window.": PR #265 Dexter R2-1)
    const error = texts.map((s) => s.replace(/\.+$/, '')).join('; ') || 'a session could not be stopped';
    return { ok: false, asked: rep.asked, stopped: rep.stopped, kept: rep.kept, error };
  }

  // New lane: the strip's + (app/tab-shell.js createWorktree: Contract A, then setup, then the lane's tab) in the project's window,
  // which opens if it was not. The name is checked here first (host/worktree-ops.js checkBranch), so a bad one makes no git call.
  async function newLane(card, msg) {
    if (typeof msg.branch !== 'string') return { ok: false, error: checkBranch('') };
    const branch = msg.branch.trim();
    if (branch.length > MAX_BRANCH) return { ok: false, error: `a branch name is at most ${MAX_BRANCH} characters` };
    // a bare type (`feat/`) has no name: said here, not by the script's wrong "has no prefix" (Dexter 4, Miguel G3)
    if (/\/$/.test(branch)) return { ok: false, error: 'type a name after the branch type' };
    const bad = checkBranch(branch);
    if (bad) return { ok: false, error: bad };
    let r;
    try { r = await effects.newLane(card.root, branch); } catch (err) { return { ok: false, error: errText(err) }; }
    const made = isObj(r) && r.made === true;
    if (!isObj(r) || r.ok !== true) {
      const error = isObj(r) && typeof r.error === 'string' && r.error ? r.error : 'the lane was not made';
      return made ? { ok: false, made: true, branch, error } : { ok: false, error };
    }
    return { ok: true, branch: typeof r.branch === 'string' && r.branch ? r.branch : branch };
  }

  function model() {
    if (payload) return payload;
    build();
    return pagePayload(built, filter, now(), stopping, cleanupOf);
  }

  // Home closed: its filter goes (PR #263 Dexter 1), and the hold stops: no read, no push, no hold until main shows Home again
  // (Miguel R2-2)
  function closed() {
    filter = '';
    payload = null;
    shown = false;
    leaveHold.stop();
  }

  // W-PR2: the last recents list read (app/worktree-cleanup.js: a Claude session in a spike is activity)
  // PR #270 Miguel Y3: null while no read has landed (never [] : "no Claude session" is not "not known")
  const recentsNow = () => (Array.isArray(recents) && recentsAt !== null && now() - recentsAt < RECENTS_FOR_IDLE_MS ? recents.slice() : null);

  return { sync, syncSoon, track, refresh, act, model, closed, recentsNow };
}

module.exports = { createHomeController, pagePayload, windowFacts, sessionFacts, EMPTY_TEXT, WIRED_ACTIONS, RECENTS_MAX_AGE_MS, RECENTS_FOR_IDLE_MS, LEAVE_HOLD_MS, LEAVE_HOLD_MAX_MS, KEPT_FACTS_MAX_MS, MAX_FILTER, NOT_WRITTEN };
