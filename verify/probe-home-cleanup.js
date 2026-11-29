'use strict';
/**
 * PROBE: W-PR2 (documentation/DESIGN_HOME_OPEN_AND_CLEANUP.md W1-W5) in a REAL Electron window: finished worktrees leave the disk, a
 * blocked one is listed with its reason, idle spikes are offered Remove / Keep. (re-runnable)
 *
 *   node scripts/with-heavy-lock.js node verify/probe-home-cleanup.js        (exit 0 = every check held)
 *
 * The scratch project `omega` (a container: dev + worktrees), made by this probe in a temp folder:
 *   feat-done   merged (marker), brief archived, clean             -> removed by itself; "Removed feat/done: merged, nothing unsaved."
 *   feat-dirty  merged (marker), an untracked file                 -> kept; "feat/dirty is merged but has 1 unsaved file."
 *   feat-kept   merged (marker), its CURRENT-feat-kept.md brief    -> kept, no line (W3)
 *   spike-gone  last commit 20 days ago                            -> "Remove spike/gone? (idle 20 days)"; Remove: its folder goes,
 *                                                                     its branch stays
 *   spike-old   last commit 30 days ago                            -> offered; Keep: hidden, remembered in ui\homeCleanup.json, and
 *                                                                     still hidden after Home is shown again
 *   dev         always stays
 *
 * SAFE, and DESTRUCTIVE only inside its own temp folder:
 *   - every folder above is under the probe's temp folder; the Home record names `omega` only, Claude Code's history is an empty temp
 *     folder, so the scan covers omega alone;
 *   - main, in a probe (CLAUDE_CUSTOM_TABS_PROBE), allows the cleanup nothing outside os.tmpdir() (app/main.js allowedUnder): even a
 *     card from another install's host could not lead to a real worktree;
 *   - the worktree scripts are stand-ins (CLAUDE_CUSTOM_WORKTREE_SCRIPTS) that refuse any path outside this probe's temp folder;
 *   - the hosts' `claude` is cmd.exe; ELECTRON_RUN_AS_NODE and every CLAUDE_CUSTOM_* it does not set are deleted; the window is a normal
 *     one off the desktop (never `offscreen: true`); every host of this run is stopped by pid at the end; Ricardo's running Jiandu is
 *     another install's process and is never touched.
 */

const { execFileSync } = require('child_process');
const { spawnElectron } = require('./lib/launch-electron');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HARNESS_DIR = path.join(ROOT, '.harness');
const { createHygieneRegistry } = require('./lib/process-hygiene');
const { readIdentity } = require(path.join(ROOT, 'host', 'host-identity'));
const { normPath } = require(path.join(ROOT, 'host', 'project-layout'));
const { tmpDir } = require(path.join(ROOT, 'test', 'tmp-dir'));

const hygiene = createHygieneRegistry();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = tmpDir('cc-probe-cleanup-');
const userData = path.join(tmp, 'user-data');
const uiState = path.join(tmp, 'ui');
const historyDir = path.join(tmp, 'claude-projects');
fs.mkdirSync(uiState, { recursive: true });
fs.mkdirSync(historyDir, { recursive: true });

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
};
async function waitFor(fn, ms = 20000, step = 300) {
  const deadline = Date.now() + ms;
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(step);
  }
}
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// The worktree scripts, stood in: the same parameters and exit codes as agent-creator's; remove-worktree.ps1 really removes the
// worktree and deletes its branch (git branch -d: never forced), and refuses any path outside this probe's temp folder.
const scriptsDir = path.join(tmp, 'worktree-scripts');
fs.mkdirSync(scriptsDir, { recursive: true });
const realTmp = fs.realpathSync.native(tmp);
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
fs.writeFileSync(path.join(scriptsDir, 'remove-worktree.ps1'), [
  'param([Parameter(Mandatory)][string]$Path)',
  `$allowed = @(${psQuote(tmp)}, ${psQuote(realTmp)})`,
  '$full = [IO.Path]::GetFullPath($Path).TrimEnd([char]92)',
  'try { $real = (Get-Item -LiteralPath $full).FullName } catch { $real = $full }',
  'if (-not ($allowed | Where-Object { $full.StartsWith($_ + [char]92, [StringComparison]::OrdinalIgnoreCase) -or $real.StartsWith($_ + [char]92, [StringComparison]::OrdinalIgnoreCase) })) {',
  '  [Console]::Error.WriteLine("the probe stand-in refuses a path outside its temp folder: $full"); exit 1',
  '}',
  '$dev = Join-Path (Split-Path $full -Parent) "dev"',
  '$branch = (& git -C $full branch --show-current) -join ""',
  '& git -C $dev worktree remove $full',
  'if ($LASTEXITCODE -ne 0) { [Console]::Error.WriteLine("git worktree remove failed for $full"); exit 1 }',
  '& git -C $dev branch -d $branch | Out-Null',
  '[Console]::Out.WriteLine("removed: $full")',
  'exit 0',
].join('\r\n') + '\r\n');
// PR #270: an idle spike is removed by host/remove-idle-spike.ps1, which dot-sources the skill's Worktree.ps1 for its guards. The
// installed one is copied here, so the probe runs the REAL guards (links unlinked, ignored files refused, the folder-in-use check)
// on its own scratch repo.
fs.copyFileSync(path.join(require(path.join(ROOT, 'host', 'worktree-ops')).scriptsDir({}), 'Worktree.ps1'), path.join(scriptsDir, 'Worktree.ps1'));
for (const name of ['new-worktree.ps1', 'setup-worktree.ps1']) {
  fs.writeFileSync(path.join(scriptsDir, name), 'param([string]$Project, [string]$Branch, [string]$Path)\r\n[Console]::Error.WriteLine("not used by this probe"); exit 1\r\n');
}

const PASSED_ENV = ['CLAUDE_CUSTOM_BIN', 'CLAUDE_CUSTOM_CWD', 'CLAUDE_CUSTOM_TABS_PROBE', 'CLAUDE_CUSTOM_TABS_PROBE_TOKEN', 'CLAUDE_CUSTOM_REGISTRY',
  'CLAUDE_CUSTOM_PORTRAITS', 'CLAUDE_CUSTOM_UPLOADS', 'CLAUDE_CUSTOM_UI_STATE_DIR', 'CLAUDE_CUSTOM_ONE_WINDOW_PROBE', 'CLAUDE_CUSTOM_SINGLE_INSTANCE_PROBE',
  'CLAUDE_CUSTOM_HOME', 'CLAUDE_CUSTOM_GIT_PROJECTS_DIR', 'CLAUDE_CUSTOM_WORKTREE_SCRIPTS'];

async function launchHome() {
  const port = await freePort();
  const token = require('crypto').randomBytes(16).toString('hex');
  const env = {
    ...process.env,
    CLAUDE_CUSTOM_BIN: 'C:\\Windows\\System32\\cmd.exe',
    CLAUDE_CUSTOM_CWD: tmp,
    CLAUDE_CUSTOM_HOME: '1',
    CLAUDE_CUSTOM_TABS_PROBE: String(port),
    CLAUDE_CUSTOM_TABS_PROBE_TOKEN: token,
    CLAUDE_CUSTOM_REGISTRY: path.join(tmp, 'registry'),
    CLAUDE_CUSTOM_PORTRAITS: path.join(tmp, 'portraits'),
    CLAUDE_CUSTOM_UPLOADS: path.join(tmp, 'uploads'),
    CLAUDE_CUSTOM_UI_STATE_DIR: uiState,
    CLAUDE_CUSTOM_GIT_PROJECTS_DIR: historyDir,
    CLAUDE_CUSTOM_WORKTREE_SCRIPTS: scriptsDir,
    CLAUDE_CUSTOM_ONE_WINDOW_PROBE: '1',
    CLAUDE_CUSTOM_SINGLE_INSTANCE_PROBE: '1',
  };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CUSTOM_') && !PASSED_ENV.includes(k)) delete env[k];
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(env.CLAUDE_CUSTOM_REGISTRY, { recursive: true });
  const child = spawnElectron(require(path.join(ROOT, 'node_modules', 'electron')), [ROOT, `--user-data-dir=${userData}`], { cwd: ROOT, env }, { keepEnv: PASSED_ENV });
  hygiene.registerChild(child);
  const app = { port, token, child, out: '', exited: false, exitCode: null };
  child.stdout.on('data', (d) => { app.out += d; });
  child.stderr.on('data', (d) => { app.out += d; });
  child.on('exit', (code) => { app.exited = true; app.exitCode = code; hygiene.unregisterSpawnedTree(child.pid); });
  return app;
}

function command(app, cmd, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: app.port });
    let buf = '';
    const done = (v) => { clearTimeout(t); sock.destroy(); resolve(v); };
    const t = setTimeout(() => done({ ok: false, error: `no reply to ${cmd.cmd} in ${timeoutMs}ms` }), timeoutMs);
    sock.on('connect', () => sock.write(JSON.stringify({ ...cmd, token: app.token }) + '\n'));
    sock.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) { try { done(JSON.parse(buf.slice(0, i))); } catch { done({ ok: false, error: 'unparseable reply' }); } }
    });
    sock.on('error', (e) => done({ ok: false, error: e.message }));
  });
}

const seenPids = require(path.join(ROOT, 'verify', 'lib', 'seen-pids')).createSeenPids();
function killEverything() {
  let files = [];
  try { files = fs.readdirSync(path.join(HARNESS_DIR, 'hosts')).filter((f) => f.endsWith('.json')); } catch { return; }
  const inside = realTmp.toLowerCase() + path.sep;
  for (const f of files) {
    const id = readIdentity({ dir: HARNESS_DIR, port: Number(f.replace(/\.json$/, '')) });
    let real = '';
    try { real = fs.realpathSync.native(id.cwd).toLowerCase(); } catch { real = id && id.cwd ? path.resolve(id.cwd).toLowerCase() : ''; }
    if (!id || !(real.startsWith(inside) || path.resolve(id.cwd).toLowerCase().startsWith(path.resolve(tmp).toLowerCase() + path.sep))) continue;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, 'hosts', f), 'utf8')); } catch { raw = null; }
    seenPids.add(id.pid, raw && raw.processStartedAt);
  }
  seenPids.endAll();
}
hygiene.addCleanup(killEverything);

const git = (cwd, args, env = {}) => execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args],
  { cwd, stdio: 'pipe', windowsHide: true, encoding: 'utf8', env: { ...process.env, ...env } });
const DAY = 86_400_000;
const dated = (ms) => { const d = new Date(ms).toISOString(); return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d }; };

function makeOmega() {
  const container = path.join(tmp, 'omega');
  const dev = path.join(container, 'dev');
  fs.mkdirSync(dev, { recursive: true });
  git(dev, ['init', '-q', '-b', 'develop']);
  git(dev, ['commit', '-q', '--allow-empty', '-m', 'init']);
  const add = (name, branch) => { const p = path.join(container, name); git(dev, ['worktree', 'add', '-q', p, '-b', branch]); return p; };
  const marker = (p, branch) => {
    const gitDir = git(p, ['rev-parse', '--git-dir']).trim();
    fs.writeFileSync(path.join(path.isAbsolute(gitDir) ? gitDir : path.join(p, gitDir), 'claude-merged.json'), JSON.stringify({ branch, pr: 7, mergedAt: new Date().toISOString() }));
  };
  const done = add('feat-done', 'feat/done');
  marker(done, 'feat/done');
  const dirty = add('feat-dirty', 'feat/dirty');
  marker(dirty, 'feat/dirty');
  fs.writeFileSync(path.join(dirty, 'notes.txt'), 'unsaved');
  const kept = add('feat-kept', 'feat/kept');
  marker(kept, 'feat/kept');
  fs.mkdirSync(path.join(dev, 'documentation', 'handoffs'), { recursive: true });
  fs.writeFileSync(path.join(dev, 'documentation', 'handoffs', 'CURRENT-feat-kept.md'), '# kept brief\n');
  // documentation/ is the repo's gitignored folder: ignored here too, so dev stays clean
  fs.writeFileSync(path.join(dev, '.gitignore'), 'documentation/\n');
  git(dev, ['add', '.gitignore']);
  git(dev, ['commit', '-q', '-m', 'ignore documentation']);
  // a spike is idle no longer than it exists (PR #270 Dexter 6 B: its .git file's creation time): set back to match its old commit
  const madeAgo = (p, days) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Item -LiteralPath '${path.join(p, '.git').replace(/'/g, "''")}' -Force).CreationTime = (Get-Date).AddDays(-${days})`], { stdio: 'pipe', windowsHide: true });
  const gone = add('spike-gone', 'spike/gone');
  git(gone, ['commit', '-q', '--allow-empty', '-m', 'spike work'], dated(Date.now() - 20 * DAY));
  madeAgo(gone, 21);
  const old = add('spike-old', 'spike/old');
  git(old, ['commit', '-q', '--allow-empty', '-m', 'old spike work'], dated(Date.now() - 30 * DAY));
  madeAgo(old, 31);
  return { container, dev, done, dirty, kept, gone, old, key: normPath(container) };
}

const homeOf = async (app) => { const r = await command(app, { cmd: 'home' }); return r && r.ok ? r : null; };
const cardOf = (h, key) => (h && h.dom ? h.dom.cards.find((c) => c.key === key) || null : null);

async function main() {
  const O = makeOmega();
  fs.writeFileSync(path.join(uiState, 'home-projects.json'), JSON.stringify({ version: 1, projects: [{ root: O.container, lastOpened: Date.now() - 1000 }], pins: [], removed: [] }));

  const app = await launchHome();
  const h1 = await waitFor(async () => { const h = await homeOf(app); const c = cardOf(h, O.key); return c && c.cleanup.some((t) => t.startsWith('Removed feat/done')) ? h : null; }, 120000, 500);
  const c1 = cardOf(h1 || (await homeOf(app)), O.key);
  check('1: Home shows omega; the scan removed feat/done by itself and says "Removed feat/done: merged, nothing unsaved."',
    !!c1 && c1.cleanup.includes('Removed feat/done: merged, nothing unsaved.'), JSON.stringify(c1 || app.out.slice(-600)));
  check('1: ...its folder is gone and its branch deleted (git branch -d)',
    !fs.existsSync(O.done) && git(O.dev, ['branch', '--list', 'feat/done']).trim() === '', O.done);
  check('1: ...feat/dirty stays, listed with its reason', fs.existsSync(O.dirty) && !!c1 && c1.cleanup.includes('feat/dirty is merged but has 1 unsaved file.'), JSON.stringify(c1 && c1.cleanup));
  check('1: ...feat/kept stays (its brief is kept: W3), with no line', fs.existsSync(O.kept) && !!c1 && !c1.cleanup.some((t) => /feat\/kept/.test(t)), JSON.stringify(c1 && c1.cleanup));
  check('1: ...dev stays', fs.existsSync(path.join(O.dev, '.git')));
  check('1: ...both idle spikes are offered with their idle days', !!c1 && c1.cleanup.includes('Remove spike/gone? (idle 20 days)') && c1.cleanup.includes('Remove spike/old? (idle 30 days)'),
    JSON.stringify(c1 && c1.cleanup));
  check('1: ...no spike was removed by itself', fs.existsSync(O.gone) && fs.existsSync(O.old));

  // 2: Remove on spike/gone (the first offer on the card)
  const rm = await command(app, { cmd: 'homeClick', key: O.key, act: 'spike-remove' });
  check('2: a real click on Remove (spike/gone)', !!rm && rm.ok === true, JSON.stringify(rm));
  const h2 = await waitFor(async () => { const h = await homeOf(app); const c = cardOf(h, O.key); return c && c.cleanup.some((t) => t.startsWith('Removed spike/gone')) ? h : null; }, 60000, 300);
  const c2 = cardOf(h2 || (await homeOf(app)), O.key);
  check('2: ...its folder is gone, the card says so, and the offer is gone',
    !fs.existsSync(O.gone) && !!c2 && c2.cleanup.includes('Removed spike/gone: idle, nothing unsaved. Its branch stays.') && !c2.cleanup.some((t) => /^Remove spike\/gone\?/.test(t)), JSON.stringify(c2 && c2.cleanup));
  check('2: ...its branch stays (its commits are not lost)', /spike\/gone/.test(git(O.dev, ['branch', '--list', 'spike/gone'])));

  // 3: Keep on spike/old (now the only offer)
  const keep = await command(app, { cmd: 'homeClick', key: O.key, act: 'spike-keep' });
  check('3: a real click on Keep (spike/old)', !!keep && keep.ok === true, JSON.stringify(keep));
  const h3 = await waitFor(async () => { const h = await homeOf(app); const c = cardOf(h, O.key); return c && !c.cleanup.some((t) => /^Remove spike\/old\?/.test(t)) ? h : null; }, 30000, 300);
  check('3: ...the offer is hidden, and the folder stays', !!h3 && fs.existsSync(O.old), JSON.stringify(cardOf(await homeOf(app), O.key)));
  const store = (() => { try { return JSON.parse(fs.readFileSync(path.join(uiState, 'homeCleanup.json'), 'utf8')); } catch { return null; } })();
  const keptKeys = store && store.keptSpikes ? Object.keys(store.keptSpikes) : [];
  check('3: ...Keep is remembered in the UI store (homeCleanup.keptSpikes)', keptKeys.some((k) => k === normPath(O.old)), JSON.stringify(store));

  // 4: Home shown again: the Removed lines go, spike/old stays hidden, the blocked line comes back from the new scan
  await command(app, { cmd: 'homeShow' });
  const h4 = await waitFor(async () => {
    const h = await homeOf(app);
    const c = cardOf(h, O.key);
    return c && !c.cleanup.some((t) => t.startsWith('Removed')) && c.cleanup.includes('feat/dirty is merged but has 1 unsaved file.') ? h : null;
  }, 60000, 500);
  const c4 = cardOf(h4 || (await homeOf(app)), O.key);
  check('4: Home shown again: the Removed lines are gone, the blocked line is back, spike/old stays hidden',
    !!h4 && !c4.cleanup.some((t) => /spike\/old/.test(t)), JSON.stringify(c4 && c4.cleanup));
  check('4: ...nothing else left the disk (dev, feat/dirty, feat/kept, spike/old)', [O.dev, O.dirty, O.kept, O.old].every((p) => fs.existsSync(p)));

  // 5: Home closes, Jiandu ends
  await command(app, { cmd: 'homeClose' });
  const ended = await waitFor(() => (app.exited ? true : null), 60000, 500);
  check('5: Home\'s close ends Jiandu with exit 0', ended === true && app.exitCode === 0, `exit ${app.exitCode}; ${app.out.slice(-300)}`);
  return [app];
}

let all = [];
main()
  .then((apps) => { all = apps; })
  .catch((err) => { console.log('FAIL  the probe threw: ' + ((err && err.stack) || err)); failures++; })
  .finally(async () => {
    for (const a of all) if (a && !a.exited) { try { process.kill(a.child.pid); } catch { /* gone */ } }   // kill-ok(held-handle): this probe's own Electron child, its handle still held (it has not exited)
    killEverything();
    console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  });
