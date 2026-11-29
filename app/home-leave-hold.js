'use strict';
/**
 * O1's hold (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md; PR #269 Miguel Y2): a card whose window just closed keeps its Open now slot
 * while main reads whether its sessions run on. A host lists itself windowless 8 to over 16 s after its window went (measured in a
 * real window: verify/probe-home.js 4b and O1), so the slot waits for a read. The hold is its own unit so it can be tested without the
 * cards, and removed in one place.
 *
 *   createLeaveHold({ now, later, read, canRead, active, onChange, holdMs, maxMs })
 *     -> { saw, settle, queue, stop, keys, forget, size }
 *     now()                    a MONOTONIC clock (PR #269 Dexter 6, Miguel R2): the cap is `maxMs` from the close whatever the wall
 *                              clock does and whether the reads answer or fail
 *     saw(windowed, { hold })  the keys with a window at this build; with `hold`, every key that had one at the last build and has
 *                              none now is held from now()
 *     settle({ live, running, readFrom })
 *                              let go every held key that is `live` again (a window or a windowless session), whose project a read
 *                              that started after the close (`readFrom`, on the same clock) lists no running host of (`running`: a
 *                              Set, or null when the read did not say), or that is held `maxMs` or more
 *     queue()                  while anything is held, ONE timer `holdMs` later. When it fires: nothing if Home is not `active()`
 *                              (closed or hidden: the hold stops, as track() holds nothing); else the cap is applied, then `read()`
 *                              when `canRead()`, else the timer is queued again; a card let go by the cap alone calls onChange()
 *     stop()                   let every key go and drop the queued timer (Home closed or hidden)
 *     keys() / forget(key) / size()
 */

function createLeaveHold({ now, later, read, canRead = () => true, active = () => true, onChange = () => {}, holdMs, maxMs }) {
  const held = new Map();        // key -> now() when its window closed
  let lastWindowed = new Set();
  let queued = false;
  let generation = 0;            // a timer from before stop() does nothing

  function saw(windowed, { hold = true } = {}) {
    const left = [...lastWindowed].filter((k) => !windowed.has(k));
    lastWindowed = new Set(windowed);
    if (!hold) return;
    const at = now();
    for (const k of left) if (!held.has(k)) held.set(k, at);
  }

  // the cap: by the clock alone, so failing reads cannot stretch it (Miguel R2-1)
  function expire() {
    const t = now();
    let gone = false;
    for (const [k, leftAt] of held) if (t - leftAt >= maxMs) { held.delete(k); gone = true; }
    return gone;
  }

  function settle({ live = new Set(), running = null, readFrom = null } = {}) {
    expire();
    for (const [k, leftAt] of held) {
      const ended = readFrom !== null && readFrom > leftAt && running !== null && !running.has(k);
      if (live.has(k) || ended) held.delete(k);
    }
  }

  function stop() {
    held.clear();
    queued = false;
    generation += 1;
  }

  function queue() {
    if (held.size === 0 || queued) return;
    queued = true;
    const mine = generation;
    later(holdMs, () => {
      if (mine !== generation) return;
      queued = false;
      if (!active()) { stop(); return; }
      const gone = expire();
      if (held.size > 0 && canRead()) { read(); return; }
      if (held.size > 0) queue();
      if (gone) onChange();
    });
  }

  return {
    saw, settle, queue, stop,
    keys: () => [...held.keys()],
    forget: (k) => { held.delete(k); },
    size: () => held.size,
  };
}

module.exports = { createLeaveHold };
