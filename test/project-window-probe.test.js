'use strict';
/**
 * app/project-window-probe.js (Vladimir P2): the probe driver's window half reads the window through the view it is handed, LIVE.
 * The api is built once, on first use, so a window or tab shell that changes after that must still be the one each command sees.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createProbeApi } = require('../app/project-window-probe');

function fakeWin(name) {
  const sent = [];
  return {
    name, sent, focused: false,
    emit(ev) { sent.push(ev); },
    isFocused() { return this.focused; },
    isDestroyed() { return false; },
    hide() { sent.push('hide'); },
    isVisible() { return false; },
  };
}

test('createProbeApi reads win and tabShell at the moment of each command, not when it was built', async () => {
  let win = fakeWin('first');
  let tabShell = { model: () => [{ label: 'a', key: 'k-a' }], closeTab: (key) => ({ ok: true, closed: key }) };
  const api = createProbeApi({
    get win() { return win; },
    get tabShell() { return tabShell; },
  });
  win = fakeWin('second');
  win.focused = true;
  assert.deepStrictEqual(await api.windowFocus(), { ok: true, osFocused: true });
  assert.deepStrictEqual(win.sent, ['focus'], 'the event went to the window that is current now');
  tabShell = { model: () => [{ label: 'b', key: 'k-b' }], closeTab: (key) => ({ ok: true, closed: key }) };
  assert.deepStrictEqual(await api.close('b'), { ok: true, closed: 'k-b' });
  assert.deepStrictEqual(await api.close('a'), { ok: false, error: 'no tab labelled a' });
});

test('the strip clicks (ctrlClick, xClick, stopClick) send one real left press and release at the element, with their modifiers', async () => {
  const events = [];
  let rect = { x: 10, y: 20 };
  const win = { webContents: {
    executeJavaScript: async () => JSON.stringify(rect),
    sendInputEvent: (e) => events.push(e),
  } };
  const api = createProbeApi({ get win() { return win; } });
  const press = (type, modifiers) => ({ type, x: 10, y: 20, button: 'left', clickCount: 1, modifiers });
  assert.deepStrictEqual(await api.ctrlClick('a'), { ok: true });
  assert.deepStrictEqual(await api.xClick('a'), { ok: true });
  assert.deepStrictEqual(await api.stopClick(), { ok: true });
  assert.deepStrictEqual(events, [press('mouseDown', ['control']), press('mouseUp', ['control']), press('mouseDown', []), press('mouseUp', []),
    press('mouseDown', []), press('mouseUp', [])]);
  rect = null;
  assert.deepStrictEqual(await api.xClick('a'), { ok: false, error: 'no close button on a tab labelled a' });
  assert.deepStrictEqual(await api.ctrlClick('a'), { ok: false, error: 'no tab labelled a' });
  assert.deepStrictEqual(await api.stopClick(), { ok: false, error: 'no Stop button in the strip' });
  assert.strictEqual(events.length, 6, 'nothing is clicked when the element is missing');
});

test('createProbeApi: a closed window (win null) answers "no window" where it did before the move', async () => {
  const api = createProbeApi({ get win() { return null; } });
  assert.deepStrictEqual(await api.hide(), { ok: false, error: 'no window' });
});
