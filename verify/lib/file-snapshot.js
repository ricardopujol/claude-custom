'use strict';
/**
 * Snapshot a file's exact bytes (or its absence) and put it back.
 *
 * Written for Miguel's PR #68 review, B1: verify/probe-loadout.js deleted the
 * REAL `.harness/state/loadout.json` at start and end without reading it, so
 * running the probe on a checkout where somebody had a belt destroyed the belt,
 * and a Ctrl+C left the probe's own belt on disk for real spawns to pick up.
 *
 * `restore()` is idempotent and never throws: it runs from a SIGINT handler,
 * where an exception would hide the very cleanup it was written to do. It
 * writes to a temp file and renames (CLAUDE.md: never open a file with 'w'
 * before you are sure the write succeeds).
 */
const fs = require('fs');
const path = require('path');
const { readOrAbsent, rmIfThere } = require('./safe-fs');

// null = the file did not exist. ONLY ENOENT means that: any other read error (EPERM, EBUSY ...) throws, so the probe stops before it
// changes anything (PR #284 r1, Miguel B1 / Dexter 5: "absent" made restore delete a file that was there).
function snapshotFile(file) {
  const original = readOrAbsent(file);
  let restored = false;
  return {
    existed: original !== null,
    restore() {
      if (restored) return true;
      try {
        if (original === null) {
          try { fs.unlinkSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        } else {
          const tmp = `${file}.restore${process.pid}`;
          fs.writeFileSync(tmp, original);
          fs.renameSync(tmp, file);
        }
        restored = true;
        return true;
      } catch {
        return false;
      }
    },
  };
}

/*
 * The DURABLE form (#197, PR #242 r2 Miguel Y1). A hard kill of the probe (TerminateProcess, the Bash tool's timeout, TaskStop) runs
 * no exit handler, so snapshotFile's in-memory copy is lost with it and the checkout's real file stays removed; the next run would
 * then snapshot the clobbered state as "original". durableSnapshot also keeps the original ON DISK beside the file
 * (`<file>.probe-orig`, or an empty `<file>.probe-absent` when there was none) until restore() succeeds, and recoverLeftover(file),
 * called at the next start BEFORE the snapshot, puts a leftover back.
 *
 * WHOSE state it is (PR #284 r1, Dexter 8 = Miguel Y7), the settings guard's policy: recovery used to write the killed run's original
 * over whatever the file held, so an edit made after the kill (the person picking another theme in that checkout's app) was lost.
 * The probe now changes the file only through the snapshot -- write(bytes), remove(), or claim() for what an app it started wrote --
 * and each first records that state in `<file>.probe-wrote`. recoverLeftover puts the original back only when the file still holds
 * exactly what the probe recorded (or already equals the original); anything else is 'refused' and nothing is touched.
 */
const asideOf = (file) => `${file}.probe-orig`;
const absentOf = (file) => `${file}.probe-absent`;
const wroteOf = (file) => `${file}.probe-wrote`;

function writeAtomic(file, bytes) {
  const tmp = `${file}.restore${process.pid}`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
}

const sameBytes = (a, b) => (a === null ? b === null : (b !== null && a.equals(b)));

// What the probe recorded as its own last state of `file`: { state: Buffer|null } (null: it removed the file), or null when none.
function readWrote(file) {
  const raw = readOrAbsent(wroteOf(file));
  if (raw === null) return null;
  let doc;
  try { doc = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (!doc || !('b64' in doc)) return null;
  return { state: typeof doc.b64 === 'string' ? Buffer.from(doc.b64, 'base64') : null };
}
function recordWrote(file, state) {
  writeAtomic(wroteOf(file), JSON.stringify({ b64: state === null ? null : state.toString('base64') }));
}
function dropSidecars(file) {
  rmIfThere(asideOf(file));
  rmIfThere(absentOf(file));
  rmIfThere(wroteOf(file));
}

/**
 * 'restored' (the original's bytes are back), 'removed' (there was no original: the file the killed run wrote is gone), 'unchanged'
 * (the file already equals its original), 'refused' (the file holds something the probe did not write: nothing is touched, the copy
 * stays beside it for a person to judge), or 'none' (no leftover).
 */
function recoverLeftover(file) {
  const hasAside = fs.existsSync(asideOf(file));
  if (!hasAside && !fs.existsSync(absentOf(file))) return 'none';
  const original = hasAside ? fs.readFileSync(asideOf(file)) : null;
  const now = readOrAbsent(file);
  if (sameBytes(original, now)) { dropSidecars(file); return 'unchanged'; }
  const wrote = readWrote(file);
  if (!wrote || !sameBytes(wrote.state, now)) return 'refused';
  if (original === null) rmIfThere(file); else writeAtomic(file, original);
  dropSidecars(file);
  return original === null ? 'removed' : 'restored';
}

function durableSnapshot(file) {
  const original = readOrAbsent(file);
  // A folder that does not exist yet (a fresh worktree has no .harness/state) holds no file: "absent", and the marker needs the folder
  // (Miguel Y4: this threw ENOENT before the probe started). Every caller's file is under the checkout's .harness, so the folder made
  // here is the one the probe would make itself.
  if (original === null) fs.mkdirSync(path.dirname(file), { recursive: true });
  if (original === null) fs.writeFileSync(absentOf(file), '');
  else writeAtomic(asideOf(file), original);
  let restored = false;
  return {
    existed: original !== null,
    // The probe's own changes: recorded FIRST, so a kill between the record and the change leaves the file at its original.
    write(bytes) { recordWrote(file, bytes); writeAtomic(file, bytes); restored = false; },
    remove() { recordWrote(file, null); rmIfThere(file); restored = false; },
    claim() { recordWrote(file, readOrAbsent(file)); restored = false; },
    restore() {
      if (restored) return true;
      try {
        if (original === null) rmIfThere(file); else writeAtomic(file, original);
        dropSidecars(file);
        restored = true;
        return true;
      } catch {
        return false;
      }
    },
  };
}

module.exports = { snapshotFile, durableSnapshot, recoverLeftover, asideOf, absentOf, wroteOf };
