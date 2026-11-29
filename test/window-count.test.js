'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const { windowCount, windowCounts, createExec, NETSTAT, QUERY_TIMEOUT_MS } = require('../host/window-count');

const ok = out => async () => out;

// A real `netstat -ano` table, cut down: an IPv4 and an IPv6 section, a UDP row (no state), the header lines.
const HEAD = '\r\nActive Connections\r\n\r\n  Proto  Local Address          Foreign Address        State           PID\r\n';
const row = (local, foreign, state, pid) => `  TCP    ${local.padEnd(22)} ${foreign.padEnd(22)} ${state.padEnd(15)} ${pid}\r\n`;
const table = (...rows) => HEAD + rows.join('') + '  UDP    0.0.0.0:5353           *:*                                    2260\r\n';

test('the window count the table holds, for a valid pid and port on Windows', async () => {
  const out = table(
    row('127.0.0.1:7787', '0.0.0.0:0', 'LISTENING', 4242),          // its own listener: not a window
    row('127.0.0.1:7787', '127.0.0.1:51001', 'ESTABLISHED', 4242),  // a window
    row('127.0.0.1:51001', '127.0.0.1:7787', 'ESTABLISHED', 777),   // the window's own end: another pid, another local port
  );
  assert.strictEqual(await windowCount(4242, 7787, { exec: ok(out), platform: 'win32' }), 1);
  assert.strictEqual(await windowCount(4242, 7787, { exec: ok(table(row('127.0.0.1:7787', '0.0.0.0:0', 'LISTENING', 4242))), platform: 'win32' }), 0);
  const BOM = String.fromCharCode(0xfeff);   // built, not typed (test/renderer-scope.test.js)
  const three = table(...[1, 2, 3].map(i => row('127.0.0.1:7787', `127.0.0.1:5100${i}`, 'ESTABLISHED', 4242)));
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
  const exec = async () => { ran += 1; return table(row('0.0.0.0:135', '0.0.0.0:0', 'LISTENING', 1)); };
  for (const [pid, port] of [[0, 7787], [-1, 7787], [1.5, 7787], ['4242', 7787], [null, 7787],
    [4242, 0], [4242, 65536], [4242, null], [4242, '7787']]) {
    assert.strictEqual(await windowCount(pid, port, { exec, platform: 'win32' }), null, `${pid}/${port}`);
  }
  assert.strictEqual(await windowCount(4242, 7787, { exec, platform: 'linux' }), null);
  assert.strictEqual(ran, 0);
});

test('the query is netstat.exe by absolute path, -ano (every protocol, numeric, with pids), and no target reaches it', async () => {
  const calls = [];
  const exec = async (file, args) => { calls.push([file, args]); return table(row('0.0.0.0:135', '0.0.0.0:0', 'LISTENING', 1)); };
  await windowCounts([{ pid: 4242, port: 7787 }, { pid: 101, port: 7701 }], { exec, platform: 'win32' });
  await windowCount(4242, 7787, { exec, platform: 'win32' });
  assert.strictEqual(calls.length, 2, 'one netstat run per ask, however many targets');
  for (const [file, args] of calls) {
    assert.strictEqual(file, NETSTAT);
    assert.ok(path.isAbsolute(file), 'a bare netstat.exe is looked up in the cwd first (a project folder)');
    assert.match(file, /System32[\\/]NETSTAT\.EXE$/i);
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
      row('127.0.0.1:7701', '127.0.0.1:50001', 'ESTABLISHED', 101),
      row('127.0.0.1:7701', '127.0.0.1:50002', 'ESTABLISHED', 101),
      row('127.0.0.1:7701', '127.0.0.1:50003', 'ESTABLISHED', 999),   // the port, another pid
      row('127.0.0.1:7702', '127.0.0.1:50004', 'ESTABLISHED', 101),   // the pid, another port
      row('127.0.0.1:7703', '127.0.0.1:50005', 'ESTABLISHED', 303),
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
    row('127.0.0.1:7701', '127.0.0.1:50012', 'ESTABLISHED', 101),
  );
  assert.deepStrictEqual([...(await windowCounts([{ pid: 101, port: 7701 }], { exec: ok(out), platform: 'win32' })).entries()], [[101, 3]]);
});

// The meaning is Get-NetTCPConnection -State Established's, which this replaced: a connection that is closing or not yet
// open is not a window. Those are the English words netstat prints; a listener is told apart by its :0 foreign port, not
// its word.
test('windowCounts: a listener, or a connection closing or not yet open, is not a window', async () => {
  const states = ['LISTENING', 'CLOSE_WAIT', 'FIN_WAIT_1', 'FIN_WAIT_2', 'LAST_ACK', 'CLOSING', 'TIME_WAIT', 'CLOSED',
    'SYN_SENT', 'SYN_RECEIVED', 'DELETE_TCB'];
  const out = table(
    row('127.0.0.1:7701', '0.0.0.0:0', 'LISTENING', 101),
    ...states.map((s, i) => row('127.0.0.1:7701', `127.0.0.1:${50100 + i}`, s, 101)),
  );
  assert.deepStrictEqual([...(await windowCounts([{ pid: 101, port: 7701 }], { exec: ok(out), platform: 'win32' })).entries()], [[101, 0]]);
});

// THE DANGEROUS DIRECTION. netstat translates its state words (dev-servers.js: "LISTENING" is translated), and a count
// that MISSES a window lets Stop end a session someone is looking at. So only the English words above are ruled out:
// any other word on a connected row is read as a window. Over-counting only keeps a session listed as "has a window".
test('windowCounts: a state word it does not know (a translated Windows) counts as a window, never as none', async () => {
  const out = table(
    row('127.0.0.1:7701', '0.0.0.0:0', 'ABHÖREN', 101),                // a translated LISTENING: still a listener (:0)
    row('127.0.0.1:7701', '127.0.0.1:50200', 'HERGESTELLT', 101),          // German ESTABLISHED
    row('127.0.0.1:7701', '127.0.0.1:50201', 'ESTABLECIDO', 101),          // Spanish ESTABLISHED
    row('127.0.0.1:7701', '127.0.0.1:50202', 'established', 101),          // case is not a meaning
  );
  assert.deepStrictEqual([...(await windowCounts([{ pid: 101, port: 7701 }], { exec: ok(out), platform: 'win32' })).entries()], [[101, 3]]);
});

test('windowCounts: a malformed row line is ignored, not miscounted', async () => {
  const out = table(
    row('127.0.0.1:7701', '127.0.0.1:50300', 'ESTABLISHED', 101),
    '  TCP    127.0.0.1:7701\r\n',
    '  TCP    127.0.0.1:7701         127.0.0.1:50301        ESTABLISHED     101 extra\r\n',
    '  TCP    127.0.0.1:x            127.0.0.1:50302        ESTABLISHED     101\r\n',
    '  TCP    127.0.0.1:7701         127.0.0.1:50303        ESTABLISHED     1x1\r\n',
    '  XTCP   127.0.0.1:7701         127.0.0.1:50304        ESTABLISHED     101\r\n',
  );
  assert.deepStrictEqual([...(await windowCounts([{ pid: 101, port: 7701 }], { exec: ok(out), platform: 'win32' })).entries()], [[101, 1]]);
});

test('windowCounts: a table with no TCP row at all did not run to the end: null, never 0', async () => {
  // netstat always lists something (the OS's own listeners on 135 and 445); a table without one is a cut-off run.
  assert.strictEqual(await windowCounts([{ pid: 101, port: 7701 }], { exec: ok(HEAD + '  UDP    0.0.0.0:5353           *:*                                    2260\r\n'), platform: 'win32' }), null);
});

test('windowCounts: bad targets get no entry; none valid, no query', async () => {
  let ran = 0;
  const exec = async () => { ran += 1; return table(row('0.0.0.0:135', '0.0.0.0:0', 'LISTENING', 1)); };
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

// --- the exec: a run that did not finish cleanly is no answer -----------------------------------------------------------
// proc-start's exec resolves a failed run that printed SOMETHING (its END sentinel tells PowerShell's answers apart).
// netstat has no sentinel, so a run killed at its budget would hand over the first half of the table, and a window in
// the missing half would read as none. This exec rejects every failed run, output or not.

test('createExec: a run that exits non-zero, times out or is killed is a rejection, even with output', async () => {
  const fake = (err, stdout) => (file, args, opts, cb) => { setImmediate(() => cb(err, stdout)); return {}; };
  const timedOut = Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' });
  for (const [err, out] of [[timedOut, 'half a table'], [Object.assign(new Error('exit 1'), { code: 1 }), 'some'], [new Error('x'), '']]) {
    await assert.rejects(createExec(5000, fake(err, out))(NETSTAT, ['-ano']));
  }
  assert.strictEqual(await createExec(5000, fake(null, 'the table'))(NETSTAT, ['-ano']), 'the table');
});

test('createExec: the budget, a hidden window and room for a big table reach execFile', async () => {
  let seen = null;
  const fake = (file, args, opts, cb) => { seen = { file, args, opts }; setImmediate(() => cb(null, '')); return {}; };
  await createExec(1234, fake)(NETSTAT, ['-ano']);
  assert.strictEqual(seen.file, NETSTAT);
  assert.deepStrictEqual(seen.args, ['-ano']);
  assert.strictEqual(seen.opts.timeout, 1234);
  assert.strictEqual(seen.opts.windowsHide, true);
  // ~80 bytes a row; 1 MB (the default) is ~13,000 connections, which a busy machine can pass. Past the buffer is a failure (null).
  assert.ok(seen.opts.maxBuffer >= 16 * 1024 * 1024, String(seen.opts.maxBuffer));
  assert.strictEqual(QUERY_TIMEOUT_MS, 5000);
});

// --- against the REAL netstat.exe -------------------------------------------------------------------------------------
const onWindows = process.platform === 'win32';
// Under full-suite load a process start can be slow; the product's budget is not what is under test here.
const realExec = createExec(30000);

test('real shell: windowCounts sees a real established connection, and 0 where there is none', { skip: !onWindows, timeout: 60000 }, async () => {
  const server = net.createServer(() => {});
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const client = net.connect(port, '127.0.0.1');
  await new Promise(r => client.on('connect', r));
  try {
    // Keyed by pid: a host listens on one port, so one target per pid.
    const live = await windowCounts([{ pid: process.pid, port }], { exec: realExec });
    assert.ok(live, 'the query ran');
    assert.strictEqual(live.get(process.pid), 1);
    assert.strictEqual(await windowCount(process.pid, port, { exec: realExec }), 1);
    const none = await windowCounts([{ pid: process.pid, port: 1 }], { exec: realExec });
    assert.ok(none, 'the query ran');
    assert.strictEqual(none.get(process.pid), 0);
  } finally {
    client.destroy();
    server.close();
  }
});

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
  const t0 = Date.now();
  const n = await windowCount(process.pid, 1, {});
  if (n === null) {
    assert.ok(Date.now() - t0 >= QUERY_TIMEOUT_MS - 250, `null after only ${Date.now() - t0} ms: not a timeout`);
  } else {
    assert.strictEqual(n, 0);
  }
});
