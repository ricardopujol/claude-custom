'use strict';
/**
 * #233 (probes leave their hosts running) and #237 (a string-prefix host finder). 36 probes had their own copy of a host finder
 * built on host/host-identity.js readIdentity, which returns no `processStartedAt`: each probe then did
 * `seenPids.add(id.pid, id.processStartedAt)` with undefined, and seen-pids skips a pid with no proven start, so every host the
 * finder found was "left running" (35 orphaned hosts, ~5 GB, 2026-11-27). The copies also matched the temp folder by a string
 * prefix, which misses a host that wrote the long form of an 8.3 short path. They call verify/lib/run-hosts.js now; this scan
 * keeps a new copy from coming back.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const VERIFY = path.join(__dirname, '..', 'verify');
const probes = fs.readdirSync(VERIFY).filter((f) => f.endsWith('.js')).map((f) => ({ f, src: fs.readFileSync(path.join(VERIFY, f), 'utf8') }));

test('no probe feeds a readIdentity result\'s processStartedAt to seen-pids (readIdentity has none: the host would be left running)', () => {
  const bad = [];
  for (const { f, src } of probes) {
    // A loop that reads identities with readIdentity and records `id.processStartedAt` in the same few lines.
    if (/const id = readIdentity\([^\n]*\n[^\n]*seen(Pids)?\.add\(id\.pid, id\.processStartedAt\)/.test(src)) bad.push(f);
  }
  assert.deepStrictEqual(bad, []);
});

test('no probe defines a host finder on readIdentity: hostsOfThisRun / hostsUnder go through verify/lib/run-hosts.js', () => {
  const bad = [];
  for (const { f, src } of probes) {
    const m = /^function (hostsOfThisRun|hostsUnder)\([^)]*\) \{\r?\n([\s\S]*?)\r?\n\}/m.exec(src);
    if (m && /readIdentity\(/.test(m[2])) bad.push(f);
  }
  assert.deepStrictEqual(bad, []);
});

test('no probe matches a host\'s folder by a lower-cased string prefix (8.3 vs long path, #237): use run-hosts isInsideOf', () => {
  const bad = probes.filter(({ src }) => /path\.resolve\((String\()?id\.cwd[^)]*\)?\)\.toLowerCase\(\)\.startsWith\(/.test(src)).map(({ f }) => f);
  assert.deepStrictEqual(bad, []);
});

// PR #284 r1 (Miguel S3): the scan above only caught `path.resolve(id.cwd).toLowerCase().startsWith(`. A lower-cased EQUALITY, or a
// prefix on any host's cwd, has the same 8.3-vs-long flaw (#237). Use run-hosts samePath / isInsideOf.
test('S3: no probe compares a host\'s cwd by a lower-cased string (equality or prefix): samePath / isInsideOf', () => {
  const bad = probes.filter(({ src }) => /\b(id|h|host)\.cwd\)?\.toLowerCase\(\)\s*(===|\.startsWith\()/.test(src)).map(({ f }) => f);
  assert.deepStrictEqual(bad, []);
});

// PR #284 r1 (Miguel S1): the finder moved to run-hosts.js and left its import behind in ~35 probes.
test('S1: no probe imports readIdentity without calling it', () => {
  const bad = probes.filter(({ src }) => /const \{ readIdentity \} = require\(/.test(src) && !/readIdentity\(/.test(src)).map(({ f }) => f);
  assert.deepStrictEqual(bad, []);
});
