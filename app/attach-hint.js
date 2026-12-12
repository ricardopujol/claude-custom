'use strict';
/**
 * The ▾ menu's Open names the host it means by port (#239). The project window that serves that project holds the port as a hint FOR THAT
 * FOLDER (PR #273 Dexter F1: one value per window sent a second Open's tab to the first Open's port, and it spawned a duplicate). The port
 * choice for a tab on that folder (host/port-for-project.js resolvePort `hint`) takes its own hint once, whatever the walk then decides;
 * after that it walks as usual (Miguel G1: a reused ephemeral port is never asked twice). Every Open reaches the window that serves it:
 *   a new window                          set at construction from config.ATTACH_PORT (app/main.js makeWindow)
 *   a window already open, or opening     app/project-lifecycle.js bringForward -> the window's hintAttach, before showLane
 *   this project's ▾ Open (select/reopen) app/background-actions.js -> deps.hintAttach, before select / reopenLane (Miguel Y2)
 *
 *   createAttachHint({ keyOf }) -> { set(cwd, port), take(cwd) -> port | null }     keyOf: a folder's one spelling (host/project-layout normPath)
 *
 * Main-process only, no Electron.
 */

const isPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;

function createAttachHint({ keyOf }) {
  const hints = new Map();               // keyOf(cwd) -> port
  const key = (cwd) => (typeof cwd === 'string' && cwd !== '' ? keyOf(cwd) || null : null);
  return {
    // A newer Open on the same folder replaces that folder's hint; a bad folder or port sets nothing.
    set(cwd, port) {
      const k = key(cwd);
      if (k === null || !isPort(port)) return;
      hints.set(k, port);
    },
    // The first ask for a folder takes that folder's hint; other folders' hints stay.
    take(cwd) {
      const k = key(cwd);
      if (k === null || !hints.has(k)) return null;
      const port = hints.get(k);
      hints.delete(k);
      return port;
    },
  };
}

module.exports = { createAttachHint };
