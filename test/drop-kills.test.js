'use strict';
/**
 * Kill tests for Mortimer's release-gate survivor S24 (2026-10-09), host/drop.js half: the `!dir` refusal in
 * refusalFor, the `cfgKey` config-dir guard, and `dir || entry.path` in the refused record. drop.js decides which
 * folders a drag grants to a session, so each is asserted by the refusal it produces.
 */
const test = require('node:test');
const assert = require('node:assert');

const { planDrop, normSlashes } = require('../host/drop');

const CWD = 'C:/w/proj';
const at = (p, isDirectory = false) => ({ path: p, isDirectory });
const keys = arr => arr.map(normSlashes);

test('S24: a relative path is refused as "not absolute", and the refusal names the path as dropped', () => {
  const plan = planDrop({ entries: [at('notes/readme.txt')], cwd: CWD });
  assert.deepStrictEqual(plan.dirsToAdd, []);
  assert.strictEqual(plan.refused.length, 1);
  // `dir || entry.path`: the resolved dir is '' here, so the record falls back to the entry's own path.
  assert.strictEqual(plan.refused[0].dir, 'notes/readme.txt');
  // `!dir` -> false would reach isRootish('') and report "a drive, share or filesystem root" instead.
  assert.match(plan.refused[0].why, /not absolute/);
});

test('S24: a refusal names the FOLDER being refused, not the dropped file inside it', () => {
  const plan = planDrop({ entries: [at('C:/other/.ssh/id_rsa')], cwd: CWD });
  assert.deepStrictEqual(plan.dirsToAdd, []);
  assert.strictEqual(plan.refused.length, 1);
  assert.strictEqual(normSlashes(plan.refused[0].dir), 'c:/other/.ssh', 'dir differs from entry.path, and dir wins when it is set');
  assert.match(plan.refused[0].why, /\.ssh/);
});

test('S24: with a configDir, that folder and anything inside it is refused as holding credentials', () => {
  const configDir = 'D:/cfg/claude-home';
  for (const p of ['D:/cfg/claude-home', 'D:/cfg/claude-home/projects/x']) {
    const plan = planDrop({ entries: [at(p, true)], cwd: CWD, configDir });
    assert.deepStrictEqual(plan.dirsToAdd, [], p);
    assert.strictEqual(plan.refused.length, 1, p);
    assert.match(plan.refused[0].why, /Claude config directory holds credentials/, p);
  }
});

test('S24: with a configDir, a folder that CONTAINS it is refused too', () => {
  const plan = planDrop({ entries: [at('D:/cfg', true)], cwd: CWD, configDir: 'D:/cfg/claude-home' });
  assert.deepStrictEqual(plan.dirsToAdd, []);
  assert.strictEqual(plan.refused.length, 1);
  assert.match(plan.refused[0].why, /contains the Claude config directory/);
});

test('S24: a sibling that merely shares the configDir\'s name prefix is NOT refused', () => {
  const plan = planDrop({ entries: [at('D:/cfg/claude-home-extra', true)], cwd: CWD, configDir: 'D:/cfg/claude-home' });
  assert.deepStrictEqual(keys(plan.dirsToAdd), ['d:/cfg/claude-home-extra']);
  assert.deepStrictEqual(plan.refused, []);
});

test('S24: with NO configDir the same folders are granted (the guard is not a blanket refusal)', () => {
  for (const configDir of [null, undefined, '']) {
    const plan = planDrop({ entries: [at('D:/cfg/claude-home/projects', true)], cwd: CWD, configDir });
    assert.deepStrictEqual(keys(plan.dirsToAdd), ['d:/cfg/claude-home/projects'], String(configDir));
    assert.deepStrictEqual(plan.refused, [], String(configDir));
  }
});

// ---- BACKLOG #231 (Mortimer 2026-11-27 survivors D3-D7; D1/D2 are pinned in drop-security.test.js) -----------------------------------

const { canon, quote, isInside, isRootish } = require('../host/drop');
const BS = String.fromCharCode(92);
const w = (...parts) => parts.join(BS);

// D3: a whitespace-only cwd is no project root, so the drop FAILS CLOSED.
test('#231 D3: a whitespace-only cwd grants nothing and says there is no project root', () => {
  const plan = planDrop({ entries: [at(w('C:', 'data', 'a.txt'))], cwd: '   ' });
  assert.deepStrictEqual(plan.dirsToAdd, []);
  assert.ok(plan.refused.some(r => /no project root/.test(r.why)), JSON.stringify(plan.refused));
});

// D4: a POSIX path is judged in its own dialect, never resolved as C:\...
test('#231 D4: a POSIX path keeps its dialect, and /etc is refused as a system directory', () => {
  assert.strictEqual(canon('/home/x'), '/home/x');
  assert.strictEqual(canon('/home/x/../y'), '/home/y');
  const plan = planDrop({ entries: [at('/etc/passwd')], cwd: '/proj', home: '/home/r' });
  assert.deepStrictEqual(plan.dirsToAdd, []);
  assert.strictEqual(plan.refused.length, 1);
  assert.match(plan.refused[0].why, /system directory/);
  assert.deepStrictEqual(planDrop({ entries: [at('/data/sets/a.csv')], cwd: '/proj', home: '/home/r' }).dirsToAdd, ['/data/sets']);
});

// D5: the text typed into the pty quotes a path with a space, and escapes a quote inside it.
test('#231 D5: a path with a space is typed in double quotes, followed by one space', () => {
  const p = w('C:', 'My Docs', 'a.txt');
  assert.strictEqual(quote(p), '"' + p + '"');
  assert.strictEqual(quote(w('C:', 'plain', 'a.txt')), w('C:', 'plain', 'a.txt'));
  assert.strictEqual(quote('C:/a "b".txt'), '"C:/a ' + BS + '"b' + BS + '".txt"');
  assert.strictEqual(planDrop({ entries: [at(p)], cwd: CWD }).text, '"' + p + '" ');
});

// D6: the \?\UNC\ form grants the folder on the share it names, in either case of "UNC".
test('#231 D6: an extended-length UNC path grants the folder on the share it names (UNC in any case)', () => {
  for (const unc of ['UNC', 'unc']) {
    const plan = planDrop({ entries: [at(BS + BS + '?' + BS + w(unc, 'srv', 'share', 'p', 'f.txt'))], cwd: CWD, home: w('C:', 'Users', 'r') });
    assert.deepStrictEqual(plan.dirsToAdd, [BS + BS + w('srv', 'share', 'p')], unc);
  }
});

// D7: small edges of the exported API.
test('#231 D7: normSlashes, canon, isInside and isRootish edges', () => {
  assert.strictEqual(normSlashes(null), '');
  assert.strictEqual(normSlashes(w('C:', 'a') + BS), 'c:/a');
  assert.strictEqual(normSlashes(w('C:', 'a') + BS + BS), 'c:/a');
  assert.strictEqual(canon(''), '');
  assert.notStrictEqual(canon(BS + w('data', 'x')), '', 'a root-relative Windows path is absolute');
  assert.strictEqual(isInside('/a/b', ''), false);
  assert.strictEqual(isRootish(''), true);
  assert.strictEqual(isRootish('//nas//public'), true);
});

test('#231 D7: Windows.old is not Windows, and an already-granted folder is matched after a trim', () => {
  assert.deepStrictEqual(planDrop({ entries: [at(w('C:', 'Windows.old', 'f.txt'))], cwd: CWD }).dirsToAdd, [w('C:', 'Windows.old')]);
  assert.deepStrictEqual(planDrop({ entries: [at(w('C:', 'data', 'a', 'f.txt'))], cwd: CWD, alreadyGranted: [' ' + w('C:', 'data', 'a') + ' '] }).dirsToAdd, []);
});

test('#231 D7: the unusable count: no entries, a non-array, a blank path, a carriage return', () => {
  assert.strictEqual(planDrop({ cwd: w('C:', 'p') }).unusable, 0);
  assert.strictEqual(planDrop({ entries: 'x', cwd: w('C:', 'p') }).unusable, 0);
  assert.strictEqual(planDrop({ entries: [at('   ')], cwd: w('C:', 'p') }).unusable, 1);
  assert.strictEqual(planDrop({ entries: [at(w('C:', 'data', 'a\rb.txt'))], cwd: w('C:', 'p') }).unusable, 1);
});
