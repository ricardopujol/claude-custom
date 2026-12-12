'use strict';
/* BACKLOG #214 (Ricardo's pick A, 2026-12-06): a model is named "Opus 5.5", never its id or "Claude", in the REAL renderer.html.
 *
 *     node verify/probe-model-name.js [outDir]      (exit 0 = every check held)
 *
 * The unit tests pin app/model-name.js; no unit test can see renderer.html's ONE shared plain-script scope (CLAUDE.md), where
 * app/model-name.js must load before app/agent-card-display.js and app/top-bar-display.js. This loads the page alone (no host, no
 * claude, no profile), feeds the top bar the live model `claude-opus-5-5[1m]` the way a statusLine document does (liveModel), and
 * draws an agent card's model line for `claude-sonnet-5-5` (agentModelHtml, the roster's own drawing), then checks:
 *   1  modelName is defined in the page (the script loaded and nothing aborted it)
 *   2  the top bar's model chip reads "Opus 5.5 · 1M", its hover is the raw id
 *   3  the agent card's model line reads "Sonnet 5.5", its hover is the raw id
 *   4  no CSP violation
 * Screenshot: model-name.png (the header and the card line) under the output folder.
 *
 * ELECTRON_RUN_AS_NODE is inherited (deleted below), and offscreen:true hangs capturePage (a normal window is used).
 */
const { spawnElectron } = require('./lib/launch-electron');
const path = require('path');
const { loadWithRetry } = require('./lib/load-with-retry');

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CUSTOM_')) delete env[k];
  const child = spawnElectron(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true, env });
  child.on('exit', (code) => process.exit(code ?? 0));
  return;
}

const { app, BrowserWindow } = require('electron');
const { probeWindowOptions } = require('../host/probe-window');
const fs = require('fs');

const OUT_DIR = process.argv[2] || path.join(__dirname, '..', '.harness', 'model-name');

const FIXTURE = `(() => {
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
  liveModel = 'claude-opus-5-5[1m]';
  renderTopBar();
  sessionModel = { session: { model: 'claude-opus-5-5[1m]' }, agents: { 'code-reviewer': { model: 'claude-sonnet-5-5', at: null } }, errors: 0 };
  const box = document.createElement('div');
  box.id = 'probe-card';
  box.style.cssText = 'position:fixed;left:12px;top:60px;padding:8px 12px;background:#1b1e27;border:1px solid #444;border-radius:6px;z-index:99999;font-size:13px';
  box.innerHTML = '<div style="color:#aaa">code-reviewer</div>' + agentModelHtml('code-reviewer');
  document.body.appendChild(box);
  const chip = document.getElementById('tb-model');
  const line = box.querySelector('.agent-model');
  return JSON.stringify({ defined: typeof modelName === 'function', chip: { text: chip.textContent, title: chip.title },
    card: { text: line.textContent, title: line.title } });
})()`;

const bail = setTimeout(() => { console.error('TIMED OUT'); process.exit(2); }, 120000);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

app.on('window-all-closed', () => {});
app.on('ready', async () => {
  let failed = 0;
  const check = (ok, what, detail = '') => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  -- ${detail}` : ''}`); if (!ok) failed++; };
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const win = await loadWithRetry({
      open: () => new BrowserWindow(probeWindowOptions({ width: 1280, height: 400, show: true, frame: false, useContentSize: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false } })),
      load: (w) => w.loadFile(path.join(__dirname, '..', 'app', 'renderer.html')), attempts: 3, timeoutMs: 40000,
    });
    for (let i = 0; i < 50; i++) {
      if (await win.webContents.executeJavaScript("typeof renderTopBar === 'function' && typeof agentModelHtml === 'function'")) break;
      await sleep(200);
    }
    await sleep(500);
    const m = JSON.parse(await win.webContents.executeJavaScript(FIXTURE));
    await sleep(400);
    check(m.defined, '1 modelName is defined in the shared scope');
    check(m.chip.text === 'Opus 5.5 · 1M', '2 the top bar names the model', JSON.stringify(m.chip));
    check(m.chip.title === 'model: claude-opus-5-5[1m]', '2 ...with the raw id on hover', m.chip.title);
    check(m.card.text === 'Sonnet 5.5', '3 the agent card names the model', JSON.stringify(m.card));
    check(m.card.title === 'claude-sonnet-5-5', '3 ...with the raw id on hover', m.card.title);
    const csp = await win.webContents.executeJavaScript('window.__csp');
    check(csp.length === 0, '4 no CSP violation', csp.join('; '));
    for (let i = 0; i < 20; i++) {
      const png = (await win.webContents.capturePage({ x: 0, y: 0, width: 1280, height: 140 })).toPNG();
      if (png.length > 0) { fs.writeFileSync(path.join(OUT_DIR, 'model-name.png'), png); break; }
      await sleep(400);
    }
    console.log(`  shot: ${path.join(OUT_DIR, 'model-name.png')}`);
    win.destroy();
  } catch (err) {
    console.error('probe error:', err && err.stack);
    failed++;
  }
  clearTimeout(bail);
  console.log(failed ? `\n${failed} check(s) failed` : '\nevery check held');
  app.exit(failed ? 1 : 0);
});
