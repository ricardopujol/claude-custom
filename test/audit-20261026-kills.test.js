'use strict';
/**
 * BACKLOG #130: kill tests for Mortimer's 2026-10-26 night audit (C:\Users\ricar\.claude\reviews\claude-custom\2026-10-26-audit-mortimer.md),
 * the High survivors that were still open on develop d838c342. Each was checked red against its mutant (applied by hand) and green
 * on develop. One file for several modules: each block names the module, the survivor and the guard it pins.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');

const { createModServer } = require('../host/mod-feed');
const { createIssueLinks } = require('../host/issue-links');
const { createPausePersist } = require('../host/pause-persist');
const { nextRun, parseCron } = require('../host/cron-next');
const { tmpDir } = require('./tmp-dir');

// ---- host/mod-feed.js M1 (High, security): the loopback peer guard -------------------------------------------------------------------

// The server is built on http.createServer; the handler is captured so a request can come from a non-loopback peer, which no real
// socket on this machine can give.
function capturedHandler() {
  const real = http.createServer;
  let handler = null;
  http.createServer = (fn) => { handler = fn; return { on() {}, once() {}, off() {}, listen() {}, close() {}, address: () => null }; };
  try { createModServer({ token: 'x'.repeat(32) }); } finally { http.createServer = real; }
  return handler;
}

function fakeExchange(remoteAddress, headers = {}) {
  const res = { status: null, headers: null, ended: false, writeHead(s, h) { this.status = s; this.headers = h; }, end() { this.ended = true; }, on() {} };
  const req = { socket: { remoteAddress, destroySoon() {} }, headers, url: '/mod', method: 'POST', on() {} };
  return { req, res };
}

// The port is null until listen(), so the Host the server expects is '127.0.0.1:null': with it, only the peer guard stands before the token check.
const HOST_OK = { host: '127.0.0.1:null' };

test('#130 M1: a request from a non-loopback peer is refused 403 and the connection is closed', () => {
  const handle = capturedHandler();
  for (const addr of ['10.0.0.5', '::ffff:192.168.1.2', '::1', undefined]) {
    const { req, res } = fakeExchange(addr, HOST_OK);
    handle(req, res);
    assert.strictEqual(res.status, 403, String(addr));
    assert.deepStrictEqual(res.headers, { connection: 'close', 'content-length': '0' }, String(addr));
    assert.strictEqual(res.ended, true);
  }
});

test('#130 M1: a loopback peer passes the peer guard (the next guard, the Host header, answers instead)', () => {
  const handle = capturedHandler();
  for (const addr of ['127.0.0.1', '::ffff:127.0.0.1']) {
    const pass = fakeExchange(addr, HOST_OK);
    handle(pass.req, pass.res);
    assert.strictEqual(pass.res.status, 401, addr + ': past the peer and Host guards, refused only for the missing token');
    const { req, res } = fakeExchange(addr, { host: 'evil.example' });
    handle(req, res);
    assert.strictEqual(res.status, 403, addr);       // refused by the Host check, which also closes
    const origin = fakeExchange(addr, { origin: 'https://evil.example' });
    handle(origin.req, origin.res);
    assert.deepStrictEqual(origin.res.headers, { connection: 'close', 'content-length': '0' }, 'the Origin refusal closes too');
  }
});

// ---- host/issue-links.js L1 (High): only a plain https URL is kept (the URL is opened) ------------------------------------------------

test('#130 L1: an issue URL that is not https, or carries credentials, is kept as null', () => {
  const links = createIssueLinks();
  const cases = [
    ['https://github.com/o/r/issues/1', 'https://github.com/o/r/issues/1'],
    ['http://github.com/o/r/issues/1', null],
    ['javascript:alert(1)', null],
    ['https://u:p@github.com/o/r/issues/1', null],
    ['https://u@github.com/o/r/issues/1', null],
    ['https://:p@github.com/o/r/issues/1', null],
    ['', null],
    ['not a url', null],
    [42, null],
  ];
  for (const [url, want] of cases) {
    assert.deepStrictEqual(links.set({ branch: 'b', issue: { number: 7, title: 't', url } }), { ok: true });
    assert.strictEqual(links.get('b').url, want, String(url));
  }
});

test('#130 L1: an issue number must be a whole number of at least 1', () => {
  const links = createIssueLinks();
  for (const number of [0, -1, 1.5, '3', null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.strictEqual(links.set({ branch: 'b', issue: { number } }).ok, false, String(number));
  }
  assert.strictEqual(links.set({ branch: 'b', issue: [] }).ok, false);
  assert.strictEqual(links.set({ branch: 'b', issue: Object.assign([], { number: 3 }) }).ok, false, 'an array is never an issue');
  assert.strictEqual(links.set({ branch: 'b', issue: { number: 1 } }).ok, true);
});

// ---- host/issue-links.js L2 (High): pruning keeps the newest `max` lanes, on disk and in memory --------------------------------------

test('#130 L2: with max lanes saved, the oldest is evicted from the file and from memory', () => {
  const file = path.join(tmpDir('issue-links-kills-'), 'issue-lanes.json');
  let t = 1000;
  const links = createIssueLinks({ file, max: 2, now: () => t });
  links.set({ branch: 'a', issue: { number: 1 } }); t += 10;
  links.set({ branch: 'b', issue: { number: 2 } }); t += 10;
  links.set({ branch: 'c', issue: { number: 3 } });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.lanes).sort(), ['b', 'c']);
  assert.strictEqual(links.get('a'), null, 'the evicted lane reads as absent');
  assert.strictEqual(links.get('b').number, 2);
  assert.strictEqual(links.get('c').number, 3);
});

test('#130 L2: a lane this run set but the newer lanes on file push out is dropped from memory too', () => {
  const file = path.join(tmpDir('issue-links-kills-'), 'issue-lanes.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, lanes: { x: { path: null, issue: { number: 8 }, at: 5000 }, y: { path: null, issue: { number: 9 }, at: 6000 } } }));
  const links = createIssueLinks({ file, max: 2, now: () => 1000 });
  assert.deepStrictEqual(links.set({ branch: 'a', issue: { number: 1 } }), { ok: true });
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).lanes).sort(), ['x', 'y']);
  assert.strictEqual(links.get('a'), null);
});

test('#130 L2: with no file, memory alone is capped at max, oldest first', () => {
  let t = 0;
  const links = createIssueLinks({ max: 2, now: () => (t += 5) });
  links.set({ branch: 'a', issue: { number: 1 } });
  links.set({ branch: 'b', issue: { number: 2 } });
  links.set({ branch: 'c', issue: { number: 3 } });
  assert.strictEqual(links.get('a'), null);
  assert.strictEqual(links.get('b').number, 2);
  assert.strictEqual(links.get('c').number, 3);
});

// ---- host/pause-persist.js P1, P2 (High): a malformed orphan file never wakes a wrong pid; the own file is skipped, a sibling's is not --

function persistDir(files) {
  const dir = tmpDir('pause-persist-kills-');
  for (const [name, doc] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof doc === 'string' ? doc : JSON.stringify(doc));
  return dir;
}
const entry = (pid, start, pids) => ({ pid, start, name: 'n', since: 1, pids });

test('#130 P1: only well-formed entries of well-named files of dead owners are taken', async () => {
  const good = entry(12, '345', [{ pid: 12, start: '345' }, { pid: 13, start: '346' }]);
  const dir = persistDir({
    'paused-900-111.json': { entries: [good,
      entry(0, '345', [{ pid: 12, start: '345' }]),
      entry(12, 'abc', [{ pid: 12, start: '345' }]),
      entry(12, '12x', [{ pid: 12, start: '345' }]),
      entry(12, '345', [{ pid: 12, start: '345' }, { pid: 14, start: 'bad' }]),
      entry(12, '345', [{ pid: 0, start: '345' }]),
      entry(12, '345', []),
      entry(12, '345', [{ pid: 1.5, start: '345' }]),
      entry(12, '345', [{ pid: 12, start: 'x' }]),
      entry(12, '345', [null]),
      { pid: 12, start: '345', pids: 'x' },
      null,
    ] },
    'paused-900-.json': { entries: [entry(50, '1', [{ pid: 50, start: '1' }])] },
    'paused-x-1.json': { entries: [entry(51, '1', [{ pid: 51, start: '1' }])] },
    'paused-901-111.json.bak': { entries: [entry(52, '1', [{ pid: 52, start: '1' }])] },
    'xpaused-902-111.json': { entries: [entry(53, '1', [{ pid: 53, start: '1' }])] },
  });
  const persist = createPausePersist({ dir, ownPid: 1, ownStart: '1', ownerState: async () => 'absent' });
  const { entries } = await persist.takeDead();
  assert.deepStrictEqual(entries, [good]);
});

test('#130 P2: this owner\'s own file is skipped; another pid with the same start, or the same pid with another start, is read', async () => {
  const mine = entry(20, '1', [{ pid: 20, start: '1' }]);
  const otherPid = entry(21, '1', [{ pid: 21, start: '1' }]);
  const otherStart = entry(22, '1', [{ pid: 22, start: '1' }]);
  const dir = persistDir({
    'paused-7-555.json': { entries: [mine] },
    'paused-8-555.json': { entries: [otherPid] },
    'paused-7-556.json': { entries: [otherStart] },
  });
  const persist = createPausePersist({ dir, ownPid: 7, ownStart: '555', ownerState: async () => 'absent' });
  const { entries } = await persist.takeDead();
  assert.deepStrictEqual(entries.map((e) => e.pid).sort(), [21, 22]);
});

test('#130 P1: a live owner\'s file is left; a reused pid (another start) is dead; an unknown answer is alive', async () => {
  const e = (pid) => entry(pid, '1', [{ pid, start: '1' }]);
  const dir = persistDir({
    'paused-30-100.json': { entries: [e(30)] },      // running with the same start: alive
    'paused-31-100.json': { entries: [e(31)] },      // running with another start: the pid was reused, the owner is dead
    'paused-32-100.json': { entries: [e(32)] },      // could not be told: alive
    'paused-33-unknown.json': { entries: [e(33)] },  // own start never read, pid running: alive
  });
  const states = { 30: '100', 31: '999', 32: null, 33: '100' };
  const persist = createPausePersist({ dir, ownPid: 1, ownStart: '1', ownerState: async (pid) => states[pid] });
  const { entries } = await persist.takeDead();
  assert.deepStrictEqual(entries.map((x) => x.pid), [31]);
});

// ---- host/cron-next.js N1 (High): POSIX ORs day-of-month and day-of-week when both are restricted; N3 bad fields ---------------------

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

test('#130 N1: "0 9 13 * 5" fires on the next Friday OR the 13th, whichever comes first', () => {
  // 2026-12-01 is a Tuesday: Friday the 4th comes before the 13th.
  assert.strictEqual(nextRun('0 9 13 * 5', local(2026, 12, 1)), local(2026, 12, 4, 9, 0));
  // From Saturday the 12th, the 13th (a Sunday) comes before the next Friday.
  assert.strictEqual(nextRun('0 9 13 * 5', local(2026, 12, 12, 10)), local(2026, 12, 13, 9, 0));
  // With dom a star, only the weekday counts.
  assert.strictEqual(nextRun('0 9 * * 5', local(2026, 12, 1)), local(2026, 12, 4, 9, 0));
  // With dow a star, only the day of month counts.
  assert.strictEqual(nextRun('0 9 13 * *', local(2026, 12, 1)), local(2026, 12, 13, 9, 0));
});

test('#130 N3: malformed fields are refused (null)', () => {
  for (const bad of ['*/0 * * * *', '1-2-3 * * * *', '1/2/3 * * * *', '1,,2 * * * *', '1 2 3 4', '1 2 3 4 5 6']) {
    assert.strictEqual(parseCron(bad), null, bad);
  }
});
