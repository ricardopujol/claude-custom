'use strict';
/**
 * The ?probe=1 dock driver: `window.__dockProbe`, the named actions verify/ probes run in this page (verify/probe-dock-tree.js
 * drives and measures the dock through them). Answers JSON text.
 *
 * Test-driver code, kept out of app/renderer.js. Loaded by app/renderer.html BEFORE renderer.js, and it does nothing at load:
 * renderer.js calls `dockProbe.install()` at the point the driver used to be defined, and only on a page main opened with
 * ?probe=1 (its probe driver is running). The actions read and assign renderer.js's top-level names at CALL time: classic
 * scripts share one global scope (the trap CLAUDE.md names), which is what lets this file reach them. The IIFE keeps this
 * file's own names (`rectOf`, `ptr`, `overlayState`) out of that scope; ONE name leaves it, `dockProbe`.
 */
(function (root) {

function install() {
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  // A pointer event as a mouse would make it, for the synthetic drags below: they run the same listeners a real one does.
  const ptr = (type, x, y) => new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, pointerType: 'mouse', isPrimary: true });
  const overlayState = () => ({
    zones: document.querySelectorAll('#dock-overlay .dz').length,
    hot: document.querySelectorAll('#dock-overlay .dz.hot').length,
    lines: document.querySelectorAll('#dock-overlay .dz.line').length,      // a place in the rail (#109)
    dragging: document.body.classList.contains('dock-dragging'),
    ghost: !!document.querySelector('#dock-ghost'),         // made on the fly by the drag, so not a getElementById
  });
  // The divider the gutter actions press (`a.path`, `a.i`), its centre, and the px a `delta` drag moves it along its own axis.
  const dividerAt = (a) => [...document.querySelectorAll('#dock > .dgutter')].find(el => el.dataset.path === String(a.path) && Number(el.dataset.i) === a.i);
  const centre = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const gutterStep = (g, delta) => [g.dataset.dir === 'row' ? delta : 0, g.dataset.dir === 'col' ? delta : 0];
  window.__dockProbe = (req) => {
    const a = (req && req.args) || {};
    switch (req && req.action) {
      case 'state': {
        // `focusTerm`: the keyboard goes to the terminal first, as a click on it would, so a real key reaches xterm's handler.
        if (a.focusTerm === true) term.focus();
        const groupInfo = el => ({
          id: el.dataset.group, shape: el.dataset.shape, rect: rectOf(el),
          tabs: [...el.querySelectorAll('.zone-tabs button[data-module]')].map(b => b.dataset.module),
          tabRects: [...el.querySelectorAll('.zone-tabs button[data-module]')].map(b => rectOf(b)),
          on: [...el.querySelectorAll('.zone-tabs button.on')].map(b => b.dataset.module),
          panels: [...el.querySelectorAll('.zone-panels > .panel.on')].map(p => p.dataset.panel),
          panelRects: [...el.querySelectorAll('.zone-panels > .panel.on')].map(p => rectOf(p)),
        });
        // Floats hang over the tree, so they are listed apart: the tree's boxes tile #dock, the floats don't.
        const groups = [...document.querySelectorAll('#dock > .dgroup:not(.dfloat)')].map(groupInfo);
        const floats = [...document.querySelectorAll('#dock-floats > .dfloat')].map(el => ({
          ...groupInfo(el), zIndex: Number(el.style.zIndex), display: getComputedStyle(el).display,
          bar: rectOf(el.querySelector('.zone-tabs')), grip: rectOf(el.querySelector('.dfloat-grip')),
        }));
        // The vault's field is tagged the first time it is asked for, so a later state shows whether it is the SAME node.
        const vaultField = document.getElementById('vault-search');
        if (vaultField && !vaultField.__probeTag) vaultField.__probeTag = Math.random().toString(36).slice(2);
        const rails = [...document.querySelectorAll('#dock > .drail')].map(el => ({
          dir: el.dataset.dir, rect: rectOf(el), modules: [...el.querySelectorAll('button')].map(b => b.dataset.module),
          // #85: where every tab is, and whether the rail can scroll to the ones it cannot fit (PR #168 Miguel Y4)
          tabRects: [...el.querySelectorAll('button')].map(b => rectOf(b)), id: el.dataset.rail || null,
          scroll: { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, overflowY: getComputedStyle(el).overflowY, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflowX: getComputedStyle(el).overflowX },
          names: el.dataset.names || null,
          tabTitles: [...el.querySelectorAll('button')].map(b => [b.title, b.getAttribute('aria-label')]),
          // rail tabs as emoji + name: what each says, the name's computed size and whether it sits on one line inside its tab
          faces: [...el.querySelectorAll('button')].map((b) => {
            const icon = b.querySelector('.rail-icon'); const name = b.querySelector('.rail-name');
            const cs = name ? getComputedStyle(name) : null;
            const ics = icon ? getComputedStyle(icon) : null;
            return {
              module: b.dataset.module, label: b.getAttribute('aria-label'), name: name ? name.textContent : null,
              fontPx: cs ? parseFloat(cs.fontSize) : null, writingMode: cs ? cs.writingMode : null, nameRect: name ? rectOf(name) : null,
              nameScrollWidth: name ? name.scrollWidth : null, nameClientWidth: name ? name.clientWidth : null,
              iconRect: icon ? rectOf(icon) : null, iconStroke: ics ? ics.stroke : null, iconStrokeWidth: ics ? parseFloat(ics.strokeWidth) : null,
              iconHidden: icon ? icon.getAttribute('aria-hidden') : null, buttonColor: getComputedStyle(b).color,
            };
          }),
        }));
        const gutters = [...document.querySelectorAll('#dock > .dgutter')].map(el => ({
          path: el.dataset.path, i: Number(el.dataset.i), dir: el.dataset.dir, rect: rectOf(el),
        }));
        // How the floats stack against everything else (PR #102 Y3): the layer's and the drag overlay's z-index, the
        // terminal's isolation, and where the terminal's own overlays are: inside #termwrap, whose context contains them.
        const zOf = id => Number(getComputedStyle(document.getElementById(id)).zIndex);
        const lockEl = document.getElementById('lock-overlay');
        const stack = {
          layerZ: zOf('dock-floats'), overlayZ: zOf('dock-overlay'), termwrapIsolation: getComputedStyle(document.getElementById('termwrap')).isolation,
          lockInTermwrap: !!lockEl && document.getElementById('termwrap').contains(lockEl),
          order: [...document.getElementById('dock').children].map(e => e.id || e.className.split(' ')[0]),
        };
        let proposed = null;
        try { proposed = fit.proposeDimensions() || null; } catch {}
        return JSON.stringify({
          ok: true, layout: placementLayout(), selection, own: ownLayout !== null, shown: [...shownModules], groups, floats, rails, gutters, stack,
          term: { cols: term.cols, rows: term.rows }, fit: proposed, sent: lastSentResize,
          termwrap: rectOf(document.getElementById('termwrap')), dock: rectOf(document.getElementById('dock')),
          termParent: document.getElementById('termwrap').parentNode.id, pushes: layoutPushes,
          header: !!document.querySelector('header') && getComputedStyle(document.querySelector('header')).display !== 'none',
          innerHeight: window.innerHeight, focus: focusOn, overlay: overlayState(), title: document.title,
          vaultNode: vaultField ? vaultField.__probeTag : null,
          // D4: a rail's popover, the keyboard move, the settle class, what a screen reader is told, and what holds focus.
          peek: peek ? peek.module : null,
          railState: railSt,           // #85: the dock rail's state
          popover: (() => {
            const pe = document.querySelector('#dock-floats > .dpeek');
            if (!pe) return null;
            return {
              module: pe.dataset.module, rect: rectOf(pe), z: getComputedStyle(pe).zIndex, from: pe.dataset.from || null,
              pin: (() => { const b = pe.querySelector('.dpin'); return b ? { text: b.textContent, pressed: b.getAttribute('aria-pressed') } : null; })(),
              animation: getComputedStyle(pe).animationName, bg: getComputedStyle(pe).backgroundColor, closing: !!pe.dataset.closing,
              // Is the popover what is on top at its own middle (above the terminal, the floats and the rails)?
              hit: (() => { const r = pe.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!top && !!top.closest && !!top.closest('.dpeek'); })(),
              tabs: [...pe.querySelectorAll('.zone-tabs button[data-module]')].map(b => b.dataset.module),
              on: [...pe.querySelectorAll('.zone-tabs button.on')].map(b => b.dataset.module),
              panels: [...pe.querySelectorAll('.zone-panels > .panel.on')].map(p => p.dataset.panel),
              panelRects: [...pe.querySelectorAll('.zone-panels > .panel.on')].map(p => rectOf(p)),
            };
          })(),
          settling: document.getElementById('dock').classList.contains('settling'),
          groupTransition: (() => { const g = document.querySelector('#dock > .dgroup'); return g ? getComputedStyle(g).transitionDuration : null; })(),
          announce: document.getElementById('dock-announce').textContent,
          kbMove: kbMove ? { id: kbMove.id, target: kbMove.target } : null,
          held: (() => {
            const e = document.activeElement;
            return e && e !== document.body ? { tag: e.tagName, cls: e.className, parent: e.parentNode ? e.parentNode.className : null, module: e.dataset ? e.dataset.module || null : null, role: e.getAttribute('role'), path: e.dataset ? e.dataset.path || null : null, i: e.dataset ? e.dataset.i || null : null } : null;
          })(),
          // Plain <script> files that fail to export break only the real window, never a unit test.
          exports: { fit: typeof (window.dockTree || {}).fit, applyBoxes: typeof (window.dockTreeView || {}).applyBoxes, zonesAt: typeof (window.dockDrag || {}).zonesAt },
        });
      }
      case 'boxes': return JSON.stringify({ ok: true, boxes: lastPlan ? lastPlan.boxes : [], splits: lastPlan ? lastPlan.splits : [] });
      // A small window, without an OS window to resize: #dock is held at `width` x `height` (either may be left
      // out, and none puts it back to filling its row). The tree is fitted to it exactly as to a real window.
      case 'squeeze': {
        const dock = document.getElementById('dock');
        dock.style.flex = a.width ? 'none' : '';
        dock.style.width = a.width ? `${a.width}px` : '';
        dock.style.height = a.height ? `${a.height}px` : '';
        dock.style.alignSelf = a.height ? 'flex-start' : '';
        renderLayout();
        break;
      }
      // The placement, read or replaced as a whole (`layout`: anything; it is normalized).
      case 'layout':
        if (a.layout !== undefined) commitPlacement(a.layout, { justThisTab: a.justThisTab === true });
        return JSON.stringify({ ok: true, layout: placementLayout() });
      case 'dock': commitPlacement(DTm.dock(settledLayout(), a.id, a.target), { justThisTab: a.justThisTab === true, select: String(a.id) }); break;
      case 'hide': commitPlacement(DTm.hide(settledLayout(), a.id), { justThisTab: a.justThisTab === true }); break;
      case 'show': commitPlacement(DTm.show(settledLayout(), a.id), { justThisTab: a.justThisTab === true, select: String(a.id) }); break;
      // Kept for the other probes (git, vault reconnect), which move a module to an edge or hide it by name.
      case 'move': commitPlacement(a.target === 'hide' ? DTm.hide(settledLayout(), a.id) : DTm.dock(settledLayout(), a.id, { edge: a.target }), { justThisTab: a.justThisTab === true, select: String(a.id) }); break;
      case 'select': selectModule(a.id); break;
      case 'focusMode': applyFocusMode(a.on === true); break;      // probe: the real focus-mode path (the rails are display:none, then drawn again)
      case 'leanClass': document.body.classList.toggle('lean', a.on === true); renderLayout(); break;      // probe: lean's display:none on the rails, and its resume draw
      case 'uiFont': takeFontSettings({ ...(fontSettings || {}), uiFont: a.name }); break;      // probe: a different Interface font, not saved
      case 'foldAll': toggleAllZones(); break;
      case 'dropOwn': dropOwnLayout({ makeGlobal: a.makeGlobal === true }); break;
      // A tab dragged to `to` ({ x, y } relative to #dock) by synthetic pointer events: down on the tab, two moves,
      // then what the overlay shows MID-drag, then the release (or Escape when `escape`).
      case 'drag': {
        const btn = document.querySelector(`.zone-tabs button[data-module="${CSS.escape(String(a.id))}"]`);
        if (!btn) return JSON.stringify({ ok: false, error: 'no such tab' });
        const from = btn.getBoundingClientRect();
        const d = document.getElementById('dock').getBoundingClientRect();
        const x0 = from.left + from.width / 2;
        const y0 = from.top + from.height / 2;
        const x1 = d.left + a.to.x;
        const y1 = d.top + a.to.y;
        btn.dispatchEvent(ptr('pointerdown', x0, y0));
        window.dispatchEvent(ptr('pointermove', x0 + 8, y0 + 8));
        window.dispatchEvent(ptr('pointermove', x1, y1));
        const during = overlayState();
        const draws0 = tabDragDraws;
        for (let k = 0; k < 3; k++) window.dispatchEvent(ptr('pointermove', x1, y1));   // the pointer has not moved to another zone
        during.idleRedraws = tabDragDraws - draws0;
        if (a.escape) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        else window.dispatchEvent(ptr('pointerup', x1, y1));
        window.dispatchEvent(ptr('pointerup', x1, y1));       // a no-op when the drag already ended: nothing stays pressed
        return JSON.stringify({ ok: true, during, after: overlayState() });
      }
      // A press and release on a tab without moving: it must select, not drag.
      case 'tabClick': {
        const btn = document.querySelector(`.zone-tabs button[data-module="${CSS.escape(String(a.id))}"]`);
        if (!btn) return JSON.stringify({ ok: false, error: 'no such tab' });
        const r = btn.getBoundingClientRect();
        btn.dispatchEvent(ptr('pointerdown', r.left + 3, r.top + 3));
        window.dispatchEvent(ptr('pointerup', r.left + 3, r.top + 3));
        btn.click();
        return JSON.stringify({ ok: true, after: overlayState() });
      }
      // BACKLOG #109 (verify/probe-rail-drag.js): a press on a rail button's ICON. `how`: 'click' (down, up, the click a browser
      // sends), 'drag' (down, 8 px, then to `to` ({ x, y } relative to #dock) or to the top of the rail button `before`, or under
      // the last one when `before` is null), 'hold' (down, still for 320 ms). `release: false` leaves a drag in flight for
      // `railRelease`. A release is followed by the click a browser would send to the pressed button, which a drag must swallow.
      case 'railPress': return (async () => {
        const btn = document.querySelector(`.drail button[data-module="${CSS.escape(String(a.id))}"]`);
        if (!btn) return JSON.stringify({ ok: false, error: 'no such rail button' });
        const icon = btn.querySelector('.rail-icon-box') || btn;
        const from = icon.getBoundingClientRect();
        // `pressAt` ({ x, y } relative to #dock): press there on the button instead of the icon's middle (PR #241 Dexter 1: the rim).
        const dockBox = document.getElementById('dock').getBoundingClientRect();
        const x0 = a.pressAt ? dockBox.left + a.pressAt.x : from.left + from.width / 2;
        const y0 = a.pressAt ? dockBox.top + a.pressAt.y : from.top + from.height / 2;
        icon.dispatchEvent(ptr('pointerdown', x0, y0));
        if (a.how === 'hold') {
          await new Promise(r => setTimeout(r, 320));
          // A hold, then a move to `to`: the drag the hold started, moved and dropped there.
          if (a.to) { const x1 = dockBox.left + a.to.x; const y1 = dockBox.top + a.to.y; window.dispatchEvent(ptr('pointermove', x1, y1)); window.__railPressAt = { x: x1, y: y1, btn }; }
        } else if (a.how === 'drag') {
          window.dispatchEvent(ptr('pointermove', x0 + 8, y0));
          let x1;
          let y1;
          if (a.to) { const d = document.getElementById('dock').getBoundingClientRect(); x1 = d.left + a.to.x; y1 = d.top + a.to.y; } else {
            const rail = btn.parentNode;
            const all = [...rail.querySelectorAll('button[data-module]')];
            const at = a.before === null ? null : all.find(b => b.dataset.module === a.before);
            const r = (at || all[all.length - 1]).getBoundingClientRect();
            x1 = r.left + r.width / 2;
            y1 = at ? r.top + 3 : Math.min(r.bottom + 4, rail.getBoundingClientRect().bottom - 2);
          }
          window.dispatchEvent(ptr('pointermove', x1, y1));
          window.__railPressAt = { x: x1, y: y1, btn };
        }
        const during = { ...overlayState(), lines: document.querySelectorAll('#dock-overlay .dz.line').length, ghostText: (document.querySelector('#dock-ghost') || {}).textContent || null };
        if (a.release === false) {
          window.__railPressAt = window.__railPressAt || { x: x0, y: y0, btn };
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));      // painted, so a screenshot shows it
          return JSON.stringify({ ok: true, during });
        }
        const at = window.__railPressAt || { x: x0, y: y0 };
        window.__railPressAt = null;
        window.dispatchEvent(ptr('pointerup', at.x, at.y));
        if (btn.isConnected) btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: at.x, clientY: at.y }));
        await new Promise(r => requestAnimationFrame(() => r()));
        return JSON.stringify({ ok: true, during, after: overlayState(), peek: peek ? peek.module : null });
      })();
      // A drag left in flight by railPress moved again: to the top of rail button `before` as it is NOW (after a scroll), or to `to`.
      // `scroll`: the dock rail's scrollTop is set first, as a wheel would, and the page's own scroll event runs.
      case 'railPressMove': return (async () => {
        const held = window.__railPressAt;
        if (!held) return JSON.stringify({ ok: false, error: 'no rail press in flight' });
        const rail = document.querySelector('#dock > .drail[data-rail="dock"]');
        if (typeof a.scroll === 'number' && rail) {
          rail.scrollTop = a.scroll;
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));     // the scroll event has run
        }
        // `resize`: the window's resize event mid-drag (PR #241 Miguel L7), and what the drag looks like after it.
        if (a.resize === true) {
          window.dispatchEvent(new Event('resize'));
          return JSON.stringify({ ok: true, after: overlayState() });
        }
        const linesAfterScroll = document.querySelectorAll('#dock-overlay .dz.line').length;
        let x1 = held.x;
        let y1 = held.y;
        if (a.before && rail) {
          const b = rail.querySelector(`button[data-module="${CSS.escape(String(a.before))}"]`);
          if (!b) return JSON.stringify({ ok: false, error: 'no such rail button' });
          const r = b.getBoundingClientRect();
          x1 = r.left + r.width / 2;
          y1 = r.top + 3;
        } else if (a.to) { const d = document.getElementById('dock').getBoundingClientRect(); x1 = d.left + a.to.x; y1 = d.top + a.to.y; }
        window.dispatchEvent(ptr('pointermove', x1, y1));
        window.__railPressAt = { ...held, x: x1, y: y1 };
        const line = document.querySelector('#dock-overlay .dz.line');
        const lineTop = line ? line.getBoundingClientRect().top : null;
        return JSON.stringify({ ok: true, linesAfterScroll, lines: document.querySelectorAll('#dock-overlay .dz.line').length, lineTop, pointerY: y1, scrollTop: rail ? rail.scrollTop : null });
      })();
      case 'railRelease': return (async () => {
        const at = window.__railPressAt;
        if (!at) return JSON.stringify({ ok: false, error: 'no rail press in flight' });
        window.__railPressAt = null;
        window.dispatchEvent(ptr('pointerup', at.x, at.y));
        if (at.btn.isConnected) at.btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: at.x, clientY: at.y }));
        await new Promise(r => requestAnimationFrame(() => r()));
        return JSON.stringify({ ok: true, after: overlayState(), peek: peek ? peek.module : null });
      })();
      // A divider dragged by `delta` px (synthetic pointer events on the bar), in two steps; `hold` leaves the bar pressed.
      case 'gutter': {
        const g = dividerAt(a);
        if (!g) return JSON.stringify({ ok: false, error: 'no such divider' });
        const [x0, y0] = centre(g);
        const [dx, dy] = gutterStep(g, a.delta);
        g.dispatchEvent(ptr('pointerdown', x0, y0));
        window.dispatchEvent(ptr('pointermove', x0 + dx / 2, y0 + dy / 2));
        window.dispatchEvent(ptr('pointermove', x0 + dx, y0 + dy));
        window.dispatchEvent(ptr('pointerup', x0 + dx, y0 + dy));
        return JSON.stringify({ ok: true });
      }
      // PR #100 Miguel I2: a drag whose release never comes (no pointerup is sent). `kind` is 'tab' (`id`) or
      // 'gutter' (`path`, `i`, `delta`); `how` is 'nobutton' (a move arrives with no button down) or 'blur'.
      case 'abortedDrag': {
        const gut = a.kind === 'gutter';
        const el = gut
          ? dividerAt(a)
          : document.querySelector(`.zone-tabs button[data-module="${CSS.escape(String(a.id))}"]`);
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        const [x0, y0] = centre(el);
        const step = gut ? (el.dataset.dir === 'row' ? [a.delta, 0] : [0, a.delta]) : [30, 30];
        const snap = () => ({ ...overlayState(), divider: dividerDrag !== null, drawn: dragLayout !== null });
        el.dispatchEvent(ptr('pointerdown', x0, y0));
        window.dispatchEvent(ptr('pointermove', x0 + step[0] / 2, y0 + step[1] / 2));
        window.dispatchEvent(ptr('pointermove', x0 + step[0], y0 + step[1]));
        const during = snap();
        if (a.how === 'blur') window.dispatchEvent(new Event('blur'));
        else window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + step[0], clientY: y0 + step[1], button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        return JSON.stringify({ ok: true, during, after: snap() });
      }
      // PR #100 Dexter F6: a divider is pressed and moved, ANOTHER window's layout arrives (`pushed`, the same
      // path as the main-process push), then the divider is released.
      case 'gutterRace': {
        const g = dividerAt(a);
        if (!g) return JSON.stringify({ ok: false, error: 'no such divider' });
        const [x0, y0] = centre(g);
        const [dx, dy] = gutterStep(g, a.delta);
        g.dispatchEvent(ptr('pointerdown', x0, y0));
        window.dispatchEvent(ptr('pointermove', x0 + dx, y0 + dy));
        globalLayout = DTm.normalize(a.pushed, MODULE_IDS);
        window.dispatchEvent(ptr('pointerup', x0 + dx, y0 + dy));
        return JSON.stringify({ ok: true });
      }
      // D2: a float moved by its bar's empty part (`what: 'bar'`), by its left handle (`what: 'handle'`) or resized by
      // its grip (`what: 'grip'`) by `dx`, `dy` px, as synthetic pointer events: down, `moves` moves in ONE frame
      // (default 2), a frame to draw them, the release. `how` instead of a release: 'nobutton' (a move with no
      // button down), 'blur', 'jitter' (a 1 px move and back, then the release: nothing was chosen) or 'return'
      // (dragged by `dx`, `dy`, brought back to where it started, released there), as
      // `abortedDrag` does for the others. Reports how many times the drag drew and how many resizes reached the pty.
      case 'floatDrag': return (async () => {
        const el = document.querySelector(`#dock-floats > .dfloat[data-group="${CSS.escape(String(a.id))}"]`);
        if (!el) return JSON.stringify({ ok: false, error: 'no such float' });
        const target = a.what === 'grip' ? el.querySelector('.dfloat-grip') : el.querySelector('.zone-tabs');
        const r = target.getBoundingClientRect();
        // The bar's empty part is its right end; the handle is the 18 px at its left; the grip is small, so its middle.
        const x0 = a.what === 'grip' ? r.left + r.width / 2 : (a.what === 'handle' ? r.left + 8 : r.right - 6);
        const y0 = r.top + r.height / 2;
        const hit = document.elementFromPoint(x0, y0) === target;   // a real hit test: is what is under the pointer the bar (or the grip)?
        const frame = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        const snap = () => ({ drag: floatDrag !== null, drawn: dragLayout !== null, selecting: document.body.classList.contains('dock-dragging') });
        const draws0 = floatDragDraws;
        const sends0 = resizeSends;
        const dx = a.how === 'jitter' ? 1 : a.dx;
        const dy = a.how === 'jitter' ? 0 : a.dy;
        target.dispatchEvent(ptr('pointerdown', x0, y0));
        const moves = Number.isInteger(a.moves) && a.moves > 0 ? a.moves : 2;
        for (let k = 1; k <= moves; k++) window.dispatchEvent(ptr('pointermove', x0 + dx * k / moves, y0 + dy * k / moves));
        const back = a.how === 'jitter' || a.how === 'return';    // 'return': dragged away, then back to where it started
        if (back) window.dispatchEvent(ptr('pointermove', x0, y0));
        const sync = snap();                                      // before the frame: nothing is drawn yet
        await frame();
        const during = { ...snap(), draws: floatDragDraws - draws0 };
        if (a.how === 'blur') window.dispatchEvent(new Event('blur'));
        else if (a.how === 'nobutton') window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + dx, clientY: y0 + dy, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        else window.dispatchEvent(ptr('pointerup', back ? x0 : x0 + dx, back ? y0 : y0 + dy));
        await new Promise(res => setTimeout(res, 60));            // a queued fit, if the release asked for one, has run
        return JSON.stringify({ ok: true, hit, sync, during, after: snap(), resizes: resizeSends - sends0 });
      })();
      // D2: a press and release on a float's body (or, with `bar`, on its bar's empty part): it is raised.
      case 'floatPress': {
        const el = document.querySelector(`#dock-floats > .dfloat[data-group="${CSS.escape(String(a.id))}"]`);
        if (!el) return JSON.stringify({ ok: false, error: 'no such float' });
        const target = a.bar ? el.querySelector('.zone-tabs') : el.querySelector('.zone-panels');
        const r = target.getBoundingClientRect();
        const x0 = a.bar ? r.right - 6 : r.left + r.width / 2;
        const y0 = r.top + r.height / 2;
        target.dispatchEvent(ptr('pointerdown', x0, y0));
        window.dispatchEvent(ptr('pointerup', x0, y0));
        return JSON.stringify({ ok: true });
      }
      // The menus, opened as a click would, so a screenshot can look at them.
      case 'openMenu':
        if (a.which === 'move') openMoveMenu(String(a.id), 300, 200); else openLayoutMenu();
        return JSON.stringify({ ok: true,
          items: [...layoutMenu.querySelectorAll('button')].map(b => ({ text: b.textContent, disabled: b.disabled, on: b.classList.contains('on') })),
          rows: [...layoutMenu.querySelectorAll('label')].map((l) => {
            const input = l.querySelector('input');
            return { text: l.textContent, id: (input && input.dataset.module) || null, checked: !!(input && input.checked) };
          }) });
      // A panel's check in the open Window menu, clicked as a pointer would.
      case 'menuTick': {
        const box = layoutMenu.querySelector(`input[data-module="${CSS.escape(String(a.id))}"]`);
        if (!box) return JSON.stringify({ ok: false, error: 'no such row' });
        box.click();
        return JSON.stringify({ ok: true });
      }
      case 'menuButton': {
        const b = [...layoutMenu.querySelectorAll('button')].find(x => x.textContent === a.text);
        if (!b) return JSON.stringify({ ok: false, error: 'no such button' });
        b.click();
        return JSON.stringify({ ok: true });
      }
      case 'closeMenu': closeLayoutMenu(); break;
      // D4 (verify/probe-dock-tree.js): a rail's button pressed as a pointer would (`byKey`: as Enter does, detail 0), a group
      // collapsed through the page's own function, a key sent to what holds focus (or to `selector`), a double-click, a
      // divider focused, and the tab's menu opened by the context-menu event a focused tab gets from Shift+F10.
      case 'railClick': {
        const b = document.querySelector(`.drail button[data-module="${CSS.escape(String(a.id))}"]`);
        if (!b) return JSON.stringify({ ok: false, error: 'no such rail button' });
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: a.byKey === true ? 0 : 1 }));
        return JSON.stringify({ ok: true });
      }
      // Whether the page reports the (real) pointer over a dock-rail icon, so a probe's "hovering opened nothing" has a positive control.
      case 'isHovered': {
        const b = document.querySelector(`.drail[data-rail="dock"] button[data-module="${CSS.escape(String(a.id))}"]`);
        return JSON.stringify({ ok: !!b, hovered: !!b && b.matches(':hover') });
      }
      // The Pin / Pinned button pressed (`on: 'panel'` for the open popover's, else the docked group's for `module`).
      case 'pinClick': {
        const b = a.on === 'panel' ? document.querySelector('.dpeek .dpin') : document.querySelector(`.dgroup .dpin[data-pin="${CSS.escape(String(a.module))}"]`);
        if (!b) return JSON.stringify({ ok: false, error: 'no Pin button' });
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        return JSON.stringify({ ok: true });
      }
      // #85: the tab menu's "Just this tab" box ticked as a pointer would, and the dock rail scrolled to its end.
      case 'menuCheck': {
        const box = [...layoutMenu.querySelectorAll('label')].find(l => /Just this tab/.test(l.textContent));
        const input = box && box.querySelector('input');
        if (!input || input.disabled) return JSON.stringify({ ok: false, error: 'no usable Just this tab box' });
        if (!input.checked) input.click();
        return JSON.stringify({ ok: true });
      }
      case 'railScroll': {
        const el = document.querySelector('#dock > .drail[data-rail="dock"]');
        if (!el) return JSON.stringify({ ok: false, error: 'no dock rail' });
        el.scrollTop = a.to === 'end' ? el.scrollHeight : 0;
        return JSON.stringify({ ok: true });
      }
      case 'collapse': toggleGroupCollapse(String(a.id)); break;
      // A drop as the person makes it, with the motion read at that moment: whether the dock settles, over what, and that it ends.
      case 'settleProbe': return (async () => {
        const dockEl = document.getElementById('dock');
        window.matchMedia = q => ({ matches: a.reduced === true && /prefers-reduced-motion/.test(String(q)), media: String(q), addEventListener() {}, removeEventListener() {} });
        commitPlacement(DTm.dock(settledLayout(), a.id, a.target), { select: String(a.id) });
        const dur = sel => { const el = document.querySelector(sel); return el ? getComputedStyle(el).transitionDuration : null; };
        const during = { settling: dockEl.classList.contains('settling'), group: dur('#dock > .dgroup'), gutter: dur('#dock > .dgutter'), termwrap: dur('#termwrap') };
        await new Promise(r => setTimeout(r, 400));
        return JSON.stringify({ ok: true, during, after: { settling: dockEl.classList.contains('settling'), group: dur('#dock > .dgroup') } });
      })();
      // Reduced motion, pretended: the page asks matchMedia at the moment of a drop, so this is what it will read.
      case 'reducedMotion': {
        window.matchMedia = q => ({ matches: a.on === true && /prefers-reduced-motion/.test(String(q)), media: String(q), addEventListener() {}, removeEventListener() {} });
        return JSON.stringify({ ok: true });
      }
      case 'key': {
        const el = a.selector ? document.querySelector(a.selector) : (document.activeElement || document.body);
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        const ev = new KeyboardEvent('keydown', { key: a.key, shiftKey: a.shift === true, bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return JSON.stringify({ ok: true, prevented: ev.defaultPrevented });
      }
      case 'focus': {
        const el = document.querySelector(String(a.selector));
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        el.focus();
        return JSON.stringify({ ok: true });
      }
      // Focus moved INTO an element the way the keyboard does it. A probe window that never got OS focus fires no focus events for
      // el.focus(), so then the event the page would have seen is dispatched by hand.
      case 'focusInto': {
        const el = document.querySelector(String(a.selector));
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        const prev = document.activeElement;
        el.focus();
        // `fromNowhere` is a window regaining focus: a focusin with no relatedTarget, always made by hand.
        const real = document.hasFocus() && a.fromNowhere !== true;
        if (a.fromNowhere === true) el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: null }));
        else if (!real) el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: prev }));
        return JSON.stringify({ ok: true, real });
      }
      case 'dblclick': {
        const el = document.querySelector(String(a.selector));
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        return JSON.stringify({ ok: true });
      }
      case 'outsidePress': {
        const el = document.querySelector(String(a.selector));
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        el.dispatchEvent(ptr('pointerdown', 5, 5));
        return JSON.stringify({ ok: true });
      }
      case 'tabMenu': {
        const b = document.querySelector(`.zone-tabs button[data-module="${CSS.escape(String(a.id))}"], .drail button[data-module="${CSS.escape(String(a.id))}"]`);
        if (!b) return JSON.stringify({ ok: false, error: 'no such tab' });
        const r = b.getBoundingClientRect();
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.bottom }));
        return JSON.stringify({ ok: true, items: [...layoutMenu.querySelectorAll('button')].map(x => x.textContent), held: document.activeElement ? document.activeElement.textContent : null });
      }
      // Layout presets (D3, verify/probe-dock-tree.js): what the list and the open menu's Presets section hold ...
      case 'presets':
        return JSON.stringify({
          ok: true, exported: typeof (window.dockPresets || {}).thumbBoxes, loaded: presetsState.loaded, usable: presetsState.usable,
          names: presetsState.list.map(p => p.name), mode: presetUi.mode, menuOpen: !layoutMenu.hidden, pushes: presetPushes,
          rows: [...layoutMenu.querySelectorAll('.lm-preset')].map(r => ({
            name: r.dataset.preset, boxes: r.querySelectorAll('.lm-thumb i').length, unknown: !!r.querySelector('.lm-thumb.unknown'),
            labels: [...r.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.textContent),
            focusable: [...r.querySelectorAll('button')].every(b => b.tabIndex >= 0 && !b.disabled),
          })),
          notes: [...layoutMenu.querySelectorAll('.lm-note')].map(n => n.textContent),
          saveOpen: !!layoutMenu.querySelector('[data-preset-act="save-open"]'),
          fields: [...layoutMenu.querySelectorAll('input[data-preset-field]')].map(i => ({ action: i.dataset.presetField, value: i.value })),
          asking: [...layoutMenu.querySelectorAll('.lm-row .lm-name')].map(s => s.textContent),
          kept: presetsState.kept || 0, busy: presetsState.busy === true,
          // where the menu and the controls under the list sit, against the window (B1: it never grows past it)
          fit: (() => {
            const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
            const list = layoutMenu.querySelector('.lm-presets-list');
            const button = (text) => [...layoutMenu.querySelectorAll('button')].find(b => b.textContent.trim() === text);
            const just = [...layoutMenu.querySelectorAll('label')].find(l => l.textContent.includes('Just this tab'));
            return {
              windowHeight: window.innerHeight, menu: box(layoutMenu),
              list: list ? { ...box(list), scrollHeight: list.scrollHeight, clientHeight: list.clientHeight } : null,
              save: box(layoutMenu.querySelector('[data-preset-act="save-open"]')), reset: box(button('Reset layout')), just: box(just),
              resetToGlobal: box(button('Reset to global')), makeGlobal: box(button('Make this global')), active: box(document.activeElement),
            };
          })(),
          // where keyboard focus is, as the probe can read it: a preset's control, a field, the Window button or the page
          active: (() => {
            const a = document.activeElement;
            if (!a || a === document.body) return { body: true };
            const row = a.closest ? a.closest('.lm-preset') : null;
            return {
              tag: a.tagName, id: a.id || null, act: (a.dataset && a.dataset.presetAct) || null, field: (a.dataset && a.dataset.presetField) || null,
              preset: row ? row.dataset.preset : null, label: a.getAttribute ? a.getAttribute('aria-label') : null,
              selection: a.tagName === 'INPUT' && a.type === 'text' ? [a.selectionStart, a.selectionEnd, a.value.length] : null,
            };
          })(),
        });
      // ... and a click on, or typing into, an element of the open menu (a CSS selector), as a pointer and keys would.
      case 'menuClick': {
        const el = layoutMenu.querySelector(String(a.selector));
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        el.click();
        return JSON.stringify({ ok: true });
      }
      case 'menuType': {
        const el = layoutMenu.querySelector(String(a.selector));
        if (!el) return JSON.stringify({ ok: false, error: 'no such element' });
        if (typeof a.text === 'string') { el.value = a.text; el.dispatchEvent(new Event('input', { bubbles: true })); }
        if (typeof a.key === 'string') el.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, bubbles: true, cancelable: true }));
        return JSON.stringify({ ok: true });
      }
      // Layout pass L3 (verify/probe-git-tree.js): read the Git panel, hover a spoke, pin and jump.
      case 'gitState': {
        const body = document.getElementById('git-body');
        const svg = body.querySelector('.git-svg');
        return JSON.stringify({
          ok: true, status: document.getElementById('git-status').textContent,
          spokes: [...body.querySelectorAll('.git-spoke')].map(g => ({ name: g.dataset.name, cls: g.getAttribute('class'),
            ring: !!g.querySelector('.git-ring'), square: !!g.querySelector('rect.git-tip'), dashed: !!g.querySelector('.git-stem.dashed') })),
          hub: (body.querySelector('.git-hub-name') || {}).textContent || null,
          foot: (body.querySelector('.git-foot') || {}).textContent || null,
          labels: [...body.querySelectorAll('.git-label')].map(t => t.textContent),
          svg: svg ? rectOf(svg) : null, panel: rectOf(body),
          narrow: document.getElementById('git-dial').classList.contains('narrow'),
          // PR #85 review: listeners wired once however many redraws; pin and focus survive a redraw
          wired: (document.getElementById('git-dial').gitState || {}).wired || 0,
          renders: (document.getElementById('git-dial').gitState || {}).renders || 0,
          pinned: ((document.getElementById('git-dial').gitState || {}).pinned) || null,
          cardShown: !!document.querySelector('.git-card') && !document.querySelector('.git-card').hidden,
          cardText: (document.querySelector('.git-card') || {}).textContent || '',
          focused: document.activeElement && document.activeElement.getAttribute
            ? (document.activeElement.getAttribute('data-name')
              || (document.activeElement.classList && document.activeElement.classList.contains('git-act')
                ? (document.activeElement.dataset.act === 'jump' ? 'jump' : 'act:' + document.activeElement.dataset.act) : null)) : null,
          // Enhancement #46: the drawer, its layout, its actions (enabled or not, and why), its answer
          drawerShown: !!document.querySelector('.git-drawer') && !document.querySelector('.git-drawer').hidden,
          drawerText: (document.querySelector('.git-drawer') || {}).textContent || '',
          drawerRect: document.querySelector('.git-drawer') ? rectOf(document.querySelector('.git-drawer')) : null,
          beside: document.getElementById('git-dial').classList.contains('beside'),
          acts: [...document.querySelectorAll('.git-drawer .git-act')].map(b => ({ act: b.dataset.act, label: b.textContent,
            disabled: b.getAttribute('aria-disabled') === 'true', title: b.title, described: b.getAttribute('aria-describedby'),
            why: ((b.parentElement && b.parentElement.querySelector('.git-act-why')) || {}).textContent || null })),
          reviews: [...document.querySelectorAll('.git-drawer .git-drawer-reviews > *')].map(x => x.textContent),
          people: [...document.querySelectorAll('.git-drawer .git-drawer-who .p')].map(x => x.textContent),
          said: (document.querySelector('#git-body .git-said') || {}).textContent || '',
          saidNodes: document.querySelectorAll('#git-body [role="status"]').length,
          sparkEls: body.querySelectorAll('.git-spark').length,
          boldInPanel: body.querySelectorAll('b:not(.git-foot b)').length,
          hubTextShown: !!body.querySelector('.git-hub-name') && getComputedStyle(body.querySelector('.git-hub-name')).display !== 'none',
        });
      }
      case 'gitRefresh': requestGitTree(); break;
      // the same answer again (must draw nothing), or one that changed (must keep the pin and focus)
      case 'gitRerender': {
        if (!lastGitTree) return JSON.stringify({ ok: false, error: 'no tree yet' });
        const t = a.changed ? { ...lastGitTree, totalSpend: (lastGitTree.totalSpend || 0) + 1 } : lastGitTree;
        renderGitTree(t);
        break;
      }
      // The Graph view (verify/probe-git-graph.js): read it, switch to it, click a commit, press a key, redraw it.
      case 'ggState': {
        const body = document.getElementById('git-body');
        const g = document.getElementById('git-graph');
        const st = g.ggState || {};
        const scroll = g.querySelector('.gg-scroll');
        const detail = g.querySelector('.gg-detail');
        const shown = el => !!el && !el.hidden && getComputedStyle(el).display !== 'none';
        return JSON.stringify({
          ok: true, view: gitView,
          graphShown: shown(g), dialShown: shown(document.getElementById('git-dial')),
          pressed: [...document.querySelectorAll('#git-view button')].map(b => b.dataset.view + ':' + b.getAttribute('aria-pressed')),
          status: document.getElementById('git-graph-status').textContent,
          rows: [...g.querySelectorAll('.gg-row')].map(r => ({ hash: r.dataset.hash, msg: r.querySelector('.gg-msg').textContent,
            refs: [...r.querySelectorAll('.gg-ref')].map(x => x.textContent), sel: r.classList.contains('sel'), rect: rectOf(r) })),
          dots: [...g.querySelectorAll('.gg-dot')].map(d => ({ cx: Number(d.getAttribute('cx')), cy: Number(d.getAttribute('cy')),
            cls: d.getAttribute('class') })),
          edges: g.querySelectorAll('.gg-edge').length,
          curves: [...g.querySelectorAll('.gg-edge')].filter(p => p.getAttribute('d').includes('C')).length,
          svg: g.querySelector('.gg-svg') ? rectOf(g.querySelector('.gg-svg')) : null, panel: rectOf(body),
          scroll: scroll ? { top: scroll.scrollTop, height: scroll.scrollHeight, client: scroll.clientHeight, rect: rectOf(scroll) } : null,
          detail: shown(detail) ? { title: detail.querySelector('.gg-detail-title').textContent, meta: detail.querySelector('.gg-detail-meta').textContent,
            rect: rectOf(detail),
            acts: [...detail.querySelectorAll('.git-act')].map(b => ({ act: b.dataset.act, label: b.textContent, disabled: b.getAttribute('aria-disabled') === 'true',
              why: ((b.parentElement && b.parentElement.querySelector('.git-act-why')) || {}).textContent || null })) } : null,
          said: (g.querySelector('.gg-said') || {}).textContent || '',
          renders: st.renders || 0, wired: st.wired || 0,
          saved: window.gitGraphDisplay.readView(storageOrNull(), gitViewProject),
          focused: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.hash || null : null,
          lineHeightOk: [...g.querySelectorAll('.gg-row')].every(r => Math.round(r.getBoundingClientRect().height) === window.gitGraphDisplay.ROW_H),
        });
      }
      case 'ggView': setGitView(String(a.view), { save: a.save !== false }); break;
      case 'ggClick': {
        const r = [...document.querySelectorAll('#git-graph .gg-row')].find(x => x.dataset.hash === a.hash || x.dataset.hash.startsWith(String(a.hash)));
        if (!r) return JSON.stringify({ ok: false, error: 'no such commit' });
        r.focus();       // a real click on a row focuses it
        r.click();
        break;
      }
      case 'ggAct': {
        const btn = document.querySelector('#git-graph .gg-detail .git-act[data-act="' + String(a.act) + '"]');
        if (!btn) return JSON.stringify({ ok: false, error: 'no action ' + a.act });
        btn.click();
        return JSON.stringify({ ok: true });
      }
      case 'ggKey': {
        const target = document.activeElement || document.body;
        target.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, bubbles: true, cancelable: true }));
        break;
      }
      case 'ggRerender': renderGitGraph(); break;
      case 'gitKey': {
        // a key on the focused element, as a keyboard would send it
        const target = document.activeElement || document.body;
        target.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, bubbles: true, cancelable: true }));
        break;
      }
      case 'gitFocus': {
        const g = [...document.querySelectorAll('.git-spoke')].find(x => x.dataset.name === a.name);
        if (!g) return JSON.stringify({ ok: false, error: `no spoke ${a.name}` });
        g.focus();
        break;
      }
      case 'gitHover': case 'gitPin': {
        const g = [...document.querySelectorAll('.git-spoke')].find(x => x.dataset.name === a.name);
        if (!g) return JSON.stringify({ ok: false, error: `no spoke ${a.name}` });
        const r = g.getBoundingClientRect();
        const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true };
        // mouseover, not mouseenter: the dial finds its spoke by delegation, and mouseenter doesn't bubble
        g.dispatchEvent(new MouseEvent(req.action === 'gitHover' ? 'mouseover' : 'click', at));
        const card = document.querySelector('.git-card');
        const drawer = document.querySelector('.git-drawer');
        const jumpBtn = drawer && drawer.querySelector('.git-act[data-act="jump"]');
        return JSON.stringify({ ok: true, hidden: card.hidden, text: card.textContent, card: rectOf(card),
          panel: rectOf(document.getElementById('git-body')),
          drawerShown: !!drawer && !drawer.hidden, drawerText: drawer ? drawer.textContent : '',
          jump: !!jumpBtn && jumpBtn.getAttribute('aria-disabled') === 'false' });
      }
      case 'gitJump': {
        const btn = document.querySelector('.git-drawer .git-act[data-act="jump"]');
        if (!btn) return JSON.stringify({ ok: false, error: 'no jump button' });
        btn.click();
        return JSON.stringify({ ok: true });
      }
      // a drawer action, clicked as a pointer would (a disabled one does nothing, and says why beside it)
      case 'gitAct': {
        const btn = document.querySelector('.git-drawer .git-act[data-act="' + String(a.act) + '"]');
        if (!btn) return JSON.stringify({ ok: false, error: 'no action ' + a.act });
        // `times`: a double click (or a held Enter's repeats), back to back in one task (PR #93 F4)
        const times = Number.isInteger(a.times) && a.times > 1 && a.times <= 3 ? a.times : 1;
        for (let i = 0; i < times; i++) btn.click();
        return JSON.stringify({ ok: true });
      }
      // the swing's state; `pointer` puts the pointer over the dial ('in') or takes it away ('out')
      case 'gitMotion': {
        const dial = document.getElementById('git-dial');
        if (a.pointer === 'in') dial.dispatchEvent(new Event('pointerenter'));
        if (a.pointer === 'out') dial.dispatchEvent(new Event('pointerleave'));
        return JSON.stringify({ ok: true, ...window.gitRingsDisplay.motionState(dial) });
      }
      // what the shell says of each worktree's tab (asked now, not at the next poll)
      case 'gitTabs': return requestGitTabs().then(() => JSON.stringify({ ok: true, tabs: lastGitTabs }));
      // this tab's own terminal screen: what its session's pty has shown
      case 'gitScreen': return JSON.stringify({ ok: true, text: screenLines().join('\n') });
      // docs drift (verify/probe-docs-drift.js): the list as painted, and a click on a note's Dismiss button
      case 'driftState': {
        const el = document.getElementById('drift-list');
        const box = el.getBoundingClientRect();
        return JSON.stringify({
          ok: true, hidden: el.hidden, text: el.textContent, html: el.innerHTML, shown: box.width > 0 && box.height > 0,
          rows: [...el.querySelectorAll('.drift-row')].map(r => ({ doc: r.querySelector('.drift-doc b').textContent, sentence: r.querySelector('.drift-sentence').textContent, why: r.querySelector('.drift-why').textContent, meta: r.querySelector('.drift-meta').textContent })),
          note: (el.querySelector('.drift-note') || {}).textContent || null,
          label: (el.querySelector('.drift-label') || {}).textContent || null,
          color: getComputedStyle(el).color, background: getComputedStyle(document.getElementById('git-body')).backgroundColor,
        });
      }
      case 'driftDismiss': {
        const btn = document.querySelector('#drift-list [data-drift-dismiss]');
        if (!btn) return JSON.stringify({ ok: false, error: 'no note to dismiss' });
        btn.click();
        return JSON.stringify({ ok: true });
      }
      // backlog #44 + #47 (verify/probe-worktree-occupancy.js): the banner, the confirm and the card lines as
      // painted; a keystroke through xterm's own input path (term.input fires onData as typing does); a click on
      // one of the page's occupancy controls; and the session's turn, as the host's `turn` message would set it.
      case 'occState': return JSON.stringify({
        ok: true,
        bar: barState(),
        confirm: {
          hidden: occupancyEls.confirm.hidden, warn: occupancyEls.confirm.classList.contains('warn'),
          text: document.getElementById('occupancy-confirm-text').textContent,
        },
        here: occupancy.here.length, launched: occupancy.launched.length,
        where: [...document.querySelectorAll('.agent-where')].map(b => ({ agent: b.closest('.agent').dataset.agent, text: b.textContent, title: b.title })),
        visitors: occStateVisitors(),
      });
      case 'occKey':
        if (typeof a.data !== 'string' || !a.data || a.data.length > 200) return JSON.stringify({ ok: false, error: 'occKey needs text' });
        term.input(a.data, true);
        return JSON.stringify({ ok: true });
      case 'occClick': {
        const el = { type: occupancyEls.confirm.querySelector('#occupancy-type'), wait: occupancyEls.confirm.querySelector('#occupancy-wait'),
          jump: barEls.chips.querySelector('button.bar-chip'), where: document.querySelector('.agent-where'),
          visitorJump: document.querySelector('.agent-visitor-jump') }[a.target];
        const hiddenAnswer = (a.target === 'type' || a.target === 'wait') && occupancyEls.confirm.hidden;
        if (!el || el.hidden || hiddenAnswer) return JSON.stringify({ ok: false, error: `nothing to click for ${a.target}` });
        el.click();
        return JSON.stringify({ ok: true });
      }
      case 'occTurn':
        sessionTurn = ['idle', 'turn', 'prompt'].includes(a.turn) ? a.turn : null;
        paintBar();
        reportTabStatus();
        return JSON.stringify({ ok: true, turn: sessionTurn });
      // backlog #49 + #52 (verify/probe-terminal-bar.js): the bar as painted and the buffer it reads; a scroll of the
      // terminal (which goes through xterm's own onScroll, as a wheel does); a click on the prompt part or a chip.
      case 'barState': return JSON.stringify({ ok: true, ...barState() });
      // BACKLOG #157 (verify/probe-chat-view.js): the chat view as drawn, and what a person does to it.
      case 'chatState': {
        const root = document.getElementById('chat-view');
        const log = document.getElementById('chat-log');
        const flip = document.getElementById('chat-flip');
        return JSON.stringify({
          ok: true, wanted: chatWanted, shown: chatShown, rootHidden: root.hidden, bodyChatOn: document.body.classList.contains('chat-on'),
          flip: { hidden: flip.hidden, text: flip.textContent }, sendNote: document.getElementById('chat-sendnote').textContent,
          inputValue: document.getElementById('chat-input').value, working: !document.getElementById('chat-working').hidden,
          btn: { pressed: chatBtn.getAttribute('aria-pressed'), hidden: chatBtn.hidden },
          bubbles: [...log.querySelectorAll('.chat-msg')].map(b => ({ cls: b.className, text: b.textContent })),
          copyButtons: [...log.querySelectorAll('.chat-copy')].map(b => ({ label: b.getAttribute('aria-label'), text: b.textContent })),
          logText: log.textContent, term: { cols: term.cols, rows: term.rows }, resizeSends,
          rootRect: rectOf(root), termRect: rectOf(document.getElementById('term')),
          // #171: what the chat paints over the background, and whether the live terminal's pixels are seen
          rootBg: getComputedStyle(root).backgroundColor, termOpacity: getComputedStyle(document.getElementById('term')).opacity,
          hasBg: document.body.classList.contains('has-bg'), lookMode: document.documentElement.getAttribute('data-look-mode'),
          // #172: the conversation's zoom as painted, the value the page holds, and the terminal's font (which must never move with it)
          logZoom: getComputedStyle(log).zoom, chatZoom: chatZoomSaver.current(), termFontSize: term.options.fontSize,
          // PR #233 F11: where the conversation is scrolled (at the bottom = within chat-display's 40 px of it)
          logScroll: { top: log.scrollTop, height: log.scrollHeight, client: log.clientHeight, atBottom: log.scrollHeight - log.scrollTop - log.clientHeight <= 40 },
          focusInChat: !!(document.activeElement && root.contains(document.activeElement)),
        });
      }
      case 'chatDo': {
        if (a.what === 'toggle') { chatBtn.click(); return JSON.stringify({ ok: true }); }
        if (a.what === 'clearInput') { document.getElementById('chat-input').value = ''; return JSON.stringify({ ok: true }); }
        if (a.what === 'key') { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); return JSON.stringify({ ok: true }); }
        // PR #233 F11 / F13: put the conversation at its bottom; take the keyboard out of the chat's type box (as a click on its text does)
        if (a.what === 'scrollBottom') { const l = document.getElementById('chat-log'); l.scrollTop = l.scrollHeight; return JSON.stringify({ ok: true }); }
        if (a.what === 'blur') { if (document.activeElement) document.activeElement.blur(); return JSON.stringify({ ok: true, active: document.activeElement ? document.activeElement.tagName : null }); }
        // #172: a wheel over the conversation, as a mouse sends it; `cancelled` is whether the page's handler stopped Chromium's own zoom
        if (a.what === 'wheel') {
          const target = document.getElementById('chat-log');
          const r = target.getBoundingClientRect();
          const ev = new WheelEvent('wheel', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, deltaY: Number(a.deltaY) || 0, ctrlKey: a.ctrl === true, bubbles: true, cancelable: true });
          return JSON.stringify({ ok: true, cancelled: !target.dispatchEvent(ev) });
        }
        if (a.what === 'type') {
          if (typeof a.text !== 'string' || !a.text || a.text.length > 2000) return JSON.stringify({ ok: false, error: 'type needs text' });
          document.getElementById('chat-input').value = a.text;
          return chatUi.submit().then(() => JSON.stringify({ ok: true, boxAfter: document.getElementById('chat-input').value }));
        }
        // Copy through the real bridge, then put the person's own clipboard text back. An image on the clipboard is never touched: no check.
        if (a.what === 'copy') {
          const buttons = [...document.querySelectorAll('#chat-log .chat-copy')].filter(b => (b.getAttribute('aria-label') || '').includes(String(a.label)));
          const b = buttons[Number.isInteger(a.index) ? a.index : 0];
          if (!b) return JSON.stringify({ ok: false, error: `no copy button labelled ${a.label}` });
          return (async () => {
            const was = await window.harness.readClipboard();
            if (was.hasImage) return JSON.stringify({ ok: true, skipped: 'an image is on the clipboard' });
            b.click();
            await new Promise(r => setTimeout(r, 300));
            const now = await window.harness.readClipboard();
            if (was.text) await window.harness.writeClipboard(was.text);
            return JSON.stringify({ ok: true, copied: now.text, label: b.textContent });
          })();
        }
        return JSON.stringify({ ok: false, error: `unknown chat action ${a.what}` });
      }
      case 'barScroll': {
        if (a.to === 'top') term.scrollToTop();
        else if (a.to === 'bottom') term.scrollToBottom();
        else if (Number.isInteger(a.to) && a.to >= 0 && a.to < 1e6) term.scrollToLine(a.to);
        else return JSON.stringify({ ok: false, error: 'barScroll needs top, bottom or a line number' });
        return JSON.stringify({ ok: true, viewportY: term.buffer.active.viewportY });
      }
      // What /clear sends: the real escape through xterm's own parser, answered once it has been parsed
      case 'barClear': return new Promise((resolve) => {
        term.write('\x1b[3J', () => resolve(JSON.stringify({ ok: true, epoch: bar.epoch })));
      });
      // a light or dark look, as applyTheme would set the chrome variables (the chips must read under both)
      case 'barLook': {
        const looks = { light: { '--bg': '#f4f1ea', '--chrome': '#ece8de', '--border': '#cfc8b8', '--text': '#1d1b16', '--dim': '#6b665a' },
          dark: { '--bg': '#11131a', '--chrome': '#171a23', '--border': '#262b38', '--text': '#c7cede', '--dim': '#6d7689' } };
        const look = looks[a.mode];
        if (!look) return JSON.stringify({ ok: false, error: 'barLook needs light or dark' });
        for (const [k, v] of Object.entries(look)) document.documentElement.style.setProperty(k, v);
        paintBar();
        return JSON.stringify({ ok: true });
      }
      // a selection in the whole-prompt view (Y1: it must survive a repaint that changes nothing)
      case 'barSelection': {
        if (a.select) {
          const range = document.createRange();
          range.selectNodeContents(barEls.full);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
        return JSON.stringify({ ok: true, text: String(window.getSelection()) });
      }
      case 'barClick': {
        const el = { prompt: barEls.prompt, summary: barEls.summary, bedtime: barEls.chips.querySelector('.bar-chip.bedtime'), occupancy: barEls.chips.querySelector('.bar-chip.occupancy') }[a.target];
        if (!el || el.hidden) return JSON.stringify({ ok: false, error: `nothing to click for ${a.target}` });
        el.focus();
        el.click();
        return JSON.stringify({ ok: true });
      }
      // text typed into THIS tab's own session, as a keyboard would (PR #93: the probe starts its stand-in
      // CLI box with it). Bounded, and only ever this tab's own socket.
      // the repo browser (verify/probe-repo-browser.js): named sub-actions of the Files tab and the reader
      // the Changes panel (verify/probe-changes-panel.js): read it, and operate it as a pointer or a key would
      case 'changesProbe': {
        if (!changesPanel) return JSON.stringify({ ok: false, error: 'no Changes panel' });
        if (a.what === 'state') return JSON.stringify(changesPanel.probe());
        if (a.what === 'refresh') { changesPanel.refresh(); return JSON.stringify({ ok: true }); }
        if (a.what === 'clickRow') {
          const row = Array.from(changesRoot.querySelectorAll('.chg-row')).find(r => r.dataset.path === a.path);
          if (!row) return JSON.stringify({ ok: false, error: `no row for ${a.path}` });
          row.click();
          return JSON.stringify({ ok: true });
        }
        if (a.what === 'clickScope') {
          const b = changesRoot.querySelector(`.chg-scope-btn[data-scope="${a.scope === 'branch' ? 'branch' : 'working'}"]`);
          if (!b) return JSON.stringify({ ok: false, error: 'no scope button' });
          b.click();
          return JSON.stringify({ ok: true });
        }
        if (a.what === 'key') {
          changesRoot.dispatchEvent(new KeyboardEvent('keydown', { key: String(a.key), bubbles: true, cancelable: true }));
          return JSON.stringify({ ok: true });
        }
        return JSON.stringify({ ok: false, error: `unknown changes action ${a.what}` });
      }
      case 'repoProbe': {
        const r = repoBrowser.probe(a.what, a);
        return r && typeof r.then === 'function' ? r.then(x => JSON.stringify(x)) : JSON.stringify(r);
      }
      case 'gitTermInput': {
        if (typeof a.data !== 'string' || !a.data || a.data.length > 2000) return JSON.stringify({ ok: false, error: 'gitTermInput needs text' });
        send(JSON.stringify({ type: 'input', data: a.data }));
        return JSON.stringify({ ok: true });
      }
      // BACKLOG #119 A7 (verify/probe-schedules.js): the Schedules panel as drawn, and a click on a row as a pointer makes it.
      case 'schedulesState': {
        const root = document.getElementById('schedules-root');
        const q = (el, sel) => { const n = el.querySelector(sel); return n ? n.textContent : null; };
        return JSON.stringify({
          ok: true,
          scope: typeof window.schedulesDisplay === 'object' && typeof window.schedulesDisplay.html === 'function',
          shown: document.querySelector('.panel[data-panel="schedules"]').classList.contains('on'),
          heads: [...root.querySelectorAll('.sched-head')].map(h => h.textContent),
          groups: [...root.querySelectorAll('.sched-group')].map(g => ({
            id: g.dataset.schedGroup,
            rows: [...g.querySelectorAll('.sched-btn')].map(b => ({
              id: b.dataset.schedId, key: b.dataset.schedKey, cwd: b.dataset.schedCwd || null, when: q(b, '.sched-when'), next: q(b, '.sched-next'), kind: q(b, '.sched-chip'),
              what: q(b, '.sched-what'), session: q(b, '.sched-session'), reason: q(b, '.sched-reason'), detail: q(b, '.sched-detail'),
              gone: q(b, '.sched-gone'), dimmed: b.parentElement.classList.contains('sched-ended'), title: b.title, disabled: b.disabled,
            })),
          })),
          empty: !!root.querySelector('.sched-empty'),
          foot: q(root, '.sched-foot'),
          link: (root.querySelector('[data-sched-link]') || { dataset: {} }).dataset.schedLink || null,
          badge: [...document.querySelectorAll('button[data-module="schedules"]')].map(b => b.dataset.badge || null),
          nextHour: window.schedulesDisplay.badge(schedState),
        });
      }
      case 'schedulesClick': {
        const b = [...document.querySelectorAll('#schedules-root .sched-btn')].find(x => x.dataset.schedId === a.id && (a.key === undefined || x.dataset.schedKey === a.key));
        if (!b || b.disabled) return JSON.stringify({ ok: false, error: 'no clickable schedule row ' + JSON.stringify(a) });
        b.click();
        return JSON.stringify({ ok: true });
      }
      // #225 part 2 (verify/probe-council-models.js): the Models tab's council section as drawn, and its controls as a person uses them.
      case 'councilState': {
        const t = (id) => { const n = document.getElementById(id); return n ? n.textContent : null; };
        const send = document.getElementById('council-send');
        const cat = document.getElementById('model-catalogue');
        return JSON.stringify({
          ok: true,
          scope: typeof window.councilDisplay === 'object' && typeof window.councilDisplay.paintRuns === 'function',
          shown: document.querySelector('.panel[data-panel="models"]').classList.contains('on'),
          month: t('council-month'), seatCount: t('council-seat-count'),
          seats: [...document.querySelectorAll('#council-seats .seat')].map(s => s.textContent),
          seatsText: t('council-seats'),
          send: send ? { text: send.textContent, disabled: send.disabled } : null,
          worst: t('council-worst'), status: t('council-status'),
          runs: [...document.querySelectorAll('#council-runs details.c-run')].map(d => ({
            run: d.dataset.run, open: d.open, label: (d.querySelector('.c-label') || {}).textContent,
            when: (d.querySelector('.c-when') || {}).textContent, cost: (d.querySelector(':scope > summary .c-cost') || {}).textContent,
            dots: [...d.querySelectorAll(':scope > summary .c-dot')].map(x => x.className.replace('c-dot ', '')),
            verdict: (d.querySelector('.c-verdict') || {}).textContent,
            seats: [...d.querySelectorAll('details.c-seat')].map(s => ({ open: s.open, text: s.textContent })),
            paths: [...d.querySelectorAll('.c-path')].map(p => p.textContent),
          })),
          runsText: t('council-runs'),
          catalogue: cat ? { open: cat.open, title: t('model-catalogue-title') } : null,
        });
      }
      case 'councilDo': {
        if (a.action === 'type') {
          const p = document.getElementById('council-prompt');
          p.value = String(a.text || '');
          p.dispatchEvent(new Event('input'));
          return JSON.stringify({ ok: true });
        }
        if (a.action === 'send') { document.getElementById('council-send').click(); return JSON.stringify({ ok: true }); }
        if (a.action === 'openRun' || a.action === 'openSeat') {
          const runs = [...document.querySelectorAll('#council-runs details.c-run')];
          const d = runs[a.index || 0];
          if (!d) return JSON.stringify({ ok: false, error: 'no run ' + (a.index || 0) });
          const target = a.action === 'openRun' ? d : d.querySelectorAll('details.c-seat')[a.seat || 0];
          if (!target) return JSON.stringify({ ok: false, error: 'no seat' });
          target.querySelector(':scope > summary').click();
          return JSON.stringify({ ok: true });
        }
        if (a.action === 'catalogue') { document.querySelector('#model-catalogue > summary').click(); return JSON.stringify({ ok: true }); }
        return JSON.stringify({ ok: false, error: 'unknown councilDo ' + JSON.stringify(a) });
      }
      // backlog #51 (verify/probe-wand.js): read the wand and operate its controls as a pointer would.
      case 'wandState': {
        const root = document.getElementById('wand-root');
        const q = (s) => root.querySelector(s);
        const ed = q('.wand-editor');
        return JSON.stringify({
          ok: true,
          scope: typeof window.wandDisplay === 'object' && typeof window.wandDisplay.view === 'function',
          shown: document.querySelector('.panel[data-panel="wand"]').classList.contains('on'),
          text: root.textContent,
          // #61: `emoji` is the emoji span alone (the name now sits under it); `name` is the skill name span, and
          // nameBelow says it is drawn under the emoji (its top at or past the emoji's bottom) and ellipsised.
          turn: sessionTurn,
          buttons: [...root.querySelectorAll('.wand-btn[data-wand-id]')].map(b => {
            const em = b.querySelector('.wand-emoji');
            const nm = b.querySelector('.wand-name');
            const er = em ? em.getBoundingClientRect() : null;
            const nr = nm ? nm.getBoundingClientRect() : null;
            return { id: b.dataset.wandId, emoji: em ? em.textContent : b.textContent, name: nm ? nm.textContent : null,
              nameBelow: !!(er && nr && nr.top >= er.bottom - 1 && nr.width > 0),
              nameEllipsis: nm ? getComputedStyle(nm).textOverflow === 'ellipsis' : false,
              label: b.getAttribute('aria-label'), dim: b.classList.contains('dim'), flash: b.classList.contains('flash'),
              title: b.title, draggable: b.draggable };
          }),
          deletes: root.querySelectorAll('.wand-x').length,
          add: !!q('[data-wand-act="add"]'),
          edit: !!q('.wand-edit.on'),
          notes: [...root.querySelectorAll('.wand-note')].map(n => n.textContent),
          status: (q('.wand-status') || {}).textContent || '',
          error: (q('.wand-error') || {}).textContent || '',
          editor: ed ? { emoji: q('[data-wand-field="emoji"]').value, picked: (q('.wand-picked') || {}).textContent || '',
            query: q('[data-wand-field="query"]').value, args: q('[data-wand-field="args"]').value,
            typeOnly: !!(q('[data-wand-field="typeOnly"]') || {}).checked,
            listed: [...root.querySelectorAll('.wand-skill')].map(b => b.dataset.wandSkill),
            saveDisabled: !!(q('[data-wand-act="save"]') || {}).disabled } : null,
          rect: rectOf(root),
          liveText: (document.getElementById('wand-live') || {}).textContent || '',
          focus: (() => { const d = document.activeElement && document.activeElement.dataset; return d && root.contains(document.activeElement)
            ? { act: d.wandAct || null, id: d.wandId || null, field: d.wandField || null } : null; })(),
        });
      }
      // backlog #63: verify/probe-resource-panel.js reads the Resources panel and the chip, and clicks as a pointer would
      case 'resourcesState': {
        const q = s => [...document.querySelectorAll('#resources-root ' + s)];
        const chip = document.getElementById('tb-resources');
        // Is a name cell clipped, and does at least its first word (with the open/closed arrow in front) fit?
        const cellFit = (cell, arrow) => {
          if (!cell) return { clipped: false, firstWordFits: true, width: 0 };
          const probe = document.createElement('span');
          probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + getComputedStyle(cell).font;
          probe.textContent = (arrow ? '▸ ' : '') + (cell.textContent.split(/\s+/)[0] || '');
          document.body.appendChild(probe);
          const need = probe.offsetWidth;
          probe.remove();
          return { clipped: cell.scrollWidth > cell.clientWidth, firstWordFits: cell.clientWidth >= need, width: cell.clientWidth };
        };
        return JSON.stringify({
          scope: typeof window.resourcesDisplay === 'object' && typeof window.resourcesDisplay.view === 'function',
          pauseScope: typeof window.agentPauseDisplay === 'object' && typeof window.agentPauseDisplay.createAgentPauses === 'function',
          shown: document.querySelector('.panel[data-panel="resources"]').classList.contains('on'),
          chip: chip ? { hidden: chip.hidden, text: chip.getAttribute('aria-label') || chip.textContent, title: chip.title, amber: chip.classList.contains('res-amber'), red: chip.classList.contains('res-red') } : null,
          text: (document.getElementById('resources-root') || {}).textContent || '',
          // the GPU section's rows are read separately (gpuSec): this list is the session, self and window rows
          rows: q('.res-row').filter(r => !r.closest('.res-gpu')).map(r => ({ key: r.dataset.resKey || null, name: (r.querySelector('.res-name') || {}).textContent || '', open: r.classList.contains('open'),
            fit: cellFit(r.querySelector('.res-name'), !r.classList.contains('res-plain')),
            figs: [...r.querySelectorAll('.res-fig')].map(f => f.textContent) })),
          children: q('.res-child').map(c => ({ name: (c.querySelector('.res-cname') || {}).textContent || '', cmd: c.title || '', fit: cellFit(c.querySelector('.res-cname'), false),
            figs: [...c.querySelectorAll('.res-fig')].map(f => f.textContent),
            stop: (c.querySelector('[data-res-act="ask-stop"]') || { dataset: {} }).dataset.resPid || null, text: c.textContent,
            pause: (c.querySelector('[data-res-act="pause"]') || { dataset: {} }).dataset.resPid || null,
            resume: (c.querySelector('[data-res-act="resume"]') || { dataset: {} }).dataset.resPid || null,
            paused: c.classList.contains('res-paused-row') })),
          // the Stop button's hit area (its ::after) and where its figures sit, for the layout checks
          stopHit: (() => { const b = q('.res-stop')[0]; if (!b) return null; const a = getComputedStyle(b, '::after'); return { w: parseFloat(a.width), h: parseFloat(a.height), box: b.getBoundingClientRect().width }; })(),
          figX: q('.res-child').map(c => [...c.querySelectorAll('.res-fig')].map(f => Math.round(f.getBoundingClientRect().right))),
          inBox: (() => { const root = document.getElementById('resources-root'); if (!root) return { rootW: 0, rows: [] }; const r = root.getBoundingClientRect(); const lo = r.left + root.clientLeft, hi = lo + root.clientWidth; return { rootW: Math.round(root.clientWidth), rows: q('.res-child').map(c => [...c.children].every(k => { const b = k.getBoundingClientRect(); return b.width > 0 && b.left >= lo - 0.5 && b.right <= hi + 0.5; })) }; })(),
          confirm: (q('.res-confirm')[0] || {}).textContent || null,
          notes: q('.res-note').map(n => n.textContent),
          hist: (() => {
            const pop = document.getElementById('res-popover');
            const rect = el => { const b = el.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) }; };
            const bar = document.getElementById('top-bar');
            return {
              points: resPayload && Array.isArray(resPayload.history) ? resPayload.history.length : 0,
              spark: chip ? [...chip.querySelectorAll('svg.hs')].map(s => ({ polylines: s.querySelectorAll('polyline').length, dots: s.querySelectorAll('circle').length, w: s.width.baseVal.value, h: s.height.baseVal.value })) : [],
              chipRect: chip && !chip.hidden ? rect(chip) : null,
              chipClipped: chip ? chip.scrollWidth > chip.clientWidth : null,
              barClipped: bar ? bar.scrollWidth > bar.clientWidth : null,
              winW: window.innerWidth, winH: window.innerHeight,
              link: !!(pop && pop.querySelector('button.hg-link[data-hist-act="open-panel"]')),
              open: !!pop && !pop.hidden, expanded: chip ? chip.getAttribute('aria-expanded') : null,
              popRect: pop && !pop.hidden ? rect(pop) : null,
              graphs: pop ? [...pop.querySelectorAll('.hg')].map(g => ({ kind: g.dataset.histGraph, rest: g.querySelectorAll('.hg-rest').length, ours: g.querySelectorAll('.hg-ours').length,
                latest: g.querySelectorAll('.hg-latest').length, dots: g.querySelectorAll('.hg-dot-rest').length, axis: (g.querySelector('.hg-axis') || {}).textContent || '', readout: (g.querySelector('.hg-readout') || {}).textContent || '',
                empty: !!g.querySelector('.hg-empty'), cursor: !!g.querySelector('.hg-cursor') })) : [],
            };
          })(),
          // backlog #82: verify/probe-gpu-usage.js reads the GPU section of the Resources tab
          gpuSec: (() => {
            const sec = document.querySelector('#resources-root .res-gpu');
            if (!sec) return null;
            const box = document.getElementById('resources-root').getBoundingClientRect();
            return {
              graphs: [...sec.querySelectorAll('.hg')].map(g => ({ kind: g.dataset.histGraph, rest: g.querySelectorAll('.hg-rest').length, dots: g.querySelectorAll('.hg-dot-rest').length, ours: g.querySelectorAll('.hg-ours').length })),
              rows: [...sec.querySelectorAll('.res-row.res-plain')].map((r) => {
                const b = r.getBoundingClientRect();
                return { name: (r.querySelector('.res-name') || {}).textContent || '', figs: [...r.querySelectorAll('.res-fig')].map(f => f.textContent), inside: b.left >= box.left - 1 && b.right <= box.right + 1 };
              }),
            };
          })(),
          panelFocused: document.activeElement === document.getElementById('resources-root'),
          hasPayload: resPayload !== null,
          payloadHasModel: !!(resPayload && resPayload.model),
          machine: resPayload && resPayload.machine ? resPayload.machine : null,
        });
      }
      // Q2: open the Window menu and press the chip's check, as a pointer would
      case 'resourcesChipMenu': {
        if (document.getElementById('layout-menu').hidden) document.getElementById('layout-btn').click();
        const box = [...document.querySelectorAll('#layout-menu label')].find(l => /Show CPU and memory in the top bar/.test(l.textContent));
        if (!box) return JSON.stringify({ ok: false, error: 'no chip row in the Window menu' });
        const input = box.querySelector('input');
        const before = input.checked;
        input.click();
        return JSON.stringify({ ok: true, before, after: input.checked });
      }
      // #63 follow-up: the popover's other ways to close, and the hover readout, as the page would see them
      case 'resourcesHistoryDo': {
        // backlog #82: bring the Resources tab's GPU section to the top of the panel, so a screenshot shows its process list
        if (a.op === 'scroll-gpu') {
          const sec = document.querySelector('#resources-root .res-gpu');
          if (!sec) return JSON.stringify({ ok: false, error: 'no GPU section' });
          sec.scrollIntoView({ block: 'start' });
          return JSON.stringify({ ok: true });
        }
        if (a.op === 'esc') { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return JSON.stringify({ ok: true }); }
        if (a.op === 'outside') { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); return JSON.stringify({ ok: true }); }
        if (a.op === 'link') {
          const btn = document.querySelector('#res-popover [data-hist-act="open-panel"]');
          if (!btn) return JSON.stringify({ ok: false, error: 'no panel link' });
          btn.click();
          return JSON.stringify({ ok: true });
        }
        if (a.op === 'hover') {
          const plot = document.querySelector('#res-popover .hg[data-hist-graph="' + String(a.kind) + '"] .hg-plot');
          if (!plot) return JSON.stringify({ ok: false, error: 'no graph to hover' });
          const b = plot.getBoundingClientRect();
          plot.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: b.left + b.width * Number(a.frac), clientY: b.top + b.height / 2 }));
          return JSON.stringify({ ok: true });
        }
        return JSON.stringify({ ok: false, error: 'unknown op' });
      }
      // backlog #71: verify/probe-canvas-panel.js reads Claude's panel (its frame; the page itself is a native view main reports
      // on) and clicks its controls as a pointer would
      case 'canvasState': {
        const root = document.getElementById('canvas-root');
        const slot = root.querySelector('#canvas-slot');
        const sr = slot ? slot.getBoundingClientRect() : null;
        const panel = document.querySelector('.panel[data-panel="canvas"]');
        return JSON.stringify({
          ok: true,
          scope: typeof window.canvasDisplay === 'object' && typeof window.canvasDisplay.view === 'function',
          shown: panel.classList.contains('on'),
          inShownModules: shownModules.has('canvas'),
          hiddenInLayout: placementLayout().hidden.includes('canvas'),
          text: root.textContent,
          slot: sr ? { x: sr.left, y: sr.top, width: sr.width, height: sr.height } : null,
          badge: (root.querySelector('.cv-badge') || {}).textContent || null,
          asking: (root.querySelector('.cv-ask p') || {}).textContent || null,
          hostsListed: [...root.querySelectorAll('.cv-host')].map(h => h.textContent),
          note: (root.querySelector('.cv-error') || {}).textContent || null,
          empty: !!root.querySelector('.cv-empty'),
          live: canvasLive,
          visibility: document.visibilityState,
        });
      }
      case 'canvasClick': {
        const el = [...document.querySelectorAll('#canvas-root [data-canvas-act]')].find(e => e.dataset.canvasAct === String(a.act)
          && (a.id === undefined || e.dataset.canvasId === String(a.id)) && (a.origin === undefined || e.dataset.canvasOrigin === String(a.origin)));
        if (!el) return JSON.stringify({ ok: false, error: 'no canvas control ' + JSON.stringify(a) });
        el.click();
        return JSON.stringify({ ok: true });
      }
      // backlog #119 A4: verify/probe-preview-panel.js reads the Preview panel's frame and the Dev servers chip (the page itself is a
      // native view main reports on) and operates them as a pointer and a keyboard would
      case 'previewState': {
        const root = document.getElementById('preview-root');
        const slot = root.querySelector('#preview-slot');
        const sr = slot ? slot.getBoundingClientRect() : null;
        const panel = document.querySelector('.panel[data-panel="preview"]');
        const chip = document.getElementById('tb-devservers');
        const pop = document.getElementById('dv-popover');
        const pick = root.querySelector('#preview-port');
        const field = root.querySelector('#preview-url');
        return JSON.stringify({
          ok: true,
          scope: typeof window.previewDisplay === 'object' && typeof window.previewDisplay.view === 'function',
          shown: panel.classList.contains('on'),
          inShownModules: shownModules.has('preview'),
          chip: { hidden: chip.hidden, text: chip.textContent, title: chip.title, cls: chip.className, icon: !!chip.querySelector('svg'), expanded: chip.getAttribute('aria-expanded') },
          menu: { open: !pop.hidden, rows: [...pop.querySelectorAll('.dv-row')].map(r => r.textContent), text: pop.textContent },
          url: field ? field.value : null,
          note: (root.querySelector('.pv-note') || {}).textContent || null,
          options: pick ? [...pick.options].map(o => ({ v: o.value, t: o.textContent, s: o.selected })) : [],
          slot: sr ? { x: sr.left, y: sr.top, width: sr.width, height: sr.height } : null,
          empty: !!root.querySelector('.pv-empty'),
          live: previewLive,
          visibility: document.visibilityState,
        });
      }
      case 'previewDo': {
        const root = document.getElementById('preview-root');
        if (a.op === 'type') {
          const f = root.querySelector('#preview-url');
          if (!f) return JSON.stringify({ ok: false, error: 'no address field' });
          f.value = String(a.text);
        } else if (a.op === 'goto') {
          // type and press Go in ONE turn: a redraw between the two (an event from the page) would put the old address back in the field
          const f = root.querySelector('#preview-url');
          const b = root.querySelector('[data-preview-act="go"]');
          if (!f || !b) return JSON.stringify({ ok: false, error: 'no address field or go button' });
          f.value = String(a.text);
          b.click();
        } else if (a.op === 'go') {
          const b = root.querySelector('[data-preview-act="go"]');
          if (!b) return JSON.stringify({ ok: false, error: 'no go button' });
          b.click();
        } else if (a.op === 'act') {
          const b = root.querySelector('[data-preview-act="' + String(a.act) + '"]');
          if (!b) return JSON.stringify({ ok: false, error: 'no control ' + String(a.act) });
          b.click();
        } else if (a.op === 'pick') {
          const s = root.querySelector('#preview-port');
          if (!s) return JSON.stringify({ ok: false, error: 'no picker' });
          s.value = String(a.value);
          s.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (a.op === 'chip') {
          document.getElementById('tb-devservers').click();
        } else if (a.op === 'menu') {
          const b = document.querySelector('#dv-popover [data-dev-act="' + String(a.act) + '"][data-dev-port="' + String(a.port) + '"]');
          if (!b) return JSON.stringify({ ok: false, error: 'no menu button ' + JSON.stringify(a) });
          b.click();
        } else if (a.op === 'overlay') {
          // a stand-in for a float / menu crossing the slot: it must hide the native view
          let box = document.querySelector('.probe-preview-overlay');
          if (box) box.remove();
          if (a.on === true) {
            const slot = root.querySelector('#preview-slot');
            if (!slot) return JSON.stringify({ ok: false, error: 'no slot' });
            const r = slot.getBoundingClientRect();
            box = document.createElement('div');
            box.className = 'probe-preview-overlay';
            box.style.cssText = 'position:fixed;z-index:45;background:#c33;left:' + (r.left + r.width * 0.4) + 'px;top:' + (r.top + r.height * 0.25) + 'px;width:' + (r.width * 0.5) + 'px;height:' + (r.height * 0.5) + 'px';
            document.body.appendChild(box);
          }
        } else {
          return JSON.stringify({ ok: false, error: 'unknown op' });
        }
        return JSON.stringify({ ok: true });
      }
      case 'canvasMcpBox': {
        // #71 question 8: the Style tab's switch for Claude's panel (read it, or press it)
        const box = document.getElementById('style-canvas-mcp');
        if (!box) return JSON.stringify({ ok: true, exists: false });
        if (a.click === true) box.click();
        return JSON.stringify({ ok: true, exists: true, checked: box.checked, disabled: box.disabled });
      }
      case 'canvasOverlay': {
        // a stand-in for a float / menu / popover crossing the slot (PR #122 Dexter F5): a fixed box over the slot's right half (at least SAMPLE_GAP wide: a thinner overlay can fall between the sample points), above the page
        let box = document.querySelector('.probe-canvas-overlay');
        if (box) box.remove();
        if (a.on === true) {
          const slot = document.querySelector('#canvas-root #canvas-slot');
          if (!slot) return JSON.stringify({ ok: false, error: 'no slot' });
          const r = slot.getBoundingClientRect();
          box = document.createElement('div');
          box.className = 'probe-canvas-overlay';
          box.style.cssText = 'position:fixed;z-index:45;background:#c33;left:' + (r.left + r.width * 0.4) + 'px;top:' + (r.top + r.height * 0.25) + 'px;width:' + (r.width * 0.5) + 'px;height:' + (r.height * 0.5) + 'px';
          document.body.appendChild(box);
        }
        return JSON.stringify({ ok: true });
      }
      // backlog #41 (verify/probe-games.js): read the Games panel, and operate it as a pointer, a keyboard or Claude would
      case 'gamesState': {
        if (!gamesPanel) return JSON.stringify({ ok: false, error: 'no games panel' });
        const cv = document.querySelector('#games-root .games-canvas');
        const cover = document.querySelector('#games-root .games-cover');
        const act = document.activeElement;
        // how many pixels of the board are not the plain background: a blank canvas (a game that never drew) reads 0
        let inked = null;
        try {
          const px = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
          const seen = new Set();
          for (let i = 0; i < px.length; i += 4 * 97) seen.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
          inked = seen.size;
        } catch { /* unreadable */ }
        return JSON.stringify({
          ok: true,
          scope: typeof window.gamesDisplay === 'object' && typeof window.gamesRules === 'object' && typeof window.gamesRound === 'object',
          shown: document.querySelector('.panel[data-panel="games"]').classList.contains('on'),
          state: gamesPanel.state(),
          visibility: document.visibilityState, hides: gamesHides,
          cover: { hidden: cover.hidden, text: cover.querySelector('.games-cover-text').textContent, button: cover.querySelector('.games-cover-btn').textContent },
          best: document.querySelector('#games-root .games-best').textContent,
          score: document.querySelector('#games-root .games-score').textContent,
          time: document.querySelector('#games-root .games-time').textContent,
          picks: [...document.querySelectorAll('#games-root .games-pick')].map(b => [b.dataset.game, b.classList.contains('on')]),
          canvas: rectOf(cv), colours: inked,
          focus: { terminal: !!(term.element && term.element.contains(act)), panel: !!(act && gamesRoot.contains(act)), tag: act ? act.tagName : null },
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        });
      }
      // backlog #120 (verify/probe-activity-map.js): read the Map panel, and operate it as a pointer would
      case 'mapState': {
        if (!mapPanel) return JSON.stringify({ ok: false, error: 'no map panel' });
        const cv = document.querySelector('#map-root .map-canvas');
        const text = (sel) => { const e = document.querySelector('#map-root ' + sel); return e ? e.textContent : null; };
        // how many sampled pixels differ clearly from the background: a canvas that never drew reads 0. NEVER getImageData on the panel's own
        // canvas: a few of those and Chromium moves it off the GPU, which would make the probe's cost figures a measurement of the probe.
        let inked = null;
        try {
          const t = document.createElement('canvas');
          t.width = 40; t.height = 40;
          const tg = t.getContext('2d', { willReadFrequently: true });
          tg.drawImage(cv, 0, 0, 40, 40);
          const px = tg.getImageData(0, 0, 40, 40).data;
          let n = 0;
          for (let i = 4; i < px.length; i += 4) if (Math.abs(px[i] - px[0]) + Math.abs(px[i + 1] - px[1]) + Math.abs(px[i + 2] - px[2]) > 40) n += 1;
          inked = n;
        } catch { /* unreadable */ }
        return JSON.stringify({
          ok: true,
          scope: typeof window.mapModel === 'object' && typeof window.mapLayout === 'object' && typeof window.mapDisplay === 'object',
          shown: document.querySelector('.panel[data-panel="map"]').classList.contains('on'),
          shownModule: shownModules.has('map'), focused: windowFocused, visibility: document.visibilityState, leanOn,
          state: mapPanel.state(), rafs: mapRafs, fake: !!mapFake, rates: mapRates,
          strip: { tasks: text('[data-stat="tasks"]'), events: text('[data-stat="events"]'), active: text('[data-stat="active"]'), uptime: text('[data-stat="uptime"]'), zoom: text('.map-zoom') },
          legend: [...document.querySelectorAll('#map-root .map-key')].map(k => k.textContent),
          card: { hidden: document.querySelector('#map-root .map-card').hidden, title: text('.map-card-title'), lines: [...document.querySelectorAll('#map-root .map-card-line')].map(l => l.textContent) },
          canvas: rectOf(cv), bitmap: { w: cv.width, h: cv.height }, dpr: window.devicePixelRatio, colours: inked,
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        });
      }
      case 'mapDo': {
        if (!mapPanel) return JSON.stringify({ ok: false, error: 'no map panel' });
        const cv = document.querySelector('#map-root .map-canvas');
        const at = (id) => { const p = mapPanel.screenPos(id); const r = cv.getBoundingClientRect(); return p ? { clientX: r.left + p.x, clientY: r.top + p.y } : null; };
        if (a.op === 'fake') { mapFake = { project: { name: String(a.project || currentProjectName || 'probe') }, sessions: a.sessions || [], agents: a.agents || [], claims: a.claims || [], totalAgents: a.totalAgents, lanes: a.lanes || null, feed: a.feed || null }; mapRefresh(); }
        else if (a.op === 'unfake') { mapFake = null; mapRefresh(); }
        else if (a.op === 'fit') mapPanel.fit();
        else if (a.op === 'churn') { clearInterval(mapChurn); mapChurn = null; if (Number(a.n) > 0) mapChurn = setInterval(() => { for (let i = 0; i < Number(a.n); i += 1) mapRefresh(); }, 100); }
        else if (a.op === 'frameMs') mapPanel.setFrameMs(Number(a.ms));
        else if (a.op === 'remount') { mapPanel.destroy(); mapPanel = mapMountPanel({ desynchronized: a.desynchronized === true, ...(Number.isFinite(Number(a.ms)) && a.ms ? { frameMs: Number(a.ms) } : {}) }); mapView(); mapRefresh(); }
        else if (a.op === 'hover') { const p = at(String(a.id)); if (!p) return JSON.stringify({ ok: false, error: 'no node ' + a.id }); cv.dispatchEvent(new PointerEvent('pointermove', { ...p, bubbles: true })); }
        else if (a.op === 'click') { const p = at(String(a.id)); if (!p) return JSON.stringify({ ok: false, error: 'no node ' + a.id }); cv.dispatchEvent(new PointerEvent('pointerdown', { ...p, bubbles: true })); cv.dispatchEvent(new PointerEvent('pointerup', { ...p, bubbles: true })); }
        else if (a.op === 'wheel') { const r = cv.getBoundingClientRect(); cv.dispatchEvent(new WheelEvent('wheel', { clientX: r.left + (a.x || 100), clientY: r.top + (a.y || 100), deltaY: Number(a.deltaY) || 0, bubbles: true, cancelable: true })); }
        else if (a.op === 'leave') cv.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
        else if (a.op === 'edge') { const p = mapPanel.edgePos(String(a.id), 0.5); if (!p) return JSON.stringify({ ok: false, error: 'no edge ' + a.id }); const r = cv.getBoundingClientRect(); cv.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + p.x, clientY: r.top + p.y, bubbles: true })); }
        else return JSON.stringify({ ok: false, error: 'unknown op ' + a.op });
        return JSON.stringify({ ok: true, state: mapPanel.state() });
      }
      // backlog #33 (verify/probe-ask-panel.js): read the Ask panel, and operate it as a pointer or a keyboard would
      case 'askState': {
        if (!askPanel) return JSON.stringify({ ok: false, error: 'no ask panel' });
        const root = document.getElementById('ask-root');
        const st = askPanel.state();
        return JSON.stringify({
          ok: true,
          scope: typeof window.askDisplay === 'object' && typeof window.askPanelState === 'object' && typeof window.askProfile === 'object' && typeof window.askRequester === 'object',
          shown: document.querySelector('.panel[data-panel="ask"]').classList.contains('on'),
          view: st.view, trail: st.trail.map(t => t.label), hostError: st.hostError,
          profile: { named: st.profile.named, name: st.profile.name, level: st.profile.level, model: st.profile.model },
          host: st.host ? { index: st.host.index, ollama: st.host.ollama, models: st.host.models, examples: st.host.examples } : null,
          entry: st.entry ? { id: st.entry.id, kind: st.entry.kind, phase: st.entry.phase, stage: st.entry.stage, places: st.entry.places ? st.entry.places.length : null, reason: st.entry.reply && st.entry.reply.reason, ok: st.entry.reply && st.entry.reply.ok } : null,
          text: root.querySelector('.ask-body').textContent.slice(0, 4000),
          html: root.querySelector('.ask-body').innerHTML.slice(0, 12000),
          label: (root.querySelector('.ask-label') || {}).textContent || null,
          top: root.querySelector('.ask-top').textContent,
          topHtml: root.querySelector('.ask-top').innerHTML.slice(0, 3000),
          active: (() => { const a = document.activeElement; return a && root.contains(a) ? { id: a.id || null, tag: a.tagName, value: a.value === undefined ? null : a.value, start: a.selectionStart === undefined ? null : a.selectionStart } : null; })(),
          live: (root.querySelector('.ask-live') || {}).textContent || '',
          portraits: st.host && st.host.portraits ? { own: st.host.portraits.own && { tier: st.host.portraits.own.tier, agent: st.host.portraits.own.agent }, suggestions: st.host.portraits.suggestions.map(s => s.agent) } : null,
          status: (root.querySelector('.ask-status') || {}).textContent || null,
          cards: [...root.querySelectorAll('.ask-card')].map(c => ({ where: c.querySelector('.ask-card-where').textContent, file: c.dataset.file, line: c.dataset.line, why: (c.querySelector('.ask-card-why') || {}).textContent || '', code: (c.querySelector('.ask-card-code') || {}).textContent || '' })),
          stages: [...root.querySelectorAll('.ask-stage')].map(s => [s.className, s.textContent]),
          buttons: [...root.querySelectorAll('button')].map(b => ({ act: b.dataset.act || null, text: b.textContent, disabled: b.disabled })),
          form: { hidden: root.querySelector('.ask-form').hidden },
          rect: rectOf(root),
          readerAsk: { hidden: document.getElementById('reader-ask').hidden },
          highlight: (() => { const b = root.querySelector('.ask-highlight'); return b ? { hidden: b.hidden, text: b.querySelector('.ask-hl-text').textContent } : null; })(),
        });
      }
      case 'askDo': {
        if (!askPanel) return JSON.stringify({ ok: false, error: 'no ask panel' });
        const root = document.getElementById('ask-root');
        const byAct = (act, pick) => [...root.querySelectorAll('[data-act="' + act + '"]')].find(pick || (() => true));
        if (a.op === 'type') { const q = root.querySelector('.ask-q'); q.value = String(a.text); }
        else if (a.op === 'submit') root.querySelector('.ask-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        else if (a.op === 'ask') { askPanel.probe('ask', { question: String(a.question), model: a.model }); }
        else if (a.op === 'click') { const b = byAct(String(a.act), a.text ? (x => x.textContent.includes(String(a.text))) : null); if (!b) return JSON.stringify({ ok: false, error: 'no button ' + a.act }); b.click(); }
        else if (a.op === 'name') { const n = root.querySelector('#ask-name'); if (n) { n.value = String(a.name); n.dispatchEvent(new Event('input', { bubbles: true })); } }
        else if (a.op === 'explain') askExplain({ file: String(a.file), start: Number(a.start), end: Number(a.end) });
        else if (a.op === 'readerAsk') document.getElementById('reader-ask').click();
        else if (a.op === 'select') {
          // select the text of the answer (a drill-down), as the pointer would
          const el = root.querySelector('.ask-answer');
          if (!el) return JSON.stringify({ ok: false, error: 'no answer on screen' });
          const range = document.createRange();
          const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const first = w.nextNode();
          range.setStart(first, 0); range.setEnd(first, Math.min(first.length, Number(a.chars) || 12));
          const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
          el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        }
        else if (a.op === 'refresh') { askPanel.probe('refresh', {}); }
        else if (a.op === 'typeIn') { const n = root.querySelector(String(a.sel)); if (!n) return JSON.stringify({ ok: false, error: 'no ' + a.sel }); n.focus(); n.value = String(a.text); n.setSelectionRange(Number(a.caret), Number(a.caret)); n.dispatchEvent(new Event('input', { bubbles: true })); }
        else if (a.op === 'drillWords') { const n = root.querySelector('#ask-drill-term'); if (!n) return JSON.stringify({ ok: false, error: 'no drill box' }); n.value = String(a.text); n.closest('form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); }
        else if (a.op === 'portraitSet') { ws.send(JSON.stringify({ type: 'portrait', action: 'set', agent: ASK_AGENT, state: 'sleeping', path: String(a.path) })); }
        else if (a.op === 'settings') {
          // open the settings, set what was named, press Save (as a person would)
          if (!root.querySelector('#ask-set-level')) { const g = byAct('settings'); if (g) g.click(); }
          const put = (sel, v) => { const n = root.querySelector(sel); if (n && v !== undefined) n.value = String(v); };
          put('#ask-set-name', a.name); put('#ask-set-level', a.level); put('#ask-set-about', a.aboutMe); put('#ask-set-model', a.model);
          const save = byAct('settings-save');
          if (save) save.click();
        }
        else return JSON.stringify({ ok: false, error: 'unknown op ' + a.op });
        return JSON.stringify({ ok: true });
      }
      // backlog #33 gamification (verify/probe-ask-gamify.js): read the explainer's roster card, its panel header, its log page and the give menu,
      // and operate them as a pointer would
      case 'explainerState': {
        const card = agentsEl.querySelector('.agent[data-agent="' + ASK_AGENT + '"]');
        const root = document.getElementById('ask-root');
        const avatar = root ? root.querySelector('.ask-avatar') : null;
        const badgeOf = (el) => { const b = el && el.querySelector('.state-badge'); return b ? { detail: b.dataset.badge || null, icon: b.textContent } : null; };
        return JSON.stringify({
          ok: true,
          scope: typeof window.askExplainerDisplay === 'object',
          frame: explainerFrame, tab: activeRosterTab, namesMode: rosterNamesMode,
          order: [...agentsEl.querySelectorAll('.agent')].map(x => x.dataset.agent),
          card: card ? {
            state: card.dataset.state, detail: card.dataset.detail, text: card.textContent,
            name: (card.querySelector('.name-big') || {}).textContent || null, alt: (card.querySelector('.name-alt') || {}).textContent || null,
            tag: (card.querySelector('.agent-tag') || {}).textContent || null,
            words: (card.querySelector('.state') || {}).textContent || null,
            counts: (card.querySelector('.explainer-counts') || {}).textContent || null,
            unknownCounts: !!card.querySelector('.career-unknown'),
            chip: (card.querySelector('.medal-chip') || {}).textContent || null,
            medalBtn: !!card.querySelector('[data-medal-open]'), badge: badgeOf(card), hasFace: !!card.querySelector('.face .face-media'), faceSrc: (card.querySelector('.face .face-media') || {}).src || null,
            ringShadow: getComputedStyle(card.querySelector('.face')).boxShadow,
          } : null,
          header: avatar ? { state: avatar.dataset.state, detail: avatar.dataset.detail, label: avatar.getAttribute('aria-label'), badge: badgeOf(avatar), medalBtn: !!root.querySelector('[data-act="medal"]'),
            ringShadow: getComputedStyle(avatar).boxShadow } : null,
          medalCount: (medalList || []).filter(e => e.agent === ASK_AGENT).reduce((n, e) => n + e.medals.length, 0),
          log: { open: agentLog.open, agent: agentLog.agent, text: agentLogEl ? agentLogEl.textContent : null, shelf: medalShelfEl ? medalShelfEl.textContent : null },
          menu: medalMenuEl ? { hidden: medalMenuEl.hidden, text: medalMenuEl.textContent } : null,
        });
      }
      case 'explainerDo': {
        const card = () => agentsEl.querySelector('.agent[data-agent="' + ASK_AGENT + '"]');
        const root = document.getElementById('ask-root');
        if (a.op === 'tab') setRosterTab(String(a.tab));
        else if (a.op === 'names') applyRosterNames(String(a.mode));
        else if (a.op === 'search') { rosterQuery = String(a.q); renderRoster(); }
        else if (a.op === 'fakeAgent') { roster.set(String(a.agent), { agent: String(a.agent), state: String(a.state), detail: String(a.state), portrait: { kind: 'text', tier: 'text', initials: 'X', hue: 10 } }); renderRoster(); }
        else if (a.op === 'clickCard') { const c = card(); if (!c) return JSON.stringify({ ok: false, error: 'no card' }); c.querySelector('.meta').click(); }
        else if (a.op === 'cardMedal') { const c = card(); const b = c && c.querySelector('[data-medal-open]'); if (!b) return JSON.stringify({ ok: false, error: 'no medal button' }); b.click(); }
        else if (a.op === 'headerMedal') { const b = root.querySelector('[data-act="medal"]'); if (!b) return JSON.stringify({ ok: false, error: 'no header medal' }); b.click(); }
        else if (a.op === 'rightClick') { const c = card(); if (!c) return JSON.stringify({ ok: false, error: 'no card' }); c.querySelector('.meta').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); }
        else if (a.op === 'giveMedal') {
          const k = medalMenuEl.querySelector('[data-medal-kind="' + String(a.kind) + '"]'); if (!k) return JSON.stringify({ ok: false, error: 'no menu' });
          k.click();
        }
        else if (a.op === 'removeMedal') { const b = medalShelfEl.querySelector('[data-medal-remove]'); if (!b) return JSON.stringify({ ok: false, error: 'no medal on the shelf' }); b.click(); }
        else if (a.op === 'closeLog') { const b = agentLogEl.querySelector('[data-agent-log-close]'); if (b) b.click(); }
        else return JSON.stringify({ ok: false, error: 'unknown op ' + a.op });
        return JSON.stringify({ ok: true });
      }
      case 'gamesDo': {
        if (!gamesPanel) return JSON.stringify({ ok: false, error: 'no games panel' });
        const root = document.getElementById('games-root');
        const cv = root.querySelector('.games-canvas');
        const at = (x, y) => { const r = cv.getBoundingClientRect(); return { clientX: r.left + x * r.width / 400, clientY: r.top + y * r.height / 300, bubbles: true }; };
        if (a.op === 'pick') { const b = [...root.querySelectorAll('.games-pick')].find(x => x.dataset.game === a.game); if (!b) return JSON.stringify({ ok: false, error: 'no game ' + a.game }); b.click(); }
        else if (a.op === 'go') root.querySelector('.games-cover-btn').click();
        else if (a.op === 'focusBoard') cv.focus();
        // a key at whatever holds focus: the terminal's own input when it has it, so this is the "typing for Claude" case
        else if (a.op === 'keyAtFocus') (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: String(a.key), code: a.code || '', bubbles: true, cancelable: true }));
        else if (a.op === 'click') { cv.dispatchEvent(new PointerEvent('pointerdown', at(a.x, a.y))); cv.dispatchEvent(new PointerEvent('pointerup', at(a.x, a.y))); cv.dispatchEvent(new MouseEvent('click', at(a.x, a.y))); }
        else if (a.op === 'resume') { cv.dispatchEvent(new PointerEvent('pointerdown', at(200, 150))); }
        // the real control-message path: the same function the host's attention message goes through
        else if (a.op === 'attention') handleControl({ type: 'attention', urgent: a.urgent === true, title: 'games probe', body: 'games probe' });
        else if (a.op === 'termFocus') term.focus();
        else return JSON.stringify({ ok: false, error: 'unknown op ' + a.op });
        return JSON.stringify({ ok: true });
      }
      case 'resourcesClick': {
        // matched on the dataset, not a selector: a tab's key is a Windows path, and a backslash in a CSS string is an escape
        const el = a.chip === true ? document.getElementById('tb-resources')
          : [...document.querySelectorAll('#resources-root [data-res-act]')].find(e => e.dataset.resAct === String(a.act)
            && (a.key === undefined || e.dataset.resKey === String(a.key)) && (a.pid === undefined || e.dataset.resPid === String(a.pid)));
        if (!el) return JSON.stringify({ ok: false, error: 'no resources control ' + JSON.stringify(a) });
        el.click();
        return JSON.stringify({ ok: true });
      }
      case 'wandClick': {
        const btn = [...document.querySelectorAll('#wand-root button[data-wand-act]')].find(b => b.dataset.wandAct === a.act
          && (a.id === undefined || b.dataset.wandId === a.id) && (a.skill === undefined || b.dataset.wandSkill === a.skill)
          && (a.emoji === undefined || b.dataset.wandEmoji === a.emoji));
        if (!btn) return JSON.stringify({ ok: false, error: 'no wand control ' + JSON.stringify(a) });
        const times = Number.isInteger(a.times) && a.times > 1 && a.times <= 3 ? a.times : 1;
        for (let i = 0; i < times; i++) btn.click();
        return JSON.stringify({ ok: true });
      }
      case 'wandSetField': {
        const el = document.querySelector('#wand-root [data-wand-field="' + String(a.field) + '"]');
        if (!el) return JSON.stringify({ ok: false, error: 'no editor field ' + a.field });
        el.focus();
        if (el.type === 'checkbox') el.checked = a.value === true;
        else el.value = String(a.value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return JSON.stringify({ ok: true });
      }
      // keyboard access (Miguel I3 / I4): focus a control, press a key on it
      case 'wandFocus': case 'wandKey': {
        const root = document.getElementById('wand-root');
        const el = a.field ? root.querySelector('[data-wand-field="' + String(a.field) + '"]')
          : [...root.querySelectorAll('button[data-wand-act]')].find(b => b.dataset.wandAct === a.act && (a.id === undefined || b.dataset.wandId === a.id));
        if (!el) return JSON.stringify({ ok: false, error: 'no wand control ' + JSON.stringify(a) });
        el.focus();
        if (req.action === 'wandFocus') return JSON.stringify({ ok: true });
        const ev = new KeyboardEvent('keydown', { key: String(a.key), altKey: a.alt === true, bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return JSON.stringify({ ok: true, defaultPrevented: ev.defaultPrevented });
      }
      // a real drag inside the panel: from one favourite onto another's slot
      case 'wandDrag': {
        const root = document.getElementById('wand-root');
        const src = [...root.querySelectorAll('.wand-btn[data-wand-id]')].find(b => b.dataset.wandId === a.from);
        const cell = [...root.querySelectorAll('[data-wand-cell]')].find(c => c.dataset.wandCell === a.to);
        if (!src || !cell) return JSON.stringify({ ok: false, error: 'no such favourite to drag' });
        const dt = new DataTransfer();
        const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
        fire(src, 'dragstart');
        fire(cell, 'dragover');
        const overlay = (document.getElementById('app') || document.body).classList.contains('dropping');
        fire(cell, 'drop');
        return JSON.stringify({ ok: true, fileDropOverlayShown: overlay });
      }
      // PR #102 Miguel Y4: the vault's NEW-secret field as it is now. `reveal` clicks its show/hide button as a
      // pointer would; `type` focuses it and puts dummy text in it (never a real secret). Reports what is on screen.
      case 'secretField': {
        const f = document.getElementById('vault-secret');
        if (a.reveal === true) document.getElementById('vault-mask').click();
        if (typeof a.type === 'string') { f.focus(); f.value = a.type; }
        return JSON.stringify({ ok: true, inputType: f.type, value: f.value, active: document.activeElement && document.activeElement.id, visible: f.offsetParent !== null });
      }
      // PR #102 Miguel Y4: half a secret in a FLOATING vault's field, then a raise, a move and a resize of that float,
      // as pointer events do them. After each the field must still hold the keyboard and its text. `id`: the float.
      case 'floatSecret': return (async () => {
        const f = document.getElementById('vault-secret');
        f.focus();
        f.value = 'dummy-half';
        const steps = [['raise', 'floatPress', { id: a.id, bar: true }], ['move', 'floatDrag', { id: a.id, what: 'bar', dx: -30, dy: -20 }],
          ['resize', 'floatDrag', { id: a.id, what: 'grip', dx: 20, dy: 10 }], ['raise body', 'floatPress', { id: a.id }]];
        const out = [{ step: 'start', active: document.activeElement && document.activeElement.id, value: f.value }];
        for (const [step, action, args] of steps) {
          const r = JSON.parse(await window.__dockProbe({ action, args }));
          await new Promise(res => setTimeout(res, 200));
          out.push({ step, ok: r.ok, active: document.activeElement && document.activeElement.id, value: f.value });
        }
        f.value = '';                                           // nothing left over for the next step
        return JSON.stringify({ ok: true, out });
      })();
      // Backlog #36: the socket drops and reattaches. With a dummy half-secret in
      // the field (`a.blur` false) focus must still be in it, and what is typed
      // next lands there, not in the session; with nothing focused (`a.blur`)
      // the reattach gives the terminal the keyboard. insertText goes to
      // whatever holds focus, as a keystroke does.
      case 'reconnect': return new Promise((resolve) => {
        const field = document.getElementById('vault-secret');
        const before = ws;
        const sent = [];
        const sub = term.onData((d) => { sent.push(d); });
        if (a.blur) { if (document.activeElement) document.activeElement.blur(); }
        else {
          field.focus();
          field.value = 'dummy-';
          // Tab onto a control beside the field (the Show button): `a.focus` is its selector.
          if (a.focus) document.querySelector(a.focus).focus();
        }
        const startedIn = document.activeElement && document.activeElement.id;
        ws.close();
        const t0 = Date.now();
        const poll = setInterval(() => {
          const up = ws !== before && ws.readyState === WebSocket.OPEN;
          if (!up && Date.now() - t0 < 10000) return;
          clearInterval(poll);
          setTimeout(() => {
            const id = document.activeElement && document.activeElement.id;
            const inTerm = !!(term.element && term.element.contains(document.activeElement));
            document.execCommand('insertText', false, 'tail');
            setTimeout(() => {
              sub.dispose();
              const value = field.value;
              field.value = '';   // nothing left over for the next step
              resolve(JSON.stringify({ ok: true, reattached: up, startedIn, id, inTerm, value, sent }));
            }, 150);
          }, 150);
        }, 50);
      });
      // BACKLOG #100 (verify/probe-idle-redraw.js): the attention cue's class and every animation this page is running right now.
      case 'animState': {
        const running = document.getAnimations().filter((a) => a.playState === 'running');
        return JSON.stringify({ ok: true, cue: document.body.classList.contains('attention-cue'), visibility: document.visibilityState,
          running: running.length, names: [...new Set(running.map((a) => a.animationName || a.constructor.name))] });
      }
      // Backlog #62 (verify/probe-lean.js): lean mode as this page has it -- the class, what the dock still shows,
      // the terminal's renderer and scrollback, the background layer and the working-agents strip.
      case 'leanState': {
        const buf = term.buffer.active;
        const visible = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
        const bgEl = document.getElementById('bg');
        const cs = getComputedStyle(document.documentElement);
        return JSON.stringify({
          ok: true, leanOn, bodyLean: document.body.classList.contains('lean'), shown: [...shownModules],
          zonesVisible: [...document.querySelectorAll('.zone')].filter(visible).length,
          zones: [...document.querySelectorAll('.zone')].filter(visible).map((z) => ({ group: z.dataset.group || null, keep: 'leanKeep' in z.dataset, panels: [...z.querySelectorAll('.zone-panels > .panel.on')].map((p) => p.dataset.panel), rect: rectOf(z) })),
          headerVisible: visible(document.querySelector('header')),
          barVisible: visible(document.getElementById('terminal-bar')),
          webgl: !!webglAddon, termRect: rectOf(document.getElementById('termwrap')), page: { width: window.innerWidth, height: window.innerHeight },
          buffer: { length: buf.length, baseY: buf.baseY, cols: term.cols, rows: term.rows },
          bg: { cssImage: bgEl.style.backgroundImage, still: bgStillEl ? { width: bgStillEl.width, height: bgStillEl.height } : null,
            video: bgVideoEl ? { paused: bgVideoEl.paused, currentTime: bgVideoEl.currentTime } : null, hasBg: document.body.classList.contains('has-bg') },
          look: { accent: cs.getPropertyValue('--accent').trim(), bg: cs.getPropertyValue('--bg').trim(), text: cs.getPropertyValue('--text').trim() },
          termTheme: term.options.theme ? { background: term.options.theme.background || null, foreground: term.options.theme.foreground || null } : null,
          typedFocus: !!(term.element && term.element.contains(document.activeElement)), focusId: (document.activeElement && document.activeElement.id) || '',
        });
      }
      // Backlog #34 (verify/probe-video-background.js): the background layer as it is on screen --
      // the video's own state, the classes and variables the look paints, and the Style tab's note.
      case 'bgState': {
        const v = bgVideoEl;
        const sec = document.querySelector('[data-section="background"]');
        const note = sec && sec.querySelector('.style-note');
        const err = sec && sec.querySelector('.style-error');
        const match = document.getElementById('style-match');
        const css = getComputedStyle(document.documentElement);
        return JSON.stringify({
          ok: true,
          video: v ? { paused: v.paused, currentTime: v.currentTime, readyState: v.readyState, width: v.videoWidth,
            muted: v.muted, loop: v.loop, src: v.getAttribute('src'), rect: rectOf(v) } : null,
          hasBg: document.body.classList.contains('has-bg'), hasCustomBg: document.body.classList.contains('has-custom-bg'),
          bgImage: document.getElementById('bg').style.backgroundImage,
          veil: parseFloat(getComputedStyle(document.getElementById('bg'), '::after').opacity),
          note: note ? note.textContent : null, error: err ? err.textContent : null,
          paused: (() => { const p = document.getElementById('style-bg-paused'); return p && !p.hidden ? p.textContent : null; })(),
          matchDisabled: match ? match.disabled : null,
          vars: { bg: css.getPropertyValue('--bg').trim(), chrome: css.getPropertyValue('--chrome').trim(), border: css.getPropertyValue('--border').trim(),
            text: css.getPropertyValue('--text').trim(), dim: css.getPropertyValue('--dim').trim(), accent: css.getPropertyValue('--accent').trim(),
            onAccent: css.getPropertyValue('--on-accent').trim() },
          reducedMotion: reducedMotionQuery.matches, playback: backgroundPlaybackState(),
          renderer: rectOf(document.getElementById('bg')),
        });
      }
      // Backlog #88 + #92 (verify/probe-fonts-colour.js): the fonts as painted -- the terminal's options, the interface and
      // monospace variables and what real elements compute from them -- and the plain-colour background's classes and veil.
      case 'fontsState': {
        const css = getComputedStyle(document.documentElement);
        const comp = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontFamily : null; };
        const bgEl = document.getElementById('bg');
        const fixedCount = fontFamilies ? fontFamilies.filter(isFixedFamily).length : null;
        return JSON.stringify({
          ok: true,
          settings: fontSettings, projectFont: projectTerminalFont,
          term: { fontFamily: term.options.fontFamily, fontSize: term.options.fontSize },
          vars: { ui: css.getPropertyValue('--font-ui').trim(), mono: css.getPropertyValue('--font-mono').trim() },
          computed: { body: getComputedStyle(document.body).fontFamily, filesTree: comp('#files-tree'), readerPath: comp('#reader-path') },
          list: { loaded: !!fontFamilies, count: fontFamilies ? fontFamilies.length : null, fixed: fixedCount, error: fontListError },
          picker: { term: !!document.getElementById('style-font-term-list'), rows: document.querySelectorAll('#style-font-term-list .font-row').length },
          bg: {
            plainColour: plainColourOn, hasPlainClass: document.body.classList.contains('has-plain-colour'),
            hasBg: document.body.classList.contains('has-bg'), hasCustomBg: document.body.classList.contains('has-custom-bg'),
            video: !!bgVideoEl, still: !!bgStillEl, image: bgEl.style.backgroundImage,
            color: getComputedStyle(bgEl).backgroundColor, veil: parseFloat(getComputedStyle(bgEl, '::after').opacity),
            appColor: css.getPropertyValue('--bg').trim(), darkness: css.getPropertyValue('--bg-darkness').trim(),
            veilColor: getComputedStyle(bgEl, '::after').backgroundColor,
            modeButtons: { image: !!document.getElementById('style-bg-mode-image'), colour: !!document.getElementById('style-bg-mode-colour') },
            slider: !!document.getElementById('style-dark'),
          },
        });
      }
      // The Fonts pickers as a click would use them: the app-wide settings through main, a search typed into a box.
      case 'fontsSet': {
        if (!(window.harness && window.harness.fonts)) return JSON.stringify({ ok: false, error: 'no fonts bridge' });
        return window.harness.fonts.set(a.settings).then((saved) => JSON.stringify({ ok: !!saved, saved }));
      }
      case 'fontsSearch': {
        // Ids written out in full (test/renderer-scope.test.js): one pair per picker.
        const pair = a.kind === 'ui' ? [document.getElementById('style-font-ui-search'), document.getElementById('style-font-ui-list')]
          : a.kind === 'project' ? [document.getElementById('style-font-project-search'), document.getElementById('style-font-project-list')]
            : [document.getElementById('style-font-term-search'), document.getElementById('style-font-term-list')];
        if (!pair[0] || !pair[1]) return JSON.stringify({ ok: false, error: 'no search box' });
        pair[0].value = String(a.query || '');
        pair[0].dispatchEvent(new Event('input'));
        return JSON.stringify({ ok: true, rows: [...pair[1].querySelectorAll('.font-row')].map((r) => r.dataset.font) });
      }
      case 'fontsPick': {
        const list = a.kind === 'ui' ? document.getElementById('style-font-ui-list')
          : a.kind === 'project' ? document.getElementById('style-font-project-list') : document.getElementById('style-font-term-list');
        const row = list && [...list.querySelectorAll('.font-row')].find((r) => r.dataset.font === a.font);
        if (!row) return JSON.stringify({ ok: false, error: 'no such row' });
        row.click();
        return JSON.stringify({ ok: true });
      }
      // The Style tab's own sends, as the drop zone would make them: a path the host copies in.
      case 'bgStyle': sendStyle('background', { action: a.action, ...(a.path ? { path: a.path } : {}), ...(a.look ? { look: a.look } : {}), ...(a.mode ? { mode: a.mode } : {}) }); break;
      // The Match colours button, as a click would press it.
      case 'bgMatch': {
        const b = document.getElementById('style-match');
        if (!b) return JSON.stringify({ ok: false, error: 'no Match colours button' });
        if (b.disabled) return JSON.stringify({ ok: false, error: 'the button is disabled' });
        b.click();
        break;
      }
      // Backlog #36: who holds the keyboard now (the first open at load must leave it on the terminal).
      case 'focusState': return JSON.stringify({ ok: true, id: (document.activeElement && document.activeElement.id) || '',
        inTerm: !!(term.element && term.element.contains(document.activeElement)), shown: [...shownModules] });
      // #43 (verify/probe-shortcuts-page.js): the shortcuts sheet as painted, and the few things a probe does to it that a real
      // key can't (focus the terminal first, type into the search box, click "?").
      case 'shortcutsState': {
        const card = shortcutsSheetEl.querySelector('.sc-card').getBoundingClientRect();
        const bar = document.querySelector('header').getBoundingClientRect();
        const ae = document.activeElement;
        return JSON.stringify({ ok: true, open: shortcutsOpen, hidden: shortcutsSheetEl.hidden, expanded: shortcutsBtnEl.getAttribute('aria-expanded'),
          activeId: (ae && ae.id) || '', inTerm: !!(term.element && term.element.contains(ae)),
          rows: shortcutsBodyEl.querySelectorAll('.sc-row').length, groups: [...shortcutsBodyEl.querySelectorAll('h3')].map(h => h.textContent),
          cli: shortcutsBodyEl.querySelectorAll('.sc-cli').length, bodyInert: document.getElementById('body').inert, none: !!shortcutsBodyEl.querySelector('.sc-none'), query: shortcutsSearchEl.value,
          card: { left: Math.round(card.left), right: Math.round(card.right), top: Math.round(card.top), bottom: Math.round(card.bottom), width: Math.round(card.width) },
          headerBottom: Math.round(bar.bottom), viewport: { w: window.innerWidth, h: window.innerHeight },
          btn: { text: shortcutsBtnEl.textContent, title: shortcutsBtnEl.title } });
      }
      case 'shortcutsDo': {
        if (a.op === 'focusTerm') { term.focus(); return JSON.stringify({ ok: true }); }
        if (a.op === 'clickButton') { shortcutsBtnEl.click(); return JSON.stringify({ ok: true }); }
        if (a.op === 'focusButton') { shortcutsBtnEl.focus(); return JSON.stringify({ ok: true }); }
        if (a.op === 'type') {
          shortcutsSearchEl.value = String(a.text);
          shortcutsSearchEl.dispatchEvent(new Event('input', { bubbles: true }));
          return JSON.stringify({ ok: true });
        }
        return JSON.stringify({ ok: false, error: 'unknown shortcutsDo op' });
      }
      default: return JSON.stringify({ ok: false, error: 'unknown action' });
    }
    return JSON.stringify({ ok: true });
  };
}

const dockProbe = { install };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { dockProbe };
} else {
  root.dockProbe = dockProbe;
}

})(typeof window !== 'undefined' ? window : globalThis);
