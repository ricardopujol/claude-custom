'use strict';
/**
 * The file reads and writes the probes' snapshot guards share (verify/lib/settings-guard.js, verify/lib/file-snapshot.js).
 *
 * readOrAbsent: ONLY ENOENT means "the file is not there" (PR #284 r1, Miguel B1 = Dexter 1). A bare `catch { return null }` read a
 * transient EPERM/EBUSY (Syncthing replacing ~/.claude/settings.json, another session's /model, an antivirus scan) as "absent", and the
 * restore then deleted the real file. Any other error is thrown: the caller stops before it changes anything.
 */
const fs = require('fs');

function readOrAbsent(file) {
  try { return fs.readFileSync(file); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function rmIfThere(file) {
  try { fs.unlinkSync(file); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
}

module.exports = { readOrAbsent, rmIfThere };
