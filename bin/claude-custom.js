#!/usr/bin/env node
'use strict';
/**
 * claude-custom <folder>
 * claude-custom <folder> --stop
 * claude-custom --home
 * claude-custom --version
 *
 * Opens the harness on any project. The folder is passed through as given:
 * app/main.js folds it with projectOf (host/project-layout.js), so a folder
 * inside a container project opens that project's tab window with the
 * folder's own tab selected. Deliberately thin: every decision it makes
 * is already tested elsewhere, so what is left here is argument handling and a
 * spawn. The PORT is not chosen here -- app/main.js resolves it, because only
 * main can probe for an occupant and it must do so at the moment it attaches,
 * not whenever the launcher happened to look.
 */

const { spawn } = require('child_process');
const path = require('path');
const { resolveLaunchTarget, parseCli, launchEnv, homeEnv } = require('../host/launch-target');
const { versionText, electronLaunch } = require('../host/exe-entry');
const { portForCwd } = require('../host/port-for-project');

const INSTALL_DIR = path.join(__dirname, '..');

const argv = process.argv.slice(2);
let cli;
try {
  cli = parseCli(argv, { cwd: process.cwd() });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

if (cli.cmd === 'version') {
  // One stable line, the same one claude-custom.exe prints. A line that couldn't be written is a failed run.
  let wrote = true;
  try { require('fs').writeSync(1, versionText(require('../package.json')) + String.fromCharCode(10)); } catch { wrote = false; }
  process.exit(wrote ? 0 : 1);
}

if (cli.cmd === 'help') {
  console.log(`claude-custom [folder]
claude-custom [folder] --stop
claude-custom --home
claude-custom --version

  Opens the claude-custom harness on a project folder.
  With no folder, opens the one you are standing in.

  --home  Opens Jiandu Home (the list of your projects) and no project. A
          Jiandu already running shows its Home; there is one Home per Jiandu.

  A project laid out as a container (<root>/dev plus a sibling folder per git
  worktree) opens ONE window with a tab per worktree, whichever of those folders
  you name: launching from dev/ or from a sibling opens the project window with
  THAT worktree's tab selected. Any other folder opens as a single-tab window.

  The port is derived from each worktree's path, so two projects can be open at
  once and reopening a window finds the hosts it left running. Set
  CLAUDE_CUSTOM_PORT to override it for one launch (that launch is single-tab).

  --stop  Opens no window. Stops every claude-custom session using the folder
          -- working in it or in a folder inside it, or run from a build that
          lives there -- from this build and the builds beside it, so the
          folder can be removed. A session with a window open is never
          stopped, and nothing is stopped that can't be proven to be that
          session. Prints one line per session, then a note when not every
          session could be checked.
          exit 0  nothing is left serving the folder
          exit 3  something may still be: a session was kept, one started
                  meanwhile, or not every session could be checked
          exit 1  a usage error: an unknown option, two folders, an empty name

  --version  Prints one line, claude-custom <version>, and exits.`);
  process.exit(0);
}

if (cli.cmd === 'stop') {
  // Plain Node, no window: the worktree scripts call this before removing a
  // folder (Windowless sessions PR 3). Same deps as the ▾ menu's Stop.
  const { listBackgroundHosts } = require('../host/background-hosts');
  const { stopHost } = require('../host/stop-holder');
  const { listDeps, hostStopDeps } = require('../host/stop-deps');
  const { stopFolder, stopExitCode, stopReportLines } = require('../host/stop-folder');
  // A console on Windows is written asynchronously: exiting at once can cut the
  // report short. Let it drain, but never hang a script on a stray handle.
  const finish = (code) => {
    process.exitCode = code;
    setTimeout(() => process.exit(code), 1000).unref();
  };
  // "Something may still be serving it" until the stop says otherwise: a run
  // that ends any other way is never read as clear (Dexter, PR #83 F8).
  process.exitCode = 3;
  stopFolder({ folder: cli.folder }, {
    list: () => listBackgroundHosts({ ownInstall: INSTALL_DIR }, listDeps(INSTALL_DIR)),
    stopHost: row => stopHost({ row }, hostStopDeps()),
  }).then((rep) => {
    for (const line of stopReportLines(rep)) console.log(line);
    finish(stopExitCode(rep));
  }, (err) => {
    console.error(`claude-custom --stop failed: ${err && err.message}`);
    finish(3);
  });
  return;
}

// electron is resolved from the install's own node_modules rather than the PATH: the launcher can be run from anywhere, and
// "anywhere" rarely has the right electron on it. An installed build ships no node_modules/electron (it's a devDependency), so there
// the Electron to start is this very exe (the picker runs this script under it): started without ELECTRON_RUN_AS_NODE (launchEnv and
// homeEnv drop it) and with no folder argument, since CLAUDE_CUSTOM_CWD in `env` is the hand-off.
function spawnApp(env) {
  let electronStart;
  try {
    electronStart = electronLaunch({ installDir: INSTALL_DIR, execPath: process.execPath });
  } catch (err) {
    console.error(err.message);   // a checkout with no working electron: say so, never start a bare Node in its place
    process.exit(1);
  }
  const { exe: electron, args: electronArgs } = electronStart;
  const child = spawn(electron, electronArgs, {
    stdio: 'inherit',
    env,
  });
  child.on('exit', code => process.exit(code == null ? 1 : code));
}

// Jiandu Home (documentation/DESIGN_PROJECT_HUB.md H3): no folder to check; the running Jiandu shows its Home, or this one starts with it.
if (cli.cmd === 'home') {
  spawnApp(homeEnv(process.env));
  return;
}

let target;
try {
  target = resolveLaunchTarget(cli.arg, { cwd: process.cwd() });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

console.log(`claude-custom: ${target}  (port ~${portForCwd(target)})`);
spawnApp(launchEnv(process.env, target));
