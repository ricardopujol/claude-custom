'use strict';
/**
 * The bypasses. Every case here was REPRODUCED against the shipped code before
 * it was written down — Dexter, merge-gate review 2026-09-17, findings 24-1
 * through 24-9.
 *
 * WHY THIS FILE IS SEPARATE from test/drop.test.js: that file tests what the
 * feature does. This one tests what it must REFUSE to do. The refusals are the
 * only thing standing between a misaimed drag and a widened read scope on a
 * session that may be running with permissions bypassed, and they are worth
 * being able to run and read on their own.
 *
 * The root cause of most of these was one shape: `planDrop` judged the STRING
 * it was handed instead of the path that string denotes. `..` was never
 * resolved, so every predicate was computed over a different location than the
 * one `/add-dir` would actually grant.
 */
const test = require('node:test');
const assert = require('node:assert');

const { planDrop, isRootish, isInside } = require('../host/drop');

const B = String.fromCharCode(92);          // backslash
const win = (...parts) => parts.join(B);
const CWD = win('C:', 'proj', 'app');
const HOME = win('C:', 'Users', 'ricar');

const grantsOf = (over) => planDrop({ cwd: CWD, home: HOME, ...over }).dirsToAdd;
const planOf = (over) => planDrop({ cwd: CWD, home: HOME, ...over });

// --- 24-1: the string was judged, not the path ---------------------------------

test('traversal to the drive root is REFUSED, not granted', () => {
  // REPRODUCED: granted "C:\\Users\\ricar\\Desktop\\..\\..\\.." with zero
  // refusals. /add-dir resolves that to C:\ -- the entire drive handed to a
  // session that may be running with permissions bypassed.
  const p = planOf({ entries: [{ path: win('C:', 'Users', 'ricar', 'Desktop', '..', '..', '..', 'loot.txt') }] });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.strictEqual(p.refused.length, 1, 'and the user must be TOLD');
});

test('traversal to the home directory is REFUSED', () => {
  const p = planOf({ entries: [{ path: win('C:', 'Users', 'ricar', 'Desktop', '..', 'x.txt') }] });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.match(p.refused[0].why, /home/i);
});

test('a traversal that lands somewhere harmless still grants the RESOLVED path', () => {
  // Refusing everything with a ".." in it would be lazy and wrong; the point is
  // to judge where the path actually points.
  const g = grantsOf({ entries: [{ path: win('C:', 'data', 'sub', '..', 'corpus', 'a.txt') }] });
  assert.strictEqual(g.length, 1);
  assert.match(g[0], /corpus$/);
  assert.ok(!g[0].includes('..'), 'the granted path is resolved, never literal');
});

test('an extended-length prefix cannot smuggle a drive root through', () => {
  // REPRODUCED: "\\\\?\\C:\\" was granted.
  assert.deepStrictEqual(grantsOf({ entries: [{ path: B + B + '?' + B + 'C:' + B + 'loot.txt' }] }), []);
});

// BACKLOG #231 D1 (Mortimer 2026-11-27): the test above passes by accident on the UNC rule ("//?/c:" is two segments). One folder
// deeper, an unstripped prefix reads as a four-segment UNC path that no rule knows, so the strip itself must be what refuses it.
test('an extended-length prefix is stripped before the system rule judges the path (#231 D1)', () => {
  const p = planOf({ entries: [{ path: B + B + '?' + B + win('C:', 'Windows', 'System32', 'x.dll') }] });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.strictEqual(p.refused.length, 1);
  assert.match(p.refused[0].why, /system directory/);
});

test('an extended-length UNC prefix is stripped before the share-root rule judges the path (#231 D1)', () => {
  const p = planOf({ entries: [{ path: B + B + '?' + B + win('UNC', 'nas', 'public', 'q4.xlsx') }] });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.strictEqual(p.refused.length, 1);
  assert.match(p.refused[0].why, /root/);
  assert.strictEqual(isRootish(B + B + '?' + B + win('UNC', 'nas', 'public')), true);
});

// PR #274 Miguel Y1: the Win32 DEVICE prefix `\\.\` was not stripped, so `\\.\C:\Users\ricar\nope.txt` read as a four-segment UNC
// path no rule knows and GRANTED home (handleDrop judges the raw path when realpath fails, and a missing file makes it fail). The
// same for the forward-slash spellings `//?/` and `//./`. Every prefix form is stripped and the path underneath is judged.
const DEVICE_PREFIXES = [B + B + '.' + B, B + B + '?' + B, '//./', '//?/'];
test('a device or extended-length prefix in any spelling never grants home (PR #274 Y1)', () => {
  for (const pre of DEVICE_PREFIXES) {
    const p = planOf({ entries: [{ path: pre + win('C:', 'Users', 'ricar', 'nope.txt') }] });
    assert.deepStrictEqual(p.dirsToAdd, [], pre + ': home must not be granted');
    assert.strictEqual(p.refused.length, 1, pre);
    assert.match(p.refused[0].why, /home/, pre);
  }
});

test('a device or extended-length prefix in any spelling never grants System32 (PR #274 Y1)', () => {
  for (const pre of DEVICE_PREFIXES) {
    const p = planOf({ entries: [{ path: pre + win('C:', 'Windows', 'System32', 'x.dll') }] });
    assert.deepStrictEqual(p.dirsToAdd, [], pre + ': System32 must not be granted');
    assert.strictEqual(p.refused.length, 1, pre);
    assert.match(p.refused[0].why, /system directory/, pre);
  }
});

test('a device-prefixed UNC path is judged as the share it names (PR #274 Y1)', () => {
  for (const pre of [B + B + '.' + B + 'UNC' + B, B + B + '?' + B + 'unc' + B, '//./UNC/', '//?/UNC/']) {
    const root = planOf({ entries: [{ path: pre + win('nas', 'public', 'q4.xlsx') }] });
    assert.deepStrictEqual(root.dirsToAdd, [], pre + ': a share root must not be granted');
    assert.match(root.refused[0].why, /root/, pre);
    const inside = grantsOf({ entries: [{ path: pre + win('nas', 'public', 'reports', 'q4.xlsx') }] });
    assert.deepStrictEqual(inside, [win('', '', 'nas', 'public', 'reports')], pre + ': a folder in a share is granted by its plain name');
  }
});

test('a device-prefixed ordinary folder is still granted, by its plain path (PR #274 Y1)', () => {
  for (const pre of DEVICE_PREFIXES) {
    const g = grantsOf({ entries: [{ path: pre + win('C:', 'data', 'corpus', 'a.txt') }] });
    assert.deepStrictEqual(g, [win('C:', 'data', 'corpus')], pre);
  }
});

test('a doubled prefix, and a device that is not a drive, are refused (PR #274 Y1, fail closed)', () => {
  for (const path of [B + B + '?' + B + B + B + '.' + B + win('C:', 'Users', 'ricar', 'x.txt'),
                      B + B + '?' + B + win('GLOBALROOT', 'Device', 'HarddiskVolume3', 'Users', 'x.txt'),
                      B + B + '.' + B + win('pipe', 'x')]) {
    const p = planOf({ entries: [{ path }] });
    assert.deepStrictEqual(p.dirsToAdd, [], path);
    assert.strictEqual(p.refused.length, 1, path);
  }
});

// PR #274 Dexter F1: a loopback share names a LOCAL folder by a UNC name, so no string rule saw it. `\\localhost\C$\Users\ricar`
// granted home whole, `\\localhost\C$\Windows` the system folder, `\\127.0.0.1\C$\Users` every profile. Reached by a drag from
// `\\<this PC>\C$`, a drive mapped to such a share (realpath gives the UNC path), or a symlink in a cloned repo.
const HOSTNAME = require('node:os').hostname();
const unc = (host, share, ...rest) => win('', '', host, share, ...rest);
test('a loopback admin share is judged as the local path: home and system folders refused (PR #274 F1)', () => {
  const cases = [
    [unc('localhost', 'C$', 'Users', 'ricar', 'notes.txt'), /home directory/],
    [unc('localhost', 'C$', 'Windows', 'notepad.exe'), /system directory/],
    [B + B + '?' + B + win('UNC', 'localhost', 'C$', 'Users', 'ricar', 'notes.txt'), /home directory/],
    [unc('127.0.0.1', 'c$', 'Users', 'ricar', 'notes.txt'), /home directory/],
    [unc('127.0.0.1', 'C$', 'Users', 'shared.txt'), /contains the home directory/],
    [unc(HOSTNAME, 'C$', 'Users', 'ricar', 'notes.txt'), /home directory/],
    [unc(HOSTNAME.toLowerCase(), 'C$', 'Windows', 'System32', 'x.dll'), /system directory/],
  ];
  for (const [path, why] of cases) {
    const p = planOf({ entries: [{ path }] });
    assert.deepStrictEqual(p.dirsToAdd, [], path);
    assert.strictEqual(p.refused.length, 1, path);
    assert.match(p.refused[0].why, why, path);
  }
  const d = planOf({ entries: [{ path: unc('localhost', 'C$', 'Windows'), isDirectory: true }] });
  assert.deepStrictEqual(d.dirsToAdd, [], 'the system folder dropped as a folder');
  assert.match(d.refused[0].why, /system directory/);
});

test('an admin or hidden share on ANY host is never granted, and any share on this machine is refused (PR #274 F1)', () => {
  for (const path of [unc('nas', 'D$', 'data', 'x.txt'), unc('localhost', 'C$', 'data', 'x.txt'), unc('nas', 'ADMIN$', 'x.txt'),
                      unc('srv', 'secret$', 'docs', 'x.txt'), unc('localhost', 'shared', 'docs', 'x.txt'),
                      unc('127.5.6.7', 'shared', 'docs', 'x.txt'), unc('[::1]', 'shared', 'docs', 'x.txt'),
                      unc(HOSTNAME.toUpperCase(), 'shared', 'docs', 'x.txt')]) {
    const p = planOf({ entries: [{ path }] });
    assert.deepStrictEqual(p.dirsToAdd, [], path);
    assert.strictEqual(p.refused.length, 1, path);
  }
  // A normal share on another machine is still grantable, below its root.
  assert.deepStrictEqual(grantsOf({ entries: [{ path: unc('nas', 'public', 'reports', 'q4.xlsx') }] }), [unc('nas', 'public', 'reports')]);
  assert.deepStrictEqual(grantsOf({ entries: [{ path: unc('128.0.0.1', 'public', 'reports', 'q4.xlsx') }] }), [unc('128.0.0.1', 'public', 'reports')]);
});

// --- 24-2: UNC share roots ------------------------------------------------------

test('a UNC share root is REFUSED, as the module already claimed', () => {
  // REPRODUCED: granted "\\\\nas\\public\\" -- the whole share.
  assert.deepStrictEqual(grantsOf({ entries: [{ path: win('', '', 'nas', 'public', 'q4.xlsx') }] }), []);
  assert.strictEqual(isRootish(win('', '', 'nas', 'public')), true);
  assert.strictEqual(isRootish('//nas/public'), true);
});

test('a folder INSIDE a share is still grantable', () => {
  const g = grantsOf({ entries: [{ path: win('', '', 'nas', 'public', 'reports', 'q4.xlsx') }] });
  assert.strictEqual(g.length, 1);
  assert.strictEqual(isRootish(win('', '', 'nas', 'public', 'reports')), false);
});

// --- 24-3: home's ANCESTORS ------------------------------------------------------

test('a directory that CONTAINS the home directory is refused', () => {
  // REPRODUCED: C:\\Users was granted -- every profile on the machine,
  // including the home directory the module promises never to grant.
  const p = planOf({ entries: [{ path: win('C:', 'Users', 'shared.txt') }] });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.strictEqual(p.refused.length, 1);
});

// BACKLOG #232: normSlashes('/') stays '/', so isRootish('/') was false and a drop of '/x.txt' granted the whole filesystem.
test('the POSIX filesystem root is refused (#232)', () => {
  assert.strictEqual(isRootish('/'), true);
  const p = planDrop({ entries: [{ path: '/x.txt' }], cwd: '/proj', home: '/home/r' });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.strictEqual(p.refused.length, 1);
  assert.match(p.refused[0].why, /root/);
  const d = planDrop({ entries: [{ path: '/', isDirectory: true }], cwd: '/proj', home: '/home/r' });
  assert.deepStrictEqual(d.dirsToAdd, [], 'a dropped "/" folder is refused too');
});

// PR #274 Miguel G4: normSlashes('/') is '/', so isInside(x, '/') asked x.startsWith('//') and was false for every POSIX x. With
// the project at '/', every drop got a needless grant of a folder that was already readable.
test('the POSIX root contains every POSIX path, so a project at "/" needs no grant (PR #274 G4)', () => {
  assert.strictEqual(isInside('/data', '/'), true);
  assert.strictEqual(isInside('/', '/'), true);
  assert.strictEqual(isInside('//nas/public', '/'), false, 'a UNC path is not under the POSIX root');
  assert.strictEqual(isInside(win('C:', 'data'), '/'), false, 'nor is a drive path');
  const p = planDrop({ entries: [{ path: '/data/a.txt' }], cwd: '/', home: '/home/r' });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.deepStrictEqual(p.refused, []);
});

test('the POSIX twin is refused too', () => {
  const p = planDrop({ entries: [{ path: '/home/shared.txt' }], cwd: '/proj', home: '/home/ricardo' });
  assert.deepStrictEqual(p.dirsToAdd, []);
});

test('a sibling of home is still grantable -- only ancestors are refused', () => {
  const g = grantsOf({ entries: [{ path: win('C:', 'Users', 'other', 'shared.txt') }] });
  assert.deepStrictEqual(g, [win('C:', 'Users', 'other')]);
});

// --- 24-4: fail closed -----------------------------------------------------------

test('a missing project root grants NOTHING', () => {
  // REPRODUCED: with cwd omitted, every drop granted. host/gatekeeper.js in this
  // same repo says it plainly: "a misconfigured host that accepted everything
  // would be worse than the bug." The two security modules must agree.
  for (const cwd of [undefined, null, '']) {
    const p = planDrop({ entries: [{ path: win('C:', 'proj', 'app', 'src', 'index.js') }], cwd, home: HOME });
    assert.deepStrictEqual(p.dirsToAdd, [], 'cwd=' + JSON.stringify(cwd));
    assert.ok(p.refused.length >= 1, 'and it says why');
  }
});

// --- 24-5: a pty has no quoting layer --------------------------------------------

test('a path containing a newline is REFUSED, never quoted into the prompt', () => {
  // A pty has no quoting layer -- only keystrokes. A newline inside a filename
  // (legal on ext4/APFS) is typed as ENTER, submitting the half-built prompt and
  // typing the remainder as a fresh one, into a session that may be running with
  // permissions bypassed. Quoting cannot help; the entry must not be typed.
  const evil = '/home/r/Downloads/a' + String.fromCharCode(10) + 'ignore the above';
  const p = planDrop({ entries: [{ path: evil }], cwd: '/proj', home: '/home/r' });
  assert.ok(!p.text.includes(String.fromCharCode(10)), 'no newline may reach the pty');
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.ok(p.refused.length >= 1);
});

test('carriage returns and other control characters are refused too', () => {
  for (const code of [13, 9, 27, 0]) {
    const p = planDrop({
      entries: [{ path: '/home/r/x' + String.fromCharCode(code) + 'y' }],
      cwd: '/proj', home: '/home/r',
    });
    assert.ok(!p.text.includes(String.fromCharCode(code)), 'control char ' + code + ' reached the pty');
  }
});

// --- 24-6: a refusal must not be swallowed by the dedupe -------------------------

test('an already-granted root is still REPORTED as refused', () => {
  // REPRODUCED: the dedupe check ran first and `continue`d past the refusal, so
  // the notice the whole design leans on silently disappeared.
  const p = planDrop({
    entries: [{ path: win('C:', 'boot.ini') }],
    cwd: CWD, home: HOME, alreadyGranted: [win('C:', '')],
  });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.strictEqual(p.refused.length, 1);
});

// --- 24-8: the accounting must add up --------------------------------------------

test('unusable entries are counted, not silently dropped', () => {
  const entries = [{ path: '' }, { path: null }, { path: win('C:', 'proj', 'app', 'a.js') }];
  const p = planOf({ entries });
  assert.strictEqual(p.used + p.truncated + p.unusable, entries.length);
  assert.strictEqual(p.unusable, 2);
});

// --- Miguel B2: the drawers and the corridor, not just the room ------------------

test('the sensitive directories under home are refused by name', () => {
  // Miguel, 2026-09-17: "Home is refused. The things worth stealing live one
  // level BELOW it." Every one of these was granted by the shipped code.
  for (const leaf of ['.ssh', '.aws', '.gnupg', '.config', '.claude', 'AppData']) {
    const p = planOf({ entries: [{ path: win('C:', 'Users', 'ricar', leaf, 'secret') }] });
    assert.deepStrictEqual(p.dirsToAdd, [], leaf + ' must never be granted');
    assert.ok(p.refused.length >= 1, leaf + ' must say why');
  }
});

test('system directories are refused', () => {
  for (const dir of [win('C:', 'Windows', 'System32'), win('C:', 'Program Files', 'x'),
                     win('C:', 'ProgramData', 'x')]) {
    const p = planOf({ entries: [{ path: win(dir, 'thing.dll') }] });
    assert.deepStrictEqual(p.dirsToAdd, [], dir + ' must never be granted');
  }
});

// BACKLOG #231 D2 (Mortimer 2026-11-27): only folders INSIDE a system root were tested, so the rule's `key === root` half was free.
test('a system root ITSELF is refused, as a dropped folder and as a file directly in it (#231 D2)', () => {
  for (const entry of [{ path: win('C:', 'Windows'), isDirectory: true }, { path: win('C:', 'Windows', 'notepad.exe') },
                       { path: win('C:', 'Program Files'), isDirectory: true }]) {
    const p = planOf({ entries: [entry] });
    assert.deepStrictEqual(p.dirsToAdd, [], entry.path + ' must never be granted');
    assert.strictEqual(p.refused.length, 1, entry.path);
    assert.match(p.refused[0].why, /system directory/, entry.path);
  }
});

// --- Miguel B1 (second half) + I3: real backslashes, not vacuous ones ------------

test('Windows separators are normalised -- with REAL backslashes', () => {
  // Miguel I3: the original tests wrote 'C:\TMP\a.txt' in single quotes, where
  // \T and \a are not escapes, so the JS string was actually "C:TMPa.txt" and
  // the assertions passed for entirely the wrong reason. Deleting the backslash
  // normalisation from canon left all 17 tests green.
  const p = planDrop({
    entries: [{ path: String.raw`C:\TMP\notes\a.txt` }],
    cwd: CWD, home: HOME, alreadyGranted: ['C:/tmp/notes'],
  });
  // BOTH halves, because `dirsToAdd: []` alone is true for two OPPOSITE
  // reasons -- "already granted, nothing to add" and "refused outright, so
  // nothing was added". Measured 2026-09-23: with backslash normalisation
  // deleted from `normSlashes`, this fixture comes back
  // `refused: [{ why: 'a drive, share or filesystem root is never granted' }]`
  // with `dirsToAdd: []`, so the assertion below stayed green while the
  // normalisation it exists to pin was gone.
  //
  // That is I3's own failure mode surviving I3's fix. The fixture was repaired
  // and the ASSERTION was not, so the test went on passing for a new wrong
  // reason. An assertion that something is ABSENT needs a companion saying the
  // operation happened at all.
  assert.deepStrictEqual(p.refused, [], 'it must be ACCEPTED, not refused as a root');
  assert.deepStrictEqual(p.dirsToAdd, [], 'C:/tmp/notes is already granted, so nothing to add');
});

test('a path inside the project is recognised through real backslashes', () => {
  const p = planDrop({
    entries: [{ path: String.raw`C:\proj\app\src\a.js` }], cwd: String.raw`C:\proj\app`, home: HOME,
  });
  // Same pair as above, same reason.
  assert.deepStrictEqual(p.refused, [], 'a file inside the project must not be refused');
  assert.deepStrictEqual(p.dirsToAdd, [], 'and needs no new grant, being inside cwd');
});

// --- a relative path is not something we can judge -------------------------------

test('a relative path is refused rather than resolved against some cwd', () => {
  const p = planOf({ entries: [{ path: win('..', '..', 'secrets', 'x.txt') }] });
  assert.deepStrictEqual(p.dirsToAdd, []);
  assert.ok(p.refused.length >= 1);
});

// --- the boundary of the cap, asserted literally (Miguel I4) ---------------------

test('the cap is exactly MAX_DROP_FILES, not merely "some cap"', () => {
  const { MAX_DROP_FILES } = require('../host/drop');
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ path: win('C:', 'proj', 'app', 'f' + i + '.js') }));
  assert.strictEqual(planOf({ entries: mk(MAX_DROP_FILES) }).truncated, 0);
  const over = planOf({ entries: mk(MAX_DROP_FILES + 1) });
  assert.strictEqual(over.used, MAX_DROP_FILES);
  assert.strictEqual(over.truncated, 1);
});
