'use strict';
/**
 * Events that must not be lost when no window is attached (a milestone, a quota warning). The pty outlives the window by
 * design, so a crossing can happen with no observer: it is held, one per kind (the newest wins), and handed to the next
 * WINDOW that attaches. A one-shot control client (host/host-client.js) is never handed one, or it would be lost with it.
 *
 * A held event is cleared only on a SUCCESSFUL send: clearing it when the send threw would lose it for the very reason
 * holding it exists. Delivery order is the order of `kinds`, not the order the events were held.
 */
function createHeldEvents({ kinds, listening, broadcast }) {
  const held = new Map(kinds.map((k) => [k, null]));

  function holdOrBroadcast(kind, message) {
    if (!held.has(kind)) throw new Error(`held-events: unknown kind ${kind}`);
    if (!listening()) { held.set(kind, message); return; }
    broadcast(message);
  }

  function deliverTo(ws, { oneShot }) {
    if (oneShot) return;
    for (const [kind, message] of held) {
      if (!message || ws.readyState !== ws.OPEN) continue;
      try {
        ws.send(JSON.stringify(message));
        held.set(kind, null);
      } catch { /* keep it for the next window to attach */ }
    }
  }

  return { holdOrBroadcast, deliverTo };
}

module.exports = { createHeldEvents };
