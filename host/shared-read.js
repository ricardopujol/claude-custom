'use strict';
/**
 * One slow read for the whole process, shared (fix/tray-menu-speed). Made for the list of every running host
 * (host/background-hosts.js listBackgroundHosts): two powershell.exe runs, MEASURED 7.7-9.2 s a read on Raider (2026-11-28), which the
 * tray's right-click menu and Jiandu Home's cards both need.
 *
 *   createSharedRead({ read, now }) -> { refresh(opts), latest(), forget(fn) }
 *     refresh()               -> Promise<value>: the read in flight, or a new one. Only one read runs at a time, so reads land in the
 *                                order they started and an older read never lands over a newer one.
 *     refresh({ fresh: true }) -> Promise<value> of a read that STARTS AFTER this call: never the one in flight (it waits for it, then
 *                                reads). For an ask made after something changed the world, e.g. Home's re-read after a Stop
 *                                (PR #267 Dexter 1, Miguel Y1). Fresh asks made during one read share the one read after it.
 *                                A failed read rejects its callers and keeps the last good value; the next refresh reads again.
 *     latest()                -> { value, at, failed } of the last read that landed (`at` = now() when it landed; `failed` = the most
 *                                recent read rejected since), or null when none has.
 *     forget(fn)              the world changed under the kept value (a session was stopped): fn(value) -> value is applied to the
 *                                kept value now AND to every read that started before this call, when it lands (it may have seen the
 *                                old world). A read started after it is left alone. A throwing fn changes nothing (PR #267 Dexter 2).
 *
 * No timer: it reads only when asked (Home asks on its own cadence, the tray at its start and after each menu). No Electron.
 */

function createSharedRead({ read, now = Date.now } = {}) {
  let last = null;
  let failed = false;
  let inFlight = null;
  let inFlightSeq = 0;
  let seq = 0;                 // reads started so far; a read's number is its seq when it started
  let forgets = [];            // { upTo, fn }: applied to a read numbered <= upTo when it lands

  const applyForgets = (value, readSeq) => {
    let v = value;
    for (const f of forgets) if (readSeq <= f.upTo) { try { v = f.fn(v); } catch { /* changes nothing */ } }
    return v;
  };

  function start() {
    const mine = ++seq;
    inFlightSeq = mine;
    inFlight = Promise.resolve()
      .then(() => read())
      .then((value) => {
        const v = applyForgets(value, mine);
        last = { value: v, at: now() };
        failed = false;
        // reads land in order: every read numbered <= mine has landed, so a forget no later read needs is dropped
        forgets = forgets.filter((f) => f.upTo > mine);
        return v;
      }, (err) => { failed = true; forgets = forgets.filter((f) => f.upTo > mine); throw err; })
      .finally(() => { if (inFlightSeq === mine) inFlight = null; });
    return inFlight;
  }

  // A read numbered > after: the one in flight if it is that new, else the next one after it.
  function readAfter(after) {
    if (inFlight) {
      if (inFlightSeq > after) return inFlight;
      const next = () => readAfter(after);
      return inFlight.then(next, next);
    }
    return start();
  }

  function refresh({ fresh = false } = {}) {
    if (fresh === true) return readAfter(seq);
    return inFlight || start();
  }

  const latest = () => (last ? { value: last.value, at: last.at, failed } : null);

  function forget(fn) {
    if (typeof fn !== 'function') return;
    forgets.push({ upTo: seq, fn });
    if (last) { try { last = { value: fn(last.value), at: last.at }; } catch { /* changes nothing */ } }
  }

  return { refresh, latest, forget };
}

module.exports = { createSharedRead };
