'use strict';
/**
 * claude-custom :: a project window's probe-only half, in the main process (Vladimir P2): the tab probe driver's api and the
 * CLAUDE_CUSTOM_SCREENSHOT path. Moved out of app/project-window.js unchanged; it reads the window through `pw`, the view
 * createProjectWindow hands it: live state (win, tabShell, focusMode, leanBridge, marks) through getters, read at the moment of
 * use as before, and the window's helpers and handed services as plain values.
 */

const fs = require('fs');
const { projectLabel } = require('../host/project-path');
const { readIdentity } = require('../host/host-identity');
const { readTraySettings, writeTraySetting } = require('./tray-settings');

/**
 * Probe only (#139 / #160): a picture of the Lanes ▾ or + menu for a look before merge. capturePage can't see a native popup, and a
 * screen capture would take whatever else is on the screen with it, so the probe DRAWS the items Electron built (`menu.items`:
 * labels, separators, disabled rows) as a box under the button in the strip page, captioned as the probe's drawing, captures the
 * strip page alone (capturePage: only this app's pixels), then removes the box. The OS draws the real popup's chrome.
 */
async function photographMenu(pw, menu, which, file) {
  const { capture } = pw;
  const items = menu.items.map(i => ({ label: i.label, type: i.type, enabled: i.enabled }));
  const req = JSON.stringify(JSON.stringify({ id: which === 'plus' ? 'plus' : 'lanes', name: which === 'plus' ? '+' : 'Lanes ▾', items }));
  await pw.win.webContents.executeJavaScript(`(() => {
    const r = JSON.parse(${req});
    const b = document.getElementById(r.id);
    const at = b ? b.getBoundingClientRect() : { left: 0, bottom: 0 };
    const box = document.createElement('div');
    box.id = 'probe-menu-shot';
    box.style.cssText = 'position:fixed;z-index:2147483647;top:' + Math.round(at.bottom + 2) + 'px;left:' + Math.max(4, Math.min(Math.round(at.left), innerWidth - 340)) + 'px;min-width:300px;background:#2b2b2b;color:#eee;font:13px "Segoe UI",sans-serif;border:1px solid #555;box-shadow:0 6px 16px rgba(0,0,0,.55);padding:4px 0';
    const cap = document.createElement('div');
    cap.textContent = 'probe drawing of the ' + r.name + ' menu, from the items Electron built';
    cap.style.cssText = 'font-size:10px;color:#8fa98f;padding:2px 12px 5px';
    box.appendChild(cap);
    for (const it of r.items) {
      const d = document.createElement('div');
      if (it.type === 'separator') d.style.cssText = 'border-top:1px solid #555;margin:4px 0';
      else { d.textContent = it.label; d.style.cssText = 'padding:5px 28px;white-space:pre;' + (it.enabled ? '' : 'color:#8a8a8a'); }
      box.appendChild(d);
    }
    document.body.appendChild(box);
    return true; })()`);
  try {
    await new Promise(r => setTimeout(r, 200));
    return await capture(pw.win.webContents, file);
  } finally {
    await pw.win.webContents.executeJavaScript("(() => { const b = document.getElementById('probe-menu-shot'); if (b) b.remove(); return true; })()").catch(() => {});
  }
}

// CLAUDE_CUSTOM_SCREENSHOT=<file> renders the real window, waits for the TUI to
// draw, writes a PNG and exits. The GUI is the one surface the headless probes
// cannot reach, so this is how it gets checked at all rather than assumed to
// look right. Since the window's own page is the strip, the PNG is of the
// SELECTED TAB's view, and the strip is written beside it.
function runScreenshotPath(pw) {
  const { app, capture, stripFileFor, selectedView } = pw;
  const outFile = process.env.CLAUDE_CUSTOM_SCREENSHOT;
  const waitMs = Number(process.env.CLAUDE_CUSTOM_SCREENSHOT_DELAY) || 12000;

  // Optional keystroke drive. The renderer's custom key handler -- above all
  // the hardcoded Shift+Enter -- is the one piece of the input path that the
  // headless probes cannot reach, because it lives in xterm's browser-side
  // event handling rather than on the wire.
  if (process.env.CLAUDE_CUSTOM_INPUT_TEST) {
    const type = text => {
      const sel = selectedView();
      if (!sel) return;
      for (const ch of text) sel.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    };
    const key = (keyCode, modifiers = []) => {
      const sel = selectedView();
      if (!sel) return;
      sel.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      sel.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    };
    setTimeout(() => {
      pw.win.focus();
      const sel = selectedView();
      if (sel) sel.webContents.focus();
      type('LINE-ONE');
      // If Shift+Enter is mishandled this SUBMITS instead of inserting a
      // newline, which the screenshot shows unmistakably.
      key('Enter', ['shift']);
      type('LINE-TWO');
    }, Math.max(1000, waitMs - 3000));
  }

  setTimeout(async () => {
    try {
      const sel = selectedView();
      if (!sel) throw new Error('no selected tab has a view to capture');
      const bytes = await capture(sel.webContents, outFile);
      console.log(`[main] screenshot written: ${outFile} (${bytes} bytes)`);
      const stripBytes = await capture(pw.win.webContents, stripFileFor(outFile));
      console.log(`[main] strip screenshot written: ${stripFileFor(outFile)} (${stripBytes} bytes)`);
    } catch (err) {
      console.error('[main] screenshot failed:', err.message);
    }
    // Let the filesystem settle before the hard exit.
    setTimeout(() => app.exit(0), 400);
  }, waitMs);
}

// This window's half of the tab probe's driver (verify/probe-worktree-tabs.js): the api handleProbeCommand's commands call. The SERVER is the
// process's, one for every window (app/probe-driver.js): several windows can't each listen on PROBE_PORT. project-window.js builds it once, on first use.
function createProbeApi(pw) {
  const { app, BrowserWindow, Menu, capture, stripFileFor, probeConfirms, logShellError, HARNESS_DIR, getTray, uiStore, MODE } = pw;
  const { selectedView, readerUnsaved, chooseMark, markSubmenu, tabMenuTemplate, plusMenuFor, lanesMenuFor, canvasViews, previewViews,
    backgroundModel, backgroundActions } = pw;
  const labelKey = (label) => {
    const e = pw.tabShell.model().find((x) => x.label === label);
    return e ? e.key : null;
  };
  // A real left click in the strip page on the tab labelled `label` (its x when `onX`): its position is read from the DOM and the
  // click is an input event, so the page's own handler decides what to ask main.
  const stripClick = async (label, onX, modifiers) => {
    const rect = JSON.parse(await pw.win.webContents.executeJavaScript(
      `JSON.stringify((() => { const t = [...document.querySelectorAll('#tabs .tab')].find(n => (n.querySelector('.label') || {}).textContent === ${JSON.stringify(label)}); const n = t && ${onX ? "t.querySelector('.x')" : 't'}; if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })())`));
    if (!rect) return { ok: false, error: onX ? `no close button on a tab labelled ${label}` : `no tab labelled ${label}` };
    const base = { x: rect.x, y: rect.y, button: 'left', clickCount: 1, modifiers };
    pw.win.webContents.sendInputEvent({ type: 'mouseDown', ...base });
    pw.win.webContents.sendInputEvent({ type: 'mouseUp', ...base });
    return { ok: true };
  };
  // #129: a real click on the Stop button in the strip's alert line (a tab kept because its host wouldn't end), read from the DOM.
  const stripStopClick = async () => {
    const rect = JSON.parse(await pw.win.webContents.executeJavaScript(
      "JSON.stringify((() => { const n = document.querySelector('#strip-alert .stop'); if (!n) return null; const r = n.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })())"));
    if (!rect) return { ok: false, error: 'no Stop button in the strip' };
    const base = { x: rect.x, y: rect.y, button: 'left', clickCount: 1, modifiers: [] };
    pw.win.webContents.sendInputEvent({ type: 'mouseDown', ...base });
    pw.win.webContents.sendInputEvent({ type: 'mouseUp', ...base });
    return { ok: true };
  };
  const api = {
    async state() {
      const model = pw.tabShell.model();
      const hosts = pw.tabShell.snapshot().tabs.map((t) => {
        const id = Number.isInteger(t.port) ? readIdentity({ dir: HARNESS_DIR, port: t.port }) : null;
        return { label: t.branch || projectLabel(t.cwd), key: t.key, cwd: t.cwd, started: t.started, port: t.port, pid: id ? id.pid : null };
      });
      // What the strip page ACTUALLY painted, read out of its DOM: this is what
      // catches a page that loaded but drew nothing.
      let stripDom = null;
      try {
        stripDom = JSON.parse(await pw.win.webContents.executeJavaScript(
          "JSON.stringify([...document.querySelectorAll('.tab')].map(t => ({ label: (t.querySelector('.label') || {}).textContent, selected: t.classList.contains('selected'), dim: t.classList.contains('dim'), pulse: ['pulse-needs', 'pulse-done'].find(c => t.classList.contains(c)) || null, anim: getComputedStyle(t).animationName, bg: getComputedStyle(t).backgroundColor, hasClose: !!t.querySelector('.x'), side: t.classList.contains('side'), shell: t.classList.contains('shell'), dots: [...t.querySelectorAll('.dot')].map(d => d.className + '|' + d.title), title: t.title, resWarn: (t.querySelector('.res-warn') || {}).textContent || null, badge: (t.querySelector('.badge') || {}).textContent || null, mark: t.querySelector('.mark') ? { text: t.querySelector('.mark').textContent, title: t.querySelector('.mark').title, beforeLabel: t.querySelector('.mark').nextElementSibling === t.querySelector('.label'), width: Math.round(t.querySelector('.mark').getBoundingClientRect().width) } : null })))"));
      } catch (err) { stripDom = { error: err.message }; }
      // Worktree occupancy (#44 + #47): what the strip painted for each tab -- the hatched edge, its tags and its
      // hover -- read back from the DOM (verify/probe-worktree-occupancy.js); and the night tab (#52: night class,
      // moon, background, animation -- verify/probe-terminal-bar.js).
      let stripOccupancy = null;
      try {
        stripOccupancy = JSON.parse(await pw.win.webContents.executeJavaScript(
          "JSON.stringify([...document.querySelectorAll('.tab')].map(t => ({ label: (t.querySelector('.label') || {}).textContent, occupied: t.classList.contains('occupied'), warn: t.classList.contains('occupied-warn'), tags: [...t.querySelectorAll('.agent-tag')].map(x => x.textContent), title: t.title, edge: getComputedStyle(t, '::after').backgroundImage, edgeAnimation: getComputedStyle(t, '::after').animationName, edgeHeight: getComputedStyle(t, '::after').height, night: t.classList.contains('night'), moon: !!t.querySelector('.moon'), bg: getComputedStyle(t).backgroundColor, anim: getComputedStyle(t).animationName })))"));
      } catch (err) { stripOccupancy = { error: err.message }; }
      // PR 3: the + and the strip's own line, as painted.
      let stripChrome = null;
      try {
        stripChrome = JSON.parse(await pw.win.webContents.executeJavaScript(
          "JSON.stringify({ plus: !document.getElementById('plus').hidden, form: !document.getElementById('create').hidden, alert: document.getElementById('strip-alert').hidden ? null : document.getElementById('strip-alert').textContent, stop: !!document.querySelector('#strip-alert .stop'), stopInView: (() => { const b = document.querySelector('#strip-alert .stop'); if (!b) return null; const r = b.getBoundingClientRect(); const a = document.getElementById('strip-alert').getBoundingClientRect(); return r.width > 0 && r.left >= a.left - 1 && r.right <= a.right + 1; })(), textClipped: (() => { const n = document.querySelector('#strip-alert .alert-text'); return n ? n.scrollWidth > n.clientWidth : null; })(), pane: document.getElementById('pane').hidden ? null : document.getElementById('pane-text').textContent, "
          // #62: the lean button and chip as painted
          + "lean: { bodyLean: document.body.classList.contains('lean'), btnHidden: document.getElementById('lean-btn').hidden, chipHidden: document.getElementById('lean-chip').hidden, label: document.getElementById('lean-chip-label').textContent, night: document.getElementById('lean-chip-night').hidden ? null : document.getElementById('lean-chip-night').textContent, back: document.getElementById('lean-back').textContent, dotAnim: (() => { const d = document.querySelector('.dot.working'); return d ? getComputedStyle(d).animationName : null; })(), "
          + "faces: (() => { const b = document.getElementById('lean-faces'); const r = b.getBoundingClientRect(); const f = [...b.querySelectorAll('.lean-face')]; const m = b.querySelector('.lean-more'); return { hidden: b.hidden, count: f.length, titles: f.map(x => x.title), more: m ? m.textContent : null, size: f[0] ? Math.round(f[0].getBoundingClientRect().width) : null, round: f[0] ? getComputedStyle(f[0]).borderRadius : null, videos: b.querySelectorAll('video').length, stills: b.querySelectorAll('canvas').length, drawn: b.querySelectorAll('canvas[data-still-drawn]').length, failed: b.querySelectorAll('canvas[data-still-failed]').length, imgs: b.querySelectorAll('img').length, imgsLoaded: [...b.querySelectorAll('img')].filter(i => i.complete && i.naturalWidth > 0).length, placeholders: b.querySelectorAll('.face-placeholder').length, left: Math.round(r.left), right: Math.round(r.right), chipLeft: Math.round(document.getElementById('lean-chip').getBoundingClientRect().left) }; })() } })"));
      } catch (err) { stripChrome = { error: err.message }; }
      let viewDom = null;
      const sel = selectedView();
      if (sel) {
        try {
          viewDom = JSON.parse(await sel.webContents.executeJavaScript(
            "JSON.stringify({ xterm: document.querySelectorAll('.xterm').length, title: (document.getElementById('title') || {}).textContent || null, hasTerm: typeof term !== 'undefined', "
            // Layout pass L2 (#27): the header's copy of the CLI status row.
            + "statusFields: (() => { const el = document.getElementById('status-fields'); if (!el) return null; const r = el.getBoundingClientRect(); return { hidden: el.hidden, text: el.textContent, rect: { left: Math.round(r.left), width: Math.round(r.width), right: Math.round(r.right) }, viewport: window.innerWidth, display: getComputedStyle(el).display, scrollWidth: el.scrollWidth, focusRight: Math.round(((document.getElementById('focus-btn') || el).getBoundingClientRect()).right) }; })() })"));
        } catch (err) { viewDom = { error: err.message }; }
      }
      // No menu bar: no application menu AND none on the window.
      const noMenuBar = Menu.getApplicationMenu() === null && !pw.win.isMenuBarVisible();
      // Layout pass L2 (#28): a frameless window's content fills the whole
      // window, and its strip is the title bar (verify/probe-window-chrome.js).
      let windowChromeDom = null;
      try {
        windowChromeDom = JSON.parse(await pw.win.webContents.executeJavaScript(
          "JSON.stringify({ frameless: document.body.classList.contains('frameless'), min: !document.getElementById('win-min').hidden, close: !document.getElementById('win-close').hidden, drag: getComputedStyle(document.getElementById('strip')).webkitAppRegion || getComputedStyle(document.getElementById('strip')).getPropertyValue('-webkit-app-region') })"));
      } catch (err) { windowChromeDom = { error: err.message }; }
      const windowFrame = { bounds: pw.win.getBounds(), content: pw.win.getContentBounds(), dom: windowChromeDom };
      // #139 + #141 (verify/probe-tab-strip-lanes.js): where the strip PAINTED each tab and its Lanes button, so overflow is judged by geometry.
      let stripLayout = null;
      try {
        stripLayout = JSON.parse(await pw.win.webContents.executeJavaScript(
          "JSON.stringify((() => { const r = (e) => { const b = e.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; }; const tabs = document.getElementById('tabs'); const lanes = document.getElementById('lanes');"
          + " return { stripWidth: Math.round(document.getElementById('strip').getBoundingClientRect().width), tabs: r(tabs), tabsScroll: tabs.scrollWidth, tabsScrollLeft: tabs.scrollLeft, beside: [...document.getElementById('strip').children].filter(c => c !== tabs && c.getBoundingClientRect().width > 0).map(c => [c.id || c.className, Math.round(c.getBoundingClientRect().width)]), lanes: { ...r(lanes), text: lanes.textContent, hidden: lanes.hidden, overflow: lanes.classList.contains('overflow'), title: lanes.title },"
          + " items: [...tabs.querySelectorAll('.tab')].map(t => ({ key: t.dataset.key, label: (t.querySelector('.label') || {}).textContent, selected: t.classList.contains('selected'), leaving: t.classList.contains('leaving'), draggable: t.draggable, dev: t.classList.contains('dev'), occupied: t.classList.contains('occupied'), pin: t.querySelector('.pin') ? { title: t.querySelector('.pin').title, width: Math.round(t.querySelector('.pin').getBoundingClientRect().width), height: Math.round(t.querySelector('.pin').getBoundingClientRect().height), beforeDot: (() => { const p = t.querySelector('.pin'); const d = t.querySelector('.dot'); return !d || p.getBoundingClientRect().left < d.getBoundingClientRect().left; })(), svg: !!t.querySelector('.pin svg path') } : null, ...r(t) })) }; })())"));
      } catch (err) { stripLayout = { error: err.message }; }
      const snap = pw.tabShell.snapshot();
      return {
        // verify/probe-one-window.js: how many windows this Electron process has made (one window per project: it must stay 1)
        windows: BrowserWindow.getAllWindows().length,
        // single-instance PR 2: this window's own focus mode and lean state, so a probe can tell two windows' apart
        focusMode: pw.focusMode, lean: pw.leanBridge ? pw.leanBridge.view() : null,
        // the interface font the strip page was given (an install-wide setting main pushes to EVERY window's strip): verify/probe-two-projects.js
        fontUi: await pw.win.webContents.executeJavaScript("document.documentElement.style.getPropertyValue('--font-ui')").catch(() => null),
        mode: MODE, selectedKey: snap.selectedKey, tabs: model, hosts, stripDom, stripOccupancy, stripChrome, stripLayout, viewDom, noMenuBar, windowFrame,
        // 1B: the keys main says have a tab, and the Lanes menu's rows (Not started / Merged, with the ones closed by hand)
        stripKeys: snap.strip.map(e => e.key), lanes: snap.lanes,
        // #139 / #160: the merged close's notice, and whether develop is closed (the pane's empty-window line)
        mergedNotice: snap.mergedNotice || null, devClosed: snap.devClosed === true,
        stripAlert: await pw.win.webContents.executeJavaScript("(() => { const a = document.getElementById('strip-alert'); return a && !a.hidden ? { text: a.textContent, kind: a.className } : null; })()").catch(() => null),
        stripPane: await pw.win.webContents.executeJavaScript("(() => { const p = document.getElementById('pane'); return p && !p.hidden ? (document.getElementById('pane-text') || {}).textContent || '' : null; })()").catch(() => null),
        create: snap.create, reopenable: pw.tabShell.plusMenu().reopen, confirms: probeConfirms.slice(),
        // #119 A6: whether the selected tab's page is showing (it steps aside while the form's issue list is open); null if unreadable.
        selectedViewVisible: (() => { const v = selectedView(); try { return v && typeof v.getVisible === 'function' ? v.getVisible() : null; } catch { return null; } })(),
        readerUnsaved: snap.selectedKey ? readerUnsaved.pathFor(snap.selectedKey) : null,
      };
    },
    // PR 3: what the + menu and the branch form do, without a mouse.
    // Started, not awaited: the probe watches the setup's progress through `state`.
    async create(branch) { pw.tabShell.createWorktree(branch).catch(logShellError('create')); return { ok: true }; },
    async reopen() { return pw.tabShell.reopen(); },
    // #40: the same call the Mark ▸ menu's click makes.
    async mark(branch, id) {
      const saved = chooseMark(branch, id);
      return saved ? { ok: true, state: pw.marks.state } : { ok: false, state: pw.marks.state, error: 'not saved' };
    },
    // Dexter #87 F2: the submenu as ELECTRON built it, so its own defaults show.
    async markMenu(branch) {
      const built = Menu.buildFromTemplate([markSubmenu(branch)]).items[0];
      return {
        ok: true, label: built.label, enabled: built.enabled,
        items: built.submenu.items.filter(i => i.type !== 'separator')
          .map(i => ({ label: i.label, type: i.type, checked: i.checked, enabled: i.enabled })),
      };
    },
    async cancelCreate() { return { ok: pw.tabShell.cancelCreate() }; },
    // The + menu's *New branch…* (and Ctrl+Alt+T): opens the strip's branch form, which a probe then drives through its page.
    async openCreate() { return { ok: pw.tabShell.openCreate() }; },
    // #119 A6: the form's "From an issue" list, through the strip page's own elements. `action` is one of a fixed set
    // (tab-shell.js STRIP_ISSUE_ACTIONS) and the data goes in as JSON, never spliced into code. Answers what the page shows.
    async stripIssues(action, args) {
      const req = JSON.stringify(JSON.stringify({ action, args }));
      const out = await pw.win.webContents.executeJavaScript(
        `(() => { const r = JSON.parse(${req}); const $ = (id) => document.getElementById(id);
          if (r.action === 'open') $('create-issues').click();
          else if (r.action === 'pick') { const b = [...$('issues-list').querySelectorAll('.issue-row')][r.args.index]; if (!b) return JSON.stringify({ ok: false, error: 'no such row' }); b.click(); }
          else if (r.action === 'filter') { const f = $('issues-filter'); f.value = r.args.text; f.dispatchEvent(new Event('input')); }
          else if (r.action === 'submit') $('create').requestSubmit();
          const btn = $('create-issues');
          return JSON.stringify({ ok: true, view: {
            row: { text: btn.textContent, disabled: btn.disabled, dim: btn.className === 'dim', title: btn.title },
            panelHidden: $('issues-panel').hidden, filterValue: $('issues-filter').value, branchValue: $('create-branch').value,
            note: $('issues-note').hidden ? null : $('issues-note').textContent,
            rows: [...$('issues-list').querySelectorAll('.issue-row')].map(b => ({ num: b.querySelector('.issue-num').textContent, title: b.querySelector('.issue-title').textContent, branch: b.querySelector('.issue-branch').textContent, labels: [...b.querySelectorAll('.issue-label')].map(x => x.textContent) })),
          } }); })()`);
      return JSON.parse(out);
    },
    // #119 A5: what the tab menu's Open shell here does, by the branch tab's label.
    async shellOpen(label) {
      const key = labelKey(label);
      if (!key) return { ok: false, error: `no tab labelled ${label}` };
      return pw.tabShell.openShell(key);
    },
    // #81: what the tab menu's Open side session does, by the branch tab's label.
    async sideOpen(label) {
      const key = labelKey(label);
      if (!key) return { ok: false, error: `no tab labelled ${label}` };
      return pw.tabShell.openSide(key);
    },
    // #141: a drag of one lane's tab onto another's, run through the strip page's own handlers (dragstart, dragover, drop, dragend)
    // with real DragEvents. `half` is which half of the target the pointer is over. Labels and the half go in as JSON.
    async dragTab(label, onLabel, half) {
      const req = JSON.stringify(JSON.stringify({ label, onLabel, half }));
      const out = await pw.win.webContents.executeJavaScript(
        `(() => { const r = JSON.parse(${req});
          const tab = (l) => [...document.querySelectorAll('#tabs .tab')].find(t => !t.classList.contains('leaving') && (t.querySelector('.label') || {}).textContent === l);
          const from = tab(r.label); const to = tab(r.onLabel);
          if (!from || !to) return JSON.stringify({ ok: false, error: 'no such tab' });
          if (!from.draggable) return JSON.stringify({ ok: false, error: 'not draggable' });
          const dt = new DataTransfer(); const box = to.getBoundingClientRect();
          const x = r.half === 'right' ? box.left + box.width * 0.75 : box.left + box.width * 0.25;
          const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: box.top + 5, dataTransfer: dt }));
          fire(from, 'dragstart');
          const allowed = !fire(to, 'dragover');
          const indicator = to.classList.contains('drop-before') ? 'before' : (to.classList.contains('drop-after') ? 'after' : null);
          fire(to, 'drop'); fire(from, 'dragend');
          return JSON.stringify({ ok: true, allowed, indicator }); })()`);
      return JSON.parse(out);
    },
    // #139: the window's width, for the strip's overflow (the content size, so the strip is exactly this wide).
    async windowSize(width) {
      const [, h] = pw.win.getContentSize();
      pw.win.setContentSize(width, h);
      await new Promise(r => setTimeout(r, 300));
      return { ok: true, content: pw.win.getContentSize() };
    },
    // The window's own `focus` handler, run as the OS would.
    async windowFocus() { pw.win.emit('focus'); return { ok: true, osFocused: pw.win.isFocused() }; },
    async windowBlur() { pw.win.emit('blur'); return { ok: true, osFocused: pw.win.isFocused() }; },
    async select(label) {
      const key = labelKey(label);
      if (!key) return { ok: false, error: `no tab labelled ${label}` };
      await pw.tabShell.select(key);
      const t = pw.tabShell.tabByKey(key);
      return { ok: true, started: !!(t && t.started), error: t ? t.error : null };
    },
    async close(label) {
      const key = labelKey(label);
      if (!key) return { ok: false, error: `no tab labelled ${label}` };
      return pw.tabShell.closeTab(key);
    },
    // #77: a real Ctrl+click on a tab in the strip page: its position is read from the DOM, the click is an input
    // event with the control modifier, so the page's own handler decides what to ask main.
    async ctrlClick(label) { return stripClick(label, false, ['control']); },
    // Ricardo's look, 2026-10-26: a real plain click on the tab's own x, so the strip page's handler decides what to ask main.
    async xClick(label) { return stripClick(label, true, []); },
    async stopClick() { return stripStopClick(); },
    // The tab's right-click menu as ELECTRON built it, from the popup's own template, and given an item's label that item's own
    // click (Ricardo's look, 2026-10-26: a shell tab's menu had no close).
    async tabMenu(label, item) {
      const key = labelKey(label);
      if (!key) return { ok: false, error: `no tab labelled ${label}` };
      const built = Menu.buildFromTemplate(tabMenuTemplate(key)).items.filter(i => i.type !== 'separator');
      const items = built.map(i => ({ label: i.label, enabled: i.enabled }));
      if (item === undefined) return { ok: true, items };
      const hit = built.find(i => i.label === item);
      if (!hit) return { ok: false, error: `no item ${item}`, items };
      if (!hit.enabled) return { ok: false, error: `${item} is disabled`, items };
      hit.click();
      return { ok: true, items };
    },
    // #139 / #160: the Lanes ▾ or + menu as ELECTRON built it from the popup's own template; given an item's label, that item's own
    // click; given a .png `shot`, a picture of those items drawn under the button in the strip page (photographMenu).
    async menu(which, item, shot) {
      const template = which === 'plus' ? plusMenuFor() : lanesMenuFor([]);
      const built = Menu.buildFromTemplate(template);
      const items = built.items.map(i => ({ label: i.label, type: i.type, enabled: i.enabled }));
      let shotBytes = null;
      if (typeof shot === 'string') {
        try { shotBytes = await photographMenu(pw, built, which === 'plus' ? 'plus' : 'lanes', shot); } catch (err) { return { ok: false, error: `photograph: ${err.message}`, items }; }
      }
      if (item === undefined) return { ok: true, items, shotBytes };
      const hit = built.items.find(i => i.type !== 'separator' && i.label === item);
      if (!hit) return { ok: false, error: `no item ${item}`, items };
      if (!hit.enabled) return { ok: false, error: `${item} is disabled`, items };
      hit.click();
      return { ok: true, items, shotBytes };
    },
    // #85: a real pointer move in the selected tab's view (x, y in the view's own pixels): the page's hit-testing and its own
    // pointer events decide what is hovered, as for a mouse.
    async mouseMove(x, y) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      sel.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      return { ok: true };
    },
    // A real left click in the selected tab's view (x, y in the view's own pixels): the press moves focus the way a mouse does, so
    // focus events and the page's own handlers run for real. The view is focused first (an unfocused probe window fires none).
    async mouseClick(x, y) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      if (pw.win && !pw.win.isDestroyed()) pw.win.focus();
      sel.webContents.focus();
      const base = { x, y, button: 'left', clickCount: 1 };
      sel.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      sel.webContents.sendInputEvent({ type: 'mouseDown', ...base });
      sel.webContents.sendInputEvent({ type: 'mouseUp', ...base });
      return { ok: true };
    },
    // PR #233 F14: a real mouse wheel over the selected tab's view (x, y in its own pixels), with Ctrl held if asked. Answers the view's PAGE
    // zoom factor after it, which the chat's Ctrl+wheel must leave at 1.
    async mouseWheel(x, y, deltaY, ctrl) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      sel.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      sel.webContents.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY, canScroll: true, modifiers: ctrl ? ['control'] : [] });
      await new Promise((r) => setTimeout(r, 250));
      return { ok: true, zoomFactor: sel.webContents.getZoomFactor() };
    },
    // Layout pass L1: a named action in the selected view (renderer.js
    // window.__dockProbe, defined only on a page opened with ?probe=1). The
    // request is passed as JSON data, never spliced in as code.
    async view(action, args) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      const req = JSON.stringify(JSON.stringify({ action, args }));
      const out = await sel.webContents.executeJavaScript(
        `window.__dockProbe ? window.__dockProbe(JSON.parse(${req})) : JSON.stringify({ ok: false, error: 'no probe hook' })`);
      return JSON.parse(out);
    },
    // #71: the selected tab's Claude's panel, from the outside: where it is, whether it shows, and the title its page set.
    async canvas(action, args) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      if (action === 'inspect') return { ok: true, ...canvasViews.inspect(sel.webContents) };
      return { ok: canvasViews.click(sel.webContents, args.x, args.y) };
    },
    // #119 A4: the selected tab's Preview view, from the outside: where it is, whether it shows, its address and the title its page set.
    async preview(action, file) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      if (action === 'shot') {
        const wc = previewViews.shotTarget(sel.webContents);
        if (!wc || wc.isDestroyed()) return { ok: false, error: 'no preview view' };
        return { ok: true, bytes: await capture(wc, file) };
      }
      return { ok: true, ...previewViews.inspect(sel.webContents) };
    },
    async screenshot(file) {
      const sel = selectedView();
      const viewBytes = sel ? await capture(sel.webContents, file) : 0;
      const stripBytes = await capture(pw.win.webContents, stripFileFor(file));
      return { ok: true, viewBytes, stripBytes, stripFile: stripFileFor(file) };
    },
    async key(key, modifiers) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      const before = pw.tabShell.snapshot().selectedKey;
      // Down then up, as a keyboard does; the handler acts on the down only.
      sel.webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
      sel.webContents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
      return { ok: true, before };
    },
    // PR #236 Miguel Y4: a key to the strip page itself. Says first whether the strip page held the keyboard (only meaningful while
    // the window is focused, which a probe can't make sure of while someone uses the machine).
    async stripKey(key, modifiers) {
      if (!pw.win || pw.win.isDestroyed()) return { ok: false, error: 'no window' };
      const stripFocused = pw.win.webContents.isFocused();
      const windowFocused = pw.win.isFocused();
      pw.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
      pw.win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
      return { ok: true, stripFocused, windowFocused };
    },
    // #34: the window as the OS minimises and restores it (the real events fire), and the OS's
    // reduced-motion preference emulated on the selected view through the debugger protocol.
    async windowState(state) {
      if (state === 'minimize') pw.win.minimize(); else pw.win.restore();
      return { ok: true, minimized: pw.win.isMinimized() };
    },
    async reducedMotion(on) {
      const sel = selectedView();
      if (!sel || sel.webContents.isDestroyed()) return { ok: false, error: 'no selected view' };
      const dbg = sel.webContents.debugger;
      if (on) {
        if (!dbg.isAttached()) dbg.attach('1.3');
        await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        return { ok: true, on };
      }
      // Off: clear the emulation and let go of the view (Miguel M8, PR #91) -- an attached debugger
      // left behind holds the page in a state no real window is in, and blocks DevTools on it.
      if (dbg.isAttached()) {
        try { await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] }); } finally { dbg.detach(); }
      }
      return { ok: true, on, attached: dbg.isAttached() };
    },
    // #62: press the strip's own Lean button / Back to normal (the click handler, not a shortcut around it).
    // PR #271: the Lean button is hidden by CSS on purpose (Ricardo, 2026-12-01), so for it only its `hidden` attribute (the lean
    // state paintLean sets) counts, not whether it is drawn. Back to normal must still be drawn.
    async stripLean(button) {
      const drawnCheck = button === 'lean-btn' ? 'false' : '(b.offsetParent === null && !b.getClientRects().length)';
      const clicked = await pw.win.webContents.executeJavaScript(
        `(() => { const b = document.getElementById(${JSON.stringify(button)}); if (!b || b.hidden || ${drawnCheck}) return false; b.click(); return true; })()`);
      return { ok: clicked === true, clicked: clicked === true };
    },
    async quit(graceful) {
      // A probe's hard exit skips will-quit; graceful is the path a closed window takes (verify/probe-pause-panel.js needs it).
      setTimeout(() => (graceful === true ? app.quit() : app.exit(0)), 200);
      return { ok: true };
    },
    // single-instance PR 3 (verify/probe-single-instance.js case 7): unsaved reader text on a tab, as the page would report it, with no edit
    async readerUnsaved(key, file) {
      if (!pw.tabShell || !pw.tabShell.snapshot().tabs.some((t) => t.key === key)) return { ok: false, error: `no tab ${key}` };
      readerUnsaved.report(key, file);
      return { ok: true, unsaved: readerUnsaved.all() };
    },
    // single-instance PR 3 (verify/probe-single-instance.js case 8): hide this window, as the tray's hide does, so a restore can be seen
    // to bring it back hidden
    async hide() {
      if (!pw.win || pw.win.isDestroyed()) return { ok: false, error: 'no window' };
      pw.win.hide();
      return { ok: true, visible: pw.win.isVisible() };
    },
    // BACKLOG #119 A8 (verify/probe-tray.js): the tray's own state, and its click and menu through the same functions the real
    // Tray events call. Only a window started with CLAUDE_CUSTOM_TRAY_PROBE=1 has a tray.
    async tray() {
      const trayController = getTray();
      if (!trayController) return { ok: false, error: 'no tray in this window' };
      const snap = pw.tabShell.snapshot();
      return { ok: true, tray: trayController.state(), visible: pw.win.isVisible(), minimized: pw.win.isMinimized(), selectedKey: snap.selectedKey,
        tabs: snap.tabs.map(t => ({ key: t.key, branch: t.branch || null, needsInput: !!(t.status && t.status.needsInput), finished: !!(t.status && t.status.finished) })),
        settings: readTraySettings(uiStore) };
    },
    // The Tray's current image as a PNG, so a person can look at what a probe measured (a Tray can't be screenshotted).
    async trayImage(file) {
      const trayController = getTray();
      const img = trayController && trayController.image();
      if (!img) return { ok: false, error: 'no tray image' };
      fs.writeFileSync(file, img.toPNG());
      return { ok: true, bytes: fs.statSync(file).size };
    },
    async trayClick() {
      const trayController = getTray();
      if (!trayController) return { ok: false, error: 'no tray in this window' };
      trayController.click();
      return { ok: true };
    },
    async trayMenu(clickLabel) {
      const trayController = getTray();
      if (!trayController) return { ok: false, error: 'no tray in this window' };
      const t = await trayController.template();
      const rows = t.filter(x => x.type !== 'separator');
      if (clickLabel) {
        const row = rows.find(x => x.label === clickLabel);
        if (!row || !row.click) return { ok: false, error: 'no row ' + clickLabel };
        row.click({ checked: row.type === 'checkbox' ? !row.checked : undefined });
      }
      return { ok: true, rows: rows.map(x => ({ label: x.label, checked: x.checked, sub: x.submenu ? x.submenu.map(y => y.label) : null })) };
    },
    async traySetting(key, value) {
      const saved = writeTraySetting(uiStore, key, value);
      const trayController = getTray();
      if (trayController) trayController.sync();
      return { ok: saved !== null, settings: saved };
    },
    // Close the window as the X does (the 'close' handler decides: hide to the tray, or really close).
    async winClose() { pw.win.close(); return { ok: true, destroyed: pw.win.isDestroyed(), visible: pw.win.isDestroyed() ? false : pw.win.isVisible() }; },
    async background() {
      const m = await backgroundModel();
      const strip = await pw.win.webContents.executeJavaScript(
        "JSON.stringify((b => b && { text: b.textContent, title: b.title })(document.getElementById('bg')))");
      return { ok: true, footer: m.footer, items: m.items.map(it => ({ label: it.label, open: it.open, stop: it.stop, port: it.row.port, exact: it.row.exact })), button: JSON.parse(strip) };
    },
    async backgroundStop(port) {
      const it = (await backgroundModel()).items.find(x => x.row.port === port);
      if (!it) return { ok: false, error: `no running session on port ${port}` };
      const r = await backgroundActions.stop(it.row);
      return { ok: true, outcome: r.outcome, how: r.how || null, text: r.text || null };
    },
    async backgroundOpen(port) {
      const it = (await backgroundModel()).items.find(x => x.row.port === port);
      if (!it) return { ok: false, error: `no running session on port ${port}` };
      if (!it.open) return { ok: false, error: 'that session has no Open' };
      return { ok: true, ...(backgroundActions.open(it.open) || { failed: true }) };
    },
    async backgroundStopAll() {
      const m = await backgroundModel();
      if (!m.stopAll) return { ok: false, error: 'no project root' };
      const r = await backgroundActions.stopAll(m.stopAll.rows);
      return { ok: true, ports: m.stopAll.rows.map(x => x.port),
        results: (r.results || []).map(x => ({ port: x.row.port, outcome: x.outcome })) };
    },
  };
  return api;
}

module.exports = { createProbeApi, runScreenshotPath };
