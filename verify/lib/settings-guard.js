'use strict';
/**
 * Snapshot files a probe's `/model` may rewrite, and put them back byte for byte.
 *
 * Written against Miguel's PR #67 review (M1): the probe restored settings only
 * in a `finally`, and process-hygiene's SIGINT handler ends with
 * `process.exit(130)`, which skips every pending `finally`. A Ctrl+C mid-run left
 * ~/.claude/settings.json modified. `restore()` is SYNCHRONOUS, so it is safe on
 * the 'exit' event -- which DOES fire for process.exit() -- and `installExitRestore`
 * registers it there. Call it BEFORE anything that can rewrite the files.
 *
 * Every write is a temp file + rename in the same folder (CLAUDE.md: never open the
 * real file with 'w' before the write is sure to succeed): a failed restore leaves
 * the file as it was, never truncated.
 *
 * DURABLE (`openDurableSettingsGuard`, 2026-12-06, the probe-debt lane): a HARD kill
 * (TerminateProcess, a tool timeout) runs no exit handler, so an in-memory snapshot
 * dies with the process and ~/.claude/settings.json keeps whatever /model wrote.
 * The durable guard also writes the originals to `<stashDir>/settings-stash-<pid>.json`
 * (stashDir: ONE per-user folder, see userStashDir) and removes it only once every
 * file is back. The next run, from any checkout, looks at every stash there first:
 *   - a stash whose files all still equal their originals: the earlier run did
 *     restore (or touched nothing); the stash is dropped and the run goes on;
 *   - a stash with a file that differs: the run is REFUSED, naming the file and
 *     the stash. It never writes the stale original over the user's settings on
 *     its own: the user may have edited them since.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const { readOrAbsent, rmIfThere, writeAtomic } = require('./safe-fs');

const STASH_NAME = 'settings-stash.json';

// Only ENOENT is "absent"; any other read error throws (PR #284 r1 B1: an EPERM read as absent made restore delete the real file).
const readOrNull = readOrAbsent;
const sameBytes = (a, b) => (a === null ? b === null : (b !== null && a.equals(b)));

/*
 * WHOSE change it is (PR #284 r1, Dexter 4). The guard restored ANY difference, so an edit someone else made during the run (Syncthing
 * bringing an allow rule from the other machine, another session's "don't ask again") was silently reverted. The probe's own change is
 * what /model and /effort write: the keys in OWN_KEYS. A file that differs from its original in anything else, that no longer parses,
 * or that was deleted, is NOT written over: the restore fails naming it, and the durable guard keeps its stash.
 * Q (open, Ricardo): a real settings file changed during a probe by someone else. This is the default built until he decides.
 */
const OWN_KEYS = Object.freeze(['model', 'effortLevel']);

function parsedObject(bytes) {
  if (bytes === null) return {};
  try {
    const v = JSON.parse(bytes.toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch { return undefined; }
}
function withoutKeys(obj, keys) {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}
// Why `now` is not only the probe's own change from `before`, or null when it is.
function foreignChange(before, now, ownKeys) {
  if (before !== null && now === null) return 'it was deleted during the run';
  const a = parsedObject(before);
  const b = parsedObject(now);
  if (a === undefined || b === undefined) return 'it is not a JSON object, so whose change it is cannot be told';
  if (!isDeepStrictEqual(withoutKeys(a, ownKeys), withoutKeys(b, ownKeys))) {
    return `it changed during the run beyond the probe's own keys (${ownKeys.join(', ')}): someone else edited it`;
  }
  return null;
}

function createSettingsGuard(files, { snapshot: given = null, onRestored = null, ownKeys = OWN_KEYS } = {}) {
  const snapshot = given || new Map(files.map((f) => [f, readOrNull(f)]));
  let exitListener = null;

  // Returns the files that had changed (and are now put back). Idempotent.
  // EVERY file is tried (PR #284 r1, Miguel Y1 = Dexter 7: the first failure used to stop the loop and leave the later files as
  // /model wrote them). The failures are collected and thrown as ONE error naming each file; `onRestored` (the durable guard's
  // stash drop) runs only when none failed.
  function restore() {
    const changed = [];
    const failed = [];
    for (const [f, before] of snapshot) {
      try {
        const now = readOrNull(f);
        if (sameBytes(before, now)) continue;
        const foreign = foreignChange(before, now, ownKeys);
        if (foreign) { failed.push({ file: f, why: `not written over: ${foreign}` }); continue; }
        if (before === null) rmIfThere(f); else writeAtomic(f, before);
        changed.push(f);
      } catch (err) {
        failed.push({ file: f, why: (err && err.message) || String(err) });
      }
    }
    if (failed.length) {
      const kept = api.stashFile ? `; the originals are kept in ${api.stashFile}` : '';
      const err = new Error(`settings restore failed for ${failed.length} file(s): ${failed.map((x) => `${x.file} (${x.why})`).join('; ')}${kept}`);
      err.failed = failed;
      err.changed = changed;
      throw err;
    }
    if (onRestored && !held) onRestored();
    return changed;
  }
  // Sticky: once a caller knows a process it started may still write the files (PR #284 r1 Dexter 9), no later restore -- the
  // 'exit' handler's included -- drops the durable stash.
  let held = false;
  const holdStash = () => { held = true; };

  function installExitRestore() {
    if (exitListener) return;
    exitListener = () => { try { restore(); } catch { /* nothing more can be done at exit */ } };
    process.on('exit', exitListener);
  }

  function uninstallExitRestore() {
    if (!exitListener) return;
    process.removeListener('exit', exitListener);
    exitListener = null;
  }

  const api = { restore, holdStash, installExitRestore, uninstallExitRestore, stashFile: null, _snapshot: snapshot };
  return api;
}

/*
 * WHERE the stash lives (PR #284 r1, Miguel Y2 = Dexter 3): the guarded files are user-wide (~/.claude/settings*.json), so their stash is
 * too. It was `<checkout>\.harness\...`: a run killed in worktree A left its stash there, and a run from worktree B (or `dev`) never saw
 * it, snapshotted the clobbered settings as "original", and `/merged` then removed A's .harness with the only copy. Now every run, from
 * every checkout, writes `settings-stash-<pid>.json` in ONE per-user folder and reads every stash in it before it starts.
 */
function userStashDir(env = process.env) {
  return path.join(env.LOCALAPPDATA || os.tmpdir(), 'claude-custom', 'probe-stash');
}
// The stash holds each guarded file WHOLE, base64 (Miguel S8): settings.json can carry `env` with tokens, so it lives in the same
// per-user trust domain as the files themselves, and it is deleted as soon as a restore puts every file back.
const stashFileOf = (stashDir, pid = process.pid) => path.join(stashDir, `settings-stash-${pid}.json`);
const STASH_FILE_RE = /^settings-stash(-\d+)?\.json$/;   // the per-run name, and the one-file name of the first version

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return !!err && err.code === 'EPERM'; }
}

/** What a stash file says: { pid, at, files: [{ file, original: Buffer|null }] }, or null when it can't be read or parsed. */
function readStashFile(stashFile) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(stashFile, 'utf8')); } catch { return null; }
  if (!doc || !Array.isArray(doc.files)) return null;
  return { pid: doc.pid, at: doc.at, files: doc.files.filter((e) => e && typeof e.file === 'string')
    .map((e) => ({ file: e.file, original: typeof e.b64 === 'string' ? Buffer.from(e.b64, 'base64') : null })) };
}

/**
 * Judge every leftover stash in `stashDir`. A refusal's text, or null when the run may go on (leftovers whose files all equal their
 * originals are dropped: the earlier run restored, or touched nothing).
 */
function judgeLeftovers(stashDir) {
  let names = [];
  try { names = fs.readdirSync(stashDir).filter((n) => STASH_FILE_RE.test(n)); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    return `the stash folder ${stashDir} cannot be read (${err.message}); nothing was changed.`;
  }
  for (const name of names) {
    const stashFile = path.join(stashDir, name);
    const left = readStashFile(stashFile);
    if (!left) return `${stashFile} exists but cannot be read; look at it, then delete it.`;
    if (left.pid !== process.pid && pidAlive(left.pid)) {
      return `${stashFile} belongs to a run that is still alive (pid ${left.pid}): two runs must not guard the same settings at once. `
        + 'Wait for it; if that pid is no probe, compare the stash with the files, then delete it.';
    }
    let differs;
    try { differs = left.files.filter((e) => !sameBytes(e.original, readOrNull(e.file))); } catch (err) {
      return `a guarded file could not be read to judge the leftover stash ${stashFile} (${err.message}); nothing was changed.`;
    }
    if (differs.length) {
      return `a killed earlier run (pid ${left.pid}, ${left.at}) left ${differs.map((e) => e.file).join(', ')} `
        + `different from the original it saved in ${stashFile}. Compare them and put back what you want, then delete that stash.`;
    }
    rmIfThere(stashFile);
  }
  return null;
}

/**
 * `{ refused: false, guard }` or `{ refused: true, why }`. The guard's restore() also drops the stash once every file is back.
 * `stashDir` defaults to the per-user place (userStashDir); a test passes its own temp folder.
 */
function openDurableSettingsGuard(files, stashDir = userStashDir()) {
  const stashFile = stashFileOf(stashDir);
  const refusal = judgeLeftovers(stashDir);
  if (refusal) return { refused: true, why: refusal };
  let snapshot;
  try { snapshot = new Map(files.map((f) => [f, readOrNull(f)])); } catch (err) {
    return { refused: true, why: `a guarded file could not be read (${err.message}), so its state is unknown; nothing was changed.` };
  }
  fs.mkdirSync(stashDir, { recursive: true });
  writeAtomic(stashFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString(),
    files: [...snapshot].map(([file, b]) => ({ file, b64: b === null ? null : b.toString('base64') })) }));
  const dropStash = () => {
    // Only when every file is really back: a restore that failed half-way keeps the stash for the next run to judge.
    if ([...snapshot].every(([f, b]) => sameBytes(b, readOrNull(f)))) rmIfThere(stashFile);
  };
  const guard = createSettingsGuard(files, { snapshot, onRestored: dropStash });
  guard.stashFile = stashFile;
  return { refused: false, guard };
}

module.exports = { createSettingsGuard, openDurableSettingsGuard, userStashDir, stashFileOf, STASH_NAME, OWN_KEYS };
