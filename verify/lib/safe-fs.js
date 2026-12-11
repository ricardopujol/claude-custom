'use strict';
/**
 * The file reads and writes the probes' snapshot guards share (verify/lib/settings-guard.js, verify/lib/file-snapshot.js).
 *
 * readOrAbsent: ONLY ENOENT means "the file is not there" (PR #284 r1, Miguel B1 = Dexter 1). A bare `catch { return null }` read a
 * transient EPERM/EBUSY (Syncthing replacing ~/.claude/settings.json, another session's /model, an antivirus scan) as "absent", and the
 * restore then deleted the real file. Any other error is thrown: the caller stops before it changes anything.
 */
const fs = require('fs');
const { writeFileAtomic } = require('../../host/atomic-write');

/*
 * writeAtomic: the ONE temp + rename the guards use (PR #284 r1, Miguel S5: there were three copies, and two left their temp file on a
 * failed rename). host/atomic-write.js writeFileAtomic retries a briefly held rename (EPERM/EACCES/EBUSY) and removes its temp on any
 * failure, rethrowing. A path that is a SYMLINK is written THROUGH to its target (Dexter 10: renaming onto the link replaced the link
 * with a plain file, and a dotfiles target kept what /model wrote); a dangling link throws (realpath ENOENT): refused, nothing written.
 */
function writeTarget(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) { if (err && err.code === 'ENOENT') return file; throw err; }
  return st.isSymbolicLink() ? fs.realpathSync(file) : file;
}

function writeAtomic(file, bytes) {
  writeFileAtomic(writeTarget(file), bytes);
}

function readOrAbsent(file) {
  try { return fs.readFileSync(file); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function rmIfThere(file) {
  try { fs.unlinkSync(file); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
}

module.exports = { readOrAbsent, rmIfThere, writeAtomic };
