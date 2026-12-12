'use strict';
/**
 * The environment a session's pty is started with (host/host.js startSession), for each kind of session the host starts: the
 * branch's `claude`, a side session's `claude`, and a shell tab's program. Pure, so it can be tested; host.js only supplies the parts.
 *
 *   ptyEnv({ kind: 'branch' | 'side' | 'shell', base, shellEnv, sessionEnv, providerEnv, modEnv }) -> env
 *
 *   base         cleanEnv(): the person's environment without the harness's own variables (forPty below, then the session markers)
 *   shellEnv     host/launch-target.js shellEnv, applied to `base` for a shell tab only
 *   sessionEnv   the worktree's own (WORKTREE_NAME, COMPOSE_PROJECT_NAME, WORKTREE_PORT_BASE; Extension X3)
 *   providerEnv  the provider's (a claude session only)
 *   modEnv       the mod server's port and token (a claude session only; {} when the mod server isn't up)
 *
 * HARNESS_SESSION_ENV goes into every kind and wins over anything inherited (BACKLOG #74 F (2), Ricardo 2026-11-06: "Only inside
 * claude-custom"): PYTHON_BASIC_REPL=1, so a Python REPL started with no console (an agent's background shell) gets EOF and exits
 * instead of looping into a multi-GB task-output file. Only the env handed to pty.spawn: nothing is set user-wide, and his own
 * terminals and Python prompt outside the app don't change.
 *
 * What a tab's pty must NOT inherit from its host (forPty, PR #203):
 *
 * ELECTRON_RUN_AS_NODE. host/tab-env.js starts every host with it set, because a host IS Electron's exe running as plain Node. It
 * must stop there: if the session's `claude` (and every command it runs) inherits it, an Electron exe started from inside the tab
 * (claude-custom.exe, a second Electron app, a probe) starts as Node too, with errors that name anything but the cause (CLAUDE.md,
 * "ELECTRON_RUN_AS_NODE is inherited"). Windows variable names are case-insensitive, so every spelling goes.
 *
 * The host's per-tab identity (PER_TAB_KEYS: CLAUDE_CUSTOM_PORT, _TOKEN, _CWD, ...). A `claude-custom.exe C:\other` typed in the tab
 * would otherwise carry the tab's port into a window for another folder (it would refuse: "that port serves another folder"), and a
 * bare `claude-custom.exe` would attach a second window to the tab's own host. The same reason host/launch-target.js launchEnv strips
 * the namespace for the launcher. The pty gets its own markers (CLAUDE_CUSTOM_SESSION, the mod port and token) added after this.
 */
const { PER_TAB_KEYS } = require('./tab-env');

const HARNESS_SESSION_ENV = Object.freeze({ PYTHON_BASIC_REPL: '1' });

function ptyEnv({ kind, base = {}, shellEnv = (e) => e, sessionEnv = {}, providerEnv = {}, modEnv = {} } = {}) {
  const term = { TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  if (kind === 'shell') {
    // A5: an arbitrary program gets the person's environment and the worktree's, and none of the harness's own.
    return { ...shellEnv({ ...base }), ...term, ...sessionEnv, ...HARNESS_SESSION_ENV };
  }
  return {
    ...base,
    ...term,
    // Marks this session as harness-hosted; the hook bridge keys off it later.
    CLAUDE_CUSTOM_SESSION: '1',
    ...modEnv,
    ...sessionEnv,
    ...providerEnv,
    ...HARNESS_SESSION_ENV,
  };
}

const NODE_MODE = 'ELECTRON_RUN_AS_NODE';
const IDENTITY = new Set(PER_TAB_KEYS.map(k => k.toUpperCase()));

function without(env, drop) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (!drop(k.toUpperCase())) out[k] = v;
  return out;
}

function withoutNodeMode(env) {
  return without(env, (up) => up === NODE_MODE);
}

/** The environment a tab's pty starts from: no node mode, and none of the host's per-tab identity. */
function forPty(env) {
  return without(env, (up) => up === NODE_MODE || IDENTITY.has(up));
}

module.exports = { ptyEnv, HARNESS_SESSION_ENV, withoutNodeMode, forPty };
