'use strict';
/**
 * The host's side of Claude's panel (BACKLOG #71, documentation/DESIGN_LIVE_PANEL.md), the same shape as
 * host/wand-control.js.
 *
 *   hello         carries `canvas: payload()`   { sessionId, status, bytes, signature, hosts, limitBytes }
 *   canvas-get    (no fields)   the window opened the panel and wants the page
 *   canvas-hosts  { action: 'allow'|'deny'|'remove', origin }   the person's answer about a host, kept for THIS session
 *   canvas        the answer, BROADCAST to every window: the payload, plus `html` when the page is readable and the window
 *                 asked for it, plus `changed: true` when the page on disk changed (the first such frame is what docks the
 *                 panel: it only ever happens because Claude was asked to render into it).
 *
 * WHERE THINGS LIVE (host/canvas-store.js):
 *   - the PAGE is the PROJECT's (BACKLOG #175, Ricardo 2026-11-06 "Per project"): develop and every lane
 *     of one project share one page, last writer wins, and opening any tab of the project, or a new session, shows the last
 *     page at once. A single-folder window's project is that folder (the caller passes `projectRoot`).
 *   - the HOST ANSWERS (allow / deny a site) stay the session's, as before #175 (PR #276 Miguel H1, Dexter F1/F2): an answer
 *     given in one tab never reaches another tab's open panel, so a lane showing develop's page asks again. Shared answers would
 *     need every host to enforce every other host's revocation live; per session there is nothing to keep in step.
 *   - the SHELF is the session's (the artifacts published in THIS session), keyed by the CLI's session id from the SessionStart
 *     hook, so a new session starts with an empty shelf and `--resume` brings its shelf back.
 * The page itself never rides in the hello or in a change frame: a window that has the panel open asks for it (`canvas-get`),
 * so up to 1 MB is not pushed to windows that never look at it.
 *
 * Both folders are watched with host/wand-watch.js's watchDir (the directory, not the file: the MCP tool writes by rename). The
 * page's folder is watched from the start, so another tab of the project writing it reaches this one's windows; a page that
 * was already there is not a "change", only a write after that is.
 */
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('./atomic-write');
const { panelDir, validSessionId, projectPageKey, projectPageDir, readPage, writtenBy, readHosts, setHostDecision, MAX_HTML_BYTES } = require('./canvas-store');
const { isShelfEvent, artifactFromPayload, readShelf, addToShelf } = require('./canvas-shelf');

// Every message type this control answers. host/control.js CONTROL_TYPES must list each, or the frame is typed into the
// pty as literal JSON (test/canvas-wiring.test.js checks both lists against each other).
const CANVAS_TYPES = Object.freeze(['canvas-get', 'canvas-hosts']);

function createCanvasControl({ stateDir, projectRoot, getSessionId, emit, watch, log = () => {}, pointerFile = null } = {}) {
  if (!stateDir) throw new Error('createCanvasControl: stateDir is required');
  if (typeof projectRoot !== 'string' || !projectRoot) throw new Error('createCanvasControl: projectRoot is required');
  if (typeof getSessionId !== 'function') throw new Error('createCanvasControl: getSessionId is required');
  if (typeof emit !== 'function') throw new Error('createCanvasControl: emit is required');
  if (typeof watch !== 'function') throw new Error('createCanvasControl: watch is required');

  const pageKey = projectPageKey(projectRoot);
  const pageDir = projectPageDir(stateDir, pageKey);
  let armedId = null;       // the session whose shelf folder is watched
  let shelfWatcher = null;
  let pageWatcher = null;
  let closed = false;
  let lastSig = 'empty';    // the page signature the windows were last told about

  const currentId = () => { const id = getSessionId(); return validSessionId(id) ? id : null; };
  const dirOf = (id) => (id ? panelDir(stateDir, id) : null);

  function meta(page, id) {
    const dir = dirOf(id);
    return { sessionId: id, status: page.status, bytes: page.bytes, signature: page.signature,
      hosts: dir ? readHosts(dir) : { approved: [], denied: [] }, shelf: dir ? readShelf(dir) : [], limitBytes: MAX_HTML_BYTES };
  }
  const pageNow = () => readPage(pageDir);

  const payload = () => meta(pageNow(), currentId());

  // The CLI's session id does not exist when the MCP server (host/canvas-mcp.js) is spawned, so the host keeps it in a pointer
  // file the server re-reads on every call, with the project's page key beside it (#175: where canvas_render writes). Written
  // atomically; removed when there is no session, and with the host.
  // The pointer is keyed by PORT, so it can be another host's: a host that lost the port bind, or a second one started for the same port,
  // never wrote it and must not remove it (PR #125 Dexter #5: the live host's canvas tools then failed until /clear). Only the host that wrote
  // it removes it, and only while it still names the session that host wrote.
  let wrote = null;         // the session id this control last wrote into the pointer, or null if it never has
  function removeOwnPointer() {
    if (!pointerFile || wrote === null) return;
    let mine = true;
    try { mine = JSON.parse(fs.readFileSync(pointerFile, 'utf8')).sessionId === wrote; } catch { /* unreadable or gone: nothing of another host's to protect */ }
    wrote = null;
    if (mine) fs.rmSync(pointerFile, { force: true });
  }
  function writePointer(id) {
    if (!pointerFile) return;
    try {
      if (!id) { removeOwnPointer(); return; }
      fs.mkdirSync(path.dirname(pointerFile), { recursive: true });
      writeFileAtomic(pointerFile, JSON.stringify({ sessionId: id, page: pageKey }));
      wrote = id;
    } catch (err) { log(`[canvas] could not write the session pointer: ${err && err.message}`); }
  }

  function pruneEmpty(id) {
    const dir = dirOf(id);
    if (!dir) return;
    try { fs.rmdirSync(dir); } catch { /* not empty, or already gone: a shelf is never deleted */ }
  }

  function onChange() {
    if (closed) return;
    const page = pageNow();
    if (page.signature === lastSig) return;
    lastSig = page.signature;
    const id = currentId();
    // Every tab of the project is told the new page (an open panel follows it), but only the tab whose own session wrote it
    // docks the panel and counts a render (PR #276 Miguel M1, Dexter F5): another lane's Claude did not answer THIS tab's ask.
    const mine = id !== null && writtenBy(pageDir, page) === id;
    emit({ type: 'canvas', ok: true, ...meta(page, id), changed: mine });
  }

  // The project's page folder, watched for the host's whole life (another tab of the project may write it at any time). It is
  // never removed: another host of the project may be watching it.
  try {
    pageWatcher = watch({ dir: pageDir, create: true, match: (f) => f === 'index.html', onChange });
  } catch (err) { log(`[canvas] could not watch the panel folder: ${err && err.message}`); }
  lastSig = pageNow().signature;        // what is already there is not a change

  function sessionChanged(raw) {
    const id = validSessionId(raw) ? raw : null;
    if (id === armedId) return;
    if (shelfWatcher) { try { shelfWatcher.close(); } catch { /* already closed */ } shelfWatcher = null; }
    pruneEmpty(armedId);
    armedId = id;
    writePointer(id);
    if (id) {
      try {
        shelfWatcher = watch({ dir: dirOf(id), create: true, match: (f) => f === 'shelf.json', onChange });
      } catch (err) { log(`[canvas] could not watch the panel folder: ${err && err.message}`); }
    }
    const page = pageNow();
    lastSig = page.signature;           // the project's page as it stands is not a change for a new session either
    emit({ type: 'canvas', ok: true, ...meta(page, id), changed: false });
  }

  const handles = (type) => CANVAS_TYPES.includes(type);

  function handle(msg) {
    const id = currentId();
    if (msg.type === 'canvas-get') {
      const page = pageNow();
      const frame = { type: 'canvas', ok: true, ...meta(page, id), changed: false };
      if (page.status === 'ok') frame.html = page.html;
      emit(frame);
      return;
    }
    if (msg.type === 'canvas-hosts') {
      const dir = dirOf(id);
      if (!dir) { emit({ type: 'canvas', ok: false, reason: 'no session yet, so there is no panel to answer for', ...meta(pageNow(), null), changed: false }); return; }
      let next = null;
      try { next = setHostDecision(dir, msg.origin, msg.action); } catch (err) { log(`[canvas] could not save the host list: ${err && err.message}`); }
      if (!next) { emit({ type: 'canvas', ok: false, reason: 'that host answer was not accepted', ...meta(pageNow(), id), changed: false }); return; }
      emit({ type: 'canvas', ok: true, ...meta(pageNow(), id), changed: false });
    }
  }

  const handlesShelfEvent = isShelfEvent;

  // A publish the CLI's own PostToolUse hook reported: onto THIS session's shelf, and every window is told. Never a page change, so
  // it never docks the panel. A failure, or a payload with no https address, adds nothing and says nothing.
  function shelfEvent(ev) {
    const id = currentId();
    const dir = dirOf(id);
    // Only a PostToolUse is a publish: a PostToolUseFailure has no address to keep, whatever its message quotes (PR #125 Miguel M2).
    if (!dir || !isShelfEvent(ev) || ev.event !== 'PostToolUse') return;
    const item = artifactFromPayload(ev.payload);
    if (!item) return;
    try { addToShelf(dir, item); } catch (err) { log(`[canvas] could not save the shelf: ${err && err.message}`); return; }
    emit({ type: 'canvas', ok: true, ...meta(pageNow(), id), changed: false });
  }

  function close() {
    closed = true;
    for (const w of [shelfWatcher, pageWatcher]) { if (w) { try { w.close(); } catch { /* already closed */ } } }
    shelfWatcher = null;
    pageWatcher = null;
    pruneEmpty(armedId);
    armedId = null;
    writePointer(null);
  }

  return { payload, handles, handle, handlesShelfEvent, shelfEvent, sessionChanged, close };
}

module.exports = { createCanvasControl, CANVAS_TYPES };
