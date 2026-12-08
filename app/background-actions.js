'use strict';
/**
 * The ▾ menu's effects (Windowless sessions PR 2), out of app/main.js so they
 * are tested rather than read (Miguel, PR 2 Y1). main.js hands in every effect
 * -- a tab select, a window spawn, the dialogs, stopHost -- and draws the menu.
 *
 *   menuTemplate(model, { open, stop }) -> an Electron Menu template
 *   createBackgroundActions(deps) -> { open(open), stop(row), stopAll(rows) }
 *   popupUntilClosed(menu, win) -> resolves when the menu OR the window closes
 *
 * Main-process only (required, never a page <script>).
 */

const { ENDED, stopRows } = require('../host/stop-folder');

// Windows menus read `&` as a mnemonic marker; a folder name is not one.
const menuText = s => String(s).replace(/&/g, '&&');

function menuTemplate(model, { open, stop, stopAll }) {
  const items = model && Array.isArray(model.items) ? model.items : [];
  const template = items.map(it => ({
    label: menuText(it.label),
    submenu: [
      { label: it.open && it.open.kind === 'select-tab' ? 'Go to its tab' : 'Open', enabled: it.open !== null,
        click: () => open(it.open) },
      { label: 'Stop…', enabled: it.stop, click: () => stop(it.row) },
    ],
  }));
  if (model && model.stopAll && items.length) {
    const all = model.stopAll;
    template.push({ type: 'separator' });
    template.push({ label: 'Stop all in this project…', enabled: all.enabled, click: () => stopAll(all.rows) });
  }
  if (model && model.footer) {
    if (template.length) template.push({ type: 'separator' });
    template.push({ label: menuText(model.footer), enabled: false });
  }
  return template;
}

// The *Stop all* confirmation's detail: the folders, at most ten (Miguel G4).
const STOP_ALL_SHOWN = 10;
function stopAllDetail(rows) {
  const shown = rows.slice(0, STOP_ALL_SHOWN).map(r => r.cwd);
  if (rows.length > STOP_ALL_SHOWN) shown.push(`… and ${rows.length - STOP_ALL_SHOWN} more`);
  return `${shown.join('\n')}\n\nTheir claudes end with them. A session with a window open is never stopped.`;
}

/**
 * deps: select(key), focusWindow(), openProject({ cwd, port }) -> Promise (main's one open: another project's session gets a window here),
 *       thisProject(row) -> bool, laneFor(row) -> key|null, reopenLane(row) -> Promise<key|null> (one window per project),
 *       hintAttach(cwd, port) (optional, #239: the window's per-folder Open hint, app/attach-hint.js),
 *       confirmStop(row) -> bool, confirmStopAll(rows) -> bool, inform(text),
 *       stopHost(row) -> result, log(msg)
 */
function createBackgroundActions(deps) {
  // A tab here is selected; a host of this project is shown here; another project's host gets its project's window in this process.
  // Answers what it did: { selected } | { reopening } | { opening } | null.
  function open(o) {
    if (!o) return null;
    if (o.kind === 'select-tab') { deps.select(o.key); deps.focusWindow(); return { selected: o.key }; }
    try {
      // One window per project: a host of THIS project is shown here, never in a window of its own. Its tab is selected; a lane that was
      // closed by hand is reopened (and selected) here; either way the window comes forward. thisProject / laneFor / reopenLane are main's
      // (the project check, the tab lookup, tab-shell's reopenFolder).
      if (typeof deps.thisProject === 'function' && deps.thisProject(o)) {
        // #239 (PR #273 Dexter F1, Miguel Y2): the lane's tab, selected or reopened below, attaches to THIS host (app/attach-hint.js)
        if (typeof deps.hintAttach === 'function') deps.hintAttach(o.cwd, o.port);
        const key = typeof deps.laneFor === 'function' ? deps.laneFor(o) : null;
        if (key) {
          deps.select(key);
          deps.focusWindow();
          deps.log(`[main] Open (background): selected lane ${key} in this window (port ${o.port}, ${o.cwd})`);
          return { selected: key, here: true };
        }
        if (typeof deps.reopenLane === 'function') {
          Promise.resolve().then(() => deps.reopenLane(o)).then(
            (k) => {
              deps.focusWindow();
              deps.log(`[main] Open (background): ${k ? `reopened lane ${k}` : 'no lane for it'} in this window (port ${o.port}, ${o.cwd})`);
            },
            (err) => deps.log(`[main] Open (background) reopen failed: ${err && err.message}`),
          ).catch(() => {});
          return { reopening: true, here: true };
        }
        deps.focusWindow();
        deps.log(`[main] Open (background): no lane for it in this window (port ${o.port}, ${o.cwd})`);
        return { selected: null, here: true };
      }
      // Another project's session: a window for it in THIS process (single-instance PR 3; DESIGN_TABS_SESSIONS.md 3.4, "never an
      // attach-only window"), through main's one open, with the port so that session's tab is the one selected.
      Promise.resolve(deps.openProject({ cwd: o.cwd, port: o.port })).then(
        (r) => deps.log(`[main] Open (background): ${r && r.ok ? 'opened' : `not opened (${(r && r.error) || 'no answer'})`} for port ${o.port}, ${o.cwd}`),
        (err) => deps.log(`[main] Open (background) failed: ${err && err.message}`),
      ).catch(() => {});
      return { opening: true };
    } catch (err) {
      deps.log(`[main] Open (background) failed: ${err && err.message}`);
      return null;
    }
  }

  async function stop(row) {
    if (!(await deps.confirmStop(row))) return { outcome: 'cancelled' };
    let r;
    try {
      r = await deps.stopHost(row);
    } catch (err) {
      deps.log(`[main] Stop (background) failed: ${err && err.message}`);
      r = { outcome: 'failed', text: "Couldn't stop that session.", how: null, reason: null };
    }
    deps.log(`[main] Stop (background): ${r.outcome} (pid ${row.pid}, port ${row.port}, build ${row.build}, how ${r.how || 'none'}` +
      (r.reason ? `, controls skipped: ${r.reason}` : '') + ')');
    // Stopped is its own answer: the row is gone from the next list.
    if (r.outcome !== 'stopped') await deps.inform(r.text);
    return r;
  }

  // *Stop all in this project* (PR 3): one confirmation, then each session by
  // the same stopHost, one at a time (each waits for its claude to end), and one
  // summary naming whatever was kept and why.
  async function stopAll(rows) {
    if (!(await deps.confirmStopAll(rows))) return { outcome: 'cancelled' };
    // The CLI's loop (host/stop-folder.js), so the two can't drift (Miguel Y2).
    const results = await stopRows(rows, deps.stopHost);
    for (const x of results) {
      deps.log(`[main] Stop all (background): ${x.outcome} (pid ${x.row.pid}, port ${x.row.port}, build ${x.row.build}, how ${x.how || 'none'})`);
    }
    const ended = results.filter(x => ENDED.has(x.outcome)).length;
    const kept = results.filter(x => !ENDED.has(x.outcome)).map(x => `${x.row.cwd}: ${x.text}`);
    await deps.inform([`Stopped ${ended} of ${rows.length} session${rows.length === 1 ? '' : 's'}.`, ...kept].join('\n'));
    return { outcome: 'done', results };
  }

  return { open, stop, stopAll };
}

// The popup's callback may never run if the window is destroyed with the menu
// open (Miguel, PR 2 Y2), which would leave main's one-at-a-time flag set and
// the ▾ button dead. So the window closing ends the wait too.
function popupUntilClosed(menu, win) {
  if (!win || win.isDestroyed()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { win.removeListener('closed', done); resolve(); };
    win.once('closed', done);
    menu.popup({ window: win, callback: done });
  });
}

module.exports = { menuTemplate, createBackgroundActions, popupUntilClosed, stopAllDetail };
