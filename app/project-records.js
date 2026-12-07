'use strict';
/**
 * The per-project half of what main.js owns (single-instance PR 2, step 4): for each project window, its secret service (over its own
 * vault: the Q1 default, "unlocking in A leaves B locked"), its layout store, the two layout syncs, and the stops of the watchers that
 * follow its layout files. Made when a window is, stopped when it is disposed.
 *
 * The IPC handlers stay registered once in main; they reach a window's record through the window (stripOwner / viewOwner):
 *
 *   secretsOf(pw)           that window's secret service, or null
 *   scopeFor(registry, pick)  the `scopeFor(sender)` app/layout-bridge.js takes: { store, sync, send } of the window that owns the
 *                           sender, `pick` naming which sync ('layoutSync' | 'treeSync'), or null for a sender no window owns
 *
 * Pure: every effect (the vault, the stores, the watchers) is a factory handed in, so this loads under plain node.
 *
 * The two factories main hands in are made here too, over what only main has (Electron's safeStorage and clipboard, the UI store):
 *
 *   secretsMaker({ vaultFile, crypto, clipboard })   makeSecrets: a window's secret service over its own vault
 *   layoutStoreMaker({ fallback, log })               makeLayoutStore: a window's layout store in its own `.claude-custom` folder
 */
const fs = require('fs');
const { createSecretService } = require('./secret-service');
const { createVault } = require('./secret-vault');
const { createProjectLayoutStore } = require('./project-layout-store');
const { createStore } = require('../host/store');
const { lookDir, lookDirState, ensureLookDir } = require('../host/style');
const { samePath } = require('../host/project-layout');

// The secret store lives in main. Not in the host: the host owns the
// pty, so keeping secrets out of it means no wiring mistake can put one into
// the session. Not in the renderer: the window would then hold the file and
// every value in it.
function secretsMaker({ vaultFile, crypto, clipboard }) {
  return function makeProjectSecrets(p) {
    const { stateRoot: STATE_ROOT, root: PROJECT_ROOT, launchCwd: LAUNCH_CWD } = p;
    return createSecretService({
      // The project's STATE root: secrets are scoped to the project (every tab
      // shares them) unless explicitly shared; the vault file itself is
      // per-INSTALL, which is why the scope has to be enforced rather than implied
      // by where the file lives. NEW entries go under it.
      project: STATE_ROOT,
      // ...and entries saved earlier stay visible: under the project root (the
      // container path, before the 2026-09-28 layout move) or the folder this
      // window was launched on. Visibility only; `add` still gets ONE path.
      scopes: [PROJECT_ROOT, LAUNCH_CWD].filter((p) => !samePath(p, STATE_ROOT)),
      // DELIBERATELY NOT WRAPPED IN try/catch, and that rests on an invariant:
      // `createVault` CONSTRUCTS FOR ANY BYTES ON DISK, reporting the vault as
      // healthy or damaged rather than throwing.
      //
      // Miguel asked for this line, and the history is why. When `load()` threw on
      // a malformed lock record, this call took the whole window down with it --
      // no panel, no damage message, no melt button (Dexter G3). Wrapping it here
      // would have been worse: a window whose vault panel is silently dead is the
      // class this repo has already paid for four times (careerDisplay,
      // quotaDisplay, isPanelToggle, `.vault-row`). So the throw was removed
      // instead of the crash being caught.
      //
      // The invariant is pinned as a RULE, not by example, in
      // test/vault-damaged-path.test.js -- eighteen adversarial byte shapes
      // including a UTF-8 BOM. If you add a throw to `load()`, that test fails and
      // this comment is what it means.
      vault: createVault({
        file: vaultFile,
        crypto,
      }),
      clipboard: {
        writeText: (t) => clipboard.writeText(t),
        readText: () => clipboard.readText(),
        clear: () => clipboard.writeText(''),
      },
    });
  };
}

// The dock layout (layout pass L1, see layout-bridge.js). A tab's OWN layout is its host's business, not main's.
// BACKLOG #211: the layout is each PROJECT's own, in its `.claude-custom` folder, so another project's window is never moved by this one; the
// install-wide file (`fallback`) only seeds a project that has none yet. Presets stay install-wide (main's registerIpc).
function layoutStoreMaker({ fallback, log = (...a) => console.warn(...a) }) {
  return function makeProjectLayoutStore(p) {
    const STATE_ROOT = p.stateRoot;
    return createProjectLayoutStore({
      project: createStore({ dir: lookDir(STATE_ROOT) }), fallback,
      usable: () => lookDirState(STATE_ROOT, fs) !== 'foreign', log,
      prepare: () => {
        if (lookDirState(STATE_ROOT, fs) === 'foreign') throw new Error('.claude-custom is a link to somewhere else');
        ensureLookDir(STATE_ROOT, fs);
      },
    });
  };
}

function createProjectRecords({ makeSecrets, makeLayoutStore, watch, pushToProject, log = () => {} }) {
  for (const [name, fn] of Object.entries({ makeSecrets, makeLayoutStore, watch, pushToProject })) {
    if (typeof fn !== 'function') throw new Error(`createProjectRecords: missing ${name}`);
  }
  const records = new Map();       // window -> record

  function make(pw) {
    if (records.has(pw)) return records.get(pw);
    const secrets = makeSecrets(pw);
    const layoutStore = makeLayoutStore(pw);
    const layoutSync = {};
    const treeSync = {};
    const send = pushToProject(pw);
    const stops = watch({ pw, layoutStore, layoutSync, treeSync, send }) || [];
    const record = { secrets, layoutStore, layoutSync, treeSync, stops };
    records.set(pw, record);
    return record;
  }

  function stop(pw) {
    const record = records.get(pw);
    if (!record) return;
    records.delete(pw);
    for (const stopOne of record.stops) { try { stopOne(); } catch (err) { log(`[main] stopping a layout watcher failed: ${err && err.message}`); } }
  }

  const get = (pw) => (pw ? records.get(pw) || null : null);

  return {
    make, stop, get,
    size: () => records.size,
    secretsOf: (pw) => { const r = get(pw); return r ? r.secrets : null; },
    /** `owner(sender)` is the window of that sender (a registry resolver); the answer is a layout-bridge scope, or null. */
    scopeFor: (owner, pick) => (sender) => {
      const pw = owner(sender);
      const r = get(pw);
      return r ? { store: r.layoutStore, sync: r[pick], send: pushToProject(pw) } : null;
    },
  };
}

module.exports = { createProjectRecords, secretsMaker, layoutStoreMaker };
