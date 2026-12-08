'use strict';
/**
 * app/home-controller.js (plan documentation/PLAN_PROJECT_HUB.md H-PR2): Home's main-side logic with every effect faked. It builds the
 * cards (app/home-model.js) from the record, the cached recents, the windows and the windowless sessions; pushes the page a payload;
 * filters per keystroke with filterCards on the last built list; validates every act from the page; keeps the last good record.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createHomeController, pagePayload, sessionFacts, EMPTY_TEXT, WIRED_ACTIONS, LEAVE_HOLD_MS, LEAVE_HOLD_MAX_MS, KEPT_FACTS_MAX_MS } = require('../app/home-controller');

const keyOf = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').toLowerCase() : null);
const labelOf = (root) => String(root).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const projectOf = (p) => {
  if (typeof p !== 'string' || !p) return null;
  const m = /^(.*?)\\(dev|feat-[^\\]+)(\\.*)?$/i.exec(p);
  return m ? { kind: 'container', root: m[1], dev: `${m[1]}\\dev` } : { kind: 'flat', root: p, dev: p };
};
const flush = () => new Promise((r) => setImmediate(r));

function rig(over = {}) {
  const pushed = [];
  const effects = [];
  const s = {
    record: { projects: [{ root: 'C:\\a', lastOpened: 20 }, { root: 'C:\\b', lastOpened: 10 }], pins: [], removed: [] },
    readFails: false, recents: [], recentsReads: 0, windows: [], windowless: [], windowlessReads: 0, time: 1000,
  };
  const record = {
    readFresh: () => (s.readFails ? null : s.record),
    pin: (root, on) => { effects.push(['pin', root, on]); s.record = { ...s.record, pins: on ? [...s.record.pins, root] : s.record.pins.filter((p) => p !== root) }; return s.record; },
    remove: (root) => { effects.push(['remove', root]); s.record = { ...s.record, removed: [...s.record.removed, root] }; return s.record; },
  };
  const c = createHomeController({
    record,
    readRecents: async () => { s.recentsReads++; return s.recents; },
    windows: () => s.windows,
    windowless: async () => { s.windowlessReads++; return s.windowless; },
    projectOf, exists: () => true, keyOf, labelOf,
    push: (p) => pushed.push(p),
    effects: {
      open: (cwd) => effects.push(['open', cwd]), goTo: (root) => effects.push(['goTo', root]),
      closeWindow: (root) => effects.push(['closeWindow', root]), showInExplorer: (root) => effects.push(['explorer', root]),
      chooseFolder: () => effects.push(['chooseFolder']),
    },
    now: () => s.time,
    clock: () => s.time,
    log: () => {},
    ...over,
  });
  return { c, s, pushed, effects, last: () => pushed[pushed.length - 1] };
}

test('sync builds the cards from the record and pushes the page its payload', () => {
  const t = rig();
  t.c.sync();
  assert.deepStrictEqual(t.last().cards.map((c) => c.key), ['c:\\a', 'c:\\b']);
  assert.deepStrictEqual(t.last().summary, { open: 0, needs: 0, total: 2, shown: 2 });
  assert.strictEqual(t.last().filter, '');
  assert.strictEqual(t.last().empty, null);
  assert.strictEqual(t.last().now, 1000);
});

test('H-PR3: the page gets Stop its sessions (windowless cards only) and New lane', () => {
  const t = rig();
  t.s.windowless = [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\a\\feat-x' }];
  t.c.sync();
  return t.c.refresh({ force: true }).then(() => {
    const a = t.last().cards.find((c) => c.key === 'c:\\a');
    assert.deepStrictEqual(a.actions, ['open', 'stop-sessions', 'pin', 'show-in-explorer', 'new-lane']);
    assert.strictEqual(a.sessions, 2);
    const b = t.last().cards.find((c) => c.key === 'c:\\b');
    assert.ok(!b.actions.includes('stop-sessions'), 'a closed card has no sessions to stop');
    assert.ok(WIRED_ACTIONS.includes('stop-sessions') && WIRED_ACTIONS.includes('new-lane'));
  });
});

function stopRig(report, { askAnswer } = {}) {
  const calls = [];
  const t = rig({ effects: {
    open() {}, goTo() {}, closeWindow() {}, showInExplorer() {}, chooseFolder() {},
    askStop: async (key) => { calls.push(['ask', key]); return askAnswer || { ok: true, token: 'tok', count: 2 }; },
    stopSessions: async (key, token) => {
      calls.push(['stop', key, token]);
      if (report instanceof Error) throw report;
      if (typeof report === 'function') return report();
      return report;
    },
    newLane: async (root, branch) => { calls.push(['lane', root, branch]); return { ok: true, branch }; },
  } });
  t.s.windowless = [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\a\\feat-x' }];
  return { t, calls };
}

test('PR #265 Dexter 3, 5: the ask is main\'s: stop-ask answers the count and a token; a stop with no token stops nothing', async () => {
  const { t, calls } = stopRig({ ok: true, asked: 2, stopped: 2, kept: 0, texts: [] });
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(await t.c.act({ action: 'stop-ask', key: 'c:\\a' }), { ok: true, token: 'tok', count: 2 });
  for (const token of [undefined, '', 5, null]) {
    assert.deepStrictEqual(await t.c.act({ action: 'stop-sessions', key: 'c:\\a', token, confirmed: true }), { ok: false, error: 'a stop needs its question first' });
  }
  assert.deepStrictEqual(calls, [['ask', 'c:\\a']]);
  assert.deepStrictEqual(await t.c.act({ action: 'stop-ask', key: 'c:\\b' }), { ok: false, error: 'that card does not offer stop-sessions' });
});

// PR #267 Dexter 1 / Miguel Y1: the windowless read is shared with the tray (host/shared-read.js), so a forced refresh must SAY it is
// forced: main then never hands it a read that started before the Stop.
test('a forced refresh asks windowless() for a fresh read ({ force: true }); an unforced one does not', async () => {
  const asks = [];
  const t = rig({ windowless: async (opts) => { asks.push(opts); return []; } });
  await t.c.refresh();
  t.s.time += 1;
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(asks, [{ force: false }, { force: true }]);
});

test('after a Stop, the awaited re-read is a forced one: its windowless read is asked fresh', async () => {
  const asks = [];
  const calls = [];
  const rec = rig({
    windowless: async (opts) => { asks.push(opts); return calls.length ? [] : [{ cwd: 'C:\\a\\dev' }]; },
    effects: {
      open() {}, goTo() {}, closeWindow() {}, showInExplorer() {}, chooseFolder() {},
      askStop: async () => ({ ok: true, token: 'tok', count: 1 }),
      stopSessions: async () => { calls.push('stop'); return { ok: true, asked: 1, stopped: 1, kept: 0, texts: [] }; },
      newLane: async () => ({ ok: true }),
    },
  });
  await rec.c.refresh({ force: true });
  asks.length = 0;
  assert.strictEqual((await rec.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' })).ok, true);
  assert.deepStrictEqual(asks, [{ force: true }], 'the one re-read after the stop was asked fresh');
  assert.strictEqual(rec.last().cards.find((c) => c.key === 'c:\\a').state, 'closed');
});

test('an ask main refused (no session now, a stop running) is said; the page gets no token', async () => {
  const { t } = stopRig(null, { askAnswer: { ok: false, error: 'no session of this project runs with no window now' } });
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(await t.c.act({ action: 'stop-ask', key: 'c:\\a' }), { ok: false, error: 'no session of this project runs with no window now' });
  const odd = stopRig(null, { askAnswer: { ok: true, token: 'x', count: 0 } });
  await odd.t.c.refresh({ force: true });
  assert.strictEqual((await odd.t.c.act({ action: 'stop-ask', key: 'c:\\a' })).ok, false, 'a question about no session is no question');
});

test('H8: a stop with its token runs on the card\'s KEY, answers the counts, and awaits a forced refresh before it answers (Miguel G1)', async () => {
  const { t, calls } = stopRig({ ok: true, asked: 2, stopped: 2, kept: 0, texts: [] });
  await t.c.refresh({ force: true });
  const reads = t.s.windowlessReads;
  t.s.windowless = [];
  assert.deepStrictEqual(await t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' }), { ok: true, asked: 2, stopped: 2, kept: 0 });
  assert.deepStrictEqual(calls, [['stop', 'c:\\a', 'tok']]);
  assert.strictEqual(t.s.windowlessReads, reads + 1, 'a forced refresh, already done when the answer came');
  assert.strictEqual(t.last().cards.find((c) => c.key === 'c:\\a').state, 'closed');
});

test('Miguel G1: a stop that threw still reads the cards again before it answers', async () => {
  const { t } = stopRig(new Error('powershell failed'));
  await t.c.refresh({ force: true });
  const reads = t.s.windowlessReads;
  assert.deepStrictEqual(await t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' }), { ok: false, asked: 0, stopped: 0, kept: 0, error: 'powershell failed' });
  assert.strictEqual(t.s.windowlessReads, reads + 1);
});

test('H8: a stop that kept a session says so with its text; a refusal passes through; a shapeless answer is no success', async () => {
  const kept = stopRig({ ok: false, asked: 2, stopped: 1, kept: 1, texts: ['Couldn\'t stop that session: it has a window open.'] });
  await kept.t.c.refresh({ force: true });
  assert.deepStrictEqual(await kept.t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' }),
    { ok: false, asked: 2, stopped: 1, kept: 1, error: 'Couldn\'t stop that session: it has a window open' });
  // PR #265 Dexter R2-1: every reason reaches the card, so its words follow the counts
  const two = stopRig({ ok: false, asked: 3, stopped: 1, kept: 2, texts: ['1 now has a window', '1 is open as a tab now'] });
  await two.t.c.refresh({ force: true });
  assert.deepStrictEqual(await two.t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' }),
    { ok: false, asked: 3, stopped: 1, kept: 2, error: '1 now has a window; 1 is open as a tab now' });
  const refused = stopRig({ ok: false, error: 'the question expired; ask again' });
  await refused.t.c.refresh({ force: true });
  assert.deepStrictEqual(await refused.t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' }), { ok: false, error: 'the question expired; ask again' });
  for (const bad of [null, {}, { asked: 2, stopped: '2', kept: 0 }]) {
    const r = stopRig(bad);
    await r.t.c.refresh({ force: true });
    assert.strictEqual((await r.t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' })).ok, false, JSON.stringify(bad));
  }
});

test('PR #265 Dexter 6 / Miguel Y3: while a stop runs the card offers no Stop, says it is stopping, and a second stop is refused', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { t, calls } = stopRig(async () => { await gate; return { ok: true, asked: 2, stopped: 2, kept: 0, texts: [] }; });
  await t.c.refresh({ force: true });
  const first = t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' });
  await flush();
  const during = t.last().cards.find((c) => c.key === 'c:\\a');
  assert.ok(!during.actions.includes('stop-sessions'), 'no Stop while one runs');
  assert.strictEqual(during.stopping, true);
  assert.deepStrictEqual(await t.c.act({ action: 'stop-sessions', key: 'c:\\a', token: 'tok' }), { ok: false, error: 'a stop is already running for this project' });
  assert.deepStrictEqual(await t.c.act({ action: 'stop-ask', key: 'c:\\a' }), { ok: false, error: 'a stop is already running for this project' });
  release();
  assert.strictEqual((await first).ok, true);
  assert.strictEqual(calls.filter((c) => c[0] === 'stop').length, 1);
  assert.strictEqual(t.last().cards.find((c) => c.key === 'c:\\a').stopping, undefined);
});

test('New lane: a bad branch name or a bare type is refused before any call; a good one runs on the card\'s root', async () => {
  const { t, calls } = stopRig(null);
  t.c.sync();
  for (const branch of [undefined, '', '  ', '-x', 'feat/a b', 'feat/"x"', 'feat/', 'refactor/']) {
    const r = await t.c.act({ action: 'new-lane', key: 'c:\\b', branch });
    assert.strictEqual(r.ok, false, JSON.stringify(branch));
    assert.strictEqual(typeof r.error, 'string');
  }
  assert.deepStrictEqual(await t.c.act({ action: 'new-lane', key: 'c:\\b', branch: 'feat/' }), { ok: false, error: 'type a name after the branch type' });
  assert.deepStrictEqual(await t.c.act({ action: 'new-lane', key: 'c:\\b', branch: ' feat/x ' }), { ok: true, branch: 'feat/x' });
  assert.deepStrictEqual(calls, [['lane', 'C:\\b', 'feat/x']]);
  assert.deepStrictEqual(await t.c.act({ action: 'new-lane', key: 'c:\\b', branch: `feat/${'x'.repeat(200)}` }), { ok: false, error: 'a branch name is at most 120 characters' });
});

test('New lane: a create that failed answers its error word for word; a throw is an error; a made lane with a failed setup says made', async () => {
  const t = rig({ effects: { open() {}, goTo() {}, closeWindow() {}, showInExplorer() {}, chooseFolder() {}, askStop: async () => null, stopSessions: async () => null,
    newLane: async (root, branch) => {
      if (branch === 'feat/boom') throw new Error('the window did not start');
      if (branch === 'feat/half') return { ok: false, made: true, branch, error: 'its setup failed: npm ci failed' };
      return { ok: false, error: 'demo has no prefix: use feat/.' };
    } } });
  t.c.sync();
  assert.deepStrictEqual(await t.c.act({ action: 'new-lane', key: 'c:\\b', branch: 'demo' }), { ok: false, error: 'demo has no prefix: use feat/.' });
  assert.deepStrictEqual(await t.c.act({ action: 'new-lane', key: 'c:\\b', branch: 'feat/boom' }), { ok: false, error: 'the window did not start' });
  assert.deepStrictEqual(await t.c.act({ action: 'new-lane', key: 'c:\\b', branch: 'feat/half' }),
    { ok: false, made: true, branch: 'feat/half', error: 'its setup failed: npm ci failed' });
});

test('Dexter 5: a read that fails just now keeps the last good record, so the pins and the order do not flip', () => {
  const t = rig();
  t.s.record = { ...t.s.record, pins: ['C:\\b'] };
  t.c.sync();
  assert.deepStrictEqual(t.last().cards.map((c) => [c.key, c.pinned]), [['c:\\b', true], ['c:\\a', false]]);
  t.s.readFails = true;
  t.c.sync();
  assert.deepStrictEqual(t.last().cards.map((c) => [c.key, c.pinned]), [['c:\\b', true], ['c:\\a', false]]);
});

test('a read that fails before any good read shows the empty record (nothing to keep)', () => {
  const t = rig();
  t.s.readFails = true;
  t.c.sync();
  assert.deepStrictEqual(t.last().cards, []);
});

test('filter per keystroke: filterCards on the last built list, with no rebuild (no record read, no recents read)', () => {
  let reads = 0;
  const record = { projects: [{ root: 'C:\\a', lastOpened: 20 }, { root: 'C:\\b', lastOpened: 10 }], pins: [], removed: [] };
  const t2 = rig({ record: { readFresh: () => { reads++; return record; }, pin() {}, remove() {} } });
  t2.c.sync();
  const before = reads;
  t2.c.act({ action: 'filter', text: 'B' });
  assert.strictEqual(reads, before, 'no rebuild');
  assert.deepStrictEqual(t2.last().cards.map((c) => c.key), ['c:\\b']);
  assert.deepStrictEqual(t2.last().summary, { open: 0, needs: 0, total: 2, shown: 1 });
  assert.strictEqual(t2.last().filter, 'B');
  t2.c.sync();
  assert.deepStrictEqual(t2.last().cards.map((c) => c.key), ['c:\\b'], 'a rebuild keeps the filter');
});

test('a filter that is not text, or over 200 characters, is refused and changes nothing', () => {
  const t = rig();
  t.c.sync();
  const n = t.pushed.length;
  assert.deepStrictEqual(t.c.act({ action: 'filter', text: 5 }), { ok: false, error: 'a filter is text' });
  assert.deepStrictEqual(t.c.act({ action: 'filter', text: 'x'.repeat(201) }), { ok: false, error: 'a filter is text' });
  assert.strictEqual(t.pushed.length, n);
});

test('the empty state: no project at all, and no project matching the filter, each say so', () => {
  assert.strictEqual(EMPTY_TEXT, 'No projects yet. Choose a folder to open one.');
  assert.strictEqual(pagePayload({ cards: [], summary: { open: 0, needs: 0, total: 0, shown: 0 } }, '', 1).empty, EMPTY_TEXT);
  const some = { cards: [{ key: 'k', label: 'viral', root: 'C:\\viral', roots: ['C:\\viral'], actions: ['open'] }], summary: { open: 0, needs: 0, total: 1, shown: 1 } };
  assert.strictEqual(pagePayload(some, 'zz', 1).empty, 'No project matches "zz".');
  assert.strictEqual(pagePayload(some, 'vir', 1).empty, null);
});

test('acts on a card: each wired action runs its one effect on the card\'s root', () => {
  const t = rig();
  t.s.windows = [{ root: 'C:\\a', label: 'a', tabs: 1, needs: 0, lanes: [{ key: 'c:\\a\\dev', label: 'dev', path: 'C:\\a\\dev', needs: false }] }];
  t.c.sync();
  assert.deepStrictEqual(t.c.act({ action: 'go-to', key: 'c:\\a' }), { ok: true });
  assert.deepStrictEqual(t.c.act({ action: 'close-window', key: 'c:\\a' }), { ok: true });
  assert.deepStrictEqual(t.c.act({ action: 'show-in-explorer', key: 'c:\\a' }), { ok: true });
  assert.deepStrictEqual(t.c.act({ action: 'open', key: 'c:\\b' }), { ok: true });
  assert.deepStrictEqual(t.c.act({ action: 'lane', key: 'c:\\a', lane: 'C:\\a\\dev' }), { ok: true });
  assert.deepStrictEqual(t.c.act({ action: 'choose-folder' }), { ok: true });
  assert.deepStrictEqual(t.effects, [['goTo', 'C:\\a'], ['closeWindow', 'C:\\a'], ['explorer', 'C:\\a'], ['open', 'C:\\b'], ['open', 'C:\\a\\dev'], ['chooseFolder']]);
});

test('pin, unpin and remove edit the record by the card\'s root and push a fresh build', () => {
  const t = rig();
  t.c.sync();
  t.c.act({ action: 'pin', key: 'c:\\b' });
  assert.deepStrictEqual(t.last().cards.map((c) => [c.key, c.pinned]), [['c:\\b', true], ['c:\\a', false]]);
  t.c.act({ action: 'unpin', key: 'c:\\b' });
  t.c.act({ action: 'remove', key: 'c:\\a' });
  assert.deepStrictEqual(t.effects, [['pin', 'C:\\b', true], ['pin', 'C:\\b', false], ['remove', 'C:\\a']]);
  assert.deepStrictEqual(t.last().cards.map((c) => c.key), ['c:\\b']);
});

test('every act is validated: an unknown key, an action the card does not offer, an unknown lane, a bad message', () => {
  const t = rig();
  t.c.sync();
  assert.deepStrictEqual(t.c.act({ action: 'open', key: 'c:\\nope' }), { ok: false, error: 'no such card' });
  assert.deepStrictEqual(t.c.act({ action: 'go-to', key: 'c:\\a' }), { ok: false, error: 'that card does not offer go-to' });
  assert.deepStrictEqual(t.c.act({ action: 'stop-sessions', key: 'c:\\a' }), { ok: false, error: 'that card does not offer stop-sessions' });
  assert.deepStrictEqual(t.c.act({ action: 'lane', key: 'c:\\a', lane: 'C:\\elsewhere' }), { ok: false, error: 'no such lane' });
  for (const bad of [null, 'open', [], { action: 7 }, { action: 'open' }]) assert.strictEqual(t.c.act(bad).ok, false, JSON.stringify(bad));
  assert.deepStrictEqual(t.effects, []);
});

test('a key is checked against ALL the cards, not only the ones the filter shows', () => {
  const t = rig();
  t.c.sync();
  t.c.act({ action: 'filter', text: 'a' });
  assert.deepStrictEqual(t.c.act({ action: 'open', key: 'c:\\b' }), { ok: true });
});

test('an effect that throws answers ok: false with its message; the controller goes on', () => {
  const t = rig({ effects: { open: () => { throw new Error('gone'); }, goTo() {}, closeWindow() {}, showInExplorer() {}, chooseFolder() {} } });
  t.c.sync();
  assert.deepStrictEqual(t.c.act({ action: 'open', key: 'c:\\a' }), { ok: false, error: 'gone' });
  assert.deepStrictEqual(t.c.act({ action: 'filter', text: '' }), { ok: true });
});

test('refresh reads the recents and the windowless sessions at most once a minute unless forced (Miguel G2: no powershell every 30 s); then it pushes', async () => {
  const t = rig();
  t.s.recents = [{ path: 'C:\\z\\dev', approximate: false, lastUsed: 99 }];
  await t.c.refresh({ force: true });
  assert.strictEqual(t.s.recentsReads, 1);
  assert.deepStrictEqual(t.last().cards.map((c) => c.key), ['c:\\z', 'c:\\a', 'c:\\b']);
  t.s.time += 30_000;
  const n = t.pushed.length;
  await t.c.refresh();
  assert.strictEqual(t.s.recentsReads, 1, 'fresh enough');
  assert.strictEqual(t.s.windowlessReads, 1, 'fresh enough: no powershell');
  assert.strictEqual(t.pushed.length, n + 1, 'it still pushes');
  t.s.time += 31_000;
  await t.c.refresh();
  assert.strictEqual(t.s.recentsReads, 2);
  assert.strictEqual(t.s.windowlessReads, 2);
});

test('PR #263 Miguel Y1: syncSoon (the strip push) coalesces: two pushes in one turn build once, and a card that needs you shows it', async () => {
  const deferred = [];
  let reads = 0;
  const record = { projects: [{ root: 'C:\\a', lastOpened: 20 }], pins: [], removed: [] };
  const t = rig({ defer: (fn) => deferred.push(fn), record: { readFresh: () => { reads++; return record; }, pin() {}, remove() {} } });
  t.s.windows = [{ root: 'C:\\a', label: 'a', tabs: 2, needs: 0, lanes: [] }];
  t.c.syncSoon();
  t.s.windows = [{ root: 'C:\\a', label: 'a', tabs: 2, needs: 1, lanes: [] }];
  t.c.syncSoon();
  assert.strictEqual(deferred.length, 1, 'one sync queued');
  assert.strictEqual(reads, 0, 'nothing built yet');
  deferred.shift()();
  assert.strictEqual(reads, 1);
  assert.strictEqual(t.last().cards[0].needs, 1);
  assert.deepStrictEqual(t.last().summary.needs, 1);
  t.c.syncSoon();
  assert.strictEqual(deferred.length, 1, 'a later push queues again');
});

test('PR #263 Miguel Y2: onSourcesChanged runs when a refresh read different lists, or was forced; never on the same lists', async () => {
  let changed = 0;
  const t = rig({ onSourcesChanged: () => { changed++; } });
  t.s.recents = [{ path: 'C:\\z', approximate: false, lastUsed: 99 }];
  await t.c.refresh({ force: true });
  assert.strictEqual(changed, 1, 'forced');
  t.s.time += 61_000;
  await t.c.refresh();
  assert.strictEqual(changed, 1, 'the same lists: the cached disk facts stay');
  t.s.time += 61_000;
  t.s.windowless = [{ cwd: 'C:\\w' }];
  await t.c.refresh();
  assert.strictEqual(changed, 2, 'a windowless session appeared');
});

test('PR #263 Miguel G3: a forced refresh asked while an unforced one is in flight is not lost: it runs after it', async () => {
  const t = rig();
  await t.c.refresh({ force: true });
  t.s.time += 1000;                                 // fresh: the unforced refresh reads no recents
  const a = t.c.refresh();
  const b = t.c.refresh({ force: true });
  await Promise.all([a, b]);
  assert.strictEqual(t.s.recentsReads, 2, 'the forced read ran');
  const c = t.c.refresh({ force: true });
  const d = t.c.refresh({ force: true });
  await Promise.all([c, d]);
  assert.strictEqual(t.s.recentsReads, 3, 'a forced one in flight is shared by another forced one');
});

test('PR #263 Miguel Y3: a pin or remove the record refused answers ok: false and says so; nothing is reported done', () => {
  const t = rig({ record: { readFresh: () => ({ projects: [{ root: 'C:\\a', lastOpened: 20 }], pins: [], removed: [] }), pin: () => null, remove: () => null } });
  t.c.sync();
  assert.deepStrictEqual(t.c.act({ action: 'pin', key: 'c:\\a' }), { ok: false, error: 'the record was not written' });
  assert.deepStrictEqual(t.c.act({ action: 'remove', key: 'c:\\a' }), { ok: false, error: 'the record was not written' });
});

test('PR #263 Dexter 1: closed() resets the filter, so a Home made again shows every card under an empty filter box', () => {
  const t = rig();
  t.c.sync();
  t.c.act({ action: 'filter', text: 'zz' });
  assert.strictEqual(t.last().empty, 'No project matches "zz".');
  t.c.closed();
  const m = t.c.model();
  assert.strictEqual(m.filter, '');
  assert.deepStrictEqual(m.cards.map((c) => c.key), ['c:\\a', 'c:\\b']);
  assert.strictEqual(m.empty, null);
});

test('PR #263 Miguel G8: a lane matches its card\'s lane by the exact path main sent; page input is never normalised', () => {
  const seen = [];
  const t = rig({ keyOf: (p) => { seen.push(p); return keyOf(p); } });
  t.s.windows = [{ root: 'C:\\a', label: 'a', tabs: 1, needs: 0, lanes: [{ key: 'c:\\a\\dev', label: 'dev', path: 'C:\\a\\dev', needs: false }] }];
  t.c.sync();
  seen.length = 0;
  assert.deepStrictEqual(t.c.act({ action: 'lane', key: 'c:\\a', lane: 'c:\\A\\DEV' }), { ok: false, error: 'no such lane' });
  assert.ok(!seen.includes('c:\\A\\DEV'), 'no keyOf on the page\'s string');
  assert.deepStrictEqual(t.c.act({ action: 'lane', key: 'c:\\a', lane: 'C:\\a\\dev' }), { ok: true });
});

test('PR #263 Dexter 8: windowFacts leaves out a registered window whose BrowserWindow is gone, so its card offers Open', () => {
  const { windowFacts } = require('../app/home-controller');
  const tabs = [{ key: 'k1', cwd: 'C:\\a\\dev', branch: 'dev' }, { key: 'k2', cwd: 'C:\\a\\feat-x', branch: 'feat/x' }, { key: 's', cwd: 'C:\\a', side: true }];
  const pw = (root, win) => ({ root, label: root, win, tabShell: { snapshot: () => ({ tabs }) } });
  const alive = { isDestroyed: () => false };
  const dead = { isDestroyed: () => true };
  const facts = windowFacts([pw('C:\\a', alive), pw('C:\\b', dead), pw('C:\\c', null)], () => ['k2']);
  assert.deepStrictEqual(facts, [{ root: 'C:\\a', label: 'C:\\a', tabs: 3, needs: 1, lanes: [
    { key: 'k1', label: 'dev', path: 'C:\\a\\dev', needs: false }, { key: 'k2', label: 'feat/x', path: 'C:\\a\\feat-x', needs: true }] }]);
  const t = rig();
  t.s.windows = facts;
  t.c.sync();
  assert.deepStrictEqual(t.last().cards.find((c) => c.key === 'c:\\b').actions.includes('open'), true);
});

test('a recents read that fails (null) keeps the last list; a windowless read that throws keeps the last one', async () => {
  let calls = 0;
  const t = rig({ windowless: async () => { calls++; if (calls > 1) throw new Error('powershell'); return [{ cwd: 'C:\\w' }]; } });
  t.s.recents = [{ path: 'C:\\z', approximate: false, lastUsed: 99 }];
  await t.c.refresh({ force: true });
  t.s.recents = null;
  await t.c.refresh({ force: true });
  assert.strictEqual(calls, 2);
  assert.deepStrictEqual(t.last().cards.map((c) => c.key).sort(), ['c:\\a', 'c:\\b', 'c:\\w', 'c:\\z']);
});

test('two refreshes at once read once each source (a refresh in flight is shared)', async () => {
  const t = rig();
  await Promise.all([t.c.refresh({ force: true }), t.c.refresh({ force: true })]);
  assert.strictEqual(t.s.recentsReads, 1);
  assert.strictEqual(t.s.windowlessReads, 1);
});

test('before any push the page asks: model() answers the last payload, or the build from now', async () => {
  const t = rig();
  assert.deepStrictEqual(t.c.model().cards.map((c) => c.key), ['c:\\a', 'c:\\b']);
  await flush();
});

// ---- O1: "Open now" (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md): main keeps the entry order from build to build ------------------

const win = (root) => ({ root, label: root.split('\\').pop(), tabs: 1, needs: 0, lanes: [] });
const openKeys = (p) => p.cards.filter((c) => c.section === 'open').map((c) => c.key);

test('O1: the page gets each card\'s section; Open now keeps its order of entry whatever order the windows are listed in', () => {
  const t = rig();
  t.s.record = { projects: [{ root: 'C:\\a', lastOpened: 20 }, { root: 'C:\\b', lastOpened: 10 }, { root: 'C:\\c', lastOpened: 5 }], pins: ['C:\\c'], removed: [] };
  t.s.windows = [win('C:\\b')];
  t.c.sync();
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\b', 'c:\\a'], 'a joins the end');
  t.s.windows = [win('C:\\c'), win('C:\\a'), win('C:\\b')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\b', 'c:\\a', 'c:\\c'], 'a pinned card that opens joins the end too');
  assert.deepStrictEqual(t.last().cards.map((c) => c.section), ['open', 'open', 'open']);
  t.s.windows = [win('C:\\c'), win('C:\\b')];
  t.c.sync();
  assert.deepStrictEqual(t.last().cards.map((c) => [c.key, c.section, c.state]), [['c:\\b', 'open', 'open'], ['c:\\a', 'open', 'closed'], ['c:\\c', 'open', 'open']],
    'a\'s window closed: it is held in its slot until the sessions are read');
});

test('O1: the filter never changes the kept order (the order is built from every card, not the shown ones)', () => {
  const t = rig();
  t.s.windows = [win('C:\\a')];
  t.c.sync();
  t.c.act({ action: 'filter', text: 'b' });
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  t.c.act({ action: 'filter', text: '' });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b']);
});

// A host lists itself windowless 3 to over 10 s after its window went: the card stays in its slot, closed, while main reads the
// sessions every LEAVE_HOLD_MS. The read answers { windowless, running } (running: every host, with a window or not).
function holdRig(over = {}) {
  const timers = [];
  const deferred = [];
  const t = rig({ defer: (fn) => deferred.push(fn), later: (ms, fn) => timers.push([ms, fn]), ...over });
  t.s.record = { projects: [{ root: 'C:\\a', lastOpened: 1 }, { root: 'C:\\b', lastOpened: 1 }, { root: 'C:\\c', lastOpened: 1 }], pins: [], removed: [] };
  t.s.windowless = { windowless: [], running: [], told: true };
  return { ...t, timers, deferred };
}
const stateOf = (p, key) => p.cards.find((c) => c.key === key).state;
const tick = async (t, ms) => {
  t.s.time += ms;
  const due = t.timers.splice(0);
  for (const [, fn] of due) fn();
  await flush(); await flush();
};
// a, b and c open; then b's window closes
async function closeB(t, running = [{ cwd: 'C:\\b\\dev' }]) {
  await t.c.refresh({ force: true });
  t.s.windows = [win('C:\\a'), win('C:\\b'), win('C:\\c')];
  t.c.sync();
  t.s.time += 1;
  t.s.windows = [win('C:\\a'), win('C:\\c')];
  t.s.windowless = { windowless: [], running, told: true };
  t.c.sync();
}

test('O1: a window that closed stays in its Open now slot, closed, from the very build that saw it go; one read is queued, none at once', async () => {
  const t = holdRig();
  await closeB(t);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b', 'c:\\c']);
  assert.strictEqual(stateOf(t.last(), 'c:\\b'), 'closed');
  assert.deepStrictEqual(t.timers.map(([ms]) => ms), [LEAVE_HOLD_MS]);
  assert.strictEqual(LEAVE_HOLD_MS, 10_000);
  assert.strictEqual(t.deferred.length, 0, 'no read at once');
  t.c.sync();
  t.c.sync();
  assert.strictEqual(t.timers.length, 1, 'one queued read, however many builds');
});

test('O1: its host still runs with a window count not yet 0: held, and read again every LEAVE_HOLD_MS until it lists windowless', async () => {
  const t = holdRig();
  await closeB(t);
  const reads = t.s.windowlessReads;
  await tick(t, LEAVE_HOLD_MS);
  assert.strictEqual(t.s.windowlessReads, reads + 1, 'read (the sessions were fresh by the clock)');
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b', 'c:\\c'], 'b runs on, not windowless yet: still held');
  assert.strictEqual(t.timers.length, 1, 'read again later');
  t.s.windowless = { windowless: [{ cwd: 'C:\\b\\dev' }], running: [{ cwd: 'C:\\b\\dev' }], told: true };
  await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b', 'c:\\c'], 'b runs on windowless, in its own slot');
  assert.strictEqual(stateOf(t.last(), 'c:\\b'), 'windowless');
  assert.strictEqual(t.timers.length, 0, 'nothing held: no read queued');
});

test('O1: the hold\'s timer reads nothing while a read is in flight (that read settles the card; its build queues the next timer)', async () => {
  const t = holdRig();
  await closeB(t);
  t.s.time += LEAVE_HOLD_MS;
  t.s.windowless = { windowless: [{ cwd: 'C:\\b\\dev' }], running: [{ cwd: 'C:\\b\\dev' }], told: true };
  const before = t.s.windowlessReads;
  const forced = t.c.refresh({ force: true });        // Home shown: a read in flight when the timer fires
  for (const [, fn] of t.timers.splice(0)) fn();
  await forced;
  for (let i = 0; i < 6; i++) await flush();
  assert.strictEqual(t.s.windowlessReads - before, 1, 'one read, not a second one chained after it');
  assert.strictEqual(stateOf(t.last(), 'c:\\b'), 'windowless');
  // the timer that met the read in flight was queued again; with nothing held it now reads nothing
  const after = t.s.windowlessReads;
  for (const [, fn] of t.timers.splice(0)) fn();
  for (let i = 0; i < 4; i++) await flush();
  assert.strictEqual(t.s.windowlessReads, after, 'settled: no further read');
  assert.strictEqual(t.timers.length, 0, 'settled: nothing queued');
});

test('Dexter R2-1: a doubt never hides a PROVEN row: a held card whose lane is proven windowless is windowless, in its slot, past the cap', async () => {
  const t = holdRig();
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  t.s.time += 1;
  t.s.windows = [win('C:\\b')];
  t.c.sync();                                        // a is held
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b']);
  // Raider's 7787.json: a doubt about a dead pid in a's dev folder, next to a's lane host proven windowless
  t.s.windowless = { windowless: [{ cwd: 'C:\\a\\feat-x' }], running: [{ cwd: 'C:\\a\\feat-x' }], unknown: [{ cwd: 'C:\\a\\dev' }], told: true };
  await tick(t, LEAVE_HOLD_MS);
  const a = t.last().cards.find((c) => c.key === 'c:\\a');
  assert.deepStrictEqual([a.state, a.sessions], ['windowless', 1]);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b'], 'in its own slot');
  for (let ms = 0; ms <= LEAVE_HOLD_MAX_MS; ms += LEAVE_HOLD_MS) await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b'], 'still there after the hold cap: it is live, not held');
  assert.strictEqual(stateOf(t.last(), 'c:\\a'), 'windowless');
});

test('Dexter R2-2: a doubted project keeps its last proven rows KEPT_FACTS_MAX_MS (5 min) after the read that proved them, then follows the read', async () => {
  const t = holdRig();
  t.s.windowless = { windowless: [{ cwd: 'C:\\a\\dev' }], running: [{ cwd: 'C:\\a\\dev' }], unknown: [], told: true };
  await t.c.refresh({ force: true });
  assert.strictEqual(stateOf(t.last(), 'c:\\a'), 'windowless');
  assert.strictEqual(KEPT_FACTS_MAX_MS, 5 * 60_000);
  // its host died and a protected process took its pid: every read now doubts a\dev and proves no row of a
  t.s.windowless = { windowless: [], running: [], unknown: [{ cwd: 'C:\\a\\dev' }], told: true };
  t.s.time += KEPT_FACTS_MAX_MS - 1;
  await t.c.refresh({ force: true });
  assert.strictEqual(stateOf(t.last(), 'c:\\a'), 'windowless', 'within the limit: the last facts stand');
  t.s.time += 1;
  await t.c.refresh({ force: true });
  assert.strictEqual(stateOf(t.last(), 'c:\\a'), 'closed', 'past it: a follows the read (no session), so Stop and Remove work again');
  assert.deepStrictEqual(openKeys(t.last()), []);
});

test('Dexter R2-3: a doubt that names no folder tells nothing about ANY card: every card follows the read (Stop\'s rule)', async () => {
  const modelOf = (l) => ({ items: l.rows.map((row) => ({ row })) });
  const windowlessOf = (m) => m.items.filter((it) => it.row.windows === 0);
  const t = holdRig({ windowless: async () => t.s.answer });
  t.s.answer = sessionFacts({ rows: [{ cwd: 'C:\\b\\dev', windows: 0 }], verified: true, doubts: [] }, modelOf, windowlessOf);
  await t.c.refresh({ force: true });
  assert.strictEqual(stateOf(t.last(), 'c:\\b'), 'windowless');
  // an unreadable host file (a deny ACL) on every read: { install, cwd: null, file }
  t.s.answer = sessionFacts({ rows: [{ cwd: 'C:\\c\\dev', windows: 0 }], verified: false, doubts: [{ install: 'X', cwd: null, file: 'X\\.harness\\hosts\\1.json' }] }, modelOf, windowlessOf);
  await t.c.refresh({ force: true });
  assert.strictEqual(stateOf(t.last(), 'c:\\b'), 'closed', 'b ended: it follows the read');
  assert.strictEqual(stateOf(t.last(), 'c:\\c'), 'windowless', 'c started: it shows');
});

test('Miguel Y4: while a card is held, every sessions read asks a FRESH one (never a shared read that started before the close)', async () => {
  const asks = [];
  const t = holdRig();
  t.c = createHomeController({
    record: { readFresh: () => t.s.record, pin() {}, remove() {} }, readRecents: async () => [],
    windows: () => t.s.windows, windowless: async (opts) => { asks.push(opts); t.s.windowlessReads++; return t.s.windowless; },
    projectOf, exists: () => true, keyOf, labelOf, push: (p) => t.pushed.push(p), now: () => t.s.time, log: () => {},
    defer: () => {}, later: (ms, fn) => t.timers.push([ms, fn]), effects: {},
  });
  t.s.time += 61_000;
  await t.c.refresh();                               // nothing held: a stale read may share one in flight
  assert.deepStrictEqual(asks.pop(), { force: false });
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  t.s.time += 1;
  t.s.windows = [win('C:\\a')];
  t.c.sync();                                        // b is held
  await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(asks.pop(), { force: true }, 'the hold read starts after the close, so its start is the data\'s start');
});

test('Dexter 3: the hold read waits while a Stop\'s own read runs (an ask or a stop), and follows after it', async () => {
  let answerAsk = null;
  const t = holdRig();
  t.c = createHomeController({
    record: { readFresh: () => t.s.record, pin() {}, remove() {} }, readRecents: async () => [],
    windows: () => t.s.windows, windowless: async () => { t.s.windowlessReads++; return t.s.windowless; },
    projectOf, exists: () => true, keyOf, labelOf, push: (p) => t.pushed.push(p), now: () => t.s.time, log: () => {},
    defer: () => {}, later: (ms, fn) => t.timers.push([ms, fn]),
    effects: { askStop: () => new Promise((r) => { answerAsk = r; }) },
  });
  t.s.windowless = { windowless: [{ cwd: 'C:\\a\\dev' }], running: [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\b\\dev' }], told: true };
  await t.c.refresh({ force: true });
  t.s.windows = [win('C:\\b')];
  t.c.sync();
  t.s.time += 1;
  t.s.windows = [];
  t.c.sync();                                        // b is held
  const asking = t.c.act({ action: 'stop-ask', key: 'c:\\a' });
  const before = t.s.windowlessReads;
  await tick(t, LEAVE_HOLD_MS);
  assert.strictEqual(t.s.windowlessReads, before, 'no hold read while the ask reads the hosts');
  assert.strictEqual(t.timers.length, 1, 'queued again');
  answerAsk({ ok: true, token: 'tok', count: 1 });
  await asking;
  await tick(t, LEAVE_HOLD_MS);
  assert.strictEqual(t.s.windowlessReads, before + 1, 'the hold read follows after it');
});

test('Dexter 5: Remove on a held card drops its slot: if its session then lists windowless, it joins the END', async () => {
  const t = holdRig();
  await closeB(t);
  assert.deepStrictEqual(t.c.act({ action: 'remove', key: 'c:\\b' }), { ok: true });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\c']);
  t.s.windowless = { windowless: [{ cwd: 'C:\\b\\dev' }], running: [{ cwd: 'C:\\b\\dev' }], told: true };
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\c', 'c:\\b'], 'a new entry, at the end: c does not move');
});

test('Dexter 1: an unverified read changes no card\'s place and lets no hold go; the next verified read keeps every slot', async () => {
  const t = holdRig();
  t.s.record = { projects: ['a', 'b', 'c', 'd'].map((k) => ({ root: `C:\\${k}`, lastOpened: 1 })), pins: [], removed: [] };
  t.s.windows = [win('C:\\d')];
  t.s.windowless = { windowless: [{ cwd: 'C:\\b\\dev' }], running: [{ cwd: 'C:\\b\\dev' }, { cwd: 'C:\\d\\dev' }], told: true };
  await t.c.refresh({ force: true });
  t.s.time += 1;
  t.s.windowless = { windowless: [{ cwd: 'C:\\b\\dev' }, { cwd: 'C:\\c\\dev' }], running: [{ cwd: 'C:\\b\\dev' }, { cwd: 'C:\\c\\dev' }, { cwd: 'C:\\d\\dev' }], told: true };
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\d', 'c:\\b', 'c:\\c']);
  t.s.time += 1;
  t.s.windows = [];
  t.c.sync();                                          // d's window closes: d is held
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\d', 'c:\\b', 'c:\\c']);
  t.s.time += LEAVE_HOLD_MS;
  t.s.windowless = { windowless: [], running: [], told: false };   // an OS timeout: host/background-hosts.js answers rows [] unverified
  await tick(t, 0);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\d', 'c:\\b', 'c:\\c'], 'not told: nothing moves, nothing is let go');
  assert.strictEqual(stateOf(t.last(), 'c:\\b'), 'windowless', 'the last verified facts stand');
  t.s.windowless = { windowless: [{ cwd: 'C:\\b\\dev' }, { cwd: 'C:\\c\\dev' }, { cwd: 'C:\\d\\dev' }], running: [{ cwd: 'C:\\b\\dev' }, { cwd: 'C:\\c\\dev' }, { cwd: 'C:\\d\\dev' }], told: true };
  await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\d', 'c:\\b', 'c:\\c'], 'd runs on windowless, in its own slot');
});

test('Dexter 1: sessionFacts: a doubt or an unread window count makes ITS project unknown; a doubt naming no folder tells nothing', () => {
  const list = (rows, verified = true, doubts = []) => ({ rows, verified, doubts });
  const modelOf = (l) => ({ items: l.rows.map((row) => ({ row })) });
  const windowlessOf = (m) => m.items.filter((it) => it.row.windows === 0);
  const facts = (l) => sessionFacts(l, modelOf, windowlessOf);
  assert.deepStrictEqual(facts(list([{ cwd: 'C:\\a', windows: 0 }, { cwd: 'C:\\b', windows: 1 }])),
    { windowless: [{ cwd: 'C:\\a' }], running: [{ cwd: 'C:\\a' }, { cwd: 'C:\\b' }], unknown: [], told: true });
  // measured on Raider: every read carried one doubt about another install's host, so "unverified = nothing" froze Home
  assert.deepStrictEqual(facts(list([{ cwd: 'C:\\a', windows: 0 }], false, [{ install: 'X', cwd: 'C:\\z\\dev' }])),
    { windowless: [{ cwd: 'C:\\a' }], running: [{ cwd: 'C:\\a' }], unknown: [{ cwd: 'C:\\z\\dev' }], told: true }, 'the doubt is about z only');
  assert.deepStrictEqual(facts(list([], false, [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\b\\dev' }])).unknown, [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\b\\dev' }],
    'an OS timeout (startTimes null): every claim is a doubt, so every project is unknown');
  // Dexter R2-3: a doubt that names no folder tells nothing about ANY card (Stop's rule): every card follows the read
  assert.deepStrictEqual(facts(list([{ cwd: 'C:\a', windows: 0 }], false, [{ cwd: null, file: 'x.json' }])),
    { windowless: [{ cwd: 'C:\a' }], running: [{ cwd: 'C:\a' }], unknown: [], told: true }, 'a doubt that names no folder');
  assert.strictEqual(facts(list([], false)).told, true, 'unverified with no doubt named: the rows as read');
  assert.deepStrictEqual(facts(list([{ cwd: 'C:\\a', windows: null }])),
    { windowless: [], running: [{ cwd: 'C:\\a' }], unknown: [{ cwd: 'C:\\a' }], told: true }, 'a window count that timed out (null is never 0)');
  assert.strictEqual(facts(null).told, false);
});

test('Dexter 1: a project the read is unsure of keeps its last facts; the other cards still follow the read', async () => {
  const t = holdRig();
  t.s.windowless = { windowless: [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\b\\dev' }], running: [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\b\\dev' }], unknown: [], told: true };
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b']);
  t.s.windowless = { windowless: [{ cwd: 'C:\\c\\dev' }], running: [{ cwd: 'C:\\c\\dev' }], unknown: [{ cwd: 'C:\\a\\dev' }], told: true };
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\c'], 'a unknown: kept windowless; b ended; c joins the end');
  assert.strictEqual(stateOf(t.last(), 'c:\\a'), 'windowless');
});

test('O1: a read after the close that lists no host of the project lets the card go (its sessions ended); opened again, it joins the end', async () => {
  const t = holdRig();
  await closeB(t, []);
  await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(t.last().cards.map((c) => [c.key, c.section]), [['c:\\a', 'open'], ['c:\\c', 'open'], ['c:\\b', 'other']]);
  t.s.windows = [win('C:\\a'), win('C:\\b'), win('C:\\c')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\c', 'c:\\b']);
});

test('O1: a read that STARTED before the close, or one that does not say which hosts run, never lets a held card go early', async () => {
  const t = holdRig();
  await t.c.refresh({ force: true });
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  t.s.windows = [win('C:\\a')];
  t.c.sync();                                         // the close and this read start in the same instant: it does not count
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b']);
  t.s.windowless = [];                                // a plain list: running hosts not told
  await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b'], 'not told: still held');
});

test('O1: a card is held at most LEAVE_HOLD_MAX_MS (a host that never lists windowless, or a read that never says)', async () => {
  const t = holdRig();
  await closeB(t);
  assert.strictEqual(LEAVE_HOLD_MAX_MS, 60_000);
  for (let ms = LEAVE_HOLD_MS; ms < LEAVE_HOLD_MAX_MS; ms += LEAVE_HOLD_MS) await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b', 'c:\\c'], 'still held just under the limit');
  await tick(t, LEAVE_HOLD_MS);
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\c'], 'let go at the limit');
  assert.strictEqual(t.timers.length, 0);
});

test('O1: a project opened again while held takes its own slot back; the read queued for it is then skipped', async () => {
  const t = holdRig();
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  t.s.windows = [win('C:\\b')];
  t.c.sync();
  t.s.windows = [win('C:\\b'), win('C:\\a')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b']);
  const reads = t.s.windowlessReads;
  await tick(t, LEAVE_HOLD_MS);
  assert.strictEqual(t.s.windowlessReads, reads, 'no powershell for a card nobody holds');
});

test('O1: a card whose sessions were already listed windowless is simply windowless when its window closes (nothing to hold)', async () => {
  const t = holdRig();
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.s.windowless = { windowless: [{ cwd: 'C:\\a\\feat-x' }], running: [{ cwd: 'C:\\a\\feat-x' }], told: true };
  await t.c.refresh({ force: true });
  t.s.windows = [win('C:\\b')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b']);
  assert.strictEqual(stateOf(t.last(), 'c:\\a'), 'windowless');
  assert.strictEqual(t.timers.length, 0, 'not held: no read');
});

test('O1: the { windowless, running } answer feeds the cards exactly as the plain list did', async () => {
  const t = holdRig();
  t.s.windowless = { windowless: [{ cwd: 'C:\\a\\dev' }, { cwd: 'C:\\a\\feat-x' }], running: [{ cwd: 'C:\\a\\dev' }], told: true };
  await t.c.refresh({ force: true });
  assert.strictEqual(t.last().cards.find((c) => c.key === 'c:\\a').sessions, 2);
  t.s.windowless = { windowless: 'junk' };
  t.s.time += 61_000;
  await t.c.refresh();
  assert.strictEqual(t.last().cards.find((c) => c.key === 'c:\\a').sessions, 2, 'a shapeless answer keeps the last list');
});

test('O1: track() (Home not open) keeps the order of entry and pushes nothing; it queues no read', () => {
  const deferred = [];
  const t = rig({ defer: (fn) => deferred.push(fn) });
  t.s.windows = [win('C:\\b')];
  t.c.track();
  t.s.windows = [win('C:\\a'), win('C:\\b')];
  t.c.track();
  t.s.windows = [win('C:\\a')];
  t.c.track();
  t.s.windows = [win('C:\\b'), win('C:\\a')];
  t.c.track();
  assert.strictEqual(t.pushed.length, 0, 'nothing pushed');
  assert.strictEqual(deferred.length, 0, 'no powershell while Home is not open');
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\a', 'c:\\b'], 'b closed and opened again after a: it is last');
});

test('O1: a windows read that throws keeps the kept order (the next good read finds every card in its place)', () => {
  let fail = false;
  let list = [win('C:\\b')];
  const t = rig({ windows: () => { if (fail) throw new Error('gone'); return list; } });
  t.c.sync();
  list = [win('C:\\b'), win('C:\\a')];
  t.c.sync();
  fail = true;
  t.c.sync();
  fail = false;
  list = [win('C:\\a'), win('C:\\b')];
  t.c.sync();
  assert.deepStrictEqual(openKeys(t.last()), ['c:\\b', 'c:\\a']);
});


// ---- W-PR2: the cleanup lines on the card, and the spike offer's Remove / Keep --------------------------------------------------

test('W-PR2: recentsNow() is the last recents list Home read ([] before any), so the cleanup needs no read of its own', async () => {
  const t = rig();
  // PR #270 Miguel Y3: not read yet is null, never [] (no Claude session is not the same as not knowing)
  assert.strictEqual(t.c.recentsNow(), null);
  t.s.recents = [{ path: 'C:\\z\\spike-q', approximate: false, lastUsed: 99 }];
  await t.c.refresh({ force: true });
  assert.deepStrictEqual(t.c.recentsNow(), [{ path: 'C:\\z\\spike-q', approximate: false, lastUsed: 99 }]);
});

test('PR #270 Dexter N1 C: a recents list older than RECENTS_FOR_IDLE_MS is not known (later reads failed): recentsNow is null', async () => {
  const { RECENTS_FOR_IDLE_MS } = require('../app/home-controller');
  const t = rig();
  t.s.recents = [{ path: 'C:\\z', approximate: false, lastUsed: 99 }];
  await t.c.refresh({ force: true });
  t.s.time += RECENTS_FOR_IDLE_MS - 1;
  assert.ok(Array.isArray(t.c.recentsNow()));
  t.s.time += 1;
  assert.strictEqual(t.c.recentsNow(), null, 'every re-read since failed: the old list does not stand for "now"');
});

function cleanupRig() {
  const asked = [];
  const lines = { removed: ['Removed feat/x: merged, nothing unsaved.'], blocked: ['feat/y is merged but has 1 unsaved file.'],
    spikes: [{ branch: 'spike/z', path: 'C:\\a\\spike-z', idleDays: 17, text: 'Remove spike/z? (idle 17 days)' }] };
  const t = rig({
    cleanup: {
      linesFor: (key) => (key === 'c:\\a' ? lines : null),
      spike: async (key, p, action) => { asked.push([key, p, action]); return action === 'remove' ? { ok: false, error: 'spike/z has 1 unsaved file' } : { ok: true }; },
    },
  });
  return { ...t, asked };
}

test('W-PR2: each card carries its cleanup lines (or none); a card with none has cleanup null', () => {
  const t = cleanupRig();
  t.c.sync();
  const a = t.last().cards.find((c) => c.key === 'c:\\a');
  assert.deepStrictEqual(a.cleanup.removed, ['Removed feat/x: merged, nothing unsaved.']);
  assert.deepStrictEqual(a.cleanup.spikes.map((s) => s.path), ['C:\\a\\spike-z']);
  assert.strictEqual(t.last().cards.find((c) => c.key === 'c:\\b').cleanup, null);
});

test('W-PR2: spike-remove / spike-keep go to the cleanup with the card\'s key and the exact path; its answer comes back; then a push', async () => {
  const t = cleanupRig();
  t.c.sync();
  const before = t.pushed.length;
  assert.deepStrictEqual(await t.c.act({ action: 'spike-keep', key: 'c:\\a', lane: 'C:\\a\\spike-z' }), { ok: true });
  assert.deepStrictEqual(await t.c.act({ action: 'spike-remove', key: 'c:\\a', lane: 'C:\\a\\spike-z' }), { ok: false, error: 'spike/z has 1 unsaved file' });
  assert.deepStrictEqual(t.asked, [['c:\\a', 'C:\\a\\spike-z', 'keep'], ['c:\\a', 'C:\\a\\spike-z', 'remove']]);
  assert.ok(t.pushed.length > before, 'the card is drawn again');
});

test('W-PR2: a spike ask is validated: a real card, a path string; with no cleanup wired it is refused', async () => {
  const t = cleanupRig();
  t.c.sync();
  assert.deepStrictEqual(await t.c.act({ action: 'spike-remove', key: 'c:\\nope', lane: 'C:\\a\\spike-z' }), { ok: false, error: 'no such card' });
  assert.deepStrictEqual(await t.c.act({ action: 'spike-remove', key: 'c:\\a', lane: 5 }), { ok: false, error: 'no such spike offer' });
  assert.deepStrictEqual(t.asked, []);
  const u = rig();
  u.c.sync();
  assert.deepStrictEqual(await u.c.act({ action: 'spike-keep', key: 'c:\\a', lane: 'C:\\a\\spike-z' }), { ok: false, error: 'no such spike offer' });
});
