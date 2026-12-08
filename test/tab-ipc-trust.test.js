'use strict';
/**
 * The trust boundary of the tab IPC handlers that find "which tab sent this?" (El Gordo 11: one `tabOf(sender)` for nine sites), as
 * BEHAVIOUR. main.js requires Electron and cannot be loaded here, so each handler's own text is cut out of registerIpc (with main's
 * `tabOf` when it has one) and run against stub senders: a page no window owns, a strip, and a tab view with and without a tab.
 *
 * What must hold at every site: a sender that is not one of a window's tab views is refused, with the same answer as before, and
 * nothing is opened, revealed, dragged, reported or closed for it.
 *
 * Repo-scanning, so deliberately NOT in Stryker's command.
 */
const test = require('node:test');
const assert = require('node:assert');
const { mainOnly, bodyAt } = require('./main-source');

const SITES = ['tab:close', 'tab:openExternal', 'tab:checkPaths', 'tab:openPath', 'tab:readerDirty',
  'tab:repoReveal', 'tab:repoDragPrepare', 'tab:repoDragStart', 'tab:repoDrag'];
const REFUSED = { ok: false, why: 'refused' };

function handlersFromMain() {
  const src = mainOnly({ strip: true });
  const ipc = bodyAt(src, src.search(/function registerIpc\(/));
  const stmts = SITES.map((ch) => {
    const re = new RegExp(`ipcMain\\.(?:on|handle)\\('${ch}', `);
    const start = ipc.search(re);
    assert.ok(start !== -1, `registerIpc registers ${ch}`);
    assert.strictEqual(ipc.slice(start + 1).search(re), -1, `${ch} is registered once`);
    const arrow = ipc.indexOf('=>', start);
    return `${ipc.slice(start, arrow)}${bodyAt(ipc, arrow)});`;
  });
  const def = src.match(/^const tabOf = [^\n]*$/m);
  return `${def ? def[0] : ''}\n${stmts.join('\n')}`;
}
const CODE = handlersFromMain();

function rig() {
  const calls = [];
  const rec = (name, ret) => (...a) => { calls.push([name, ...a]); return ret; };
  const tabsBySender = new Map();
  const owners = new Map();
  const win = { isDestroyed: () => false, close: rec('win.close') };
  const owner = {
    mode: 'tabs', win,
    tabShell: { tabForSender: (s) => { calls.push(['tabForSender', s.id]); return tabsBySender.get(s) || null; } },
    closeTabFlow: rec('closeTabFlow'),
    readerUnsaved: { report: rec('readerUnsaved.report') },
  };
  const viewOwner = (s) => owners.get(s) || null;
  const isTabView = (s) => viewOwner(s) !== null;
  const handlers = new Map();
  const ipcMain = { on: (c, f) => handlers.set(c, f), handle: (c, f) => handlers.set(c, f) };
  const deps = {
    ipcMain, isTabView, viewOwner,
    openInBrowser: rec('openInBrowser', true),
    fileLink: { check: rec('fileLink.check', ['checked']), open: rec('fileLink.open', { ok: true }) },
    fileFs: {}, shell: {},
    repoActions: { reveal: rec('reveal', { ok: true }), prepare: rec('prepare', { ok: true }), dragNow: rec('dragNow', { ok: true }), drag: rec('drag', { ok: true }) },
    console: { log: () => {} },
  };
  new Function(...Object.keys(deps), CODE)(...Object.values(deps));
  const sender = (id) => ({ id, startDrag: rec('startDrag') });
  const call = (ch, s, ...args) => { const e = { sender: s }; const r = handlers.get(ch)(e, ...args); return { r, e }; };
  return { calls, handlers, owners, owner, tabsBySender, sender, call };
}

// Every site, with the answer an untrusted sender gets (undefined for an `on` that returns nothing).
const REFUSALS = {
  'tab:close': (call, s) => assert.strictEqual(call('tab:close', s).r, undefined),
  'tab:openExternal': (call, s) => assert.strictEqual(call('tab:openExternal', s, 'https://example.com').r, false),
  'tab:checkPaths': (call, s) => assert.deepStrictEqual(call('tab:checkPaths', s, [['a']]).r, []),
  'tab:openPath': (call, s) => assert.deepStrictEqual(call('tab:openPath', s, 'a.txt').r, REFUSED),
  'tab:readerDirty': (call, s) => assert.strictEqual(call('tab:readerDirty', s, 'a.txt').r, undefined),
  'tab:repoReveal': (call, s) => assert.deepStrictEqual(call('tab:repoReveal', s, 'a.txt').r, REFUSED),
  'tab:repoDragPrepare': (call, s) => assert.deepStrictEqual(call('tab:repoDragPrepare', s, 'a.txt').r, REFUSED),
  'tab:repoDragStart': (call, s) => assert.deepStrictEqual(call('tab:repoDragStart', s, 'a.txt').e.returnValue, REFUSED),
  'tab:repoDrag': (call, s) => assert.deepStrictEqual(call('tab:repoDrag', s, 'a.txt').r, REFUSED),
};

test('every site is covered here', () => {
  assert.deepStrictEqual(Object.keys(REFUSALS).sort(), [...SITES].sort());
});

test('a sender no window owns (a stranger page, a strip) is refused at every site, and nothing is done for it -- its tab is never even asked', () => {
  const { calls, call, sender, tabsBySender } = rig();
  const stranger = sender('stranger');
  tabsBySender.set(stranger, { key: 'k', cwd: 'C:/p', isDev: false });   // even a sender a tab would answer for: the gate comes first
  for (const ch of SITES) REFUSALS[ch](call, stranger);
  assert.deepStrictEqual(calls, []);
});

test('a tab view with no tab is refused at every site but the link, which still opens (logged as "a tab")', () => {
  const { calls, call, sender, owners, owner } = rig();
  const view = sender('view');
  owners.set(view, owner);
  for (const ch of SITES.filter((c) => c !== 'tab:openExternal')) REFUSALS[ch](call, view);
  assert.ok(calls.every(([name]) => name === 'tabForSender'), `only the tab was asked: ${JSON.stringify(calls)}`);
  calls.length = 0;
  assert.strictEqual(call('tab:openExternal', view, 'https://example.com').r, true);
  assert.deepStrictEqual(calls, [['tabForSender', 'view'], ['openInBrowser', 'https://example.com', 'a tab']]);
});

test('a tab view with its tab gets each action, against THAT tab\'s own folder', () => {
  const { calls, call, sender, owners, owner, tabsBySender } = rig();
  const view = sender('view');
  owners.set(view, owner);
  tabsBySender.set(view, { key: 'lane', cwd: 'C:/wt', isDev: false });
  const effects = () => calls.filter(([name]) => name !== 'tabForSender');
  const did = (ch, ...args) => { calls.length = 0; const out = call(ch, view, ...args); return { ...out, fx: effects() }; };
  assert.deepStrictEqual(did('tab:close').fx, [['closeTabFlow', 'lane']]);
  assert.deepStrictEqual(did('tab:openExternal', 'https://x.y').fx, [['openInBrowser', 'https://x.y', 'lane']]);
  assert.deepStrictEqual(did('tab:checkPaths', [['a']]).r, ['checked']);
  assert.deepStrictEqual(did('tab:openPath', 'a.txt').fx, [['fileLink.open', 'a.txt', 'C:/wt', {}, {}]]);
  assert.deepStrictEqual(did('tab:readerDirty', 'a.txt').fx, [['readerUnsaved.report', 'lane', 'a.txt']]);
  assert.deepStrictEqual(did('tab:repoReveal', 'r').fx, [['reveal', 'C:/wt', 'r']]);
  assert.deepStrictEqual(did('tab:repoDragPrepare', 'r').fx, [['prepare', 'C:/wt', 'r']]);
  const start = did('tab:repoDragStart', 'r');
  assert.deepStrictEqual(start.e.returnValue, { ok: true });
  assert.strictEqual(start.fx[0][0], 'dragNow');
  assert.deepStrictEqual(did('tab:repoDrag', 'r').fx[0].slice(0, 3), ['drag', 'C:/wt', 'r']);
});

test('tab:close: the develop tab is never closed from its page; a single-session window closes the window', () => {
  const { calls, call, sender, owners, owner, tabsBySender } = rig();
  const view = sender('view');
  owners.set(view, owner);
  tabsBySender.set(view, { key: 'dev', cwd: 'C:/dev', isDev: true });
  call('tab:close', view);
  assert.ok(!calls.some(([n]) => n === 'closeTabFlow'));
  owner.mode = 'single';
  call('tab:close', view);
  assert.ok(calls.some(([n]) => n === 'win.close'));
});
