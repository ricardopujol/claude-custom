'use strict';
/**
 * The ▾ menu's Open names the host it means by port (#239). A project window holds that port as a hint until ONE port choice for a tab
 * on the host's folder takes it (host/port-for-project.js resolvePort `hint`), then it is gone (PR #273 Miguel G1): a later tab on that
 * folder, after the host ended and its ephemeral port was reused, walks as usual. Two ways in, one hint:
 *   a new window for another project's session   set at construction from config.ATTACH_PORT (app/main.js makeWindow)
 *   this project's lane that was closed by hand  set just before reopenFolder (PR #273 Miguel Y2)
 *
 *   createAttachHint({ samePath }) -> { set(cwd, port), take(cwd) -> port | null }
 *
 * Main-process only, no Electron.
 */

const isPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;

function createAttachHint({ samePath }) {
  let hint = null;
  return {
    // A newer Open replaces an older one; a bad folder or port sets nothing.
    set(cwd, port) {
      if (typeof cwd !== 'string' || cwd === '' || !isPort(port)) return;
      hint = { cwd, port };
    },
    // The first ask for the hint's folder takes it, whatever the walk then decides; another folder's ask leaves it.
    take(cwd) {
      if (hint === null || typeof cwd !== 'string' || !samePath(cwd, hint.cwd)) return null;
      const { port } = hint;
      hint = null;
      return port;
    },
  };
}

module.exports = { createAttachHint };
