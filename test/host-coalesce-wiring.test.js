'use strict';
// Vladimir P7: host.js had three hand-rolled "share the read in flight" coalescers (usage, agent stats, the whole roster).
// They go through host/shared-read.js (tested in test/shared-read.test.js), and each site keeps its OWN error policy:
// usage rejects to its callers; agent stats and the roster log and answer the last value.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { mainOnly } = require('./main-source');

const HOST = fs.readFileSync(path.join(__dirname, '..', 'host', 'host.js'), 'utf8');

function fnBody(src, at) {
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced');
}
// From a `const x = createSharedRead(` to its closing `);`.
function sharedReadDecl(name) {
  const at = HOST.indexOf(`const ${name} = createSharedRead(`);
  assert.ok(at !== -1, `${name} is a createSharedRead`);
  return fnBody(HOST, at);
}

test('host.js takes the coalescer from host/shared-read.js, and app/ no longer has its own copy', () => {
  assert.match(HOST, /const \{ createSharedRead \} = require\('\.\/shared-read'\);/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'host', 'shared-read.js')));
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'app', 'shared-read.js')), 'one copy, in host/');
  assert.match(mainOnly(),/const \{ createSharedRead \} = require\('\.\.\/host\/shared-read'\);/);
});

test('no hand-rolled in-flight promise is left in host.js', () => {
  assert.doesNotMatch(HOST, /\b(usage|agentStats|rosterIndex)Pending\b/);
});

test('refreshUsage shares one read and lets a failure reach its callers', () => {
  const decl = sharedReadDecl('usageRead');
  assert.match(decl, /readUsage\(\{ cwd: CWD, sessionId \}\)/);
  assert.match(decl, /lastUsage = decorateUsage\(u\)/);
  assert.doesNotMatch(decl, /\.catch\(/, 'usage has no catch of its own: the timer logs the failure');
  assert.match(HOST, /function refreshUsage\(\) \{ return usageRead\.refresh\(\); \}/);
});

test('refreshAgentStats shares one read, logs a failure and answers the last stats', () => {
  const decl = sharedReadDecl('agentStatsRead');
  assert.match(decl, /readAgentStats\(\{ cwd: CWD, memo: agentStatsMemo \}\)/);
  assert.match(decl, /lastAgentStats = stats/);
  assert.match(decl, /\.catch\(\(err\) => \{\s*console\.error\('\[host\] agent stats failed:', err && err\.message\);\s*return lastAgentStats;/);
  assert.match(HOST, /function refreshAgentStats\(\) \{ return agentStatsRead\.refresh\(\); \}/);
});

test('refreshRosterIndex shares one pass, logs a failure and answers the last index', () => {
  const decl = sharedReadDecl('rosterIndexRead');
  assert.match(decl, /await scanProjects\(\)/);
  assert.match(decl, /\.catch\(\(err\) => \{\s*console\.error\('\[host\] roster index failed:', err && err\.message\);\s*return lastRosterIndex;/);
  assert.match(HOST, /function refreshRosterIndex\(\) \{ return rosterIndexRead\.refresh\(\); \}/);
});
