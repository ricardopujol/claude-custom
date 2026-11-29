'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const fc = require('fast-check');
const { windowCount, windowCounts, createNetstatExec, NETSTAT } = require('../host/window-count');
const { QUERY_TIMEOUT_MS } = require('../host/proc-start');

const ok = out => async () => out;

// A real `netstat -ano` table, cut down: an IPv4 and an IPv6 section, a UDP row (no state), the header lines.
const HEAD = '\r\nActive Connections\r\n\r\n  Proto  Local Address          Foreign Address        State           PID\r\n';
const UDP = '  UDP    0.0.0.0:5353           *:*                                    2260\r\n';
const row = (local, foreign, state, pid) => `  TCP    ${local.padEnd(22)} ${foreign.padEnd(22)} ${state.padEnd(15)} ${pid}\r\n`;
const table = (...rows) => HEAD + rows.join('') + UDP;
// A live host always has its own listener row: the table's proof that it holds this host (PR #268 Dexter 3).
const listener = (port, pid) => row(`127.0.0.1:${port}`, '0.0.0.0:0', 'LISTENING', pid);
const conn = (port, peer, pid, state = 'ESTABLISHED') => row(`127.0.0.1:${port}`, `127.0.0.1:${peer}`, state, pid);
const entries = async (targets, out) => {
  const m = await windowCounts(targets, { exec: ok(out), platform: 'win32' });
  return m && [...m.entries()];
};

// The English words netstat prints for a TCP row that is not an open connection (MIB_TCP_STATE), stated here on their own.
// Built, not typed: a literal no-break space in source is invisible (test/renderer-scope.test.js).
const NBSP = String.fromCharCode(0xa0);
const O_UML = String.fromCharCode(0xd6);

const NOT_OPEN_WORDS = ['LISTENING', 'CLOSED', 'SYN_SENT', 'SYN_RECEIVED', 'FIN_WAIT_1', 'FIN_WAIT_2', 'CLOSE_WAIT',
  'CLOSING', 'LAST_ACK', 'TIME_WAIT', 'DELETE_TCB'];

test('the window count the table holds, for a valid pid and port on Windows', async () => {
  const out = table(
    listener(7787, 4242),                                           // its own listener: not a window
    conn(7787, 51001, 4242),                                        // a window
    row('127.0.0.1:51001', '127.0.0.1:7787', 'ESTABLISHED', 777),   // the window's own end: another pid, another local port
  );
  assert.strictEqual(await windowCount(4242, 7787, { exec: ok(out), platform: 'win32' }), 1);
  assert.strictEqual(await windowCount(4242, 7787, { exec: ok(table(listener(7787, 4242))), platform: 'win32' }), 0);
  const BOM = String.fromCharCode(0xfeff);   // built, not typed (test/renderer-scope.test.js)
  const three = table(listener(7787, 4242), ...[1, 2, 3].map(i => conn(7787, 51000 + i, 4242)));
  assert.strictEqual(await windowCount(4242, 7787, { exec: ok(BOM + three), platform: 'win32' }), 3);
});

test('anything short of a clean table is "couldn\'t tell" (null), never 0', async () => {
  for (const out of ['', '\r\n', HEAD, 'Active Connections\r\n', 'netstat: access denied\r\n', 42, null, undefined]) {
    assert.strictEqual(await windowCount(4242, 7787, { exec: ok(out), platform: 'win32' }), null, JSON.stringify(out));
    assert.strictEqual(await windowCounts([{ pid: 4242, port: 7787 }], { exec: ok(out), platform: 'win32' }), null, JSON.stringify(out));
  }
  const throws = async () => { throw new Error('ETIMEDOUT'); };
  assert.strictEqual(await windowCount(4242, 7787, { exec: throws, platform: 'win32' }), null);
  assert.strictEqual(await windowCounts([{ pid: 4242, port: 7787 }], { exec: throws, platform: 'win32' }), null);
});

test('no query at all for a bad pid or port, or off Windows', async () => {
  let ran = 0;
  const exec = async () => { ran += 1; return table(listener(7787, 4242)); };
  for (const [pid, port] of [[0, 7787], [-1, 7787], [1.5, 7787], ['4242', 7787], [null, 7787],
    [4242, 0], [4242, 65536], [4242, null], [4242, '7787']]) {
    assert.strictEqual(await windowCount(pid, port, { exec, platform: 'win32' }), null, `${pid}/${port}`);
  }
  assert.strictEqual(await windowCount(4242, 7787, { exec, platform: 'linux' }), null);
  assert.strictEqual(ran, 0);
});

test('the query is netstat.exe by absolute path, -ano (every protocol, numeric, with pids), and no target reaches it', async () => {
  const calls = [];
  const exec = async (file, args) => { calls.push([file, args]); return table(listener(7787, 4242)); };
  await windowCounts([{ pid: 4242, port: 7787 }, { pid: 101, port: 7701 }], { exec, platform: 'win32' });
  await windowCount(4242, 7787, { exec, platform: 'win32' });
  assert.strictEqual(calls.length, 2, 'one netstat run per ask, however many targets');
  for (const [file, args] of calls) {
    assert.strictEqual(file, NETSTAT);
    // A Windows path on every OS (path.win32), so this holds wherever the suite runs (PR #268 Dexter 5).
    assert.ok(path.win32.isAbsolute(file), 'a bare netstat.exe is looked up in the cwd first (a project folder)');
    assert.match(file, /System32\\NETSTAT\.EXE$/i);
    // No `-p TCP`: that one is IPv4 only, and a window on an IPv6 address would then read as no window.
    assert.deepStrictEqual(args, ['-ano']);
  }
});

// --- windowCounts: one netstat run for a whole list (the ▾ menu, Home, the tray) ---------------------------------------

test('windowCounts: counts each (pid, port) from one table', async () => {
  let ran = 0;
  const exec = async () => {
    ran += 1;
    return table(
      listener(7701, 101), listener(7702, 202), listener(7703, 303),
      conn(7701, 50001, 101),
      conn(7701, 50002, 101),
      conn(7701, 50003, 999),   // the port, another pid
      conn(7702, 50004, 101),   // the pid, another port
      conn(7703, 50005, 303),
    );
  };
  const m = await windowCounts([{ pid: 101, port: 7701 }, { pid: 202, port: 7702 }, { pid: 303, port: 7703 }],
    { exec, platform: 'win32' });
  assert.deepStrictEqual([...m.entries()], [[101, 2], [202, 0], [303, 1]]);
  assert.strictEqual(ran, 1);
});

test('windowCounts: an IPv6 connection on the port counts like an IPv4 one', async () => {
  const out = table(
    row('[::1]:7701', '[::]:0', 'LISTENING', 101),
    row('[::1]:7701', '[::1]:50010', 'ESTABLISHED', 101),
    row('[::ffff:127.0.0.1]:7701', '[::ffff:127.0.0.1]:50011', 'ESTABLISHED', 101),
    conn(7701, 50012, 101),
  );
  assert.deepStrictEqual(await entries([{ pid: 101, port: 7701 }], out), [[101, 3]]);
});

// The meaning is Get-NetTCPConnection -State Established's, which this replaced: a connection that is closing or not yet
// open is not a window. Those are the English words netstat prints; a listener is told apart by its :0 foreign port, not
// its word.
test('windowCounts: a listener, or a connection closing or not yet open, is not a window', async () => {
  const out = table(
    listener(7701, 101),
    ...NOT_OPEN_WORDS.map((s, i) => conn(7701, 50100 + i, 101, s)),
  );
  assert.deepStrictEqual(await entries([{ pid: 101, port: 7701 }], out), [[101, 0]]);
});

// THE DANGEROUS DIRECTION. netstat translates its state words (dev-servers.js: "LISTENING" is translated), and a count
// that MISSES a window lets Stop end a session someone is looking at. So only the English words above are ruled out:
// any other state text on a connected row is read as a window, one word or several. Over-counting only keeps a session
// listed as "has a window".
test('windowCounts: state text it does not know (a translated Windows), one word or several, counts as a window', async () => {
  const out = table(
    row('127.0.0.1:7701', '0.0.0.0:0', `ABH${O_UML}REN`, 101),            // a translated LISTENING: still a listener (:0)
    conn(7701, 50200, 101, 'HERGESTELLT'),                              // German ESTABLISHED
    conn(7701, 50201, 101, 'ESTABLECIDO'),                              // Spanish ESTABLISHED
    conn(7701, 50202, 101, 'established'),                              // case is not a meaning
    conn(7701, 50203, 101, 'EN ESPERA'),                                // two words (PR #268 Dexter 2 / Miguel Y1)
    conn(7701, 50204, 101, `SCHLIESSEN${NBSP}WARTEN`),                   // a no-break space, which \s also matches
  );
  assert.deepStrictEqual(await entries([{ pid: 101, port: 7701 }], out), [[101, 5]]);
});

// PR #268 Dexter 1, the limit the header names: on a translated Windows, a hung host's CLOSE_WAIT row (its Stop timed
// out; it never closes its end) is a window for as long as the row stays. Pinned as a count, so Stop refuses with its
// has-window answer (test/stop-holder.test.js: "can't be asked (a hung host), window open by the OS: NOT stopped").
test('windowCounts: a translated closing row on a hung host counts as a window (the documented limit), never as none', async () => {
  const out = table(listener(7701, 101), conn(7701, 50250, 101, 'SCHLIESSEN_WARTEN'));
  assert.deepStrictEqual(await entries([{ pid: 101, port: 7701 }], out), [[101, 1]]);
});

// A TCP row it cannot read could be the window: skipping it would be the dangerous direction (Dexter 2 / Miguel Y1).
test('windowCounts: any line that starts with TCP and does not read as a row makes the whole read null, never a count', async () => {
  const base = [listener(7701, 101), conn(7701, 50300, 101)];
  for (const bad of [
    '  TCP    127.0.0.1:7701\r\n',
    '  TCP    127.0.0.1:7701         127.0.0.1:50301        ESTABLISHED     101 extra\r\n',
    '  TCP    127.0.0.1:x            127.0.0.1:50302        ESTABLISHED     101\r\n',
    '  TCP    127.0.0.1:7701         127.0.0.1:50303        ESTABLISHED     1x1\r\n',
    '  TCP    127.0.0.1:7701         127.0.0.1:50304        ESTABLISHED\r\n',
    '  TCP\r\n',
  ]) {
    assert.strictEqual(await entries([{ pid: 101, port: 7701 }], table(...base, bad)), null, JSON.stringify(bad));
  }
  // A line that only LOOKS like one (another protocol word) is not a TCP row: it changes nothing.
  assert.deepStrictEqual(await entries([{ pid: 101, port: 7701 }],
    table(...base, '  XTCP   127.0.0.1:7701         127.0.0.1:50305        ESTABLISHED     101\r\n')), [[101, 1]]);
});

test('windowCounts: a table with no TCP row at all did not run to the end: null, never 0', async () => {
  // netstat always lists something (the OS's own listeners on 135 and 445); a table without one is a cut-off run.
  assert.strictEqual(await entries([{ pid: 101, port: 7701 }], HEAD + UDP), null);
});

// PR #268 Dexter 3: a live host always has its own listener row. Without it the table is cut, or the target is not that
// host: that target is unknown (null), the others keep their counts.
test('windowCounts: a target whose own listener row is not in the table is null for that target, never 0', async () => {
  const out = table(
    row('0.0.0.0:135', '0.0.0.0:0', 'LISTENING', 1),
    listener(7702, 202), conn(7702, 50400, 202),
    conn(7701, 50401, 101),                       // a connection on 7701, but no listener of 101's: still unknown
    listener(7703, 999),                          // a listener on 303's port, owned by another pid
  );
  assert.deepStrictEqual(await entries([{ pid: 101, port: 7701 }, { pid: 202, port: 7702 }, { pid: 303, port: 7703 }], out),
    [[101, null], [202, 1], [303, null]]);
  assert.strictEqual(await windowCount(4242, 7787, { exec: ok(table(row('0.0.0.0:135', '0.0.0.0:0', 'LISTENING', 1))), platform: 'win32' }), null);
});

test('windowCounts: bad targets get no entry; none valid, no query', async () => {
  let ran = 0;
  const exec = async () => { ran += 1; return table(listener(7701, 101)); };
  const m = await windowCounts([{ pid: 0, port: 7701 }, { pid: 5, port: 70000 }, { pid: '7', port: 7 }, null,
    { pid: 101, port: 7701 }], { exec, platform: 'win32' });
  assert.deepStrictEqual([...m.entries()], [[101, 0]]);
  assert.strictEqual(ran, 1);
  assert.deepStrictEqual([...(await windowCounts([{ pid: -1, port: 1 }], { exec, platform: 'win32' })).keys()], []);
  assert.deepStrictEqual([...(await windowCounts([], { exec, platform: 'win32' })).keys()], []);
  assert.deepStrictEqual([...(await windowCounts('nope', { exec, platform: 'win32' })).keys()], []);
  assert.strictEqual(ran, 1);
  assert.strictEqual(await windowCounts([{ pid: 101, port: 7701 }], { exec, platform: 'linux' }), null);
  assert.strictEqual(ran, 1);
});

// --- the property (PR #268 Miguel Y2) ----------------------------------------------------------------------------------
// For ANY table -- any state text (spaces, non-ASCII), IPv4 and IPv6, mixed pids and ports, UDP and header lines between
// the rows -- a target's count is exactly the rows with its local port and pid, a non-zero foreign port and a state that
// is not one of the English not-open words; a target with no listener row of its own is null; and one TCP line that does
// not read as a row makes the whole read null.

const PORTS = [7701, 7702, 50001];
const PIDS = [101, 202, 303, 0];
// Any text but a line break: a state is on one line. Empty after trimming is not a state netstat prints.
const stateText = fc.oneof(
  fc.constantFrom(...NOT_OPEN_WORDS, 'ESTABLISHED', 'HERGESTELLT', 'EN ESPERA', `A${NBSP}B`),
  fc.string({ unit: 'binary', minLength: 1, maxLength: 12 }).map(s => s.replace(/[\r\n]/g, 'x')),
).filter(s => s.trim() !== '');
const tcpRow = fc.record({
  local: fc.constantFrom(...PORTS), pid: fc.constantFrom(...PIDS), foreign: fc.constantFrom(0, 50002, 7701),
  state: stateText, v6: fc.boolean(),
});
const noise = fc.constantFrom(UDP, '\r\n', 'Active Connections\r\n', '  Proto  Local Address          Foreign Address        State           PID\r\n');
const line = fc.oneof({ weight: 4, arbitrary: tcpRow.map(r => ({ tcp: r })) }, { weight: 1, arbitrary: noise.map(n => ({ noise: n })) });
const targetsArb = fc.uniqueArray(fc.constantFrom(101, 202, 303), { minLength: 1, maxLength: 3 })
  .chain(pids => fc.tuple(...pids.map(() => fc.constantFrom(...PORTS))).map(ports => pids.map((pid, i) => ({ pid, port: ports[i] }))));

const render = (r) => {
  const host = r.v6 ? '[::1]' : '127.0.0.1';
  const far = r.foreign === 0 ? (r.v6 ? '[::]' : '0.0.0.0') : host;
  return row(`${host}:${r.local}`, `${far}:${r.foreign}`, r.state, r.pid);
};

function model(targets, rows) {
  if (rows.length === 0) return null;
  return targets.map(t => {
    const mine = rows.filter(r => r.local === t.port && r.pid === t.pid);
    if (!mine.some(r => r.foreign === 0)) return [t.pid, null];
    return [t.pid, mine.filter(r => r.foreign !== 0 && !NOT_OPEN_WORDS.includes(r.state.trim())).length];
  });
}

test('property: the count is exactly the open rows on the target\'s port and pid; no own listener is null', async () => {
  await fc.assert(fc.asyncProperty(targetsArb, fc.array(line, { maxLength: 25 }), async (targets, lines) => {
    const out = HEAD + lines.map(l => (l.tcp ? render(l.tcp) : l.noise)).join('');
    const rows = lines.filter(l => l.tcp).map(l => l.tcp);
    assert.deepStrictEqual(await entries(targets, out), model(targets, rows));
  }), { numRuns: 300 });
});

test('property: one TCP line that does not read as a row makes the whole read null, wherever it is', async () => {
  // No colon: a row needs `address:port` twice, so this can never read as one.
  const garbage = fc.string({ unit: 'binary', maxLength: 20 }).map(s => `  TCP ${s.replace(/[:\r\n]/g, ' ')}\r\n`);
  await fc.assert(fc.asyncProperty(targetsArb, fc.array(tcpRow, { maxLength: 10 }), garbage, fc.nat(), async (targets, rows, bad, at) => {
    const lines = rows.map(render);
    lines.splice(at % (lines.length + 1), 0, bad);
    assert.strictEqual(await entries(targets, HEAD + lines.join('')), null);
  }), { numRuns: 200 });
});

// --- the exec: a run that did not finish cleanly is no answer -----------------------------------------------------------
// proc-start's exec resolves a failed run that printed SOMETHING (its END sentinel tells PowerShell's answers apart).
// netstat has no sentinel, so a run killed at its budget would hand over the first half of the table, and a window in
// the missing half would read as none. This exec rejects every failed run, output or not.

const fakeRun = (err, stdout, seen = {}) => (file, args, opts, cb) => {
  Object.assign(seen, { file, args, opts });
  setImmediate(() => cb(err, stdout));
  return {};
};
const timedOut = () => Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' });

test('createNetstatExec: a run that exits non-zero, times out or is killed is a rejection, even with output', async () => {
  for (const [err, out] of [[timedOut(), 'half a table'], [Object.assign(new Error('exit 1'), { code: 1 }), 'some'], [new Error('x'), '']]) {
    await assert.rejects(createNetstatExec(5000, fakeRun(err, out))(NETSTAT, ['-ano']));
  }
  assert.strictEqual(await createNetstatExec(5000, fakeRun(null, 'the table'))(NETSTAT, ['-ano']), 'the table');
});

// PR #268 Dexter 4: the DEFAULT exec is the strict one. A run killed at its budget after printing half a table (with the
// target's listener and no window yet) must be null; proc-start's exec in its place would resolve it and answer 0.
test('the default exec: a failed run that printed half a table is null, never a count', async () => {
  const half = HEAD + listener(7701, 101);
  assert.strictEqual(await windowCounts([{ pid: 101, port: 7701 }], { run: fakeRun(timedOut(), half), platform: 'win32' }), null);
  assert.strictEqual(await windowCount(101, 7701, { run: fakeRun(timedOut(), half), platform: 'win32' }), null);
  // ...and the same table from a run that ended cleanly is an answer, so it is the failure that makes it null.
  assert.deepStrictEqual([...(await windowCounts([{ pid: 101, port: 7701 }], { run: fakeRun(null, half), platform: 'win32' })).entries()], [[101, 0]]);
});

test('the default exec: the product budget, a hidden window and room for a big table reach execFile', async () => {
  const seen = {};
  await windowCounts([{ pid: 101, port: 7701 }], { run: fakeRun(null, table(listener(7701, 101)), seen), platform: 'win32' });
  assert.strictEqual(seen.file, NETSTAT);
  assert.deepStrictEqual(seen.args, ['-ano']);
  assert.strictEqual(seen.opts.timeout, QUERY_TIMEOUT_MS);
  assert.strictEqual(seen.opts.windowsHide, true);
  // ~80 bytes a row; 1 MB (the default) is ~13,000 connections, which a busy machine can pass. Past the buffer is a failure (null).
  assert.ok(seen.opts.maxBuffer >= 16 * 1024 * 1024, String(seen.opts.maxBuffer));
  const own = {};
  await createNetstatExec(1234, fakeRun(null, '', own))(NETSTAT, ['-ano']);
  assert.strictEqual(own.opts.timeout, 1234);
});

// --- against the REAL netstat.exe -------------------------------------------------------------------------------------
const onWindows = process.platform === 'win32';
// Under full-suite load a process start can be slow; the product's budget is not what is under test here.
const realExec = createNetstatExec(30000);
const listen = async () => {
  const server = net.createServer(() => {});
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return server;
};

test('real shell: windowCounts sees a real established connection, 0 on a listener with none, null on a port nobody holds', { skip: !onWindows, timeout: 60000 }, async () => {
  const server = await listen();
  const idle = await listen();
  const port = server.address().port;
  const client = net.connect(port, '127.0.0.1');
  await new Promise(r => client.on('connect', r));
  try {
    // Keyed by pid: a host listens on one port, so one target per pid.
    const live = await windowCounts([{ pid: process.pid, port }], { exec: realExec });
    assert.ok(live, 'the query ran');
    assert.strictEqual(live.get(process.pid), 1);
    assert.strictEqual(await windowCount(process.pid, port, { exec: realExec }), 1);
    assert.strictEqual(await windowCount(process.pid, idle.address().port, { exec: realExec }), 0);
    // Port 1: this process has no listener there, so the table cannot say it is this host's (Dexter 3).
    const none = await windowCounts([{ pid: process.pid, port: 1 }], { exec: realExec });
    assert.ok(none, 'the query ran');
    assert.strictEqual(none.get(process.pid), null);
  } finally {
    client.destroy();
    server.close();
    idle.close();
  }
});

// ASSUMES AN ENGLISH netstat (PR #268 Miguel G3). During the close, the server's row passes CLOSE_WAIT / LAST_ACK, which
// only the English words rule out. On a translated Windows this test fails BY DESIGN (an unknown word is a window): do
// not "fix" that in the product. Raider and Katana print English words (measured 2026-11-28).
test('real shell: a closed window stops counting', { skip: !onWindows, timeout: 60000 }, async () => {
  const sockets = new Set();
  const server = net.createServer(s => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('end', () => s.end()); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const client = net.connect(port, '127.0.0.1');
  await new Promise(r => client.on('connect', r));
  try {
    assert.strictEqual(await windowCount(process.pid, port, { exec: realExec }), 1);
    await new Promise(r => { client.on('close', r); client.end(); });
    for (let i = 0; i < 50 && sockets.size > 0; i++) await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(await windowCount(process.pid, port, { exec: realExec }), 0);
  } finally {
    client.destroy();
    server.close();
  }
});

// The ONE place the product's own budget meets the real netstat.exe, so the default exec stays exercised. Under load the
// product is allowed to time out: null is then correct, but only if the budget really was spent.
test('real shell, product budget: the default exec answers 0, or times out (null) only after its full budget', { skip: !onWindows, timeout: 60000 }, async () => {
  const server = await listen();
  try {
    const t0 = Date.now();
    const n = await windowCount(process.pid, server.address().port, {});
    if (n === null) {
      assert.ok(Date.now() - t0 >= QUERY_TIMEOUT_MS - 250, `null after only ${Date.now() - t0} ms: not a timeout`);
    } else {
      assert.strictEqual(n, 0);
    }
  } finally {
    server.close();
  }
});
