'use strict';
/**
 * One slow read for the whole process, shared (fix/tray-menu-speed). Made for the list of every running host
 * (host/background-hosts.js listBackgroundHosts): two powershell.exe runs, MEASURED 7.7-9.2 s a read on Raider (2026-11-28), which the
 * tray's right-click menu and Jiandu Home's cards both need.
 *
 *   createSharedRead({ read, now }) -> { refresh(), latest() }
 *     refresh()  -> Promise<value>: a new read, or the one in flight (never two at once, so a read never lands over a newer one).
 *                   A failed read rejects its callers and keeps the last good value; the next refresh reads again.
 *     latest()   -> { value, at } of the last read that landed (`at` = now() when it landed), or null when none has.
 *
 * No timer: it reads only when asked (Home asks on its own cadence, the tray at its start and after each menu). No Electron.
 */

function createSharedRead({ read, now = Date.now } = {}) {
  let last = null;
  let inFlight = null;

  function refresh() {
    if (inFlight) return inFlight;
    inFlight = Promise.resolve()
      .then(() => read())
      .then((value) => { last = { value, at: now() }; return value; })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  const latest = () => (last ? { value: last.value, at: last.at } : null);

  return { refresh, latest };
}

module.exports = { createSharedRead };
