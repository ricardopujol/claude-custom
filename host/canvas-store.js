'use strict';
/**
 * Where Claude's panel lives on disk (BACKLOG #71, documentation/DESIGN_LIVE_PANEL.md call 1).
 *
 *   <state>/canvas/_project-<hash>/index.html    the page Claude wrote (at most 1 MB), the PROJECT's (BACKLOG #175)
 *   <state>/canvas/<cli-session-id>/hosts.json   the hosts the person approved / denied in one session (PR #276 H1)
 *   <state>/canvas/<cli-session-id>/shelf.json   the artifact shelf of one session (host/canvas-shelf.js)
 *
 * The page is keyed by the project (develop and every lane share it; last writer wins). The host answers and the shelf are keyed
 * by the CLI's session id, so `--resume` brings them back and a new session starts empty. The id comes from a hook payload and goes into a path, so it
 * is checked first: a plain token, never a separator or a dot-segment. Pages written per session before #175 are not moved.
 *
 * `index.html` is written by Claude's MCP tool (host/canvas-mcp.js, atomically) and read here with a size cap: a page over
 * 1 MB is REPORTED (its size, never its content) and the panel says so. A missing file is "empty", not an error.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { renameWithRetry } = require('./atomic-write');
const { hostOrigin } = require('./canvas-origin');
const { normPath } = require('./project-layout');

const MAX_HTML_BYTES = 1024 * 1024;
const MAX_HOSTS = 100;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const validSessionId = (id) => typeof id === 'string' && SESSION_ID.test(id);

/** `<root>/canvas/<id>`, or null when the id is not a plain token. */
function panelDir(root, id) {
  if (typeof root !== 'string' || !root || !validSessionId(id)) return null;
  return path.join(root, 'canvas', id);
}

// BACKLOG #175 (Ricardo, 2026-11-06 "Per project"): the PAGE is stored per project (host answers stay per session: PR #276 H1), so develop and every lane
// of it share one page (last writer wins). The key is a hash of the project folder as host/project-layout.js normPath spells it (case,
// trailing separator and junctions folded), so one folder is one page however it is spelled. It starts with `_`, which a session id
// never does (SESSION_ID), so a page folder and a session folder can never be the same folder.
const PAGE_KEY = /^_project-[0-9a-f]{16}$/;
const validPageKey = (k) => typeof k === 'string' && PAGE_KEY.test(k);

/** The page key of a project folder, or null for no folder. */
function projectPageKey(projectRoot) {
  const key = typeof projectRoot === 'string' && projectRoot ? normPath(projectRoot) : null;
  if (!key) return null;
  return `_project-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)}`;
}

/** `<root>/canvas/<page key>`, or null when the key is not exactly a page key. */
function projectPageDir(root, key) {
  if (typeof root !== 'string' || !root || !validPageKey(key)) return null;
  return path.join(root, 'canvas', key);
}

/**
 * The page on disk: `{ status: 'empty'|'ok'|'toobig'|'unreadable', html?, bytes, signature }`. `signature` changes whenever
 * the page does, so a watcher that fires for any reason can tell "nothing changed" from "Claude wrote something".
 */
function readPage(dir, { fsImpl = fs } = {}) {
  const file = path.join(dir, 'index.html');
  let st;
  try { st = fsImpl.statSync(file); } catch (err) {
    return err && err.code === 'ENOENT' ? { status: 'empty', bytes: 0, signature: 'empty' } : { status: 'unreadable', bytes: 0, signature: 'unreadable' };
  }
  if (!st.isFile()) return { status: 'unreadable', bytes: 0, signature: 'unreadable' };
  if (st.size > MAX_HTML_BYTES) return { status: 'toobig', bytes: st.size, signature: `${st.size}:big:${Math.floor(st.mtimeMs)}` };
  let buf;
  try { buf = fsImpl.readFileSync(file); } catch { return { status: 'unreadable', bytes: 0, signature: 'unreadable' }; }
  if (buf.length > MAX_HTML_BYTES) return { status: 'toobig', bytes: buf.length, signature: `${buf.length}:big:${Math.floor(st.mtimeMs)}` };
  // The panel's own cap (app/canvas-views.js) is on the DECODED text: bytes that are not valid UTF-8 (a Latin-1 file) become U+FFFD, three bytes each, so
  // a file under the cap can decode to one over it. Measure what main will measure, so "ok" here is never refused there (PR #122 Dexter F9).
  const html = buf.toString('utf8');
  const decoded = Buffer.byteLength(html);
  if (decoded > MAX_HTML_BYTES) return { status: 'toobig', bytes: decoded, signature: `${decoded}:big:${Math.floor(st.mtimeMs)}` };
  return { status: 'ok', html, bytes: buf.length, signature: pageSignature(buf) };
}

/** The signature readPage gives a readable page with these contents (a string is taken as its UTF-8 bytes). */
function pageSignature(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return `${buf.length}:${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12)}`;
}

// PR #276 Miguel M1 / Dexter F5: every host of the project watches the one page, so "the page changed" no longer means "THIS
// tab's Claude rendered". canvas_render writes `{ sessionId, signature }` here just before the page; a host docks the panel (and
// counts a render) only when the page on disk is the one its own session wrote. The signature ties the note to one page, so a
// note left by an earlier write, or by a writer that lost the race, names nobody.
const WRITER_FILE = 'writer.json';

/** The session that wrote `page` (readPage's answer for `dir`), or null when that is not known. */
function writtenBy(dir, page, { fsImpl = fs } = {}) {
  if (!page || page.status !== 'ok') return null;
  try {
    const w = JSON.parse(fsImpl.readFileSync(path.join(dir, WRITER_FILE), 'utf8'));
    if (w === null || typeof w !== 'object' || w.signature !== page.signature || !validSessionId(w.sessionId)) return null;
    return w.sessionId;
  } catch { return null; }
}

const origins = (list) => [...new Set((Array.isArray(list) ? list : []).map(hostOrigin).filter(Boolean))].slice(0, MAX_HOSTS);

/** The panel's host lists. Missing, corrupt or the wrong shape is "no hosts yet": the person is asked again, never a crash. */
function readHosts(dir, { fsImpl = fs } = {}) {
  try {
    const raw = JSON.parse(fsImpl.readFileSync(path.join(dir, 'hosts.json'), 'utf8'));
    if (raw === null || typeof raw !== 'object') return { approved: [], denied: [] };
    return { approved: origins(raw.approved), denied: origins(raw.denied) };
  } catch { return { approved: [], denied: [] }; }
}

function writeHosts(dir, hosts) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'hosts.json');
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ version: 1, approved: hosts.approved, denied: hosts.denied }, null, 2));
  renameWithRetry(temp, file);
}

/**
 * Allow, deny or remove one host for this panel. Returns the new lists, or null when nothing was changed (a bad origin or
 * action, or a list that is full: past the cap a page cannot add questions).
 */
function setHostDecision(dir, origin, action) {
  const o = hostOrigin(origin);
  if (!o || !['allow', 'deny', 'remove'].includes(action)) return null;
  const cur = readHosts(dir);
  const approved = cur.approved.filter(h => h !== o);
  const denied = cur.denied.filter(h => h !== o);
  if (action === 'allow') approved.push(o);
  if (action === 'deny') denied.push(o);
  if (approved.length > MAX_HOSTS || denied.length > MAX_HOSTS) return null;
  const next = { approved, denied };
  writeHosts(dir, next);
  return next;
}

module.exports = {
  validSessionId, panelDir, validPageKey, projectPageKey, projectPageDir, readPage, pageSignature, writtenBy, WRITER_FILE, readHosts, setHostDecision,
  MAX_HTML_BYTES, MAX_HOSTS,
};
