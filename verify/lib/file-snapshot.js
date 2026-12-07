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
 */
const asideOf = (file) => `${file}.probe-orig`;
const absentOf = (file) => `${file}.probe-absent`;

function writeAtomic(file, bytes) {
  const tmp = `${file}.restore${process.pid}`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
}

/** 'restored' (the original's bytes are back), 'removed' (there was no original: the file a killed run wrote is gone), or 'none'. */
function recoverLeftover(file) {
  if (fs.existsSync(asideOf(file))) {
    writeAtomic(file, fs.readFileSync(asideOf(file)));
    rmIfThere(asideOf(file));
    rmIfThere(absentOf(file));
    return 'restored';
  }
  if (fs.existsSync(absentOf(file))) {
    rmIfThere(file);
    rmIfThere(absentOf(file));
    return 'removed';
  }
  return 'none';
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
    restore() {
      if (restored) return true;
      try {
        if (original === null) rmIfThere(file); else writeAtomic(file, original);
        rmIfThere(asideOf(file));
        rmIfThere(absentOf(file));
        restored = true;
        return true;
      } catch {
        return false;
      }
    },
  };
}

module.exports = { snapshotFile, durableSnapshot, recoverLeftover, asideOf, absentOf };
