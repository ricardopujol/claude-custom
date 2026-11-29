'use strict';
/**
 * O1's hold (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md; PR #269 Miguel Y2): a card whose window just closed keeps its Open now slot
 * while main reads whether its sessions run on. A host lists itself windowless 8 to over 16 s after its window went (measured in a
 * real window: verify/probe-home.js 4b and O1), so the slot waits for a read. The hold is its own unit so it can be tested without the
 * cards, and removed in one place.
 *
 *   createLeaveHold({ now, later, read, canRead, holdMs, maxMs }) -> { saw, settle, queue, keys, forget, size }
 *     saw(windowed, { hold })  the keys with a window at this build; with `hold`, every key that had one at the last build and has
 *                              none now is held from now()
 *     settle({ live, running, readFrom })
 *                              let go every held key that is `live` again (a window or a windowless session), whose project the
 *                              read that started at `readFrom` (after the close) lists no running host of (`running`: a Set, or null
 *                              when the read did not say), or that is held `maxMs` or more
 *     queue()                  while anything is held, ONE read `holdMs` later (`read()`, only when `canRead()`)
 *     keys() / forget(key) / size()
 */

function createLeaveHold({ now, later, read, canRead = () => true, holdMs, maxMs }) {
  const held = new Map();        // key -> when its window closed
  let lastWindowed = new Set();
  let queued = false;

  function saw(windowed, { hold = true } = {}) {
    const left = [...lastWindowed].filter((k) => !windowed.has(k));
    lastWindowed = new Set(windowed);
    if (!hold) return;
    const at = now();
    for (const k of left) if (!held.has(k)) held.set(k, at);
  }

  function settle({ live = new Set(), running = null, readFrom = null } = {}) {
    for (const [k, leftAt] of held) {
      const readSince = readFrom !== null && readFrom > leftAt;
      const ended = readSince && running !== null && !running.has(k);
      const limit = readFrom !== null && readFrom - leftAt >= maxMs;
      if (live.has(k) || ended || limit) held.delete(k);
    }
  }

  function queue() {
    if (held.size === 0 || queued) return;
    queued = true;
    later(holdMs, () => { queued = false; if (held.size > 0 && canRead()) read(); });
  }

  return {
    saw, settle, queue,
    keys: () => [...held.keys()],
    forget: (k) => { held.delete(k); },
    size: () => held.size,
  };
}

module.exports = { createLeaveHold };
