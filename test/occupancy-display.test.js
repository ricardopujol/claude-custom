'use strict';
/**
 * app/occupancy-display.js (backlog #44 + #47): what the live claims look like on the strip, in a worktree's
 * window and on the hub's agent cards. Pure; the strip, the page and the shell only draw what it says.
 */
const test = require('node:test');
const assert = require('node:assert');
const fc = require('fast-check');

const D = require('../app/occupancy-display');

const MIN = 60_000;
const key = p => String(p).toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
const NOW = 10_000_000;
const claim = (over = {}) => ({
  agentId: 'a1', agent: 'electron-pro', worktree: 'C:/p/feat-x', also: [], fromBranch: 'develop', fromRoot: 'C:/p/dev',
  sessionId: 'S1', firstAt: NOW - 4 * MIN, lastAt: NOW - 1000, wroteAt: NOW - 1000, ...over,
});
const occ = (claims, k = 'c:/p/feat-x', opts = {}) => D.tabOccupancy(claims, k, { keyOf: key, now: NOW, ...opts });

test('initials: the first letters of the first two words, upper-cased', () => {
  assert.strictEqual(D.initials('electron-pro'), 'EP');
  assert.strictEqual(D.initials('logic-reviewer'), 'LR');
  assert.strictEqual(D.initials('general-purpose'), 'GP');
  assert.strictEqual(D.initials('plugin:helper'), 'PH');
  assert.strictEqual(D.initials('Explore'), 'EX');
  assert.strictEqual(D.initials('a'), 'A');
  assert.strictEqual(D.initials('one-two-three'), 'OT');
});

test('initials: a missing or empty name is "?", never an empty tag', () => {
  for (const v of [null, undefined, '', '  ', '--', 5, {}]) assert.strictEqual(D.initials(v), '?', String(v));
});

test('minutesLabel: whole minutes, with hours for a long run; no time or a clock gone backwards says nothing', () => {
  assert.strictEqual(D.minutesLabel(NOW - 4 * MIN, NOW), '4 min');
  assert.strictEqual(D.minutesLabel(NOW - 30_000, NOW), '<1 min');
  assert.strictEqual(D.minutesLabel(NOW - 59 * MIN, NOW), '59 min');
  assert.strictEqual(D.minutesLabel(NOW - 60 * MIN, NOW), '1 h');
  assert.strictEqual(D.minutesLabel(NOW - 125 * MIN, NOW), '2 h 5 min');
  for (const bad of [null, undefined, 'x', NaN, Infinity, NOW + MIN]) assert.strictEqual(D.minutesLabel(bad, NOW), null, String(bad));
  assert.strictEqual(D.minutesLabel(NOW - MIN, undefined), null);
});

test('tabOccupancy: nothing claims the tab, nothing is drawn (null, never an empty object)', () => {
  assert.strictEqual(occ([]), null);
  assert.strictEqual(occ(null), null);
  assert.strictEqual(occ([claim({ worktree: 'C:/p/feat-y' })]), null);
});

test('tabOccupancy: one agent -> a tag, a hover line, and no warning', () => {
  const o = occ([claim()]);
  assert.deepStrictEqual(o.tags, ['EP']);
  assert.strictEqual(o.more, 0);
  assert.strictEqual(o.warn, false);
  assert.deepStrictEqual(o.lines, ['electron-pro \u00b7 from develop \u00b7 4 min']);
  assert.strictEqual(o.count, 1);
});

test('tabOccupancy: a second agent is a second tag, in the order they arrived', () => {
  const o = occ([claim({ agentId: 'b', agent: 'logic-reviewer', firstAt: NOW - MIN }), claim({ agentId: 'a' })]);
  assert.deepStrictEqual(o.tags, ['EP', 'LR']);
  assert.strictEqual(o.lines.length, 2);
  assert.match(o.lines[1], /^logic-reviewer/);
});

test('tabOccupancy: more than three agents show three tags and a count of the rest', () => {
  const many = ['a', 'b', 'c', 'd', 'e'].map((id, i) => claim({ agentId: id, agent: `agent-${id}`, firstAt: NOW - (10 - i) * MIN }));
  const o = occ(many);
  assert.strictEqual(o.tags.length, 3);
  assert.strictEqual(o.more, 2);
  assert.strictEqual(o.lines.length, 5, 'the hover still names every agent');
});

test('tabOccupancy: the tab\'s own session mid-turn is the two-writers warning, and the hover says so', () => {
  const o = occ([claim()], 'c:/p/feat-x', { turn: 'turn' });
  assert.strictEqual(o.warn, true);
  assert.ok(o.lines.includes("this tab's own session is writing too"));
});

test('tabOccupancy: idle, a dialog, or an unknown turn is NOT the warning (it only ever says what is known)', () => {
  for (const turn of ['idle', 'prompt', null, undefined, 'x', true, 1]) {
    assert.strictEqual(occ([claim()], 'c:/p/feat-x', { turn }).warn, false, String(turn));
  }
});

test('tabOccupancy: an agent with no name is "an agent", with no branch the "from" is left out, with no time too', () => {
  const o = occ([claim({ agent: null, fromBranch: null, firstAt: NOW + 5 * MIN })]);
  assert.deepStrictEqual(o.lines, ['an agent']);
  assert.deepStrictEqual(o.tags, ['?']);
});

test('tabOccupancy: matches the tab by KEY, so the same folder spelled another way is the same tab', () => {
  assert.ok(occ([claim({ worktree: 'C:\\P\\Feat-X\\' })]));
});

test('tabOccupancy: one agent id is one agent, however many claims name it', () => {
  assert.strictEqual(occ([claim(), claim({ lastAt: 5 })]).count, 1);
});

test('tabOccupancy: junk claims are ignored, not thrown on', () => {
  assert.strictEqual(occ([null, 3, {}, { worktree: 5 }, { agentId: 'x' }]), null);
});

// --- the page's banner --------------------------------------------------------------------------

test('banner: who, from where, how long, and where Jump goes', () => {
  const b = D.bannerModel([claim()], { keyOf: key, now: NOW });
  assert.strictEqual(b.text, 'electron-pro (from develop) is working in this folder');
  assert.strictEqual(b.since, '4 min');
  assert.strictEqual(b.more, '');
  assert.strictEqual(b.warn, false);
  assert.deepStrictEqual(b.jump, { label: 'Jump to develop', root: 'C:/p/dev' });
});

test('banner: a second agent is `+1 name`; more are counted and named', () => {
  const two = D.bannerModel([claim(), claim({ agentId: 'b', agent: 'logic-reviewer', firstAt: NOW })], { keyOf: key, now: NOW });
  assert.strictEqual(two.more, '+1 logic-reviewer');
  const three = D.bannerModel([claim(), claim({ agentId: 'b', agent: 'x', firstAt: NOW - 1 }), claim({ agentId: 'c', agent: 'y', firstAt: NOW })], { keyOf: key, now: NOW });
  assert.strictEqual(three.more, '+2 x, y');
});

test('banner: the warning colour only when this tab\'s own session is mid-turn, with the reason in words', () => {
  const w = D.bannerModel([claim()], { keyOf: key, now: NOW, turn: 'turn' });
  assert.strictEqual(w.warn, true);
  assert.match(w.note, /own session is writing too/);
  assert.strictEqual(D.bannerModel([claim()], { keyOf: key, now: NOW, turn: 'idle' }).note, '');
});

test('banner: nothing in, nothing out; no known launcher means no Jump (never a guessed one)', () => {
  assert.strictEqual(D.bannerModel([], { keyOf: key, now: NOW }), null);
  assert.strictEqual(D.bannerModel(null, { keyOf: key, now: NOW }), null);
  assert.strictEqual(D.bannerModel([claim({ fromRoot: '' })], { keyOf: key, now: NOW }).jump, null);
});

test('banner: the Jump label names the launching branch, or just the session when it has none', () => {
  assert.strictEqual(D.bannerModel([claim({ fromBranch: null })], { keyOf: key, now: NOW }).jump.label, 'Jump to its session');
});

// --- the hub's card -----------------------------------------------------------------------------

test('card line: the worktree the agent is in, by folder name, and where a click goes', () => {
  const c = D.cardLine([claim({ worktree: 'C:/p/feat-git-tree-living' })], 'electron-pro', 'S1');
  assert.deepStrictEqual(c, { text: '\u2192 feat-git-tree-living', plus: 0, root: 'C:/p/feat-git-tree-living', title: 'electron-pro is working in C:/p/feat-git-tree-living' });
});

test('card line: a second worktree is `+1`, and the click still goes to the latest', () => {
  const c = D.cardLine([claim({ worktree: 'C:/p/feat-y', also: ['C:/p/feat-x'] })], 'electron-pro', 'S1');
  assert.strictEqual(c.plus, 1);
  assert.strictEqual(c.text, '\u2192 feat-y');
  assert.strictEqual(c.root, 'C:/p/feat-y');
});

test('card line: two runs of one agent type in two worktrees: the latest, plus one', () => {
  const c = D.cardLine([claim({ agentId: 'a', worktree: 'C:/p/feat-x', lastAt: 1 }), claim({ agentId: 'b', worktree: 'C:/p/feat-y', lastAt: 9 })], 'electron-pro', 'S1');
  assert.strictEqual(c.root, 'C:/p/feat-y');
  assert.strictEqual(c.plus, 1);
});

test('card line: the same worktree twice is not a +1', () => {
  const c = D.cardLine([claim({ agentId: 'a', lastAt: 1 }), claim({ agentId: 'b', lastAt: 9 })], 'electron-pro', 'S1');
  assert.strictEqual(c.plus, 0);
});

test('card line: an agent with no claim shows nothing (an agent that hasn\'t touched another worktree is silent)', () => {
  assert.strictEqual(D.cardLine([claim()], 'logic-reviewer', 'S1'), null);
  assert.strictEqual(D.cardLine([], 'electron-pro', 'S1'), null);
  assert.strictEqual(D.cardLine(null, 'electron-pro', 'S1'), null);
  assert.strictEqual(D.cardLine([claim()], '', 'S1'), null);
  assert.strictEqual(D.cardLine([claim({ agent: null })], null, 'S1'), null, 'a nameless claim matches no card');
});

test('card line: matches the name exactly, as an own-property lookup (a card called __proto__ is just a name)', () => {
  assert.strictEqual(D.cardLine([claim({ agent: '__proto__' })], '__proto__', 'S1').root, 'C:/p/feat-x');
  assert.strictEqual(D.cardLine([claim()], 'toString', 'S1'), null);
});

test('card line: two sessions in one folder, each running an Explore: each card shows its OWN session\'s worktree (backlog #57, PR #96 Dexter F5)', () => {
  const claims = [
    claim({ agentId: 'mine', agent: 'Explore', worktree: 'C:/p/feat-mine', sessionId: 'S1', lastAt: 1 }),
    claim({ agentId: 'theirs', agent: 'Explore', worktree: 'C:/p/feat-theirs', sessionId: 'S2', lastAt: 9 }),
  ];
  const mine = D.cardLine(claims, 'Explore', 'S1');
  assert.strictEqual(mine.root, 'C:/p/feat-mine', 'the other session\'s later claim is not this card\'s');
  assert.strictEqual(mine.plus, 0, 'and it is not a +1 either');
  assert.strictEqual(D.cardLine(claims, 'Explore', 'S2').root, 'C:/p/feat-theirs');
});

test('card line: a claim that names no session, or a card whose session isn\'t known yet, shows nothing (unproven is not mine)', () => {
  assert.strictEqual(D.cardLine([claim({ sessionId: null })], 'electron-pro', 'S1'), null);
  assert.strictEqual(D.cardLine([claim({ sessionId: undefined })], 'electron-pro', 'S1'), null);
  assert.strictEqual(D.cardLine([claim()], 'electron-pro', null), null);
  assert.strictEqual(D.cardLine([claim()], 'electron-pro', ''), null);
  assert.strictEqual(D.cardLine([claim()], 'electron-pro'), null);
});

// --- what main pushes to a page -----------------------------------------------------------------

// #205: an agent launched from another session (the hub's builders, from develop) that works in THIS folder is on this lane's roster.
test('visitorCards: an agent from another session working here is one card: name, initials, where it came from, how long, and Jump back', () => {
  const cards = D.visitorCards([claim()], { session: 'LANE', now: NOW });
  assert.deepStrictEqual(cards, [{
    agentId: 'a1', agent: 'electron-pro', initials: 'EP', line: 'working here · from develop · 4 min',
    jump: { label: 'Jump to develop', root: 'C:/p/dev' },
  }]);
});

test('visitorCards: this page\'s own session\'s agents, junk and nothing in are no cards (never an empty card)', () => {
  assert.deepStrictEqual(D.visitorCards([claim({ sessionId: 'LANE' })], { session: 'LANE', now: NOW }), []);
  assert.deepStrictEqual(D.visitorCards([null, 7, { agentId: 'x' }], { session: 'LANE', now: NOW }), []);
  assert.deepStrictEqual(D.visitorCards(undefined, {}), []);
});

test('visitorCards: one agent once however many claims name it, in arrival order; no launcher, no branch or no clock say less, never a guess', () => {
  const cards = D.visitorCards([
    claim({ agentId: 'b', agent: 'logic-reviewer', firstAt: NOW - 2 * MIN }),
    claim({ agentId: 'a', firstAt: NOW - 9 * MIN }), claim({ agentId: 'a', firstAt: NOW - 9 * MIN, lastAt: NOW }),
    claim({ agentId: 'c', agent: null, fromBranch: null, fromRoot: null, firstAt: null }),
  ], { session: 'LANE', now: NOW });
  assert.deepStrictEqual(cards.map(c => c.agentId), ['c', 'a', 'b']);
  assert.deepStrictEqual(cards[0], { agentId: 'c', agent: 'an agent', initials: 'AA', line: 'working here', jump: null });
  assert.strictEqual(cards[1].line, 'working here · from develop · 9 min');
});

// PR #275 Dexter F4/F7: one rule for the strip and the roster: only an agent that WROTE in the lane counts (wroteIn, or an older
// claim's wroteAt on its worktree). A reader (#81) or a read-only touch never puts a mark on a tab nor a card on a roster.
test('visitorCards: a reader, or an agent that only read here, is no card (writers only)', () => {
  assert.deepStrictEqual(D.visitorCards([claim({ role: 'reader' })], { session: 'LANE', now: NOW }), []);
  assert.deepStrictEqual(D.visitorCards([claim({ wroteAt: undefined })], { session: 'LANE', now: NOW }), []);
  assert.strictEqual(D.visitorCards([claim({ wroteAt: undefined, wroteIn: 'C:/p/feat-x', wroteInAt: NOW - MIN })], { session: 'LANE', now: NOW }).length, 1);
});

test('tabOccupancy (the strip): a mark only for writers, on the lane they last WROTE in; a Read elsewhere never moves it', () => {
  // wrote in feat-x, then read feat-y: the claim's worktree is feat-y, its wroteIn feat-x
  const moved = claim({ worktree: 'C:/p/feat-y', also: ['C:/p/feat-x'], wroteAt: undefined, wroteIn: 'C:/p/feat-x', wroteInAt: NOW - MIN });
  assert.deepStrictEqual(occ([moved]).tags, ['EP'], 'feat-x keeps its mark');
  assert.strictEqual(occ([moved], 'c:/p/feat-y'), null, 'feat-y, only read, gets none');
  const reader = occ([claim({ role: 'reader' })]);
  assert.deepStrictEqual([reader.count, reader.readersOnly], [0, true], 'a #81 reader still reads "reading only", and counts as no writer');
  assert.strictEqual(occ([claim({ wroteAt: undefined })]), null, 'a read-only claim marks nothing');
});

test('tabOccupancy withAlso (the close check) still counts every claim that names the folder, reads included: safety stays broad', () => {
  const reads = [claim({ wroteAt: undefined }), claim({ agentId: 'r', role: 'reader' })];
  assert.strictEqual(occ(reads, 'c:/p/feat-x', { withAlso: true }).tags.length, 2);
});

test('viewPayload: `writing` is the writers whose last write is in this folder (the roster visitors); the develop page gets none (#151)', () => {
  const claims = [
    claim({ agentId: 'w' }),
    claim({ agentId: 'm', worktree: 'C:/p/feat-y', wroteAt: undefined, wroteIn: 'C:/p/feat-x', wroteInAt: NOW - MIN }),
    claim({ agentId: 'r', role: 'reader' }), claim({ agentId: 'o', wroteAt: undefined }),
    claim({ agentId: 'x', worktree: 'C:/p/other' }),
  ];
  const p = D.viewPayload(claims, 'c:/p/feat-x', { keyOf: key });
  assert.deepStrictEqual(p.writing.map(c => c.agentId), ['w', 'm']);
  assert.deepStrictEqual(p.here.map(c => c.agentId), ['w', 'r', 'o'], '`here` (the bar chip, the confirm) is unchanged');
  assert.deepStrictEqual(D.viewPayload(claims, 'c:/p/feat-x', { keyOf: key, develop: true }).writing, []);
});

test('the strip and the roster agree: every writer the strip counts on a lane has a visitor card there, and no other', () => {
  const claims = [
    claim({ agentId: 'w' }), claim({ agentId: 'r', role: 'reader' }), claim({ agentId: 'o', wroteAt: undefined }),
    claim({ agentId: 'm', agent: 'mover', worktree: 'C:/p/feat-y', wroteAt: undefined, wroteIn: 'C:/p/feat-x', wroteInAt: NOW - MIN }),
    claim({ agentId: 'x', agent: 'x', worktree: 'C:/p/other' }),
  ];
  for (const k of ['c:/p/feat-x', 'c:/p/feat-y', 'c:/p/other']) {
    const writers = occ(claims, k) ? occ(claims, k).count : 0;
    assert.strictEqual(D.visitorCards(D.viewPayload(claims, k, { keyOf: key }).writing, { session: 'LANE', now: NOW }).length, writers, k);
  }
});

// PR #275 Miguel Y2: a search filters the visitors by the same rule as the roster's own cards, and only when there is a query.
test('visitorCards: with a search, only the visitors the matcher accepts; with no search (or a blank one) every visitor', () => {
  const claims = [claim({ agentId: 'a', agent: 'electron-pro' }), claim({ agentId: 'b', agent: 'logic-reviewer' })];
  const matches = (agent) => agent.includes('logic');
  assert.deepStrictEqual(D.visitorCards(claims, { session: 'LANE', now: NOW, query: 'logic', matches }).map(c => c.agentId), ['b']);
  assert.deepStrictEqual(D.visitorCards(claims, { session: 'LANE', now: NOW, query: '  ', matches }).map(c => c.agentId), ['a', 'b']);
  assert.deepStrictEqual(D.visitorCards(claims, { session: 'LANE', now: NOW, query: 'logic' }).map(c => c.agentId), ['a', 'b'], 'no matcher: no filter, never "nothing"');
});

// PR #275 Miguel Y1 + Y2 + Y3: which line leads the Active tab, for each branch of renderer.js renderRoster.
test('rosterLead: no own cards: the visitors alone (no "No agents yet" over an agent); a search that hides every visitor says no match', () => {
  assert.strictEqual(D.rosterLead({ ownCount: 0, visitorsShown: 1, visitorsAll: 1 }), null);
  assert.strictEqual(D.rosterLead({ ownCount: 0, searching: true, visitorsShown: 0, visitorsAll: 1 }), 'noMatch');
  assert.strictEqual(D.rosterLead({ ownCount: 0, visitorsShown: 0, visitorsAll: 0 }), 'empty');
});

test('rosterLead: a search that matches no own card still shows the visitors it matches, after the hidden-match note when there is one', () => {
  assert.strictEqual(D.rosterLead({ ownCount: 2, searching: true, shownCount: 0, hiddenMatches: 0, visitorsShown: 1, visitorsAll: 1 }), null);
  assert.strictEqual(D.rosterLead({ ownCount: 2, searching: true, shownCount: 0, hiddenMatches: 1, visitorsShown: 1, visitorsAll: 1 }), 'hiddenNote');
  assert.strictEqual(D.rosterLead({ ownCount: 2, searching: true, shownCount: 0, hiddenMatches: 1, visitorsShown: 0, visitorsAll: 1 }), 'hiddenNote');
  assert.strictEqual(D.rosterLead({ ownCount: 2, searching: true, shownCount: 0, hiddenMatches: 0, visitorsShown: 0, visitorsAll: 1 }), 'noMatch');
});

test('rosterLead: every own agent asleep and hidden never hides a visitor (it is working), and never says "every agent here" over one', () => {
  assert.strictEqual(D.rosterLead({ ownCount: 2, shownCount: 0, visitorsShown: 1, visitorsAll: 1 }), null);
  assert.strictEqual(D.rosterLead({ ownCount: 2, shownCount: 0, visitorsShown: 0, visitorsAll: 0 }), 'asleep');
  assert.strictEqual(D.rosterLead({ ownCount: 2, shownCount: 1, visitorsShown: 1, visitorsAll: 1 }), 'cards');
  assert.strictEqual(D.rosterLead({ ownCount: 2, searching: true, shownCount: 1, visitorsShown: 0, visitorsAll: 1 }), 'cards');
});

test('rosterLead: junk counts are zero, never a confident number', () => {
  assert.strictEqual(D.rosterLead({ ownCount: null, visitorsShown: '1', visitorsAll: NaN }), 'empty');
  assert.strictEqual(D.rosterLead(), 'empty');
});

test('visitorCards: a page that does not know its own session yet still shows the visitor (a claim in this folder is never its own launch)', () => {
  assert.strictEqual(D.visitorCards([claim()], { session: null, now: NOW }).length, 1);
});

test('viewPayload carries wroteAt only for a claim that has one (the Map conflict edge), and nothing new for the rest', () => {
  const base = { agentId: 'a', agent: 'x', worktree: 'C:/w', fromRoot: 'C:/d', lastAt: 1 };
  const out = D.viewPayload([claim({ ...base, wroteAt: 5 }), claim({ ...base, agentId: 'b', wroteAt: undefined })], 'C:/w');
  assert.strictEqual(out.here[0].wroteAt, 5);
  assert.ok(!('wroteAt' in out.here[1]));
});

test('viewPayload: the claims that occupy this tab, and the ones this tab\'s session launched', () => {
  const claims = [
    claim({ agentId: 'in', worktree: 'C:/p/feat-x', fromRoot: 'C:/p/dev' }),
    claim({ agentId: 'out', worktree: 'C:/p/feat-y', fromRoot: 'C:/p/feat-x' }),
    claim({ agentId: 'other', worktree: 'C:/p/feat-z', fromRoot: 'C:/p/feat-z-launcher' }),
  ];
  const v = D.viewPayload(claims, 'c:/p/feat-x', { keyOf: key });
  assert.deepStrictEqual(v.here.map(c => c.agentId), ['in']);
  assert.deepStrictEqual(v.launched.map(c => c.agentId), ['out']);
});

test('viewPayload: only the fields a page draws from cross the bridge', () => {
  const v = D.viewPayload([claim({ hostPid: 4242, hostStartedAt: '1', count: 9, wroteAt: undefined })], 'c:/p/feat-x', { keyOf: key });
  assert.deepStrictEqual(Object.keys(v.here[0]).sort(),
    ['agent', 'agentId', 'also', 'firstAt', 'fromBranch', 'fromRoot', 'lastAt', 'sessionId', 'worktree']);
  const w = D.viewPayload([claim({ hostPid: 4242, wroteIn: 'C:/p/feat-x', wroteInAt: 5 })], 'c:/p/feat-x', { keyOf: key });
  assert.deepStrictEqual(Object.keys(w.writing[0]).sort(),
    ['agent', 'agentId', 'also', 'firstAt', 'fromBranch', 'fromRoot', 'lastAt', 'sessionId', 'worktree', 'wroteAt', 'wroteIn'], 'a writer adds only its write facts');
});

test('viewPayload: nothing to say is empty lists, never undefined', () => {
  assert.deepStrictEqual(D.viewPayload(null, 'x', { keyOf: key }), { here: [], launched: [], writing: [] });
});

test('PROPERTY: initials are 1-2 characters, never empty, whatever the name', () => {
  fc.assert(fc.property(fc.oneof(fc.string(), fc.constant(null), fc.constant(undefined), fc.integer()), (name) => {
    const i = D.initials(name);
    assert.strictEqual(typeof i, 'string');
    const n = Array.from(i).length;
    assert.ok(n >= 1 && n <= 2, JSON.stringify(i));
    return true;
  }), { numRuns: 300 });
});

test('PROPERTY: the tags + more always account for every agent in the hover', () => {
  const agent = fc.record({ agentId: fc.stringMatching(/^[a-z]{1,6}$/), agent: fc.option(fc.stringMatching(/^[a-z-]{1,10}$/), { nil: null }), firstAt: fc.integer({ min: 0, max: NOW }) });
  fc.assert(fc.property(fc.array(agent, { maxLength: 8 }), (as) => {
    const o = occ(as.map(a => claim(a)));
    if (o === null) return as.length === 0;
    assert.strictEqual(o.tags.length + o.more, o.count);
    assert.ok(o.lines.length >= o.count);
    return true;
  }), { numRuns: 200 });
});

// --- the terminal bar's chip (backlog #49 + #52 folded #47's banner into it) ---------------------------

test('chipModel: the agents\' initials, one hover line each, the warning only on the page\'s own turn, and where Jump goes', () => {
  const c = D.chipModel([claim(), claim({ agentId: 'b', agent: 'logic-reviewer', firstAt: NOW })], { now: NOW });
  assert.deepStrictEqual(c.tags, ['EP', 'LR']);
  assert.strictEqual(c.more, 0);
  assert.strictEqual(c.warn, false);
  assert.deepStrictEqual(c.lines, ['electron-pro · from develop · 4 min', 'logic-reviewer · from develop · <1 min']);
  assert.deepStrictEqual(c.jump, { label: 'Jump to develop', root: 'C:/p/dev' });
});

test('chipModel: two writers turns it to the warning colour and says so in the hover', () => {
  const w = D.chipModel([claim()], { now: NOW, turn: 'turn' });
  assert.strictEqual(w.warn, true);
  assert.strictEqual(w.lines[w.lines.length - 1], D.OWN_WRITING);
  for (const turn of ['idle', 'prompt', null, undefined]) {
    const q = D.chipModel([claim()], { now: NOW, turn });
    assert.strictEqual(q.warn, false, String(turn));
    assert.ok(!q.lines.includes(D.OWN_WRITING));
  }
});

test('chipModel: more agents than tags fit are counted, not dropped silently', () => {
  const many = ['a', 'b', 'c', 'd', 'e'].map((n, i) => claim({ agentId: n, agent: `agent-${n}`, firstAt: NOW - i }));
  const c = D.chipModel(many, { now: NOW });
  assert.strictEqual(c.tags.length, D.TAGS_MAX);
  assert.strictEqual(c.more, 5 - D.TAGS_MAX);
  assert.strictEqual(c.lines.length, 5);
});

test('chipModel: nobody here is null (never an empty chip), and no launcher means no Jump', () => {
  for (const none of [[], null, undefined, [null, 3, {}]]) assert.strictEqual(D.chipModel(none, { now: NOW }), null);
  assert.strictEqual(D.chipModel([claim({ fromRoot: '' })], { now: NOW }).jump, null);
});

test('chipModel agrees with the banner on who is here, so the two never tell different stories', () => {
  fc.assert(fc.property(fc.array(fc.record({ agentId: fc.constantFrom('a', 'b', 'c'), agent: fc.constantFrom('electron-pro', 'logic-reviewer', 'x'),
    worktree: fc.constant('C:/p/feat-x'), firstAt: fc.integer({ min: 0, max: NOW }) }), { maxLength: 6 }), fc.constantFrom('turn', 'idle', null), (claims, turn) => {
    const chip = D.chipModel(claims, { now: NOW, turn });
    const banner = D.bannerModel(claims, { now: NOW, turn });
    if (banner === null) return chip === null;
    return chip !== null && chip.warn === banner.warn && JSON.stringify(chip.jump) === JSON.stringify(banner.jump) && chip.lines.length >= 1;
  }));
});

// Dexter F4 (PR #139): the close check counts a folder the agent touched earlier (`also`); the strip still draws only where it works.
test('tabOccupancy: `also` counts only when asked to (the close check), and the strip is unchanged', () => {
  const c = claim({ worktree: 'c:/p/feat-b', also: ['c:/p/feat-x'] });
  assert.strictEqual(occ([c], 'c:/p/feat-x'), null, 'the strip');
  assert.strictEqual(occ([c], 'c:/p/feat-x', { withAlso: true }).count, 1);
  assert.strictEqual(occ([c], 'c:/p/feat-b', { withAlso: true }).count, 1);
  assert.strictEqual(occ([c], 'c:/p/feat-z', { withAlso: true }), null);
  assert.strictEqual(occ([claim({ worktree: 'c:/p/feat-b', also: 'junk' })], 'c:/p/feat-x', { withAlso: true }), null, 'a malformed `also` counts nothing');
});
