'use strict';
/**
 * Assertions about the SOURCE TEXT of product modules, kept apart on purpose.
 *
 * WHY THIS FILE EXISTS. Mortimer, PR #42, second run: a test of mine read
 * `app/secret-vault.js` as text and asserted on its CODE SHAPE. Stryker's
 * instrumentation rewrites that text — a `${file}.lock` template becomes
 * `stryMutAct_9fa48("933") ? `` : (stryCov_9fa48("933"), `${file}.lock`)` — so the
 * assertion was red on the UNMUTATED BASELINE inside the sandbox and **aborted the
 * entire dry run**. 574 of 575 passing, one failure, and no mutation number at all.
 *
 * That is this project's documented worst gate failure: it does not fail loudly,
 * it simply never produces a number, and a branch can reach merge with the
 * mutation item nominally satisfied and actually unmeasured. CLAUDE.md records two
 * earlier instances; this is the third, and the first caused by a test written to
 * close a review finding.
 *
 * THE RULE, and it is finer than "don't read source in a test":
 *
 *   - An assertion on **comment text** survives instrumentation, because Stryker
 *     preserves comments. Four tests in the mutation command do this today and
 *     pass. They are fragile rather than wrong — nothing guarantees comments are
 *     preserved — and they belong here eventually.
 *   - An assertion on **code shape** does NOT survive, because code is exactly
 *     what gets rewritten. That one aborts the run.
 *
 * So source-text assertions live in a file the mutation command excludes, beside
 * the shared-scope allow-list and the control-character guard, for the same
 * reason: their subject is the REPOSITORY rather than a function. They kill no
 * mutant — there is no expression a mutator can reach through them — so excluding
 * them costs nothing and including them costs the whole run.
 *
 * Registered in `REPO_SCANNING` in test/stryker-config.test.js, which asserts this
 * file exists and is NOT in the command.
 */
const test = require('node:test');
const { rendererSource, dockProbeSource } = require('./renderer-source');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// PR #236 Miguel G9: it reads tab-model.js and tab-lanes.js as text to run them as plain scripts, so it lives here, not in
// tab-model.test.js (which is in the mutation command).
test('loaded as a plain script before tab-lanes.js, tab-model.js says so at load; in the right order it loads', () => {
  const vm = require('vm');
  const src = read('app/tab-model.js');
  assert.throws(() => vm.runInNewContext(src, { window: {} }), /app\/tab-model\.js needs app\/tab-lanes\.js loaded first/);
  const page = { window: {} };
  page.window.window = page.window;
  vm.createContext(page);
  vm.runInContext(read('app/tab-lanes.js'), page);
  assert.doesNotThrow(() => vm.runInContext(src, page));
});

test('PR #276 Miguel L2: tab-shell asks the brief reader about tab-lanes\' own MERGED_PHASES and keeps no copy of the list', () => {
  const src = read('app/tab-shell.js');
  assert.doesNotMatch(src, /BRIEF_PHASES|\['finishing', 'kept'\]/, 'tab-shell keeps no copy of its own');
  assert.match(src, /tabLanes\.MERGED_PHASES\.includes\(e\.phase\)/);
});

test('the strip page wires its accent: the bridge listens, the page paints (#64)', () => {
  // Read as text here, not in tab-strip.test.js: tab-strip.js is a mutated module.
  assert.match(read('app/tab-strip.js'), /root\.strip\.onAccent\(\(hex\) => paintAccent\(root\.document, hex\)\)/);
  assert.match(read('app/preload-strip.js'), /removeAllListeners\('strip-accent'\)/);
});

test('J1: a sweep failure cannot reach the ok flag that melt returns', () => {
  // Dexter, PR #42, J1, and a defect in my own H5 fix. `withFileLock` throws if it
  // cannot acquire, and that throw escaped `melt()` AFTER the vault was replaced
  // and `state`/`sessionKey` reassigned — so the service reported `{ok:false}`,
  // telling the user their melt failed when it had succeeded, and losing
  // `preserved` with it, so a damaged vault's owner was not told where their
  // possibly-recoverable file went. The retry was a dead end: `sessionKey` is
  // `undefined` by then, so a second melt throws "melt is for a forgotten key".
  //
  // WHY THIS IS A SOURCE ASSERTION rather than a behavioural one, stated plainly
  // because a weak test pretending to be strong is worse than one admitting it:
  //
  // I tried to force the interleaving and could not, and failing narrowed the
  // finding. `persist` and the sweep take the SAME lockfile, sequentially, so
  // blocking it blocks persist FIRST — melt then fails with "nothing was written",
  // which is correct and is not J1. `sweepTemps` cannot throw on its own (its
  // readdir and unlink are both already caught), so the lock is the only throw
  // source, and the second acquisition cannot be failed without failing the first.
  //
  // J1 therefore needs the lockfile contended in the instant BETWEEN the two
  // acquisitions — real, and documented by host/file-lock.js as what an antivirus
  // does on Windows, but narrower than "any melt under contention". The single
  // `withFileLock` around melt's three operations, on the follow-up branch,
  // removes the gap rather than making it testable.
  const src = read('app/secret-vault.js');

  const at = src.indexOf('let leftovers;');
  assert.ok(at > 0, 'melt must collect leftovers in a reassignable binding');
  const region = src.slice(at, at + 900);

  assert.match(region, /try\s*\{[\s\S]*withFileLock/,
    'the lock acquisition for the sweep must be inside a try');
  assert.match(region, /catch\s*\([\s\S]*leftovers\s*=/,
    'and its failure must be folded INTO leftovers, never rethrown');

  // The rule the code comment states, pinned so the next reader cannot narrow it
  // back to "unlink failures only" — which is exactly the narrowing that caused
  // J1, since I wrote that comment for an unlink and never folded in a lock.
  assert.match(src, /must not make melt look like it failed/,
    'the rule must stay written down beside the code that honours it');
});

test('the two fail-open path gaps stay named in the module that owns them', () => {
  // Dexter F4 / Miguel's placement note: what changed when PR #40 landed was the
  // CONSEQUENCE of those gaps — the same predicate that routed a window handshake
  // now decides who can read a credential — so the acceptance belongs beside the
  // gap list rather than only downstream in the consumer.
  //
  // Moved here from test/project-path.test.js, which IS in the mutation command.
  // It passes there today only because Stryker preserves comments, which nothing
  // guarantees. Same class as J1, one instrumentation change away from the same
  // abort.
  const header = read('host/project-path.js');
  assert.match(header, /FAILS? OPEN/,
    'the two fail-open cases must be named as such where the gap list lives');
  assert.match(header, /credential|secret/i,
    'and the header must say the consequence changed, since that is what PR #40 changed');
});

test('the B2(a) cleartext limit is FIXED, and the vault module says so', () => {
  // Miguel B2(a), and this is the inverse of what this test used to assert.
  // The lock protected VALUES; labels and notes were cleartext, so the
  // inventory was readable from secrets.enc by exactly the person the feature
  // exists to stop. FIXED on the FORMAT 2 branch (VAULT_HARDENING_FOLLOWUP.md
  // items 4/5): label and note are wrapped under the session key exactly like
  // `secret`. The old limit paragraph must be GONE, not merely superseded --
  // a paragraph naming a limit that no longer exists is the failure mode this
  // whole file is about, one layer up from source code: a claim the disk no
  // longer backs.
  const vault = read('app/secret-vault.js');
  assert.doesNotMatch(vault, /A SECOND LIMIT, AND THE LOCK DOES NOT CLOSE IT/,
    'the cleartext-inventory limit is fixed and must not still be claimed');
  assert.doesNotMatch(vault, /hides your secrets, not your list/,
    'the old one-line summary is the exact sentence the fix makes false');
  assert.match(vault, /the lock hides the list too/i,
    'and the module must say what replaced it');
});

test('host.js wires the tool belt: the hook, the handshake and both control types (BACKLOG #17)', () => {
  // host.js is not unit-testable, so the wiring is pinned as text: a belt whose
  // hook is never registered, or whose hello never carries `loadout`, is a
  // feature that draws a UI and does nothing to the spawn.
  const host = read('host/host.js');
  assert.match(host, /loadoutHook:\s*\{/, 'writeHarnessSettings must be given the loadout hook');
  assert.match(host, /loadout-hook\.js/);
  assert.match(host, /loadout:\s*loadoutControl\.payload\(\)/, 'hello must carry the loadout');
  assert.match(host, /watchLoadout\(\{[\s\S]{0,200}loadoutControl\.changed\(\)[\s\S]{0,80}broadcastControl\(frame\)/,
    'another host\'s change must reach this host\'s windows (Dexter F1)');
  assert.match(host, /\ncontrols\.register\('loadout-equip', loadoutHandler\);\r?\ncontrols\.register\('loadout-unequip', loadoutHandler\);/);
  assert.match(host, /broadcastControl\(loadoutControl\.handle\(msg\)\)/,
    'the answer must reach every window, and must not be reduced to a per-client reply');
});

test('renderer.js wires the tool belt: hello seeds it, loadout frames update it, only <button>s act (BACKLOG #17)', () => {
  const r = rendererSource();
  assert.match(r, /loadoutState = loadoutDisplay\.reduce\(loadoutState, msg\);\s*hooksOn = msg\.hooks;\s*renderAgentStats/,
    'hello must seed the belts before the first roster paint');
  assert.match(r, /msg\.type === 'loadout'\)\s*\{\s*loadoutState = loadoutDisplay\.reduce/);
  assert.match(r, /closest\('button\[data-loadout-toggle\], button\[data-loadout-act\]'\)/,
    'only real <button>s act -- a control inside a card must never open the card');
  assert.match(r, /beltHtml\(row\.agent, \{ resolved: entry \? entry\.resolved : undefined \}\)/,
    'an Inactive label row (resolved:false) must be handed to the belt as such (Dexter F2)');
  assert.match(r, /hooksOn = msg\.hooks;/, 'hello.hooks must reach the belt (Dexter F3)');
  assert.match(r, /loadoutState = loadoutDisplay\.ask\(loadoutState, action\);\s*sendJson\(/,
    'a window remembers what it asked before sending (Dexter F6)');
  // The belt rides in the ONE delegated card-click handler (the #66 contract),
  // asked after hide/unhide and before the log: a belt click is handled and
  // stops there. Its own listener registered first would also shadow the
  // handler the #63/#66 wiring tests read.
  const at = r.indexOf("agentsEl.addEventListener('click'");
  const card = r.slice(at, r.indexOf('\n});', at));
  const roster = card.indexOf('rosterActionFromClick(e.target)');
  const belt = card.indexOf('if (beltClick(e.target)) return;');
  const log = card.indexOf('cardClickAgent(e.target)');
  assert.ok(roster !== -1 && belt > roster && log > belt,
    'the card-click handler asks hide/unhide, then the belt, then the log');
  assert.strictEqual((r.match(/beltHtml\(/g) || []).length, 3, 'defined once, drawn on both the Active and Inactive card');
  assert.ok(read('app/renderer.html').includes('<script src="./loadout-display.js"></script>'));
});

test('the tool belt hook stays cheap to start: it requires only the loadout core and the payload contract', () => {
  // Node startup is paid per Agent spawn (~55 ms measured). This pins the
  // require graph so a future import of the store or the host does not quietly
  // add to it. Source text, hence here rather than in test/loadout-hook.test.js
  // (a code-shape assertion aborts the Stryker dry run).
  const src = read('host/loadout-hook.js');
  const requires = [...src.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1]).sort();
  assert.deepStrictEqual(requires, ['./loadout', './payload-contract', 'fs', 'path']);
});

// Moved here from test/bridge-contract.test.js and test/project-layout-store.test.js with main's two factories (app/project-records.js
// secretsMaker / layoutStoreMaker): project-records.js is mutated, so its text is read only here. Behaviour: test/project-records-makers.test.js.
test('main\'s secrets factory gives the secret service a project, or the whole scope reverts (Miguel, PR #40, B1)', () => {
  const src = read('app/project-records.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const at = src.indexOf('createSecretService(');
  assert.ok(at !== -1, 'project-records.js must construct the secret service');
  const head = src.slice(at, src.indexOf('});', at) + 3);
  assert.match(head, /project: STATE_ROOT/,
    "createSecretService must be given the window's own project's state root -- without it every secret is shared");
  assert.match(head, /scopes: \[PROJECT_ROOT, LAUNCH_CWD\]/,
    'older entries stay visible: scoped to the project root or the launch folder');
});

test('main\'s layout-store factory gives the store the same foreign-folder guard for reading that prepare gives for writing', () => {
  assert.match(read('app/project-records.js'), /createProjectLayoutStore\(\{[\s\S]{0,300}usable: \(\) => lookDirState\(STATE_ROOT, fs\) !== 'foreign'/);
});

test('main\'s secrets factory still depends on createVault never throwing, and says so', () => {
  // The invariant G3 moved: `createVault` constructs for ANY bytes on disk,
  // because the call does not wrap it and a throw there means no window opens.
  // Pinned as behaviour in test/vault-damaged-path.test.js over 18 byte shapes;
  // pinned as a STATED dependency here, so the next person to add a throw to
  // `load()` finds the reason rather than the crash. The call is main's factory, made in app/project-records.js (secretsMaker).
  const main = read('app/project-records.js');
  assert.match(main, /CONSTRUCTS FOR ANY BYTES ON DISK/,
    'the call site must name the invariant it depends on');
  assert.ok(!/try\s*\{[\s\S]{0,200}createVault\(/.test(main),
    'and must NOT wrap it — a caught throw gives a window with a silently dead '
    + 'vault panel, which is the class this repo has paid for four times');
});

// Dexter, notify F4 (Low): attention.js raises only the notification types it
// names, so a NEW type that needs you would go silent. The hook log names the
// type, so that is visible in host.log instead of invisible.
test('host.js logs every Notification hook with its notification_type', () => {
  const host = read('host/host.js');
  const at = host.indexOf("console.log(`[hook] ${ev.event}");
  assert.ok(at !== -1, 'the [hook] log line exists');
  const before = host.slice(Math.max(0, at - 400), at);
  assert.match(before, /notification_type/);
});

// Dexter, notify round 2 F1 (High): a settle timer fired "finished" into a
// working session, because the host never sees UserPromptSubmit and hooks only
// Agent/Task/Bash. Ricardo chose idle_prompt only (2026-10-01): no settle timers here.
// The one exception (BACKLOG #78, Ricardo 2026-10-09: "finished" waits for a shell younger than 10 minutes): a
// shell ages out with no hook to say so, so ONE timer exists, armed by a Stop that listed a young shell (or, after a
// prompt cancelled it, by an idle prompt or StopFailure) and cancelled by every main-session hook the host sees
// (test/attention.test.js "every main-session activity event cancels the wait"; test/host-bar-wiring.test.js: file
// tools reach it too). What no hook shows is a turn that opens with no prompt and uses no tool, so the timer can
// still fire into that one: one early "finished", bounded by the turn's own Stop.
test('attention.js arms no timer but the shell wait: one injectable setTimer, no intervals, no bare setTimeout', () => {
  const src = read('host/attention.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
  assert.doesNotMatch(src, /setInterval/);
  assert.strictEqual((src.match(/setTimeout\(/g) || []).length, 1, 'only unrefTimer calls setTimeout');
  assert.match(src, /const unrefTimer = \(fn, ms\) => \{ const t = setTimeout\(fn, ms\);/);
  // two places: the shell wait above, and the settle window of a 7501 `done` (BACKLOG #116, PR #201 Dexter r2 N1: a done is raised only after a window with no
  // `working` and nothing running; it never fires into a turn the CLI itself reports as working)
  assert.strictEqual((src.match(/setTimer\(/g) || []).length, 2, 'armed from exactly two places: the shell wait and the 7501 settle window');
});

// --- the tab strip (moved here in PR 3 so app/tab-strip.js can be mutated) --------

test('the tab strip never uses innerHTML: a branch name is text, not markup', () => {
  const src = read('app/tab-strip.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('tab-strip.html loads only its own scripts: the indexing field\'s (#66), lean mode\'s helper (#62) and the strip\'s', () => {
  const html = read('app/tab-strip.html');
  assert.deepStrictEqual([...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]), ['./indexing-display.js', './portrait-media-display.js', './lean-display.js', './program-status-display.js', './tab-lanes.js', './tab-strip.js']);
});

test('the indexing overlay loads only its display script, and neither page uses innerHTML: a note is text (#66)', () => {
  const html = read('app/indexing-overlay.html');
  assert.deepStrictEqual([...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]), ['./indexing-display.js']);
  assert.match(html, /script-src 'self'/);
  const src = read('app/indexing-display.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

// PR #93 Miguel I5 (here, not in probe-seams.test.js: that file is in the mutation command, and reading a
// mutated module as text aborts Stryker's dry run).

test('the git-panel probe seams are read in ONE place: no other host or app file reads their variables directly', () => {
  const { SEAMS } = require('../host/probe-seams');
  const root = path.join(__dirname, '..');
  for (const dir of ['host', 'app']) {
    for (const f of fs.readdirSync(path.join(root, dir)).filter(n => n.endsWith('.js') && n !== 'probe-seams.js')) {
      const src = fs.readFileSync(path.join(root, dir, f), 'utf8');
      for (const k of SEAMS) assert.ok(!src.includes(k), `${dir}/${f} reads ${k}: go through host/probe-seams.js`);
    }
  }
});

// PR #93 Dexter R2-1, as changed by BACKLOG #61: the SHELL still never writes an Enter. It asks the tab's page to
// type /merged with `submit: true`, and that page's submit gate (app/submit-gate.js) presses it after the read-back
// (the CLI queues a mid-turn line). Here, not in tab-shell.test.js: that file is in the mutation command, and
// tab-shell.js is mutated.
test("the shell's Run /merged path sends no Enter and no raw input anywhere", () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'tab-shell.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const fn of ['async function typeMerged(', 'function askToType(', 'function typed(']) {
    const a = src.indexOf(fn);
    assert.ok(a !== -1, fn);
    const body = src.slice(a, src.indexOf('\n  }\n', a));
    assert.doesNotMatch(body, /\\r|\\x0d|\\u000d|hosts\.control|type: 'input'/, `${fn} must not press Enter`);
  }
  assert.match(src, /askToType\(tab, '\/merged', true\)/);
});


// The repo browser and code reader (#45 / #32). Here, not beside the unit tests: those are in the mutation
// command and these modules are mutated, so reading their source there aborts the gate's dry run.
const REPO_HOST = ['repo-guard', 'repo-overlay', 'repo-index', 'repo-watch', 'repo-read', 'repo-write', 'repo-diff', 'repo-service', 'tool-calls'];
const REPO_APP = ['repo-actions', 'repo-tree-display', 'repo-mention', 'repo-language', 'repo-requester', 'repo-refresh', 'repo-files-panel', 'repo-reader', 'repo-linediff', 'repo-browser'];
const repoSources = () => [
  ...REPO_HOST.map(n => [`host/${n}.js`, fs.readFileSync(path.join(__dirname, '..', 'host', `${n}.js`), 'utf8')]),
  ...REPO_APP.map(n => [`app/${n}.js`, fs.readFileSync(path.join(__dirname, '..', 'app', `${n}.js`), 'utf8')]),
];

test('the repo browser never opens, runs or launches a repo file: no openPath, openExternal or child process call', () => {
  for (const [file, src] of repoSources()) {
    assert.doesNotMatch(src, /\.\s*openPath\s*\(/, `${file}: shell.openPath is ShellExecute and runs .exe .bat .ps1 .js (the #21 / #37 rule: reveal only)`);
    assert.doesNotMatch(src, /\.\s*openExternal\s*\(/, file);
  }
  // only the host modules that ask git may spawn, and only git
  for (const [file, src] of repoSources()) {
    if (['host/repo-index.js', 'host/repo-diff.js'].includes(file)) {
      const ran = [...src.matchAll(/execFile\(\s*'([^']+)'/g)].map(m => m[1]);
      assert.ok(ran.length >= 1 && ran.every(c => c === 'git'), `${file} may run git and nothing else: ${ran.join(', ')}`);
    } else {
      assert.doesNotMatch(src, /child_process|execFile\s*\(|spawn\s*\(|exec\s*\(/, file);
    }
  }
});

test('"@ in prompt" never presses Enter: the reader and the tree type through typeCommand (the /merged path), no CR, no raw input', () => {
  for (const file of ['app/repo-reader.js', 'app/repo-files-panel.js', 'app/repo-browser.js', 'app/repo-mention.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(src, /\\r|\\x0d|\\u000d|type: 'input'|typePlanned|\.send\(/, `${file} must not press Enter or write to the pty`);
  }
  const renderer = rendererSource();
  const at = renderer.indexOf('typeMention:');
  assert.ok(at !== -1, 'renderer.js wires typeMention');
  const wiring = renderer.slice(at, renderer.indexOf('\n', at));
  assert.match(wiring, /typeCommand\(text,/);
  assert.match(wiring, /'mention'/);
  assert.doesNotMatch(wiring, /typePlanned/);
});

test('the host answers `repo` and nothing the page sends can name another worktree: every repo handler uses the host\'s own root', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'host', 'repo-service.js'), 'utf8');
  assert.doesNotMatch(src, /msg\.(root|cwd|worktree|folder)/, 'a frame can name a path, never a worktree');
  const host = fs.readFileSync(path.join(__dirname, '..', 'host', 'host.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(host, /createRepoService\(\{\s*root: CWD,/);
});

test('main re-runs the guard against the asking tab\'s own folder for reveal and drag, and for no other caller', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const ch of ['tab:repoReveal', 'tab:repoDrag', 'tab:repoDragPrepare', 'tab:repoDragStart']) {
    const at = Math.max(main.indexOf(`ipcMain.handle('${ch}'`), main.indexOf(`ipcMain.on('${ch}'`));
    assert.ok(at !== -1, ch);
    const body = main.slice(at, main.indexOf('\n  });', at));
    // tabOf is the isTabView gate written once (its definition: test/main-shell-wiring.test.js; behaviour: test/tab-ipc-trust.test.js)
    assert.match(body, /const tab = tabOf\(e\.sender\);/, `${ch} answers only a tab view`);
    assert.match(body, /tab \? repoActions\.\w+\(tab\.cwd, rel/, `${ch} resolves against the asking tab's folder, and refuses with no tab`);
  }
});

test('#50: the reader\'s unsaved file reaches main only from a tab view, and the page wires its question and its report', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'app', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const at = main.indexOf("ipcMain.on('tab:readerDirty'");
  assert.ok(at !== -1, 'main takes the report');
  const body = main.slice(at, main.indexOf('\n  });', at));
  assert.match(body, /const tab = tabOf\(e\.sender\);\s*if \(tab\) /, 'only a tab view may report (tabOf: the isTabView gate written once)');
  assert.match(body, /readerUnsaved\.report\(tab\.key, p\)/, 'keyed by the asking tab, never by a name the page sends');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8');
  assert.match(preload, /readerDirty: \(rel\) => ipcRenderer\.send\('tab:readerDirty'/);
  const renderer = rendererSource();
  assert.match(renderer, /onDirty: \(rel\) => \{[^}]*window\.harness\.readerDirty\(rel\)/);
  assert.match(renderer, /confirmDiscard: async \(message\) => window\.confirm\(message\)/);
  // a vetoed beforeunload pins a tab view with no way to close it: the reader never installs one
  for (const f of ['app/repo-reader.js', 'app/repo-browser.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /beforeunload/, f);
  }
});

test('#50 (PR #155 Dexter 2): closing the window asks about unsaved reader text, with Save wired through the pages', () => {
  const main = require('./main-source').mainProcessSource();   // the close handler is the project window's (app/project-window.js)
  const at = main.indexOf("win.on('close', (e) => {");
  assert.ok(at !== -1, 'the window has a close handler');
  const body = main.slice(at, main.indexOf("win.on('closed'", at));
  assert.match(body, /readerUnsaved\.all\(\)\.length === 0\) return;/, 'with nothing unsaved the close goes through untouched');
  assert.match(body, /e\.preventDefault\(\)/);
  assert.match(body, /guardWindowClose\(/);
  // PR 3: Save goes through the window's saveReaders(), which the one quit question's Save all uses too
  assert.match(body, /saveAll: \(\) => saveReaders\(\),/, 'Save asks the pages to save');
  const save = main.slice(main.indexOf('function saveReaders()'), main.indexOf('function saveReaders()') + 300);
  assert.match(save, /webContents\.send\('reader-save'\)/);
  assert.match(body, /closeGuarded = true; win\.close\(\)/, 'once answered the close goes through, not looping');
  assert.match(main, /buttons: \['Save and close', 'Discard and close', 'Cancel'\]/);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'app', 'preload.js'), 'utf8');
  assert.match(preload, /onReaderSave: \(fn\) =>/);
  const renderer = rendererSource();
  assert.match(renderer, /window\.harness\.onReaderSave\(\(\) => \{ repoBrowser\.reader\.save\(\); \}\)/);
});

test('#50 (PR #155 Miguel I1): a reloaded or crashed page can no longer leave main believing it has unsaved text', () => {
  const main = require('./main-source').mainProcessSource();
  assert.match(main, /wc\.on\('render-process-gone', \(_e, d\) => \{ readerUnsaved\.clear\(tab\.key\);/);
  assert.match(main, /wc\.on\('did-start-navigation', \(_e, _url, isInPlace, isMainFrame\) => \{ if \(isMainFrame && !isInPlace\) readerUnsaved\.clear\(tab\.key\); \}\);/);
});

test('#50 (PR #155 Miguel I3): the reader\'s probe hooks (type, confirmAnswer...) are reachable only through the probe driver', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  for (const f of ['app/preload.js', 'app/repo-browser.js', 'app/repo-files-panel.js']) {
    assert.doesNotMatch(read(f), /confirmAnswer|repoProbe/, f);
  }
  const renderer = rendererSource() + dockProbeSource();   // the page and the probe driver it installs
  assert.strictEqual((renderer.match(/repoBrowser\.probe\(/g) || []).length, 1, 'one call site');
  assert.match(dockProbeSource(), /case 'repoProbe': \{\s*const r = repoBrowser\.probe\(a\.what, a\);/);
  // that case is inside the view-action switch, which only the probe driver's `view` command reaches, behind a whitelist
  assert.match(read('app', 'tab-shell.js'), /VIEW_PROBE_ACTIONS = new Set\(\[[^\]]*'repoProbe'/);
  assert.match(read('app', 'main.js').replace(/\r\n/g, '\n'), /function startProbe\(\) \{\s*if \(!PROBE_PORT\) return;\s*startProbeServer\(\{/);   // single-instance PR 2: one server for the process (app/probe-driver.js)
  // the answer hook is read in exactly one place besides probe(): confirmLeave
  const reader = read('app', 'repo-reader.js');
  const uses = (reader.match(/probeAnswer/g) || []).length;
  assert.ok(uses <= 9, `probeAnswer is used ${uses} times: keep it to confirmLeave and the two probe actions`);
});

test('#50 (PR #155 r2 N1): destroying a tab view clears its unsaved entry (a removed worktree leaves no phantom question)', () => {
  const main = require('./main-source').mainProcessSource();
  const at = main.indexOf('function destroyTabView(tab) {');
  assert.ok(at !== -1);
  assert.match(require('./main-source').bodyAt(main, at), /readerUnsaved\.clear\(tab\.key\)/);
});

test('#50 (PR #155 Miguel I2): the Files panel highlight goes back when the person declines to leave unsaved text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'repo-browser.js'), 'utf8');
  assert.match(src, /onOpen: async \(path\) => \{ if \(\(await reader\.open\(path\)\) === false\) panel\.setSelected\(reader\.path\(\)\); \}/);
});

test('#50: the host\'s write is the repo service\'s alone and goes through the guard; nothing else in the repo browser writes a file', () => {
  const svc = fs.readFileSync(path.join(__dirname, '..', 'host', 'repo-service.js'), 'utf8');
  assert.match(svc, /case 'write': \{[\s\S]*?await guardSave\(root, msg\.path\)[\s\S]*?write\(g\.real \|\| g\.abs,/);
  for (const [file, src] of repoSources()) {
    if (file === 'host/repo-write.js') continue;
    assert.doesNotMatch(src, /writeFile|appendFile|createWriteStream|\.rename\(|unlink|rmSync|\.open\([^)]*'w/, `${file} must not write or delete files`);
  }
});

test('every file the store header names has a real producer', () => {
  // Dexter, PR #29 review, Finding 16. host/store.js's header listed FOUR
  // files -- loadout.json, vault.json, map.json, stats.json -- and not one of
  // them had ever been written. The only key this store actually uses,
  // 'cooldowns', was absent from the list. It was a roadmap written in the
  // present tense.
  //
  // The cost was not cosmetic. `map.json — files seen, per project` was cited
  // as PRECEDENT in a code review for how to scope a new feature's state;
  // there is no precedent, because nothing here is scoped by project. I then
  // repeated the claim in a comment whose whole job was to record what is and
  // is not scoped, and when I corrected it I fixed only the line I had been
  // told about and left the other three. Three readers, one stale list, two
  // passes to fix.
  //
  // This is the same instrument as test/control.test.js's allow-list scan: a
  // cross-file claim asserted against source rather than trusted. A header may
  // describe plans, but it must not describe them in the same voice as the
  // things that exist.
  const fs = require('fs');
  const path = require('path');
  const HOST = path.join(__dirname, '..', 'host');
  const APP = path.join(__dirname, '..', 'app');
  const src = fs.readFileSync(path.join(HOST, 'store.js'), 'utf8');
  const header = src.slice(0, src.indexOf('*/'));

  // Filenames the header presents as things this store contains.
  const named = [...header.matchAll(/\.harness\/state\/([A-Za-z0-9_-]+)\.json/g)]
    .map(m => m[1]);
  assert.ok(named.length > 0, 'the scan must find something for this check to mean anything');

  // A PRODUCER, NOT A MENTION. The first version of this test looked for the
  // quoted key anywhere under host/ or app/ -- and passed against a header full
  // of phantoms, because the very comment explaining that 'loadout', 'map' and
  // 'stats' have no references CONTAINS those quoted strings, inside store.js,
  // which the scan concatenated as code. The documentation of the bug satisfied
  // the detector for the bug. Verified: re-adding the loadout.json line to the
  // header left this test green.
  //
  // So strip comments, and require a real call shape rather than an appearance.
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const read = (dir) => fs.readdirSync(dir)
    .filter(f => f.endsWith('.js'))
    .map(f => strip(fs.readFileSync(path.join(dir, f), 'utf8')))
    .join('\n');
  const code = read(HOST) + '\n' + read(APP);

  const producer = (key) => new RegExp(
    `(?:STORE_KEY\\s*=\\s*|\\.(?:read|write|update|pathOf)\\s*\\(\\s*)['"]${key}['"]`).test(code);
  const phantom = named.filter(key => !producer(key));
  assert.deepStrictEqual(phantom, [],
    `the header names these state files and nothing reads or writes them: ${phantom.join(', ')}`);
});

test('every key the code uses is NAMED in the store header (the converse of the check above)', () => {
  // Miguel, PR #68, I1. The check above proves the header names nothing that is
  // not produced. Its converse was never asserted, and that is how the header
  // came to say "THAT IS THE WHOLE LIST" and "the other three still have no
  // producer" while vault, council and provider all had one. Derived from the
  // code by the same call shapes, not restated by hand.
  const fs = require('fs');
  const path = require('path');
  const dirs = [path.join(__dirname, '..', 'host'), path.join(__dirname, '..', 'app')];
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const code = dirs.flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.js') && f !== 'store.js')
    .map(f => strip(fs.readFileSync(path.join(d, f), 'utf8')))).join('\n');
  const keys = new Set();
  for (const m of code.matchAll(/(?:STORE_KEY|UI_KEY)\s*=\s*['"]([A-Za-z0-9_-]+)['"]/g)) keys.add(m[1]);
  for (const m of code.matchAll(/\bstore\.(?:read|readState|write|update|withLock)\(\s*['"]([A-Za-z0-9_-]+)['"]/g)) keys.add(m[1]);
  assert.ok(keys.size >= 5, `the scan found only ${[...keys]} -- it is broken, not the code`);

  const src = fs.readFileSync(path.join(__dirname, '..', 'host', 'store.js'), 'utf8');
  const header = src.slice(0, src.indexOf('*/'));
  const unnamed = [...keys].filter(k => !header.includes(`'${k}'`) && !header.includes(`${k}.json`));
  assert.deepStrictEqual(unnamed, [], `the code uses these store keys and the header does not name them: ${unnamed.join(', ')}`);
  assert.ok(!/THAT IS THE WHOLE LIST/.test(header) || unnamed.length === 0);
});

// Moved from test/git-drawer.test.js: app/git-rings-display.js is mutated now, and these read its CODE SHAPE.
const GIT_RINGS_SRC = read('app/git-rings-display.js')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');

test('Miguel S1: the breath runs on the swing clock, so it holds when the dial holds', () => {
  assert.match(GIT_RINGS_SRC, /swing\.breath\(p\.name, st\.swing\.clock, \{ reduced \}\)/);
});

test('Miguel S2: a disabled action is described once (aria-describedby), never also by a title', () => {
  assert.doesNotMatch(GIT_RINGS_SRC, /btn\.title\s*=/);
  assert.match(GIT_RINGS_SRC, /btn\.setAttribute\('aria-describedby', why\.id\)/);
});

test("Miguel S2: the answer has ONE status node per panel, made once, never rebuilt with the drawer", () => {
  assert.match(GIT_RINGS_SRC, /rootEl\.querySelector\('\.git-said'\) \|\| el\(doc, 'div', \{ class: 'git-said', role: 'status'/);
  assert.strictEqual((GIT_RINGS_SRC.match(/role: 'status'/g) || []).length, 1, 'no second status node in the drawer');
});

test('Miguel I4: a redraw puts the hover card back where it was, reading no layout; the dead cardAt is gone', () => {
  assert.doesNotMatch(GIT_RINGS_SRC, /cardAt/);
  const at = GIT_RINGS_SRC.indexOf('const cardWas');
  assert.ok(at !== -1);
  assert.doesNotMatch(GIT_RINGS_SRC.slice(at, GIT_RINGS_SRC.indexOf('dial.textContent', at)), /getBoundingClientRect/);
  assert.match(GIT_RINGS_SRC, /fillCard\(dial, card, cardWas\.key\)/);
});

// (here, not in indexing-bridge.test.js: that file is in the mutation command, and reading a mutated module as text
// aborts Stryker's dry run)
test('#66 indexing: every channel the bridge listens on is used by a preload, and every push has a listener', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'app', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const bridge = read('indexing-bridge.js');
  const preloads = read('preload-strip.js') + read('preload-indexing.js');
  const listened = [...bridge.matchAll(/ipcMain\.(?:on|handle)\('([^']+)'/g)].map(m => m[1]);
  const pushed = [...bridge.matchAll(/\.send\('([^']+)'/g)].map(m => m[1]);
  assert.ok(listened.length >= 12 && pushed.length >= 3);
  assert.deepStrictEqual(listened.filter(ch => !preloads.includes(`'${ch}'`)), [], 'a channel no page sends on');
  assert.deepStrictEqual(pushed.filter(ch => !preloads.includes(`'${ch}'`)), [], 'a push no page listens for');
  const used = [...preloads.matchAll(/ipcRenderer\.(?:send|invoke)\('((?:strip:index|indexing:)[^']*)'/g)].map(m => m[1]);
  assert.deepStrictEqual(used.filter(ch => !listened.includes(ch)), [], 'a page sends on a channel main never answers');
});

// ---- BACKLOG #23: the CLI's config dir has ONE resolver (host/claude-config-dir.js) ---------------------------------
// (here, not in claude-config-dir.test.js: that file is in the mutation command, and reading a mutated module as text
// aborts Stryker's dry run)

const REPO = path.join(__dirname, '..');

// Comments out, line numbers kept, so a mention in prose never counts and the reported line is real.
function stripComments(src) {
  const blank = m => m.replace(/[^\n]/g, '');
  return src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/**
 * Every line that names a `.claude` FOLDER, in any spelling: single, double or template quotes, `'.claude/projects'`
 * joins, `${home}/.claude`, a homedir alias under any name, a join split over several lines. It keys on the folder
 * name rather than on what it's joined to, because the aliases are unbounded and the name isn't.
 */
function claudeFolderLines(src) {
  const hits = [];
  stripComments(src).split(/\r?\n/).forEach((l, i) => {
    if (/(?<![\w$)\]])\.claude(?![-\w])/.test(l)) hits.push({ line: i + 1, text: l.trim() });
  });
  return hits;
}

// The ONLY places a `.claude` folder is named by hand. Per LINE, with the reason; anything else must go through
// claudeConfigDir()/claudeProjectsDir(). A stale entry fails too, so this list can't rot.
const CLAUDE_FOLDER_ALLOWED = [
  ['host/claude-config-dir.js', "path.join(opts.home || os.homedir(), '.claude')", 'the resolver itself: the default when unset'],
  ['host/review-reports.js', "'.claude', 'reviews'", "Ricardo's own reviews folder, not the CLI's state"],
  ['host/worktree-ops.js', "'.claude', 'skills', 'worktree'", "Ricardo's own worktree skill scripts, not the CLI's state"],
  ['host/worktree-ops.js', "'.claude', 'skills', 'sync-docs', 'scripts'", "Ricardo's own sync-docs skill scripts (brief-path.ps1), not the CLI's state"],
  ['host/drop.js', "'.config', '.claude', '.azure'", 'a deny-list NAME for the drop guard'],
  ['host/host.js', "path.join(CWD, '.claude', 'skills')", 'project-level (under the tab cwd)'],
  ['host/roster-index.js', "path.join(cwd, '.claude', 'agents')", 'project-level'],
  ['host/bubble-voice.js', "path.join(cwd, '.claude', 'agents')", 'project-level (under the tab cwd); the install-level folder comes from claudeConfigDir()'],
  ['host/settings-writer.js', "path.join(cwd, '.claude', 'settings.local.json')", 'project-level'],
  ['host/settings-writer.js', "path.join(cwd, '.claude', 'settings.json')", 'project-level'],
  ['host/wand-skills.js', "path.join(projectDir, '.claude', 'skills')", 'project-level'],
  ['host/settings-writer.js', "path.join(configDir, '.claude.json')", 'a file inside the config dir, which is the CLI global config when it is relocated (findUserTheme)'],
  ['host/settings-writer.js', "path.basename(configDir) === '.claude'", 'the default config dir, whose global config .claude.json sits beside it (findUserTheme)'],
  ['host/probe-seams.js', 'not gh / ~/.claude', 'a log message, no path built'],
  ['host/heavy-lock.js', "path.join(os.homedir(), '.claude', 'scripts', 'heavy-lock.ps1')", "Ricardo's own machine-wide script, not CLI state: it stays put when the CLI config dir is relocated"],
  ['host/council-runs.js', "path.join(home, '.claude', 'council', 'runs')", "the /council skill's saved runs (agent-creator), Ricardo's own folder, not CLI state (#225 part 2)"],
  ['host/kill-switch.js', "path.join(home, '.claude')", "the machine-wide STOP-ALL sentinel, not CLI state: one place every host watches, whatever a host's CLI config dir is"],
];

function scanDirs() {
  const out = [];
  for (const d of ['host', 'app', 'bin']) {
    const dir = path.join(REPO, d);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) out.push(`${d}/${f}`);
  }
  return out;
}

test('the config-dir guard sees every way of hard-coding the default (it is tested on its own counterexamples)', () => {
  const bad = [
    "path.join(os.homedir(), '.claude/projects')",
    'path.join(os.homedir(), ".claude")',
    '`${os.homedir()}/.claude`',
    "const HOME = os.homedir(); path.join(HOME, '.claude')",
    "path.join(\n  os.homedir(),\n  '.claude')",
    "os.homedir() + '/.claude/projects'",
  ];
  for (const b of bad) assert.ok(claudeFolderLines(b).length > 0, `not flagged: ${b}`);
  for (const ok of ['// ~/.claude is the default', '/* the .claude folder */ x()', "path.join(home, '.claude-custom')", "const p = '.claudette'"]) {
    assert.deepStrictEqual(claudeFolderLines(ok), [], `flagged by mistake: ${ok}`);
  }
});

test('guard: no host/app/bin module names a .claude folder outside the per-line allow-list', () => {
  const used = new Set();
  const bad = [];
  for (const rel of scanDirs()) {
    for (const h of claudeFolderLines(fs.readFileSync(path.join(REPO, rel), 'utf8'))) {
      const i = CLAUDE_FOLDER_ALLOWED.findIndex(([f, snippet]) => f === rel && h.text.includes(snippet));
      if (i >= 0) used.add(i); else bad.push(`${rel}:${h.line}: ${h.text}`);
    }
  }
  assert.deepStrictEqual(bad, [], 'route CLI state through host/claude-config-dir.js (or allow-list the line, with a reason)');
  const stale = CLAUDE_FOLDER_ALLOWED.filter((_, i) => !used.has(i)).map(e => `${e[0]}: ${e[1]}`);
  assert.deepStrictEqual(stale, [], 'allow-list entries that no longer match anything: delete them');
});

// host.js can't be required, so its wiring is pinned in the source (the pattern of test/host-top-bar.test.js).
test('host.js wires the config dir: the tab cwd anchors it, and the statusLine and the drop guard read it', () => {
  const host = stripComments(fs.readFileSync(path.join(REPO, 'host', 'host.js'), 'utf8'));
  assert.match(host, /setConfigAnchor\(CWD\)/, "a relative CLAUDE_CONFIG_DIR isn't anchored to the tab's cwd");
  const sl = host.slice(host.indexOf('findUserStatusLine({'), host.indexOf('findUserStatusLine({') + 120);
  assert.match(sl, /findUserStatusLine\(\{ configDir: claudeConfigDir\(\), cwd: CWD \}\)/);
  assert.doesNotMatch(sl, /home:/);
  const drop = host.slice(host.indexOf('planDrop({'), host.indexOf('planDrop({') + 300);
  assert.match(drop, /configDir: claudeConfigDir\(\)/, 'the drop guard is not told where the config dir is');
  assert.match(host, /claudeHomeOf\(\{ seam: seams\.claudeHome, env: process\.env, home: os\.homedir\(\) \}\)/);
});

// PR #125 Miguel M4: main's copy of the shelf validator IS the host's function (test/shelf-validators.test.js holds the page's copy to it).
test('app/canvas-views.js uses the host shelf validator itself, not a copy', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'canvas-views.js'), 'utf8');
  assert.match(src, /const \{ cleanShelfList \} = require\('\.\.\/host\/canvas-shelf'\);/);
  assert.match(src, /const cleanShelf = cleanShelfList;/);
  assert.doesNotMatch(src, /function cleanShelf\(/);
});

// Moved from test/status-relay.test.js (release-gate lane, 2026-10-09): host/status-relay.js is a mutated module and that file is in the command.
test('the relay exits explicitly, so a kill that failed cannot keep it alive (Miguel #51 2)', () => {
  assert.match(read('host/status-relay.js'), /process\.exit\(code\)/);
});

test('the user command stays in the relay\'s process group (Dexter #51 F7)', () => {
  // detached:true moved it into its own group on POSIX, so a CLI that kills
  // the relay's group no longer reached it: worse than before the timeout.
  assert.doesNotMatch(read('host/status-relay.js'), /detached:/);
});

// The Graph view is still (BACKLOG #2 follow-up, Ricardo's pick A: "no animation"). Moved here from test/git-graph-display.test.js:
// app/git-graph-display.js is a mutated module and that file is in the command. Comments are stripped first, so the words may be said there.
test('the Graph view never asks for a frame, sets a timer, or observes a resize', () => {
  const code = read('app/git-graph-display.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const word of ['requestAnimationFrame', 'setInterval', 'setTimeout', 'ResizeObserver', 'animation', 'transition']) {
    assert.ok(!code.includes(word), `${word} in git-graph-display.js`);
  }
});

// PR #157 Dexter F1 / Miguel Y3: the page's only way to ask for the graph is the asker (app/git-graph-display.js createAsker),
// fed by the hello's `controls`; and the hidden Graph view is not drawn while Rings shows.
test('renderer.js asks for the graph only through the gated asker, and draws it only while it shows', () => {
  const src = rendererSource();
  assert.doesNotMatch(src, /type:\s*'git-graph'/, 'a bare git-graph frame in the renderer');
  assert.match(src, /if \(gitView !== 'graph' \|\| lastGitGraph === null\) return;/);
});

// PR #157 Dexter r2 N2 / N3: what the asker knows is the CURRENT socket's host's word, and a hello with no `controls` is an old host's.
test('renderer.js: a dropped socket clears the graph asker, the hello sets it (no field = none) and re-asks', () => {
  const src = rendererSource();
  const close = src.slice(src.indexOf('ws.onclose = () => {'));
  assert.match(close.slice(0, close.indexOf('};')), /gitGraphAsker\.forget\(\);/);
  assert.match(src, /gitGraphAsker\.setControls\(Array\.isArray\(msg\.controls\) \? msg\.controls : \[\]\);/);
  assert.match(src, /if \(shownModules\.has\('git'\) && gitView === 'graph'\) requestGitGraph\(\);\s*\n\s*if \(typeof msg\.project/);
});

// PR #154 round 2, N1: the PermissionRequest hook must be OBSERVE-ONLY. The CLI (2.1.296) decides a permission request only from a hook's
// JSON output (permissionRequestResult allow|deny; runHooks returns null otherwise and the dialog is shown), and a blocking error is exit
// code 2. The native helper therefore must print nothing and never exit with anything but 0.
test('the hook helper prints nothing and only ever exits 0, so a PermissionRequest hook can never decide a prompt', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'helper', 'hook-helper.cs'), 'utf8');
  assert.doesNotMatch(src, /Console\.(Out|Write|WriteLine)\b/, 'nothing on stdout: output is how a hook decides');
  assert.doesNotMatch(src, /Console\.Error/, 'nor on stderr');
  const exits = [...src.matchAll(/return\s+(-?\d+)\s*;/g)].map(m => m[1]);
  assert.ok(exits.length > 0 && exits.every(c => c === '0'), `every return of Main is 0: ${exits.join(',')}`);
  assert.doesNotMatch(src, /Environment\.Exit\(\s*[1-9]/);
});

// OSC 7501 (BACKLOG #116). Read as text here, not in tab-strip.test.js: tab-strip.js is a mutated module and so is its page's list.
test('OSC 7501: the strip page has the dot colours from its existing tokens and loads the display script before the painter', () => {
  const html = read('app/tab-strip.html');
  assert.match(html, /\.dot\.done\s*\{[^}]*var\(--ok\)/);
  assert.match(html, /\.dot\.error\s*\{[^}]*var\(--bad\)/);
  const a = html.indexOf('<script src="./program-status-display.js"></script>');
  const b = html.indexOf('<script src="./tab-strip.js"></script>');
  assert.ok(a !== -1 && b !== -1 && a < b, 'program-status-display.js must load before tab-strip.js');
});

// --- the Lanes menu (BACKLOG #139, #141; moved here from tab-strip-lanes.test.js: it reads tab-strip.html / preload text) ---

test('tab-strip.html loads tab-lanes.js before tab-strip.js, has the hidden Lanes button outside #tabs, and a 112 px minimum tab', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'tab-strip.html'), 'utf8');
  assert.ok(html.indexOf('src="./tab-lanes.js"') !== -1 && html.indexOf('src="./tab-lanes.js"') < html.indexOf('src="./tab-strip.js"'));
  const tabsEnd = html.indexOf('</div>', html.indexOf('id="tabs"'));
  assert.ok(html.indexOf('id="lanes"') > tabsEnd);
  assert.match(html, /id="lanes"[^>]*\bhidden\b/);
  assert.match(html, /\.tab \{[^}]*min-width: 112px/);
});

test('the bridge sends lanes and reorder to main, which only the strip page may call', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'preload-strip.js'), 'utf8');
  assert.match(src, /lanes: \(hidden\) => ipcRenderer\.send\('strip:lanes', hidden\)/);
  assert.match(src, /reorder: \(key, before\) => ipcRenderer\.send\('strip:reorder', key, before\)/);
});

// BACKLOG #156. Read as text here: tab-shell.js and tab-strip.js are mutated modules. The behaviour is in test/peer-cue-tab.test.js and test/tab-shell.test.js.
test('held messages: the shell cuts a renderer\'s count with cleanCount, and the strip page styles the envelope', () => {
  assert.match(read('app/tab-shell.js'), /messages: tabStatusLib\.cleanCount\(o\.messages\)/);
  assert.match(read('app/tab-strip.html'), /\.envelope\s*\{/);
});

// BACKLOG #156. Read as text here, not in peer-cue.test.js: app/peer-cue.js is a mutated module.
test('app/peer-cue.js is the only file in the app that makes a sound', () => {
  const fs2 = require('fs');
  const dir = path.join(__dirname, '..', 'app');
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');
  const makers = fs2.readdirSync(dir).filter(f => f.endsWith('.js') && !/codemirror|bundle|vendor/.test(f)
    && /AudioContext|new Audio\(|<audio/.test(strip(fs2.readFileSync(path.join(dir, f), 'utf8'))));
  assert.deepStrictEqual(makers, ['peer-cue.js']);
});

// PR #239 Dexter 6: the #162 cause tests post only tools whose PostToolUse / PostToolUseFailure hooks are registered, so every
// fixture is a shape that can arrive live (a Read has no Post hook: "the same read" can't be detected on a default install).
test('the mood machine\'s cause tests post only tools whose Post hooks are registered', () => {
  const hooked = new Set(read('host/settings-writer.js').match(/const POST_TOOL_MATCHER = '([^']+)'/)[1].split('|'));
  const causeTests = read('test/mood-machine-cause.test.js');
  const posted = new Set();
  for (const m of causeTests.matchAll(/(?:r\.(?:ok|err|failed)\('t[ab]', '([A-Za-z]+)'|tool: fc\.constantFrom\(([^)]*)\))/g)) {
    if (m[1]) posted.add(m[1]);
    else for (const t of m[2].matchAll(/'([A-Za-z]+)'/g)) posted.add(t[1]);
  }
  assert.ok(posted.size > 0, 'the scan found the fixtures');
  for (const t of posted) assert.ok(hooked.has(t), `${t} has no PostToolUse hook, so it can't happen live`);
});

// #74 F2 / PR #246 Miguel Y6: host/pty-env.js is now a mutated module, so the shell-branch text pin moved here from shell-host-wiring.test.js.
test('pty-env.js: a shell tab\'s environment goes through shellEnv and gets no provider, no mod token and no harness session marker', () => {
  const src = read('host/pty-env.js').replace(/\r\n/g, '\n');
  const at = src.indexOf("if (kind === 'shell') {");
  assert.ok(at >= 0, 'the shell branch exists');
  const shellBranch = src.slice(at, src.indexOf('\n  }', at));
  assert.match(shellBranch, /shellEnv\(\{ \.\.\.base \}\)/);
  assert.doesNotMatch(shellBranch, /providerEnv|modEnv|CLAUDE_CUSTOM_SESSION/);
});

// --- PR #250 (Miguel S2): moved here from tab-shell-pins.test.js, which is in the mutation command and so can't read a mutated module as text ---
test('Miguel S2: one "pinnable" rule serves pin and pinMenu, and the menu click reports a refusal instead of dropping it', () => {
  const fs = require('fs');
  const shell = fs.readFileSync(path.join(__dirname, '..', 'app', 'tab-shell.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.strictEqual((shell.match(/const pinnable = /g) || []).length, 1);
  assert.ok((shell.match(/pinnable\(key\)/g) || []).length >= 2, 'used by setPinned and pinMenu');
  assert.strictEqual((shell.match(/model\(\)\.some\(e => e\.key === key && !isCompanionEntry\(e\) && !e\.isDev\)/g) || []).length, 1, 'the predicate is written once');
  const main = require('./main-source').mainProcessSource();
  const menu = main.slice(main.indexOf('function tabMenuTemplate('), main.indexOf('let win = null;'));
  assert.match(menu, /const done = \(r\) => \{ if \(r && r\.ok === false\) console\.log\(`\[menu\] pin: \$\{r\.error\}`\); \};/);
});

// --- PR #256 (Miguel Y1): moved here from project-registry / window-timers / probe-driver tests, which are in the mutation command and so can't read a mutated module as text ---
test('the process-level helpers need no Electron (they load under plain node)', () => {
  for (const f of ['project-registry', 'window-timers', 'project-lifecycle', 'view-closer']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app', f + '.js'), 'utf8');
    assert.doesNotMatch(src, /require\(\s*['"]electron['"]\s*\)/, f);
  }
});

test('the probe driver\'s server is the process\'s: loopback only, once, and the window no longer opens a port of its own', () => {
  const driver = fs.readFileSync(path.join(__dirname, '..', 'app', 'probe-driver.js'), 'utf8');
  assert.match(driver, /server\.listen\(port, '127\.0\.0\.1'/);
  const win = fs.readFileSync(path.join(__dirname, '..', 'app', 'project-window.js'), 'utf8');
  assert.doesNotMatch(win, /net\.createServer|\.listen\(port/, 'a second window would collide on PROBE_PORT');
});

// PR #256 Dexter 5: an attach that is already INSIDE its port walk when the window closes must not present a view afterwards. The shell's
// harness cannot hold one there (the queue runs the selected tab's start first), so the guard is pinned as text.
test('Dexter 5: attachIfRunning checks `destroyed` again after its port walk, before it presents a view', () => {
  const shell = fs.readFileSync(path.join(__dirname, '..', 'app', 'tab-shell.js'), 'utf8').replace(/\r\n/g, '\n');
  const at = shell.indexOf('function attachIfRunning(');
  const after = shell.slice(shell.indexOf('await hosts.choosePort(tab)', at));
  assert.match(after.slice(0, after.indexOf('present(tab')), /tab\.closed \|\| tab\.started \|\| tab\.starting \|\| destroyed\) return;/);
});

// #225 part 2: app/council-display.js is a plain <script> in ONE shared scope; it must add only `councilDisplay` to it.
test('council-display.js is an IIFE that adds only `councilDisplay` to a shared scope', () => {
  const vm = require('vm');
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'council-display.js'), 'utf8');
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  assert.deepStrictEqual(Object.keys(ctx.window), ['councilDisplay']);
  assert.strictEqual(typeof ctx.window.councilDisplay.paintRuns, 'function');
});

// PR #280 Miguel M1: the probe driver's view of a window reads its five `let`s through getters. test/project-window.test.js proves
// marks live by behaviour; win, tabShell, focusMode and leanBridge only change after start(), which plain node can't run, so they
// are pinned here: a plain `win,` would hand the api the null it was at construction.
test('project-window.js: probeView hands win, tabShell, focusMode, leanBridge and marks as getters', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'project-window.js'), 'utf8').replace(/\r\n/g, '\n');
  const at = src.indexOf('const probeView = {');
  assert.ok(at !== -1, 'probeView is there');
  const view = src.slice(at, src.indexOf('\n  };', at));
  for (const name of ['win', 'tabShell', 'focusMode', 'leanBridge', 'marks']) {
    assert.ok(view.includes(`get ${name}() { return ${name}; },`), `${name} is a getter`);
    assert.doesNotMatch(view, new RegExp(`(^|[ ,])${name},`, 'm'), `${name} is not also a plain value`);
  }
});

// Moved from test/setting-reader.test.js when app/setting-reader.js joined Stryker's `mutate` (PR #283 Miguel S4): both read it as text.
test('the page loads the setting reader before renderer.js, and reads the five settings through it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'renderer.html'), 'utf8');
  const at = (f) => html.indexOf(`<script src="./${f}"></script>`);
  assert.ok(at('setting-reader.js') !== -1 && at('setting-reader.js') < at('renderer.js'));
  const js = rendererSource();
  for (const name of ['canvasMcpSetting', 'ccModSetting', 'traySetting', 'chromeSetting', 'fontSetting']) {
    assert.match(js, new RegExp(`^const ${name} = window\\.settingReader\\.create\\(\\{`, 'm'), name);
  }
  const fonts = js.slice(js.indexOf('const fontSetting = '), js.indexOf('\n});', js.indexOf('const fontSetting = ')));
  assert.match(fonts, /accept: \(r\) => !!r && \(r\.status === 'ok' \|\| r\.status === 'missing' \|\| r\.status === 'corrupt'\),/,
    'unreadable (a transient lock) is no answer: ask again');
  assert.match(fonts, /apply: \(r\) => takeFontSettings\(r\.settings\),/);
  assert.match(js, /else fontSetting\.refresh\(\); \}\)\s*\.catch\(\(\) => fontSetting\.refresh\(\)\);/, 'a failed font save re-reads');
});

test('loaded as plain scripts in one scope, setting-reader.js and dock-probe.js publish their one name on window', () => {
  // The renderer reaches both through `window.` (CLAUDE.md, "Traps", the first one): only a vm run sees the browser branch.
  const vm = require('node:vm');
  const ctx = vm.createContext({});
  ctx.window = ctx;
  for (const f of ['setting-reader.js', 'dock-probe.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', f), 'utf8'), ctx, { filename: f });
  }
  assert.strictEqual(typeof ctx.settingReader.create, 'function');
  assert.strictEqual(typeof ctx.dockProbe.install, 'function');
  assert.strictEqual(ctx.__dockProbe, undefined, 'loading the driver installs nothing: renderer.js calls install() on a ?probe=1 page');
});
