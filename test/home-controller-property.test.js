'use strict';
/**
 * PR #269 Dexter 7: O1's promise checked on the CONTROLLER, not one homeCards step: whatever happens (windows open and close, sessions
 * run on or end, hosts list themselves windowless late, verified and unverified reads, the hold's timer, Home closed and shown again,
 * Remove from the list), between two pushes the cards Open now holds in both keep their order, and every newcomer comes after them.
 */
const test = require('node:test');
const assert = require('node:assert');
const fc = require('fast-check');
const { createHomeController, LEAVE_HOLD_MS } = require('../app/home-controller');

const keyOf = (p) => (typeof p === 'string' && p ? p.replace(/[\\/]+$/, '').toLowerCase() : null);
const labelOf = (root) => String(root).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const projectOf = (p) => {
  if (typeof p !== 'string' || !p) return null;
  const m = /^(.*?)\\(dev|feat-[^\\]+)(\\.*)?$/i.exec(p);
  return m ? { kind: 'container', root: m[1], dev: `${m[1]}\\dev` } : { kind: 'flat', root: p, dev: p };
};
const flush = () => new Promise((r) => setImmediate(r));
const NAMES = ['a', 'b', 'c'];
const root = (k) => `C:\\${k}`;

const op = fc.oneof(
  fc.record({ op: fc.constant('open'), k: fc.constantFrom(...NAMES) }),
  fc.record({ op: fc.constant('close'), k: fc.constantFrom(...NAMES), runsOn: fc.boolean() }),
  fc.record({ op: fc.constant('lists'), k: fc.constantFrom(...NAMES) }),
  fc.record({ op: fc.constant('closeListed'), k: fc.constantFrom(...NAMES) }),   // its window closes and its host is listed windowless          // a running host lists itself windowless (late)
  fc.record({ op: fc.constant('ends'), k: fc.constantFrom(...NAMES) }),           // its sessions end
  fc.record({ op: fc.constant('read'), verified: fc.boolean() }),
  fc.record({ op: fc.constant('read'), verified: fc.boolean() }),
  fc.record({ op: fc.constant('tick') }),
  fc.record({ op: fc.constant('hideHome') }),
  fc.record({ op: fc.constant('showHome') }),
  fc.record({ op: fc.constant('remove'), k: fc.constantFrom(...NAMES) }),
);

async function play(ops) {
  const s = { time: 1000, windows: new Set(), running: new Set(), listed: new Set(), verified: true, removed: [] };
  // the facts behind each push: a key's version moves with every op on it, the epoch with Home hidden or shown
  const ver = Object.fromEntries(NAMES.map((k) => [k, 0]));
  let epoch = 0;
  const liveNow = () => new Set(NAMES.filter((k) => s.windows.has(k) || (s.listed.has(k) && s.running.has(k))).map((k) => keyOf(root(k))));
  const timers = [];
  const pushes = [];
  let shown = true;
  const c = createHomeController({
    record: {
      readFresh: () => ({ projects: NAMES.map((k, i) => ({ root: root(k), lastOpened: 10 + i })), pins: ['C:\\c'], removed: s.removed }),
      pin() { return {}; }, remove: (r) => { s.removed = [...s.removed, r]; return {}; },
    },
    readRecents: async () => [],
    windows: () => NAMES.filter((k) => s.windows.has(k)).map((k) => ({ root: root(k), label: k, tabs: 1, needs: 0, lanes: [] })),
    windowless: async () => {
      const rows = (set) => [...set].map((k) => ({ cwd: `${root(k)}\\dev` }));
      // an unverified read is an OS timeout: host/background-hosts.js answers rows [] with every claim a doubt (sessionFacts: every
      // running project unknown); every other read lists the facts
      const verified = s.verified;
      s.verified = true;                              // one read answers unverified, whichever read it is
      if (!verified) return { windowless: [], running: [], unknown: rows(s.running), told: true };
      return { windowless: rows(s.listed), running: rows(s.running), unknown: [], told: true };
    },
    projectOf, exists: () => true, keyOf, labelOf,
    push: (p) => {
      if (!shown) return;
      const open = p.cards.filter((x) => x.section === 'open');
      pushes.push({ keys: open.map((x) => x.key), states: Object.fromEntries(open.map((x) => [x.key, x.state])), live: liveNow(), ver: { ...ver }, epoch });
    },
    effects: {}, now: () => s.time, clock: () => s.time, log: () => {}, defer: (fn) => fn(), later: (ms, fn) => timers.push(fn),
    visible: () => shown,
  });
  const change = () => { if (shown) c.sync(); else c.track(); };
  await c.refresh({ force: true });
  for (const o of ops) {
    s.time += 1;
    if (o.k) ver[o.k] += 1;
    if (o.op === 'hideHome' || o.op === 'showHome') epoch += 1;
    switch (o.op) {
      case 'open': s.windows.add(o.k); s.running.add(o.k); s.listed.delete(o.k); change(); break;
      case 'close':
        s.windows.delete(o.k);
        if (!o.runsOn) { s.running.delete(o.k); s.listed.delete(o.k); }
        change();
        break;
      case 'closeListed': if (s.windows.has(o.k)) { s.windows.delete(o.k); s.listed.add(o.k); change(); } break;
      case 'lists': if (s.running.has(o.k) && !s.windows.has(o.k)) s.listed.add(o.k); break;
      case 'ends': if (!s.windows.has(o.k)) { s.running.delete(o.k); s.listed.delete(o.k); } break;
      case 'read': s.verified = o.verified; if (shown) await c.refresh({ force: true }); break;
      case 'tick': s.time += LEAVE_HOLD_MS; for (const fn of timers.splice(0)) fn(); break;
      case 'hideHome': if (shown) { shown = false; c.closed(); } break;
      case 'showHome': if (!shown) { shown = true; await c.refresh({ force: true }); } break;
      case 'remove': if (shown) c.act({ action: 'remove', key: keyOf(root(o.k)) }); break;
      default: break;
    }
    for (let i = 0; i < 4; i++) await flush();
  }
  return pushes;
}

test('property (Dexter 7): between any two pushes, the Open now cards in both keep their order and every newcomer comes after them', async () => {
  await fc.assert(fc.asyncProperty(fc.array(op, { maxLength: 30 }), async (ops) => {
    const pushes = await play(ops);
    for (let i = 1; i < pushes.length; i++) {
      const pa = pushes[i - 1];
      const pb = pushes[i];
      const a = pa.keys;
      const b = pb.keys;
      // within one showing of Home only: while Home is closed or hidden nothing is held (Miguel Y3, a design question), so a card
      // held when Home hides may come back at the end
      if (pa.epoch !== pb.epoch) continue;
      // a card that is live at both pushes, with nothing about it changed, is in both (an unverified read or a tick never drops it:
      // Dexter 1)
      for (const k of a) {
        const name = k.slice(3);
        if (pa.live.has(k) && pb.live.has(k) && pa.ver[name] === pb.ver[name]) assert.ok(b.includes(k), `push ${i}: ${k} left: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
      }
      const stayed = b.filter((k) => a.includes(k));
      assert.deepStrictEqual(stayed, a.filter((k) => b.includes(k)), `push ${i}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
      assert.deepStrictEqual(b.slice(0, stayed.length), stayed, `push ${i}: a newcomer before a card that stayed: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
    }
  }), { numRuns: 500 });
});

test('Dexter 1, as a fixed sequence: a card windowless at a verified read stays through an unverified one', async () => {
  const pushes = await play([{ op: 'open', k: 'a' }, { op: 'close', k: 'a', runsOn: true }, { op: 'lists', k: 'a' },
    { op: 'read', verified: true }, { op: 'read', verified: false }]);
  // PR #269 Dexter R2-4: the verified read really makes a windowless, and the unverified one keeps it so
  assert.deepStrictEqual(pushes.slice(-2).map((x) => x.keys), [['c:\\a'], ['c:\\a']]);
  assert.deepStrictEqual(pushes.slice(-2).map((x) => x.states['c:\\a']), ['windowless', 'windowless']);
});

test('Dexter R2-4: the property\'s first read is a verified one (a card listed windowless shows windowless)', async () => {
  const pushes = await play([{ op: 'open', k: 'a' }, { op: 'closeListed', k: 'a' }, { op: 'read', verified: true }]);
  assert.strictEqual(pushes[pushes.length - 1].states['c:\\a'], 'windowless');
  const first = await play([]);
  assert.strictEqual(first.length, 1, 'the start read pushed once');
});
