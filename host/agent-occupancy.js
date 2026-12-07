'use strict';
/**
 * Which worktree is an agent working in? (backlog #44 + #47, documentation/DESIGN_WORKTREE_OCCUPANCY.md)
 *
 *   claimFrom(event, roots, ownRoot) -> { agentId, agent, worktree, sessionId } | null
 *   touchOf(tool, input, roots, ownRoot) -> worktree | null    the same test for one tool call, without an
 *                                       event: what a transcript's tool_use block proves
 *                                       (host/occupancy-transcripts.js, host/branch-ledger.js)
 *   latest(touches)                  -> { worktree, also, touch } | null
 *   buildClaim / serializeClaim / parseClaim / claimFileName   the claim FILE (see below)
 *
 * PROVEN ONLY. A claim exists once one of the agent's OWN tool calls touches a worktree:
 *   - Read / Edit / Write: `tool_input.file_path`; NotebookEdit names it `notebook_path`. Inside a known
 *     root, by the same containment the tabs use (host/project-layout.js isInside). The longest root that
 *     contains the path wins, so `dev` never swallows a worktree nested under it.
 *   - Bash: the command string contains a known root's absolute path (either slash form, doubled
 *     backslashes, and Git Bash's /c/... on Windows), on a path boundary, case-insensitively on Windows.
 *     This is NOT shell parsing: it only looks for the handful of roots `git worktree list` returned
 *     (fog.js's "never extract paths from Bash" rule is about arbitrary paths, which this never does).
 *     The longest root that is NOT the launching session's own wins.
 *   - Grep / Glob: `tool_input.path`, the folder or file searched, when it is given and absolute. Inside a
 *     known root, or the root's own folder (a search names the folder itself). With no path they search the
 *     agent's cwd, which proves nothing.
 *   - Nothing else: not the Agent prompt, not a relative path (it would resolve against the host, not the
 *     agent), not an event without an `agent_id` (the main session's own call).
 *   - The launching session's own folder never counts.
 *
 * The agent_id becomes a FILE NAME (`<agent_id>.json`) and comes from somebody else's process: only
 * `[A-Za-z0-9_-]{1,64}` is accepted anywhere here, so no id can name a path outside the claims folder.
 *
 * `hostStartedAt` is the launching host's OS start time (a FILETIME string, host/proc-start.js). It's the
 * proof a reader checks before it shows a claim, so one that is missing or isn't a FILETIME is read as null
 * ("can't be proven"), never as a value.
 */

const path = require('path');
const { normPath, samePath, isInside } = require('./project-layout');
const { filetimeToMs } = require('./background-hosts');

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);
const SEARCH_TOOLS = new Set(['Grep', 'Glob']);
// The tools that CHANGE a file. A claim records a touch, and a Read is one too; only these make a claim a WRITE (`wroteAt`), which is what the Map's
// conflict edge needs (an old claim without `wroteAt` is a read).
const WRITE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);
// Every tool whose PreToolUse the occupancy matcher asks for (host/settings-writer.js OCCUPANCY_MATCHER).
const TOUCH_TOOLS = new Set([...FILE_TOOLS, ...SEARCH_TOOLS]);
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ALSO_MAX = 8;
const READER = 'reader';
const WIN = process.platform === 'win32';

const isStr = s => typeof s === 'string' && s !== '';
// An id that is safe to put in a file name: an agent's, or the session an agent runs in (a UUID: the hook
// payload's session_id, the transcript's session folder). Somebody else's string, held to this shape;
// anything else is "not known".
const safeId = id => (typeof id === 'string' && SAFE_ID.test(id) ? id : null);
const safeAgentId = safeId;
const safeSessionId = safeId;
const isFiletime = s => typeof s === 'string' && filetimeToMs(s) !== null;

function claimFileName(agentId) {
  const id = safeAgentId(agentId);
  return id === null ? null : `${id}.json`;
}

// The roots that can be compared at all: absolute strings that normalise to something. Raw form kept
// (a claim names the root as it was given), plus the normalised form every comparison uses.
function cleanRoots(roots) {
  if (!Array.isArray(roots)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of roots) {
    if (!isStr(raw) || !path.isAbsolute(raw)) continue;
    const norm = normPath(raw);
    if (norm === null || seen.has(norm)) continue;
    seen.add(norm);
    out.push({ raw, norm });
  }
  return out;
}

// One slash form, runs of separators collapsed (a doubled backslash is one separator), case folded where
// the filesystem is: the shape both a root and a command are compared in.
function squash(s) {
  const t = String(s).replace(/[\\/]+/g, '/');
  return WIN ? t.toLowerCase() : t;
}

// What a root can be spelled as inside a command: its own squashed form, and on Windows Git Bash's
// /c/rest form.
function spellings(norm) {
  const own = squash(norm);
  const m = WIN ? /^([a-z]):\/(.*)$/.exec(own) : null;
  return m ? [own, `/${m[1]}/${m[2]}`] : [own];
}

// A name character: what a longer folder name would continue with. Before a match only a separator-ish
// character may stand (or nothing); after it, anything that isn't a name character.
const BEFORE_OK = /[\s"'`=(;&|<>:,]/;
const NAME_CHAR = /[\w.\-~]/;

function mentions(command, spelling) {
  let from = 0;
  for (;;) {
    const at = command.indexOf(spelling, from);
    if (at === -1) return false;
    const before = at === 0 ? '' : command[at - 1];
    const after = command[at + spelling.length];
    if ((before === '' || BEFORE_OK.test(before)) && (after === undefined || !NAME_CHAR.test(after))) return true;
    from = at + 1;
  }
}

// `orRoot`: the root's own folder counts too. True for a search (its subject is a folder), false for a file
// tool (a folder is not a file).
function worktreeOfPath(file, roots, ownRoot, orRoot = false) {
  if (!isStr(file) || !path.isAbsolute(file)) return null;
  let best = null;
  for (const r of roots) {
    const within = isInside(file, r.norm) || (orRoot && samePath(file, r.norm));
    if (within && (best === null || r.norm.length > best.norm.length)) best = r;
  }
  if (best === null || samePath(best.raw, ownRoot)) return null;
  return best.raw;
}

function worktreeOfCommand(command, roots, ownRoot) {
  if (!isStr(command)) return null;
  const text = squash(command);
  let best = null;
  for (const r of roots) {
    if (samePath(r.raw, ownRoot)) continue;
    if (best !== null && r.norm.length <= best.norm.length) continue;
    if (spellings(r.norm).some(s => mentions(text, s))) best = r;
  }
  return best === null ? null : best.raw;
}

/**
 * The worktree one tool call proves its caller is working in, or null. `tool` and `input` are a hook
 * payload's `tool_name` / `tool_input`, or a transcript tool_use block's `name` / `input` (the same shapes).
 */
function touchOf(tool, input, roots, ownRoot) {
  if (!input || typeof input !== 'object') return null;
  const known = cleanRoots(roots);
  if (known.length === 0) return null;
  if (tool === 'Bash') return worktreeOfCommand(input.command, known, ownRoot);
  if (SEARCH_TOOLS.has(tool)) return worktreeOfPath(input.path, known, ownRoot, true);
  if (FILE_TOOLS.has(tool)) return worktreeOfPath(tool === 'NotebookEdit' ? input.notebook_path : input.file_path, known, ownRoot);
  return null;
}

/**
 * The claim one hook event makes, or null. `event` is `{ event, payload }` as the hook bridge delivers it;
 * `roots` the absolute worktree folders `git worktree list` gave; `ownRoot` the launching session's folder.
 */
function claimFrom(event, roots, ownRoot) {
  if (!event || typeof event !== 'object' || event.event !== 'PreToolUse') return null;
  const p = event.payload;
  if (!p || typeof p !== 'object') return null;
  const agentId = safeAgentId(p.agent_id);
  if (agentId === null) return null;
  const worktree = touchOf(p.tool_name, p.tool_input, roots, ownRoot);
  if (worktree === null) return null;
  return { agentId, agent: isStr(p.agent_type) ? p.agent_type : null, worktree, sessionId: safeSessionId(p.session_id), tool: isStr(p.tool_name) ? p.tool_name : null };
}

const validTouch = t => !!t && typeof t === 'object' && isStr(t.worktree) && normPath(t.worktree) !== null
  && typeof t.lastAt === 'number' && Number.isFinite(t.lastAt);

/**
 * An agent that touched two worktrees: the latest wins, the rest are `also` (newest first, each worktree
 * once however it was spelled). `touch` is the winning record itself. null when nothing usable was given.
 * `touches` are `{ worktree, lastAt, ... }`; a tie goes to the later entry.
 */
function latest(touches) {
  if (!Array.isArray(touches)) return null;
  const byKey = new Map();
  touches.forEach((t, i) => {
    if (!validTouch(t)) return;
    const key = normPath(t.worktree);
    const seen = byKey.get(key);
    if (!seen || t.lastAt >= seen.touch.lastAt) byKey.set(key, { touch: t, i });
  });
  const ranked = [...byKey.values()].sort((a, b) => (b.touch.lastAt - a.touch.lastAt) || (b.i - a.i));
  if (ranked.length === 0) return null;
  return {
    worktree: ranked[0].touch.worktree,
    also: ranked.slice(1).map(r => r.touch.worktree),
    touch: ranked[0].touch,
  };
}

// --- the claim file ---------------------------------------------------------------------------------

const positiveInt = n => Number.isInteger(n) && n > 0;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const absStr = s => isStr(s) && path.isAbsolute(s);

/** The claim record for one agent, from its touches and the launching host's facts; null with no touches. */
function buildClaim({ agentId, agent, fromBranch, fromRoot, sessionId, hostPid, hostStartedAt, touches, role } = {}) {
  const l = latest(touches);
  if (l === null) return null;
  const t = l.touch;
  const claim = {
    agentId,
    agent: isStr(agent) ? agent : null,
    worktree: l.worktree,
    also: l.also.slice(0, ALSO_MAX),
    fromBranch: isStr(fromBranch) ? fromBranch : null,
    fromRoot,
    sessionId: safeSessionId(sessionId),
    hostPid,
    hostStartedAt: isFiletime(hostStartedAt) ? hostStartedAt : null,
    firstAt: finite(t.firstAt) ? t.firstAt : t.lastAt,
    lastAt: t.lastAt,
    count: positiveInt(t.count) ? t.count : 1,
  };
  // The tool of the latest touch and when this worktree was last WRITTEN to (an Edit, Write or NotebookEdit there). Present only when known.
  if (isStr(t.tool)) claim.tool = t.tool;
  if (finite(t.wroteAt)) claim.wroteAt = t.wroteAt;
  // PR #275 Dexter F4: the lane the agent last WROTE in, whatever it read since (`worktree` follows every touch, a Read too). Only
  // a writer counts for a lane's strip tab and roster; present only when one of its touches is a proven write.
  const wrote = Array.isArray(touches) ? touches.filter(x => validTouch(x) && finite(x.wroteAt)) : [];
  if (wrote.length) {
    const w = wrote.reduce((a, b) => (b.wroteAt >= a.wroteAt ? b : a));
    claim.wroteIn = w.worktree;
    claim.wroteInAt = w.wroteAt;
  }
  // #81: a read-only side session's agents are readers. Only a reader is marked; a writer's claim is what it always was.
  if (role === READER) claim.role = READER;
  return claim;
}

function serializeClaim(c) {
  return JSON.stringify({
    agentId: c.agentId, agent: c.agent, worktree: c.worktree, also: c.also, fromBranch: c.fromBranch,
    fromRoot: c.fromRoot, sessionId: c.sessionId, hostPid: c.hostPid, hostStartedAt: c.hostStartedAt,
    firstAt: c.firstAt, lastAt: c.lastAt, count: c.count, role: c.role === READER ? READER : undefined,
    tool: isStr(c.tool) ? c.tool : undefined, wroteAt: finite(c.wroteAt) ? c.wroteAt : undefined,
    wroteIn: absStr(c.wroteIn) && finite(c.wroteInAt) ? c.wroteIn : undefined,
    wroteInAt: absStr(c.wroteIn) && finite(c.wroteInAt) ? c.wroteInAt : undefined,
  }, null, 2) + '\n';
}

/** `{ ok: true, claim }`, or `{ ok: false, reason }`. Never throws; never trusts a field it didn't check. */
function parseClaim(text) {
  let d;
  try { d = JSON.parse(text); } catch { return { ok: false, reason: 'not JSON' }; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, reason: 'not an object' };
  if (safeAgentId(d.agentId) === null) return { ok: false, reason: 'agentId is not a safe id' };
  if (!absStr(d.worktree)) return { ok: false, reason: 'worktree is not an absolute path' };
  if (!absStr(d.fromRoot)) return { ok: false, reason: 'fromRoot is not an absolute path' };
  if (!positiveInt(d.hostPid)) return { ok: false, reason: 'hostPid is not a pid' };
  if (!finite(d.firstAt) || !finite(d.lastAt)) return { ok: false, reason: 'firstAt / lastAt are not times' };
  if (!positiveInt(d.count)) return { ok: false, reason: 'count is not a positive integer' };
  const parsed = {
    agentId: d.agentId,
    agent: isStr(d.agent) ? d.agent : null,
    worktree: d.worktree,
    also: (Array.isArray(d.also) ? d.also : []).filter(absStr).slice(0, ALSO_MAX),
    fromBranch: isStr(d.fromBranch) ? d.fromBranch : null,
    fromRoot: d.fromRoot,
    sessionId: safeSessionId(d.sessionId),
    hostPid: d.hostPid,
    hostStartedAt: isFiletime(d.hostStartedAt) ? d.hostStartedAt : null,
    firstAt: d.firstAt,
    lastAt: d.lastAt,
    count: d.count,
  };
  if (d.role === READER) parsed.role = READER;
  if (isStr(d.tool)) parsed.tool = d.tool.slice(0, 40);
  if (finite(d.wroteAt)) parsed.wroteAt = d.wroteAt;
  if (absStr(d.wroteIn) && finite(d.wroteInAt)) { parsed.wroteIn = d.wroteIn; parsed.wroteInAt = d.wroteInAt; }
  return { ok: true, claim: parsed };
}

module.exports = {
  claimFrom, touchOf, latest, buildClaim, serializeClaim, parseClaim, claimFileName, safeAgentId, ALSO_MAX,
  TOUCH_TOOLS, WRITE_TOOLS,
};
