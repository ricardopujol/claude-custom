'use strict';
/**
 * The end of a guarded probe's plain-node parent (verify/probe-top-bar-live.js): its Electron child has ended in some way, and the
 * parent puts the guarded settings back and decides the exit code.
 *
 * PR #284 r1, Miguel Y3: the parent exited `code ?? 0`, so a child killed by a signal (code null) was "green", and a restore that
 * failed (the user's real settings still modified) only printed a line and exited with the child's code. Now:
 *   - a restore that failed, or a process this run started still alive (Dexter 9; the stash is kept)
 *                                                 -> RESTORE_FAILED_EXIT (3), whatever the child said;
 *   - the user's settings.json does not parse     -> 1;
 *   - the child died by a signal (code null)      -> 1;
 *   - otherwise                                   -> the child's own code.
 */
const fs = require('fs');

const RESTORE_FAILED_EXIT = 3;

function settleAfterChild({ code, signal = null, guard, userSettings, log = (m) => console.log(m),
  findSurvivors = () => [], endSurvivors = (list) => list }) {
  // Dexter 9: a hard-killed child does not take its host (and the host's `claude`) with it on Windows, and that CLI may still save
  // settings after the restore. So the hosts this run started are ended first, each through its proven start; one that could not be
  // ended keeps the stash (holdStash: no later restore drops it) and the run is not green.
  let survivors = [];
  try { survivors = findSurvivors(); } catch (err) { log(`FAIL  could not list the hosts this run started: ${err.message}`); survivors = null; }
  if (survivors && survivors.length) {
    log(`the child left ${survivors.length} host(s) of this run alive: ${survivors.map((h) => `pid ${h.pid} (port ${h.port})`).join(', ')}; ending them`);
    survivors = endSurvivors(survivors);
  }
  const survivorLeft = survivors === null || survivors.length > 0;
  if (survivorLeft) {
    guard.holdStash();
    log(survivors === null
      ? `FAIL  whether a process of this run is still alive is unknown; the stash is kept at ${guard.stashFile}`
      : `FAIL  ${survivors.map((h) => `pid ${h.pid}`).join(', ')} still alive and may write the settings again; the stash is kept at ${guard.stashFile}`);
  }
  let restoreFailed = false;
  try {
    const changed = guard.restore();
    if (changed.length) log(`parent restored (the child had not): ${changed.join(', ')}`);
  } catch (err) {
    restoreFailed = true;
    log(`FAIL  settings restore FAILED in the parent: ${(err && err.message) || err}`);
  }
  let parses = true;
  if (userSettings && fs.existsSync(userSettings)) {
    try { JSON.parse(fs.readFileSync(userSettings, 'utf8')); log(`${userSettings} parses after the run`); } catch (err) {
      parses = false;
      log(`FAIL  ${userSettings} does NOT parse after the run: ${err.message}`);
    }
  }
  if (restoreFailed || survivorLeft) return RESTORE_FAILED_EXIT;
  if (!parses) return 1;
  if (code === null || code === undefined) {
    log(`FAIL  the Electron child ended by ${signal || 'an unknown cause'} with no exit code`);
    return 1;
  }
  return code;
}

module.exports = { settleAfterChild, RESTORE_FAILED_EXIT };
