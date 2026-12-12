'use strict';
// scripts/ensure-electron.js: after `npm ci`, an Electron whose own postinstall stopped early (Node 26, #238) is unpacked from the zip
// Electron already downloaded. The decision is pure; the unpack is run against a real zip made with tar.exe in a temp folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { isInstalled, zipName, decide, cacheDir, findZips, unpack } = require('../scripts/ensure-electron');

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-electron-'));
function pkg({ version = '33.4.11', distVersion = '33.4.11', pathTxt = 'electron.exe', exe = true } = {}) {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'electron', version }));
  if (distVersion !== null) fs.writeFileSync(path.join(dir, 'dist', 'version'), distVersion);
  if (pathTxt !== null) fs.writeFileSync(path.join(dir, 'path.txt'), pathTxt);
  if (exe) fs.writeFileSync(path.join(dir, 'dist', 'electron.exe'), 'x');
  return dir;
}

test('a complete install is installed: dist\\version, path.txt and dist\\electron.exe all agree (electron install.js isInstalled)', () => {
  assert.strictEqual(isInstalled(pkg(), '33.4.11'), true);
  assert.strictEqual(isInstalled(pkg({ distVersion: 'v33.4.11' }), '33.4.11'), true, 'a leading v in dist\\version is dropped');
});

test('an install cut off after one file is not installed', () => {
  assert.strictEqual(isInstalled(pkg({ distVersion: null, pathTxt: null, exe: false }), '33.4.11'), false, 'the Node 26 state: LICENSES only');
  assert.strictEqual(isInstalled(pkg({ pathTxt: null }), '33.4.11'), false, 'path.txt is written last: without it the unpack did not finish');
  assert.strictEqual(isInstalled(pkg({ exe: false }), '33.4.11'), false);
  assert.strictEqual(isInstalled(pkg({ distVersion: '33.4.10' }), '33.4.11'), false, 'another version in dist');
  assert.strictEqual(isInstalled(pkg({ pathTxt: 'electron.exe\n' }), '33.4.11'), false, 'path.txt is exactly electron.exe');
});

test('the zip name is the one electron install.js downloads', () => {
  assert.strictEqual(zipName('33.4.11', 'x64'), 'electron-v33.4.11-win32-x64.zip');
  assert.strictEqual(zipName('33.4.11', 'arm64'), 'electron-v33.4.11-win32-arm64.zip');
});

test('decide: nothing to do off Windows, with no electron package, when the person opted out, or when it is installed', () => {
  const base = { platform: 'win32', env: {}, hasPackage: true, installed: false, zips: ['C:/c/z.zip'] };
  assert.strictEqual(decide({ ...base, platform: 'linux' }).action, 'none');
  assert.strictEqual(decide({ ...base, hasPackage: false }).action, 'none');
  assert.strictEqual(decide({ ...base, env: { ELECTRON_SKIP_BINARY_DOWNLOAD: '1' } }).action, 'none');
  assert.strictEqual(decide({ ...base, env: { ELECTRON_OVERRIDE_DIST_PATH: 'C:/e' } }).action, 'none');
  assert.strictEqual(decide({ ...base, installed: true }).action, 'none');
});

test('decide: an empty opt-out variable is no opt-out', () => {
  assert.strictEqual(decide({ platform: 'win32', env: { ELECTRON_SKIP_BINARY_DOWNLOAD: '' }, hasPackage: true, installed: false, zips: ['C:/z.zip'] }).action, 'unpack');
});

test('decide: a cut-off install unpacks the first zip found (the newest); with none it fails and says what to do', () => {
  assert.deepStrictEqual(decide({ platform: 'win32', env: {}, hasPackage: true, installed: false, zips: ['C:/new.zip', 'C:/old.zip'] }), { action: 'unpack', zip: 'C:/new.zip' });
  const none = decide({ platform: 'win32', env: {}, hasPackage: true, installed: false, zips: [] });
  assert.strictEqual(none.action, 'fail');
  assert.match(none.text, /Node\.js 24|Node 24/);
  assert.match(none.text, /node_modules[\\/]electron/);
});

test('cacheDir: electron_config_cache wins, else %LOCALAPPDATA%\\electron\\Cache; none at all is null', () => {
  assert.strictEqual(cacheDir({ electron_config_cache: 'D:/cache', LOCALAPPDATA: 'C:/L' }), 'D:/cache');
  assert.strictEqual(cacheDir({ LOCALAPPDATA: 'C:/L' }), path.join('C:/L', 'electron', 'Cache'));
  assert.strictEqual(cacheDir({}), null);
});

test('findZips: every file with that exact name under the cache, newest first; a missing cache is none', () => {
  const cache = tmpdir();
  const a = path.join(cache, 'aaa'); const b = path.join(cache, 'bbb');
  fs.mkdirSync(a); fs.mkdirSync(b);
  const name = 'electron-v33.4.11-win32-x64.zip';
  fs.writeFileSync(path.join(a, name), 'old'); fs.writeFileSync(path.join(b, name), 'new');
  fs.writeFileSync(path.join(b, 'electron-v33.4.10-win32-x64.zip'), 'other version');
  fs.utimesSync(path.join(a, name), new Date(2020, 0, 1), new Date(2020, 0, 1));
  assert.deepStrictEqual(findZips(cache, name), [path.join(b, name), path.join(a, name)]);
  assert.deepStrictEqual(findZips(path.join(cache, 'missing'), name), []);
  assert.deepStrictEqual(findZips(null, name), []);
});

const TAR = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe');
test('unpack: the zip replaces dist, electron.d.ts moves up beside package.json, path.txt comes last', { skip: process.platform !== 'win32' || !fs.existsSync(TAR) }, () => {
  const src = tmpdir();
  fs.writeFileSync(path.join(src, 'electron.exe'), 'exe');
  fs.writeFileSync(path.join(src, 'version'), '33.4.11');
  fs.writeFileSync(path.join(src, 'electron.d.ts'), 'types');
  const zip = path.join(tmpdir(), 'e.zip');
  const made = spawnSync(TAR, ['-a', '-cf', zip, 'electron.exe', 'version', 'electron.d.ts'], { cwd: src });
  assert.strictEqual(made.status, 0, String(made.stderr));
  const dir = pkg({ distVersion: null, pathTxt: null, exe: false });
  fs.writeFileSync(path.join(dir, 'dist', 'LICENSES.chromium.html'), 'cut off here');
  unpack({ pkgDir: dir, zip, tar: TAR });
  assert.strictEqual(isInstalled(dir, '33.4.11'), true);
  assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'LICENSES.chromium.html')), false, 'the cut-off dist is replaced, not merged');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'electron.d.ts'), 'utf8'), 'types');
  assert.strictEqual(fs.existsSync(path.join(dir, 'dist.unpacking')), false);
});

test('unpack: a zip with no electron.exe throws and leaves no path.txt, so the next install tries again', { skip: process.platform !== 'win32' || !fs.existsSync(TAR) }, () => {
  const src = tmpdir();
  fs.writeFileSync(path.join(src, 'readme.txt'), 'no exe');
  const zip = path.join(tmpdir(), 'bad.zip');
  assert.strictEqual(spawnSync(TAR, ['-a', '-cf', zip, 'readme.txt'], { cwd: src }).status, 0);
  const dir = pkg({ distVersion: null, pathTxt: null, exe: false });
  assert.throws(() => unpack({ pkgDir: dir, zip, tar: TAR }), /no electron\.exe/);
  assert.strictEqual(fs.existsSync(path.join(dir, 'path.txt')), false);
});

test('package.json runs it as the root postinstall', () => {
  const p = require('../package.json');
  assert.strictEqual(p.scripts.postinstall, 'node scripts/ensure-electron.js');
});
