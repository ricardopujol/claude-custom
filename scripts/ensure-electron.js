'use strict';
/**
 * Makes sure `npm ci` left a runnable Electron (the root `postinstall`). Re-runnable: it does nothing when Electron is complete.
 *
 * WHY. On Node 26, Electron 33's own postinstall (extract-zip 2.0.1) stops after the first file of its zip: node_modules\electron\dist
 * holds LICENSES.chromium.html and nothing else, there is no electron.exe, and `npm ci` still reports success (#238). The zip itself is
 * complete in Electron's download cache. So when Electron's own install check fails, this unpacks that zip with Windows' tar.exe, as
 * install.js would have: into dist.unpacking\, swapped in for dist\, electron.d.ts moved up beside package.json, and path.txt written
 * LAST, so a run cut off anywhere leaves no path.txt and the next install repairs again.
 *
 * Nothing to do: not Windows; no node_modules\electron (installed without dev dependencies); ELECTRON_SKIP_BINARY_DOWNLOAD or
 * ELECTRON_OVERRIDE_DIST_PATH set (the person brings their own binary); or the install is already complete.
 * No zip in the cache: exit 1 with one line that says what to do, so `npm ci` fails where the cause is, not at the first launch.
 *
 * WRITES only inside node_modules\electron. Reads Electron's cache (electron_config_cache, else %LOCALAPPDATA%\electron\Cache).
 * No network.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// electron install.js isInstalled(), mirrored.
function isInstalled(pkgDir, version) {
  try {
    const dist = fs.readFileSync(path.join(pkgDir, 'dist', 'version'), 'utf8').replace(/^v/, '');
    if (dist !== version) return false;
    if (fs.readFileSync(path.join(pkgDir, 'path.txt'), 'utf8') !== 'electron.exe') return false;
    return fs.statSync(path.join(pkgDir, 'dist', 'electron.exe')).isFile();
  } catch { return false; }
}

const zipName = (version, arch) => `electron-v${version}-win32-${arch}.zip`;

const set = (v) => typeof v === 'string' && v !== '';

function decide({ platform, env, hasPackage, installed, zips }) {
  if (platform !== 'win32') return { action: 'none', why: 'not Windows' };
  if (!hasPackage) return { action: 'none', why: 'no node_modules\\electron' };
  for (const optOut of ['ELECTRON_SKIP_BINARY_DOWNLOAD', 'ELECTRON_OVERRIDE_DIST_PATH']) {
    if (set(env[optOut])) return { action: 'none', why: `${optOut} is set` };
  }
  if (installed) return { action: 'none', why: 'complete' };
  if (zips.length) return { action: 'unpack', zip: zips[0] };
  return {
    action: 'fail',
    text: "Electron's own install stopped early (no node_modules\\electron\\dist\\electron.exe), and its zip is not in Electron's cache " +
      'to unpack. Delete node_modules\\electron and run `npm ci` again; if it stops again, install with Node.js 24 LTS.',
  };
}

function cacheDir(env) {
  if (set(env.electron_config_cache)) return env.electron_config_cache;
  if (set(env.LOCALAPPDATA)) return path.join(env.LOCALAPPDATA, 'electron', 'Cache');
  return null;
}

// Every file called `name` under the cache (one folder per download URL), newest first.
function findZips(dir, name) {
  if (!dir) return [];
  const found = [];
  const walk = (d, depth) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && e.name === name) found.push({ p, t: fs.statSync(p).mtimeMs });
    }
  };
  walk(dir, 0);
  return found.sort((a, b) => b.t - a.t).map((f) => f.p);
}

function unpack({ pkgDir, zip, tar }) {
  const dist = path.join(pkgDir, 'dist');
  const tmp = path.join(pkgDir, 'dist.unpacking');
  const pathTxt = path.join(pkgDir, 'path.txt');
  fs.rmSync(pathTxt, { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp);
  const r = spawnSync(tar, ['-xf', zip, '-C', tmp], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  if (r.status !== 0) throw new Error(`tar.exe exited with ${r.status} unpacking ${zip}: ${String(r.stderr || '').trim()}`);
  if (!fs.existsSync(path.join(tmp, 'electron.exe'))) throw new Error(`unpacked ${zip}, but it has no electron.exe`);
  const dts = path.join(tmp, 'electron.d.ts');
  if (fs.existsSync(dts)) fs.renameSync(dts, path.join(pkgDir, 'electron.d.ts'));
  fs.rmSync(dist, { recursive: true, force: true });
  fs.renameSync(tmp, dist);
  const part = `${pathTxt}.writing`;
  fs.writeFileSync(part, 'electron.exe');
  fs.renameSync(part, pathTxt);
}

function main() {
  const root = path.join(__dirname, '..');
  const pkgDir = path.join(root, 'node_modules', 'electron');
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version; } catch { /* no package */ }
  const hasPackage = typeof version === 'string' && version !== '';
  const arch = set(process.env.npm_config_arch) ? process.env.npm_config_arch : process.arch;
  const installed = hasPackage && isInstalled(pkgDir, version);
  const zips = hasPackage && !installed && process.platform === 'win32' ? findZips(cacheDir(process.env), zipName(version, arch)) : [];
  const d = decide({ platform: process.platform, env: process.env, hasPackage, installed, zips });
  if (d.action === 'none') return 0;
  if (d.action === 'fail') { console.error(`[ensure-electron] ${d.text}`); return 1; }
  console.log(`[ensure-electron] Electron's own install stopped early (a known Node 26 problem); unpacking ${d.zip}`);
  try {
    unpack({ pkgDir, zip: d.zip, tar: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') });
  } catch (err) {
    console.error(`[ensure-electron] ${err.message}. Delete node_modules\\electron and run \`npm ci\` again.`);
    return 1;
  }
  console.log('[ensure-electron] Electron is ready');
  return 0;
}

module.exports = { isInstalled, zipName, decide, cacheDir, findZips, unpack };

if (require.main === module) process.exitCode = main();
