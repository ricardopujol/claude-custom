'use strict';
/**
 * host/agent-occupancy.js (backlog #44 + #47): which worktree an agent's own tool call proves it is working
 * in. Examples here; the invariants are in test/agent-occupancy-properties.test.js.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const O = require('../host/agent-occupancy');

// A container the way the worktree layout has it: dev\, a sibling, and a subagent worktree nested in dev.
const BASE = path.resolve('/occ-proj');
const DEV = path.join(BASE, 'dev');
const FEAT = path.join(BASE, 'feat-git-tree');
const FEAT2 = path.join(BASE, 'feat-git-tree-2');
const NESTED = path.join(DEV, '.claude', 'worktrees', 'agent-x');
const ROOTS = [DEV, FEAT, FEAT2, NESTED];

const pre = (tool, input, extra = {}) => ({
  event: 'PreToolUse',
  payload: { tool_name: tool, tool_input: input, agent_id: 'ac7618c6a7668687d', agent_type: 'electron-pro', ...extra },
});
const claim = (ev, own = DEV, roots = ROOTS) => O.claimFrom(ev, roots, own);

test('an Edit inside a sibling worktree claims it, naming the agent', () => {
  const c = claim(pre('Edit', { file_path: path.join(FEAT, 'app', 'x.js') }));
  assert.deepStrictEqual(c, { agentId: 'ac7618c6a7668687d', agent: 'electron-pro', worktree: FEAT, sessionId: null, tool: 'Edit' });
});

test('the claim names the TOOL, and only Edit, Write and NotebookEdit are writes (the Map\'s conflict edge needs it)', () => {
  for (const t of ['Edit', 'Write', 'NotebookEdit']) assert.ok(O.WRITE_TOOLS.has(t), t);
  for (const t of ['Read', 'Grep', 'Glob', 'Bash']) assert.ok(!O.WRITE_TOOLS.has(t), t);
  assert.strictEqual(claim(pre('Read', { file_path: path.join(FEAT, 'a') })).tool, 'Read');
});

test('wroteAt and tool are in the claim file, read back, and absent when unknown (an old claim is a read)', () => {
  const r = O.parseClaim(O.serializeClaim({ ...GOOD, tool: 'Edit', wroteAt: 1500 }));
  assert.strictEqual(r.claim.wroteAt, 1500);
  assert.strictEqual(r.claim.tool, 'Edit');
  const old = O.parseClaim(O.serializeClaim(GOOD)).claim;
  assert.ok(!('wroteAt' in old) && !('tool' in old));
  assert.ok(!('wroteAt' in O.parseClaim(JSON.stringify({ ...GOOD, wroteAt: 'x' })).claim), 'junk is not a time');
});

test('the claim names the session the call came from: the hook payload\'s session_id (backlog #57, PR #96 Dexter F5)', () => {
  const ev = pre('Read', { file_path: path.join(FEAT, 'a.txt') }, { session_id: '2f72d188-bd6d-49bd-8fe4-1f1cde460011' });
  assert.strictEqual(claim(ev).sessionId, '2f72d188-bd6d-49bd-8fe4-1f1cde460011');
});

test('MEASURED: a subagent\'s own calls carry its SESSION\'s session_id, the one the main session\'s events carry', () => {
  // The premise of matching a card on the claim's session: real captures, where every event names one session.
  const fs = require('fs');
  for (const name of ['hooks-real-subagent-failure.fixture.jsonl', 'hooks-real-named-agent.fixture.jsonl']) {
    // one capture is `{ event, payload }` lines (the bridge's shape), the other bare payloads
    const payloads = fs.readFileSync(path.join(__dirname, name), 'utf8').split(/\r?\n/).filter(Boolean)
      .map(l => JSON.parse(l)).map(o => (o.payload && typeof o.payload === 'object' ? o.payload : o));
    const agentCalls = payloads.filter(p => p.hook_event_name === 'PreToolUse' && p.agent_id);
    const mainEvents = payloads.filter(p => !p.agent_id);
    assert.ok(agentCalls.length > 0 && mainEvents.length > 0, name);
    const sessions = new Set(mainEvents.map(p => p.session_id));
    assert.strictEqual(sessions.size, 1, name);
    for (const p of agentCalls) assert.ok(sessions.has(p.session_id), `${name}: ${p.session_id}`);
  }
});

test('a session_id that is missing or not a safe id is "not known" (null), and the claim still stands', () => {
  for (const v of [undefined, null, '', 5, '../x', 'a b', 'x'.repeat(65)]) {
    const c = claim(pre('Read', { file_path: path.join(FEAT, 'a.txt') }, { session_id: v }));
    assert.strictEqual(c.worktree, FEAT, String(v));
    assert.strictEqual(c.sessionId, null, String(v));
  }
});

for (const tool of ['Read', 'Write', 'Edit']) {
  test(`${tool} claims through file_path`, () => {
    assert.strictEqual(claim(pre(tool, { file_path: path.join(FEAT, 'a.txt') })).worktree, FEAT);
  });
}

test('NotebookEdit names its file notebook_path, and still claims', () => {
  assert.strictEqual(claim(pre('NotebookEdit', { notebook_path: path.join(FEAT, 'n.ipynb') })).worktree, FEAT);
});

test('the longest root wins: dev never swallows a nested worktree, a sibling never swallows a longer name', () => {
  assert.strictEqual(claim(pre('Write', { file_path: path.join(NESTED, 'a.js') })).worktree, NESTED);
  assert.strictEqual(claim(pre('Write', { file_path: path.join(FEAT2, 'a.js') })).worktree, FEAT2);
  assert.strictEqual(claim(pre('Write', { file_path: path.join(FEAT, 'a.js') })).worktree, FEAT);
});

test('the launching session\'s own folder never claims', () => {
  assert.strictEqual(claim(pre('Edit', { file_path: path.join(DEV, 'app', 'x.js') })), null);
  // ...and an own root that is NOT dev works the same (a worktree session launching an agent)
  assert.strictEqual(claim(pre('Edit', { file_path: path.join(FEAT, 'x.js') }), FEAT), null);
  assert.strictEqual(claim(pre('Edit', { file_path: path.join(DEV, 'x.js') }), FEAT).worktree, DEV);
});

test('a path outside every known root claims nothing', () => {
  assert.strictEqual(claim(pre('Read', { file_path: path.resolve('/elsewhere/a.js') })), null);
  // a folder whose name merely STARTS with a root's name is not inside it
  assert.strictEqual(claim(pre('Read', { file_path: FEAT + '-old' + path.sep + 'a.js' })), null);
});

test('a relative path proves nothing (it would resolve against the host, not the agent)', () => {
  assert.strictEqual(claim(pre('Read', { file_path: path.join('feat-git-tree', 'a.js') })), null);
  assert.strictEqual(claim(pre('Read', { file_path: '' })), null);
});

test('only a PreToolUse claims, and only one that carries an agent_id', () => {
  const edit = { file_path: path.join(FEAT, 'a.js') };
  assert.strictEqual(claim({ event: 'PostToolUse', payload: pre('Edit', edit).payload }), null);
  assert.strictEqual(claim({ event: 'SubagentStop', payload: pre('Edit', edit).payload }), null);
  assert.strictEqual(claim(pre('Edit', edit, { agent_id: undefined })), null, 'the main session\'s own call');
  assert.strictEqual(claim(pre('Edit', edit, { agent_id: '' })), null);
  assert.strictEqual(claim(pre('Edit', edit, { agent_id: 7 })), null);
});

test('an agent_id that is not a safe file name never claims (it becomes <id>.json)', () => {
  const edit = { file_path: path.join(FEAT, 'a.js') };
  for (const id of ['..\\x', '../x', 'a/b', 'a b', 'x'.repeat(65), 'con:', '.hidden', 'a.json']) {
    assert.strictEqual(claim(pre('Edit', edit, { agent_id: id })), null, id);
  }
  assert.ok(claim(pre('Edit', edit, { agent_id: 'a_B-9' })));
});

test('a tool that is not a file tool, a search tool or Bash claims nothing', () => {
  assert.strictEqual(claim(pre('WebFetch', { file_path: path.join(FEAT, 'a.js'), path: FEAT, url: 'x' })), null);
  assert.strictEqual(claim(pre('Agent', { prompt: `work in ${FEAT}`, subagent_type: 'x' })), null,
    'the Agent prompt is never parsed');
});

// --- Grep and Glob (Ricardo, 2026-10-03: a search in a worktree is a touch too) --------------------
// Measured on the live personal-agent teammates: `path` is the folder or file searched, absolute when given.

for (const tool of ['Grep', 'Glob']) {
  test(`${tool} claims through tool_input.path, a folder or a file inside the worktree`, () => {
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: path.join(FEAT, 'src') })).worktree, FEAT);
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: path.join(FEAT, 'src', 'a.py') })).worktree, FEAT);
  });

  test(`${tool}: the worktree's own folder as the path claims it (a search names the folder itself)`, () => {
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: FEAT })).worktree, FEAT);
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: FEAT + path.sep })).worktree, FEAT);
    // ...and the longest root still wins: the nested worktree's own folder is the nested worktree
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: NESTED })).worktree, NESTED);
  });

  test(`${tool} with no path, a relative one, or one in the launching folder proves nothing`, () => {
    assert.strictEqual(claim(pre(tool, { pattern: 'x' })), null, 'no path: the agent\'s own cwd');
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: 'src' })), null);
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: 5 })), null);
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: DEV })), null, 'the own root itself');
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: path.join(DEV, 'app') })), null);
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: path.resolve('/elsewhere') })), null);
    assert.strictEqual(claim(pre(tool, { pattern: 'x', path: FEAT + '-old' })), null, 'a longer folder name');
  });

  test(`${tool} never reads file_path, and a file tool never reads path`, () => {
    assert.strictEqual(claim(pre(tool, { pattern: 'x', file_path: path.join(FEAT, 'a.js') })), null);
    assert.strictEqual(claim(pre('Read', { path: path.join(FEAT, 'a.js') })), null);
  });
}

test('a file tool whose file_path is the worktree folder itself proves nothing (a folder is not a file)', () => {
  assert.strictEqual(claim(pre('Read', { file_path: FEAT })), null);
});

test('touchOf is the same test without an event: the worktree one tool call proves, or null', () => {
  assert.strictEqual(O.touchOf('Edit', { file_path: path.join(FEAT, 'a.js') }, ROOTS, DEV), FEAT);
  assert.strictEqual(O.touchOf('Grep', { pattern: 'x', path: FEAT }, ROOTS, DEV), FEAT);
  assert.strictEqual(O.touchOf('Bash', { command: `cd ${FEAT} && ls` }, ROOTS, DEV), FEAT);
  assert.strictEqual(O.touchOf('Edit', { file_path: path.join(DEV, 'a.js') }, ROOTS, DEV), null);
  for (const junk of [[null, null], ['Edit', null], ['Edit', 'x'], [5, {}], ['Bash', { command: 5 }]]) {
    assert.strictEqual(O.touchOf(junk[0], junk[1], ROOTS, DEV), null);
  }
  assert.strictEqual(O.touchOf('Edit', { file_path: path.join(FEAT, 'a.js') }, null, DEV), null);
});

test('TOUCH_TOOLS is what the occupancy matcher hooks: the file tools and the search tools', () => {
  assert.deepStrictEqual([...O.TOUCH_TOOLS].sort(), ['Edit', 'Glob', 'Grep', 'NotebookEdit', 'Read', 'Write']);
  // ...and the matcher asks for exactly those: a tool in one and not the other is either a hook nobody reads
  // or a rule no event ever reaches
  const { OCCUPANCY_MATCHER } = require('../host/settings-writer');
  assert.deepStrictEqual(OCCUPANCY_MATCHER.split('|').sort(), [...O.TOUCH_TOOLS].sort());
});

test('an agent with no agent_type is still a claim, with a null name', () => {
  const c = claim(pre('Edit', { file_path: path.join(FEAT, 'a.js') }, { agent_type: undefined }));
  assert.strictEqual(c.agent, null);
});

test('malformed events never throw and never claim', () => {
  for (const ev of [null, undefined, 3, {}, { event: 'PreToolUse' }, { event: 'PreToolUse', payload: null },
    pre('Edit', null), pre('Edit', 'x'), pre('Edit', { file_path: 5 }), pre('Bash', { command: 5 })]) {
    assert.strictEqual(claim(ev), null);
  }
  assert.strictEqual(O.claimFrom(pre('Edit', { file_path: path.join(FEAT, 'a') }), null, DEV), null);
  assert.strictEqual(O.claimFrom(pre('Edit', { file_path: path.join(FEAT, 'a') }), [5, null, ''], DEV), null);
});

// --- Bash ---------------------------------------------------------------------------------------

test('a Bash command naming a root claims it, in either slash form', () => {
  assert.strictEqual(claim(pre('Bash', { command: `cd ${FEAT} && git status` })).worktree, FEAT);
  assert.strictEqual(claim(pre('Bash', { command: `git -C "${FEAT.replace(/\\/g, '/')}" status` })).worktree, FEAT);
});

test('Bash: a root name that is only a prefix of a longer folder name does not match', () => {
  assert.strictEqual(claim(pre('Bash', { command: `ls ${FEAT}-old` })), null);
  assert.strictEqual(claim(pre('Bash', { command: `ls ${FEAT}.bak\\x` })), null);
  assert.strictEqual(claim(pre('Bash', { command: `ls ${FEAT2}` })).worktree, FEAT2);
});

test('Bash: the longest NON-own root wins; the own root alone never claims', () => {
  assert.strictEqual(claim(pre('Bash', { command: `ls ${NESTED}\\app` })).worktree, NESTED, 'dev does not swallow it');
  assert.strictEqual(claim(pre('Bash', { command: `cd ${DEV} && ls` })), null);
  assert.strictEqual(claim(pre('Bash', { command: `cp ${DEV}\\a ${FEAT}\\a` })).worktree, FEAT,
    'touching another worktree is proof even when the own one is named too');
});

test('Bash: no root string, no claim (a command is never parsed for paths)', () => {
  assert.strictEqual(claim(pre('Bash', { command: 'git status && npm test' })), null);
  assert.strictEqual(claim(pre('Bash', { command: 'cd ../feat-git-tree && ls' })), null);
});

test('Bash: Git Bash\'s /c/... form and doubled backslashes name the same folder (Windows)', { skip: process.platform !== 'win32' }, () => {
  const msys = FEAT.replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/');
  assert.strictEqual(claim(pre('Bash', { command: `cd ${msys} && ls` })).worktree, FEAT);
  assert.strictEqual(claim(pre('Bash', { command: `dir ${FEAT.replace(/\\/g, '\\\\')}` })).worktree, FEAT);
});

test('Bash: matched without regard to case on Windows, exactly on a case-sensitive platform', () => {
  const shout = claim(pre('Bash', { command: `cd ${FEAT.toUpperCase()}` }));
  if (process.platform === 'win32') assert.strictEqual(shout.worktree, FEAT);
  else assert.strictEqual(shout, null);
});

// --- latest -------------------------------------------------------------------------------------

test('latest: the most recently touched worktree wins and the rest are `also`, newest first', () => {
  const r = O.latest([
    { worktree: FEAT, lastAt: 100 }, { worktree: FEAT2, lastAt: 300 }, { worktree: NESTED, lastAt: 200 },
  ]);
  assert.strictEqual(r.worktree, FEAT2);
  assert.deepStrictEqual(r.also, [NESTED, FEAT]);
});

test('latest: the same worktree spelled two ways is one worktree', () => {
  const r = O.latest([{ worktree: FEAT, lastAt: 1 }, { worktree: FEAT + path.sep, lastAt: 2 }, { worktree: FEAT2, lastAt: 0 }]);
  assert.strictEqual(r.also.length, 1);
  assert.strictEqual(r.also[0], FEAT2);
});

test('latest: nothing in, nothing out; a tie goes to the later entry', () => {
  assert.strictEqual(O.latest([]), null);
  assert.strictEqual(O.latest(null), null);
  assert.strictEqual(O.latest([{ worktree: FEAT, lastAt: 5 }, { worktree: FEAT2, lastAt: 5 }]).worktree, FEAT2);
});

test('latest: entries that are not touches are ignored, not thrown on', () => {
  assert.strictEqual(O.latest([null, 3, { worktree: '', lastAt: 1 }, { worktree: FEAT, lastAt: 'x' }]), null);
  assert.strictEqual(O.latest([null, { worktree: FEAT, lastAt: 2 }]).worktree, FEAT);
});

// --- the claim file -----------------------------------------------------------------------------

const GOOD = {
  agentId: 'ac7618c6a7668687d', agent: 'electron-pro', worktree: FEAT, also: [FEAT2], fromBranch: 'develop',
  fromRoot: DEV, sessionId: '2f72d188-bd6d-49bd-8fe4-1f1cde460011', hostPid: 4242, hostStartedAt: '133800000000000000',
  firstAt: 1000, lastAt: 2000, count: 3,
};

test('a claim written is a claim read back, field for field', () => {
  const r = O.parseClaim(O.serializeClaim(GOOD));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.claim, GOOD);
});

test('the file is named for the agent, and only for a safe id', () => {
  assert.strictEqual(O.claimFileName('ac7618c6a7668687d'), 'ac7618c6a7668687d.json');
  assert.strictEqual(O.claimFileName('../x'), null);
  assert.strictEqual(O.claimFileName(''), null);
  assert.strictEqual(O.claimFileName(undefined), null);
});

test('parseClaim refuses what cannot be a claim, saying why', () => {
  const bad = (patch, why) => {
    const r = O.parseClaim(JSON.stringify({ ...GOOD, ...patch }));
    assert.strictEqual(r.ok, false, why);
    assert.strictEqual(typeof r.reason, 'string');
  };
  bad({ agentId: '../x' }, 'unsafe id');
  bad({ agentId: 5 }, 'id type');
  bad({ worktree: '' }, 'no worktree');
  bad({ worktree: 'rel/path' }, 'worktree must be absolute');
  bad({ fromRoot: 3 }, 'fromRoot');
  bad({ hostPid: 0 }, 'pid');
  bad({ hostPid: 1.5 }, 'pid');
  bad({ hostPid: '12' }, 'pid');
  bad({ firstAt: null }, 'firstAt');
  bad({ lastAt: Infinity }, 'lastAt');
  bad({ count: 0 }, 'count');
  for (const text of ['', '{', 'null', '[]', '3', '"x"']) assert.strictEqual(O.parseClaim(text).ok, false, text);
});

test('hostStartedAt that is missing or not a FILETIME parses, as "can\'t be proven" (null), never as a value', () => {
  for (const v of [undefined, null, '', 'abc', 12, '12.5']) {
    const r = O.parseClaim(JSON.stringify({ ...GOOD, hostStartedAt: v }));
    assert.strictEqual(r.ok, true, String(v));
    assert.strictEqual(r.claim.hostStartedAt, null, String(v));
  }
});

test('optional fields default instead of failing: no agent name, no branch, no also, no session', () => {
  const { agent, fromBranch, also, sessionId, ...rest } = GOOD;
  const r = O.parseClaim(JSON.stringify(rest));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.claim.agent, null);
  assert.strictEqual(r.claim.fromBranch, null);
  assert.deepStrictEqual(r.claim.also, []);
  assert.strictEqual(r.claim.sessionId, null, 'a claim from an older build names no session');
});

test('a sessionId that is not a safe id reads as "not known" (null), never as a value', () => {
  for (const v of [null, '', 5, '../x', 'a b', 'x'.repeat(65), {}]) {
    const r = O.parseClaim(JSON.stringify({ ...GOOD, sessionId: v }));
    assert.strictEqual(r.ok, true, String(v));
    assert.strictEqual(r.claim.sessionId, null, String(v));
  }
});

test('also keeps only absolute strings and at most ALSO_MAX of them', () => {
  const many = Array.from({ length: O.ALSO_MAX + 5 }, (_v, i) => path.join(BASE, `w${i}`));
  const r = O.parseClaim(JSON.stringify({ ...GOOD, also: [5, '', 'rel', ...many] }));
  assert.deepStrictEqual(r.claim.also, many.slice(0, O.ALSO_MAX));
});

test('buildClaim: the touches become worktree + also; a fresh claim counts its own tool calls', () => {
  const b = O.buildClaim({
    agentId: GOOD.agentId, agent: 'electron-pro', fromBranch: 'develop', fromRoot: DEV, hostPid: 4242,
    hostStartedAt: GOOD.hostStartedAt,
    touches: [
      { worktree: FEAT, firstAt: 1000, lastAt: 1500, count: 2 },
      { worktree: FEAT2, firstAt: 1800, lastAt: 2000, count: 1 },
    ],
  });
  assert.strictEqual(b.worktree, FEAT2);
  assert.deepStrictEqual(b.also, [FEAT]);
  assert.strictEqual(b.firstAt, 1800, 'the time on THIS worktree');
  assert.strictEqual(b.lastAt, 2000);
  assert.strictEqual(b.count, 1);
  assert.strictEqual(b.sessionId, null, 'no session given: not known');
  assert.strictEqual(O.buildClaim({ ...GOOD, touches: [] }), null);
});

// PR #275 Dexter F4: `worktree` is the latest TOUCH (a Read moves it); `wroteIn` is the lane the agent last WROTE in, so a
// builder that writes in feat-b and then reads feat-c still counts for feat-b.
test('buildClaim: wroteIn is the worktree of the latest write, whatever was read since; no write, no wroteIn', () => {
  const touches = [
    { worktree: FEAT, firstAt: 1000, lastAt: 1500, count: 2, wroteAt: 1400 },
    { worktree: FEAT2, firstAt: 1800, lastAt: 2000, count: 1 },
  ];
  const b = O.buildClaim({ ...GOOD, touches });
  assert.strictEqual(b.worktree, FEAT2, 'the latest touch is still where the agent is now');
  assert.strictEqual(b.wroteIn, FEAT);
  assert.strictEqual(b.wroteInAt, 1400);
  const both = O.buildClaim({ ...GOOD, touches: [touches[0], { ...touches[1], wroteAt: 1900 }] });
  assert.strictEqual(both.wroteIn, FEAT2, 'the later write wins');
  const none = O.buildClaim({ ...GOOD, touches: [{ worktree: FEAT, firstAt: 1, lastAt: 2, count: 1 }] });
  assert.ok(!('wroteIn' in none) && !('wroteInAt' in none));
  const junk = O.buildClaim({ ...GOOD, touches: [{ worktree: FEAT, firstAt: 1, lastAt: 2, count: 1, wroteAt: NaN }] });
  assert.ok(!('wroteIn' in junk), 'a time that is not a number is no write');
});

test('wroteIn round-trips through the claim file; a relative or junk one is dropped, never trusted', () => {
  const r = O.parseClaim(O.serializeClaim({ ...GOOD, wroteIn: FEAT, wroteInAt: 1400 })).claim;
  assert.strictEqual(r.wroteIn, FEAT);
  assert.strictEqual(r.wroteInAt, 1400);
  const rel = O.parseClaim(JSON.stringify({ ...GOOD, wroteIn: 'feat-x', wroteInAt: 1 })).claim;
  assert.ok(!('wroteIn' in rel) && !('wroteInAt' in rel));
  const noTime = O.parseClaim(JSON.stringify({ ...GOOD, wroteIn: FEAT, wroteInAt: 'x' })).claim;
  assert.ok(!('wroteIn' in noTime), 'a write with no time is not proven');
  assert.ok(!('wroteIn' in O.parseClaim(O.serializeClaim(GOOD)).claim));
});

test('buildClaim: the session goes into the record when it is a safe id, and only then', () => {
  const touches = [{ worktree: FEAT, firstAt: 1000, lastAt: 1500, count: 2 }];
  assert.strictEqual(O.buildClaim({ ...GOOD, touches }).sessionId, GOOD.sessionId);
  assert.strictEqual(O.buildClaim({ ...GOOD, sessionId: '../x', touches }).sessionId, null);
});
