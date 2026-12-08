'use strict';
/**
 * The host's LISTEN path, checked against the source.
 *
 * Dexter, correctness review of PR #31, Finding 1 (Critical). Two windows
 * launching the same project at once -- a double-click on a picker row is
 * enough -- both find the port free and both spawn. The loser then:
 *
 *   1. writes .harness/hosts/<port>.token AND .harness/session-token,
 *      clobbering the winner's,
 *   2. spawns a real `claude --dangerously-skip-permissions`,
 *   3. constructs the WebSocketServer, which binds ASYNCHRONOUSLY and does
 *      not throw,
 *   4. publishes its identity over the winner's, naming its own pid,
 *   5. and only then takes EADDRINUSE as an unhandled 'error' event and dies.
 *
 * `shutdown()` runs on SIGINT/SIGTERM only, so nothing repairs the file. Port
 * P is then held by the live winner while <port>.json names a dead pid, and
 * every later launch reads that, decides 'unidentified', and STEPS PAST the
 * live host to spawn an empty session. A Remote Control session in that host
 * becomes unreachable from the GUI permanently.
 *
 * These are SOURCE assertions, in the style of test/control.test.js's
 * allow-list check, because host.js is 1300 lines of module-level wiring that
 * cannot be required in a unit test without spawning a pty. They are coarse,
 * and they are the only thing that fails when someone removes the guard.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const HOST = fs.readFileSync(path.join(__dirname, '..', 'host', 'host.js'), 'utf8');

test('the websocket server has an error listener, so a failed bind is not fatal', () => {
  // Without this, EADDRINUSE is an 'error' event with no listener, which in
  // Node THROWS -- an uncaught exception that kills the host mid-startup,
  // after it has already overwritten the winner's files.
  // assert.ok, not assert.match: a failing match dumps all 51KB of host.js.
  assert.ok(/wss\.on\(\s*['"]error['"]/.test(HOST),
    'host.js must register wss.on("error") -- an unhandled listen error is an uncaught throw');
});

test('the identity file is published from the LISTENING event, not the same tick as the bind', () => {
  // `new WebSocketServer({port})` binds asynchronously. Publishing in the same
  // synchronous tick advertises a host that is not yet accepting -- and, worse,
  // advertises one whose bind is about to FAIL.
  const idx = HOST.indexOf('writeIdentity({');
  assert.ok(idx !== -1, 'writeIdentity must be called for this check to mean anything');

  // Walk back to the nearest enclosing listener registration.
  const before = HOST.slice(0, idx);
  const lastListening = before.lastIndexOf("wss.on('listening'");
  assert.ok(lastListening !== -1,
    'writeIdentity must sit inside a wss.on("listening") handler');

  // And nothing may close that handler between its start and the call.
  const between = before.slice(lastListening);
  assert.ok(!between.includes('\n});'),
    'writeIdentity must still be INSIDE the listening handler, not after it');
});

test('a failed bind kills the pty instead of orphaning it', () => {
  // The loser has already spawned a real claude by the time the bind fails.
  // Leaving it is a permission-bypassed session with no host and no window.
  const idx = HOST.indexOf("wss.on('error'");
  assert.ok(idx !== -1);
  const handler = HOST.slice(idx, idx + 1200);
  // `shutdown\(` not `shutdown\(\)`: the handler passes {removeIdentity}, and a
  // regex that demands an empty argument list fails on the correct code.
  assert.ok(/shutdown\(/.test(handler),
    'the listen-error handler must run shutdown() so the pty is not orphaned');
});

test('the identity file is NOT removed by a host that never owned it', () => {
  // shutdown() unlinks the identity file. A host that failed to bind must not
  // unlink the file belonging to the host that DID bind -- that would turn one
  // crash into the winner becoming unidentifiable, which is the same defect
  // from the other side.
  const idx = HOST.indexOf("wss.on('error'");
  const handler = HOST.slice(idx, idx + 1200);
  assert.ok(/listening|owned|bound/i.test(handler),
    'the error handler must distinguish "we never bound" from a normal shutdown');
});

// #222: the window reads `hosts/<port>.token` as soon as the port answers; a host that takes the shared schedules lock first
// (up to 3 s) leaves the previous host's token there that long. The token files go first, before anything that can block.
test('#222: the token files are written first in the listening handler, before schedulesControl.start()', () => {
  const start = HOST.indexOf("wss.on('listening'");
  assert.ok(start !== -1);
  const body = HOST.slice(start, HOST.indexOf('\n});', start));
  const token = body.indexOf('writeTokenFiles();');          // the calls end in `;`, so a comment naming them is not matched
  const schedules = body.indexOf('schedulesControl.start();');
  assert.ok(token !== -1 && schedules !== -1, 'both calls are in the handler');
  assert.ok(token < schedules, 'writeTokenFiles() must come before schedulesControl.start()');
});

// A top-level function's text, from its `function` keyword to its closing brace at column 0 (the file has CRLF endings).
function fnBody(at) {
  const rest = HOST.slice(at);
  const end = rest.search(/\r?\n\}\r?\n/);
  return end === -1 ? rest : rest.slice(0, end);
}

// Dexter 5 / Miguel Y2: the window waits for the identity file as its proof of who bound, so it comes right after the token files.
test('#222: the identity is written right after the token files, before schedulesControl.start() (the 3 s lock wait)', () => {
  const start = HOST.indexOf("wss.on('listening'");
  const body = HOST.slice(start, HOST.indexOf('\n});', start));
  const token = body.indexOf('writeTokenFiles();');
  const identity = body.indexOf('writeIdentity({');
  const schedules = body.indexOf('schedulesControl.start();');
  assert.ok(token !== -1 && identity !== -1 && schedules !== -1);
  assert.ok(token < identity && identity < schedules, 'order: token files, identity, then schedulesControl.start()');
});

test('#222: shutdown() unlinks this host\'s token file with its identity, guarded by removeIdentity (which already carries "this process bound the port")', () => {
  const idx = HOST.indexOf('unlinkSync(PORT_TOKEN_FILE)', HOST.indexOf('function shutdown('));     // the one inside shutdown()
  assert.ok(idx !== -1);
  const line = HOST.slice(HOST.lastIndexOf('\n', idx), HOST.indexOf('\n', idx));
  assert.match(line, /if \(removeIdentity\)/, 'guarded by removeIdentity');
  // a loser must never delete the winner's secret: the guard is folded into removeIdentity at the top of shutdown(), before any step runs
  const at = HOST.indexOf('function shutdown(');
  const fold = HOST.indexOf('removeIdentity = removeIdentity && boundPort === PORT;', at);
  assert.ok(fold !== -1 && fold < idx, 'the bound guard is folded into removeIdentity before the unlink');
  const between = HOST.slice(fold + 1, idx);
  assert.doesNotMatch(between, /\bremoveIdentity\s*=(?!=)/, 'and nothing re-assigns removeIdentity between the fold and the unlink');
});

test('#222 (Miguel Y1): shutdown() defaults removeIdentity to "this process bound the port", so a bare SIGTERM of a loser keeps the winner\'s files', () => {
  const at = HOST.indexOf('function shutdown(');
  assert.match(HOST.slice(at, at + 400), /removeIdentity = removeIdentity && boundPort === PORT;/);
});

test('#222 (Dexter 4): when claude exits (endHost) the host removes its token file and identity, only when it bound: on the process exit event, so no exit path skips it', () => {
  assert.match(HOST, /process\.on\('exit', \(\) => \{[^}]*\bremoveOwnFiles\(\);\s*\}\);/);
  assert.match(fnBody(HOST.indexOf('function endHost(')), /process\.exit\(/, 'endHost ends through process.exit, which runs the exit handlers');
  const fnAt = HOST.indexOf('function removeOwnFiles(');
  assert.ok(fnAt !== -1);
  const fn = fnBody(fnAt);
  assert.match(fn, /boundPort !== PORT/, 'only when this process bound the port');
  assert.match(fn, /unlinkSync\(fileFor\(HARNESS_DIR, PORT\)\)/);
  assert.match(fn, /unlinkSync\(PORT_TOKEN_FILE\)/);
});

test('#222: the refusal line names the port, so a shared host.log can say which host refused', () => {
  const idx = HOST.indexOf('[host] refused a connection');
  assert.ok(idx !== -1);
  assert.ok(/refused a connection[^\n]*PORT/.test(HOST.slice(idx, idx + 120)), 'the log line carries PORT');
});

// Dexter, PR 2 F1 (High): the ▾ list may stop a pid only on an EXACT proof,
// the OS start time in the identity file. The host learns it asynchronously at
// boot, so it publishes it both ways round: in the listening handler when boot
// got there first, and from boot once it knows -- but only as the port's owner.
test('the identity carries the OS start time, from whichever of bind and boot finishes last', () => {
  const idx = HOST.indexOf('writeIdentity({');
  const call = HOST.slice(idx, HOST.indexOf('} catch (err) {', idx));
  assert.match(call, /processStartedAt: lockOwner \? lockOwner\.processStartedAt : undefined/);
  const boot = HOST.indexOf('lockOwner = { pid: process.pid, processStartedAt');
  assert.ok(boot !== -1);
  const after = HOST.slice(boot, boot + 900);
  assert.match(after, /if \(boundPort === PORT && typeof processStartedAt === 'string'\)/);
  assert.match(after, /writeIdentity\(\{ dir: HARNESS_DIR, port: PORT, cwd: CWD, \.\.\.identityFor\(\), processStartedAt, claudePid: term \? term\.pid : undefined \}\)/);
});

// Dexter, PR #83 F1: a stop waits for the host's claude, so the identity names
// it -- and EVERY write must, or whichever runs last (bind, boot, claude start)
// drops it again.
test('every identity write names the claude once there is one', () => {
  const calls = [...HOST.matchAll(/writeIdentity\(\{[^}]*\}\)/g)].map(m => m[0]);
  assert.ok(calls.length >= 3, `bind, boot and claude start (${calls.length})`);
  for (const c of calls) assert.match(c, /claudePid: term \? term\.pid : undefined/, c);
  const start = HOST.indexOf("console.log('[host] pty pid       :', term.pid);");
  assert.ok(start !== -1);
  assert.match(HOST.slice(start, start + 600), /republishIdentity\(\)/);
});
