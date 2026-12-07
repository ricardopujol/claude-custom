'use strict';
/**
 * BACKLOG #231 (Mortimer 2026-11-27 survivors B1-B4, host/port-blocks.js): a malformed blocks record, a failed rename, an
 * unreadable ports file, and the two defaults (the ports file's place and the netsh call) that no test reached.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { allocate, defaultPortsFile } = require('../host/port-blocks');
const { tmpDir } = require('./tmp-dir');

const portsFile = () => path.join(tmpDir('port-blocks-kills-'), 'state', 'worktree-ports.json');
const exists = () => true;

test('#231 B1: a blocks record that is a string, a number or null is set aside, not overwritten', () => {
  for (const bad of ['{"version":1,"blocks":"x"}', '{"version":1,"blocks":5}', '{"version":1,"blocks":null}']) {
    const file = portsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bad);
    assert.strictEqual(allocate('C:\\p\\a', { file, exists }), 20000, bad);
    const aside = fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.corrupt-'));
    assert.strictEqual(aside.length, 1, bad);
    assert.strictEqual(fs.readFileSync(path.join(path.dirname(file), aside[0]), 'utf8'), bad);
  }
});

test('#231 B2: a rename that fails hands out no block and leaves no temp file', (t) => {
  const file = portsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const real = fs.renameSync;
  t.after(() => { fs.renameSync = real; });
  // EXDEV is not a transient error, so renameWithRetry gives up at once.
  fs.renameSync = () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); };
  assert.strictEqual(allocate('C:\\p\\a', { file, exists }), null);
  fs.renameSync = real;
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.tmp-')), []);
  assert.ok(!fs.existsSync(file), 'no ports file was written');
});

test('#231 B3: a ports file that cannot be read (not ENOENT) gives no block and is not rewritten', (t) => {
  const file = portsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const saved = JSON.stringify({ version: 1, blocks: {} });
  fs.writeFileSync(file, saved);
  const before = fs.statSync(file).mtimeMs;
  const real = fs.readFileSync;
  t.after(() => { fs.readFileSync = real; });
  fs.readFileSync = function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(file)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real.call(this, p, ...rest);
  };
  assert.strictEqual(allocate('C:\\p\\a', { file, exists }), null);
  fs.readFileSync = real;
  assert.strictEqual(fs.readFileSync(file, 'utf8'), saved);
  assert.strictEqual(fs.statSync(file).mtimeMs, before);
});

test('#231 B4: the ports file lives in ~/.claude-custom/worktree-ports.json', () => {
  assert.strictEqual(defaultPortsFile(), path.join(os.homedir(), '.claude-custom', 'worktree-ports.json'));
});

test('#231 B4: the default exec runs netsh by its absolute path, hidden, utf8, with a 5 s bound; no output reads as no ranges', async (t) => {
  const cp = require('child_process');
  const realExecFile = cp.execFile;
  const modPath = require.resolve('../host/port-blocks');
  const cached = require.cache[modPath];
  const calls = [];
  t.after(() => { cp.execFile = realExecFile; require.cache[modPath] = cached; });
  cp.execFile = (file, args, opts, cb) => { calls.push({ file, args, opts }); cb(null, undefined); };
  delete require.cache[modPath];
  // port-blocks takes execFile when it loads, so the stub is in place before a fresh copy is required.
  const fresh = require('../host/port-blocks');
  const ranges = await fresh.excludedRanges({ platform: 'win32' });
  assert.deepStrictEqual(ranges, []);
  assert.strictEqual(calls.length, 2);
  const netsh = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netsh.exe');
  for (const c of calls) {
    assert.strictEqual(c.file, netsh);
    assert.deepStrictEqual(c.opts, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  }
  assert.deepStrictEqual(calls.map((c) => c.args[1]).sort(), ['ipv4', 'ipv6']);
});

test('#231 B4: the default exec rejects on an error, even with output, so that family contributes nothing', async (t) => {
  const cp = require('child_process');
  const realExecFile = cp.execFile;
  const modPath = require.resolve('../host/port-blocks');
  const cached = require.cache[modPath];
  t.after(() => { cp.execFile = realExecFile; require.cache[modPath] = cached; });
  cp.execFile = (file, args, opts, cb) => (args[1] === 'ipv4' ? cb(new Error('no netsh'), '  60000  60099\r\n') : cb(null, '  50000  50059\r\n'));
  delete require.cache[modPath];
  const fresh = require('../host/port-blocks');
  assert.deepStrictEqual(await fresh.excludedRanges({ platform: 'win32' }), [{ start: 50000, end: 50059 }]);
});
