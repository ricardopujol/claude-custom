'use strict';
/**
 * How many windows does host pid P have open, asked of the OS rather than the
 * host: the established TCP connections on its own listening port that it owns.
 *
 *   windowCount(pid, port)       -> an integer >= 0, or null when it couldn't tell
 *   windowCounts([{pid, port}])  -> Map pid -> integer >= 0, or null when it couldn't tell
 *
 * For host/stop-holder.js, which must never stop a session with a window open
 * (Ricardo, 2026-09-30) -- including a holder that can't be asked: a lock from
 * before `install`, a build older than its controls, a token that was never
 * written, a host too busy to answer (Dexter + Miguel, PR #76 F1/B1). And for
 * the windowless list (host/background-hosts.js: the tray, Home), which shows
 * a session only when this says 0.
 *
 * THE TABLE COMES FROM netstat.exe, NOT Get-NetTCPConnection (fix/window-counts-
 * timeout). MEASURED 2026-11-28 on Raider (~190 established, ~800 TCP rows):
 * the Get-NetTCPConnection read took 4.7-5.4 s through powershell.exe and passed
 * its 5 s budget on 2 of 3 reads (null for every row, so no session was ever
 * listed as windowless); a -LocalPort filter took 3.0-8.3 s; powershell.exe's
 * start alone was 1.1-2.7 s. `netstat -ano`, run directly, took 33-446 ms.
 * host/dev-servers.js made the same move for its listeners (2026-10-19).
 *
 * WHAT COUNTS. A row of the table counts for target {pid, port} when it is TCP
 * (IPv4 or IPv6: hence `-ano`, not `-p TCP`, which is IPv4 only), its LOCAL port
 * is the host's port, its PID is the host's, its FOREIGN port is not 0 (a
 * listener has :0, whatever word the OS prints for it), and its state is not
 * one of the English words for a connection that is closing or not yet open.
 * That is the meaning of `Get-NetTCPConnection -State Established`.
 *
 * netstat TRANSLATES its state words. Missing a window is the dangerous
 * direction (Stop would end a session someone is looking at), so only the
 * known English words are ruled out: an unknown word on a connected row is a
 * window. On a translated Windows a closing connection can then count for a
 * moment, which only keeps a session listed as "has a window".
 *
 * NULL IS NEVER 0. A run that did not end cleanly -- timed out, killed, a
 * non-zero exit, past its buffer, a table with no TCP row at all (netstat
 * always lists the OS's own listeners) -- is "couldn't tell", and a caller
 * deciding whether to kill must read that as "maybe". netstat has no END
 * sentinel, so its exec rejects a failed run even when it printed something:
 * half a table would read a window in the missing half as none.
 *
 * A one-shot control client (host/host-client.js) is a connection too, so the
 * count can be one high while one is attached. That errs the safe way.
 */

const path = require('path');
const { execFile } = require('child_process');
const { QUERY_TIMEOUT_MS, BOM_AT_START } = require('./proc-start');

// By absolute path: a bare name is looked up in the cwd first, and a host's cwd is a project folder (Miguel, PR #71 G1).
const NETSTAT = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'NETSTAT.EXE');
const ARGS = ['-ano'];
// ~80 bytes a row: 16 MB is ~200,000 connections. Past it, execFile fails, which is null.
const MAX_BUFFER = 16 * 1024 * 1024;

// The words netstat prints for a TCP row that is NOT an open connection (MIB_TCP_STATE). ESTABLISHED is not here.
const NOT_OPEN = new Set(['LISTENING', 'CLOSED', 'SYN_SENT', 'SYN_RECEIVED', 'FIN_WAIT_1', 'FIN_WAIT_2', 'CLOSE_WAIT',
  'CLOSING', 'LAST_ACK', 'TIME_WAIT', 'DELETE_TCB']);

//   TCP    127.0.0.1:7701         127.0.0.1:50001        ESTABLISHED     101
//   TCP    [::1]:7701             [::1]:50010            ESTABLISHED     101
const ROW = /^TCP\s+\S+:(\d+)\s+\S+:(\d+)\s+(\S+)\s+(\d+)$/;

const validPid = n => Number.isInteger(n) && n > 0;
const validPort = n => Number.isInteger(n) && n > 0 && n < 65536;

/**
 * An exec for netstat with its own budget: resolves stdout only for a run that ended cleanly (exit 0, not killed),
 * rejects every other run, with output or without. `run` is execFile; a test passes a stand-in.
 */
function createExec(timeoutMs = QUERY_TIMEOUT_MS, run = execFile) {
  return function exec(file, args) {
    return new Promise((resolve, reject) => {
      run(file, args, { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_BUFFER },
        (err, stdout) => (err ? reject(err) : resolve(String(stdout || ''))));
    });
  };
}
const defaultExec = createExec();

async function windowCounts(targets, { exec = defaultExec, platform = process.platform } = {}) {
  if (platform !== 'win32') return null;
  const wanted = (Array.isArray(targets) ? targets : [])
    .filter(t => t && validPid(t.pid) && validPort(t.port));
  const counts = new Map(wanted.map(t => [t.pid, 0]));
  if (wanted.length === 0) return counts;

  let out;
  try {
    out = await exec(NETSTAT, [...ARGS]);
  } catch {
    return null;
  }
  if (typeof out !== 'string') return null;
  const portOf = new Map(wanted.map(t => [t.pid, t.port]));
  let rows = 0;
  for (const raw of out.replace(BOM_AT_START, '').split(/\r?\n/)) {
    const m = ROW.exec(raw.trim());
    if (!m) continue;
    rows += 1;
    const [, localPort, foreignPort, state, pid] = m;
    const owner = Number(pid);
    if (portOf.get(owner) !== Number(localPort)) continue;
    if (Number(foreignPort) === 0 || NOT_OPEN.has(state)) continue;
    counts.set(owner, counts.get(owner) + 1);
  }
  return rows > 0 ? counts : null;
}

async function windowCount(pid, port, opts = {}) {
  if (!validPid(pid) || !validPort(port)) return null;
  const counts = await windowCounts([{ pid, port }], opts);
  return counts ? counts.get(pid) : null;
}

module.exports = { windowCount, windowCounts, createExec, NETSTAT, QUERY_TIMEOUT_MS };
