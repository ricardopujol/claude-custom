'use strict';
/**
 * PROBE: the Models tab's council section (#225 part 2, option A) in a REAL window with a REAL host. (re-runnable)
 *
 *   env -u ELECTRON_RUN_AS_NODE node verify/probe-council-models.js        (exit 0 = every check held)
 *   COUNCIL_PROBE_SHOTS=<dir>                                              the screenshots go there (default .harness/probe-council-models)
 *
 * The unit tests pin the decisions (test/council-seats.test.js, council-runs.test.js, council-display.test.js). No unit test can see
 * the page: every renderer script shares ONE global scope (CLAUDE.md), and the frame travels host -> websocket -> page. This runs it
 * over a temp git project, with the seats file and the runs folder pointed at the probe's own temp copies
 * (CLAUDE_CUSTOM_COUNCIL_SEATS / CLAUDE_CUSTOM_COUNCIL_RUNS), never the real ones:
 *
 *   1  the Models panel is open, council-display.js loaded into the page's one scope
 *   2  the REAL-shaped seats file: three seats, "· 3", the button says "Ask all 3"
 *   3  the month line counts the known cost only and says the unknown one ("in saved runs")
 *   4  two runs, newest first, with dots; the unknown cost reads "cost unknown", never $0; a v:2 file is skipped and said
 *   5  typing a question shows the skill's worst case ($0.55 for a short prompt, each seat rounded up) and enables the button;
 *      5b a question naming a .md file shows no number, and one ending in an @word cannot be sent (PR #279 Dexter)
 *   6  a run opens to its verdict, each seat folded; a seat opens to its answer; the note and run paths are shown
 *   7  a run file written while the window is open appears at the top (the host watches the folder), and an opened run stays open
 *   8  "Ask all" goes through the typing gate: the stand-in CLI (cmd.exe) has no Claude box, so it is refused and said -- nothing typed
 *   9  the OpenRouter catalogue is folded below, titled
 *
 * SAFE. The host's `claude` is cmd.exe (CLAUDE_CUSTOM_BIN), so nothing bills and no prompt is ever sent; Jiandu never calls
 * OpenRouter's paid API (the catalogue fetch is the public model list, cached). ELECTRON_RUN_AS_NODE and every CLAUDE_CUSTOM_* not
 * passed on purpose are deleted; registry, portraits, uploads, user data, the seats file and the runs folder are temp. Only the
 * window and hosts this probe started are stopped, by PID, never by name.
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
const { tmpDir } = require(path.join(ROOT, 'test', 'tmp-dir'));

const hygiene = createHygieneRegistry();
hygiene.setResumeFn(() => true);
hygiene.install();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmp = tmpDir('cc-probe-council-');
const container = path.join(tmp, 'proj');
const dev = path.join(container, 'dev');
const userData = path.join(tmp, 'user-data');
const runsDir = path.join(tmp, 'council', 'runs');
const seatsFile = path.join(tmp, 'council-mcp', 'config', 'seats.toml');
const shots = process.env.COUNCIL_PROBE_SHOTS || path.join(HARNESS_DIR, 'probe-council-models');   // kept after the run (.harness is gitignored)
fs.mkdirSync(shots, { recursive: true });

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? `  -- ${detail}` : ''}`);
  if (!ok) failures++;
};
async function waitFor(fn, ms = 20000, step = 250) {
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

const PASSED_ENV = ['CLAUDE_CUSTOM_BIN', 'CLAUDE_CUSTOM_CWD', 'CLAUDE_CUSTOM_TABS_PROBE', 'CLAUDE_CUSTOM_TABS_PROBE_TOKEN',
  'CLAUDE_CUSTOM_REGISTRY', 'CLAUDE_CUSTOM_PORTRAITS', 'CLAUDE_CUSTOM_UPLOADS', 'CLAUDE_CUSTOM_COUNCIL_RUNS', 'CLAUDE_CUSTOM_COUNCIL_SEATS'];

async function launchApp(cwd) {
  const port = await freePort();
  const token = require('crypto').randomBytes(16).toString('hex');
  const env = {
    ...process.env,
    CLAUDE_CUSTOM_BIN: 'C:\\Windows\\System32\\cmd.exe',
    CLAUDE_CUSTOM_CWD: cwd,
    CLAUDE_CUSTOM_TABS_PROBE: String(port),
    CLAUDE_CUSTOM_TABS_PROBE_TOKEN: token,
    CLAUDE_CUSTOM_REGISTRY: path.join(tmp, 'registry'),
    CLAUDE_CUSTOM_PORTRAITS: path.join(tmp, 'portraits'),
    CLAUDE_CUSTOM_UPLOADS: path.join(tmp, 'uploads'),
    CLAUDE_CUSTOM_COUNCIL_RUNS: runsDir,
    CLAUDE_CUSTOM_COUNCIL_SEATS: seatsFile,
  };
  for (const k of Object.keys(env)) {
    if (k.startsWith('CLAUDE_CUSTOM_') && !PASSED_ENV.includes(k)) delete env[k];
  }
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(env.CLAUDE_CUSTOM_REGISTRY, { recursive: true });
  const child = spawnElectron(require(path.join(ROOT, 'node_modules', 'electron')),
    [ROOT, `--user-data-dir=${userData}`], { cwd: ROOT, env }, { keepEnv: PASSED_ENV });
  hygiene.registerChild(child);
  const app = { port, token, child, out: '', exited: false };
  child.stdout.on('data', d => { app.out += d; });
  child.stderr.on('data', d => { app.out += d; });
  child.on('exit', () => { app.exited = true; hygiene.unregisterSpawnedTree(child.pid); });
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
function hostsOfThisRun() {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(path.join(HARNESS_DIR, 'hosts')).filter(f => /^\d+\.json$/.test(f)); } catch { return out; }
  const inside = path.resolve(tmp).toLowerCase() + path.sep;
  for (const f of files) {
    const id = readIdentity({ dir: HARNESS_DIR, port: Number(f.replace(/\.json$/, '')) });
    if (id && path.resolve(id.cwd).toLowerCase().startsWith(inside)) out.push(id);
  }
  return out;
}
hygiene.addCleanup(() => {
  for (const id of hostsOfThisRun()) seenPids.add(id.pid, id.processStartedAt);
  seenPids.endAll();
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args],
  { cwd, stdio: 'pipe', windowsHide: true });
const stateOf = async (app) => {
  const st = await command(app, { cmd: 'state' });
  for (const h of (st && st.hosts) || []) if (Number.isInteger(h.pid)) seenPids.see(h.pid);
  return st;
};
const view = (app, action, args = {}) => command(app, { cmd: 'view', action, args });
const council = async (app) => { const r = await view(app, 'councilState'); return r && r.ok ? r : null; };
const shoot = (app, name) => command(app, { cmd: 'screenshot', file: path.join(shots, `${name}.png`) });

// The real seats.toml's shape (council-mcp/config/seats.toml, 2026-12-06), copied by value so the probe never reads the real file.
const SEATS_TOML = `[budget]
monthly_cap_usd = 20.0

[limits]
max_tokens = 8000   # per-call completion cap
timeout_s = 120

[[seat]]
id = "openai/gpt-6.2-astra"
provider = "OpenAI"
label = "GPT-6.2 Astra"
prompt_usd_per_mtok = 8.0
completion_usd_per_mtok = 40.0

[[seat]]
id = "google/gemini-4-argon"
provider = "Google"
label = "Gemini 4 Argon"
prompt_usd_per_mtok = 4.0
completion_usd_per_mtok = 20.0

[[seat]]
id = "x-ai/grok-4.7"
provider = "xAI"
label = "Grok 4.7"
prompt_usd_per_mtok = 2.0
completion_usd_per_mtok = 6.0
`;

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const seat = (model, label, extra) => ({ model, label, pick: 'SQLite', gist: `${label} says keep it small`, answer: `${label}'s long answer.\nSecond line.`,
  status: 'ok', error: null, cost_usd: 0.04, prompt_tokens: 30, completion_tokens: 400, truncated: false, ...extra });
const RUN_A = { v: 1, run_id: 'probe-a', label: 'Postgres or SQLite for the ledger?', prompt: 'Postgres or SQLite for a single-user ledger?',
  started_at: iso(20 * 60000), finished_at: iso(19 * 60000), total_cost_usd: 0.12, verdict: 'SQLite: one user, one file, no server.',
  note: 'C:\\probe\\vault\\Council\\probe-a.md',
  seats: [seat('openai/gpt-6.2-astra', 'GPT-6.2 Astra'), seat('google/gemini-4-argon', 'Gemini 4 Argon'), seat('x-ai/grok-4.7', 'Grok 4.7')] };
const RUN_B = { v: 1, run_id: 'probe-b', label: 'Name the cache key', prompt: 'What should the cache key include?',
  started_at: iso(5 * 60000), finished_at: iso(4 * 60000), total_cost_usd: null, verdict: 'Path + mtime + size.',
  seats: [seat('openai/gpt-6.2-astra', 'GPT-6.2 Astra', { truncated: true }), seat('google/gemini-4-argon', 'Gemini 4 Argon'),
    // the shape council-save.js writes (test/council-run.fixture.json): error is {code, message}
    seat('x-ai/grok-4.7', 'Grok 4.7', { status: 'error', error: { code: 'pending', message: 'the call never settled; the ledger keeps its reservation' },
      answer: null, pick: null, gist: null, cost_usd: null, prompt_tokens: null, completion_tokens: null })] };

async function main() {
  fs.mkdirSync(path.dirname(seatsFile), { recursive: true });
  fs.writeFileSync(seatsFile, SEATS_TOML);
  fs.mkdirSync(runsDir, { recursive: true });
  fs.writeFileSync(path.join(runsDir, 'probe-a.json'), JSON.stringify(RUN_A));
  fs.writeFileSync(path.join(runsDir, 'probe-b.json'), JSON.stringify(RUN_B));
  fs.writeFileSync(path.join(runsDir, 'future.json'), JSON.stringify({ ...RUN_A, v: 2, run_id: 'future' }));
  fs.mkdirSync(dev, { recursive: true });
  git(dev, 'init', '-q', '-b', 'develop');
  git(dev, 'commit', '-q', '--allow-empty', '-m', 'init');

  const app = await launchApp(container);
  const devHost = await waitFor(async () => {
    const st = await stateOf(app);
    return ((st && st.hosts) || []).find(x => x.label === 'develop' && x.started && Number.isInteger(x.pid)) || null;
  }, 60000);
  check('0: the window is up and the dev host is running', !!devHost, devHost ? `pid ${devHost.pid}` : `exited=${app.exited} out=${app.out.slice(-600)}`);
  if (!devHost) return;
  await sleep(1500);

  // 1 ------------------------------------------------------------------------------
  const docked = await view(app, 'dock', { id: 'models', target: { edge: 'right' } });
  const s1 = await waitFor(async () => { const p = await council(app); return p && p.shown && p.seats.length ? p : null; }, 20000);
  if (!s1) console.log('DIAG dock', JSON.stringify(docked), 'state', JSON.stringify(await council(app)).slice(0, 800), 'out', app.out.slice(-800));
  check('1: the Models panel is open, council-display.js in the page\'s one scope', !!s1 && s1.scope === true, JSON.stringify(s1 && { scope: s1.scope, shown: s1.shown }));
  if (!s1) return;

  // 2 ------------------------------------------------------------------------------
  check('2: three real seats from seats.toml, with their providers', s1.seats.length === 3 && /GPT-6\.2 Astra/.test(s1.seats[0]) && /OpenAI/.test(s1.seats[0]), JSON.stringify(s1.seats));
  check('2: ...counted "· 3", and the button says "Ask all 3", disabled while the box is empty',
    s1.seatCount === '\u00b7 3' && s1.send && s1.send.text === 'Ask all 3' && s1.send.disabled === true, JSON.stringify([s1.seatCount, s1.send]));

  // 3 ------------------------------------------------------------------------------
  check('3: the month line: known cost of the cap, "in saved runs", the unknown run said',
    s1.month === '≥ $0.12 of $20 this month, in saved runs (1 run with cost unknown, 1 file unreadable)', JSON.stringify(s1.month));

  // 4 ------------------------------------------------------------------------------
  const [r0, r1] = s1.runs;
  check('4: two runs, newest first', s1.runs.length === 2 && r0.label === RUN_B.label && r1.label === RUN_A.label, JSON.stringify(s1.runs.map(r => r.label)));
  check('4: ...the unknown cost reads "cost unknown", the known one $0.12', !!r0 && r0.cost === 'cost unknown' && r1.cost === '$0.12', JSON.stringify([r0 && r0.cost, r1 && r1.cost]));
  check('4: ...dots: cut, ok, failed for the second run; all ok for the first', !!r0 && r0.dots.join() === 'cut,ok,bad' && r1.dots.join() === 'ok,ok,ok', JSON.stringify([r0 && r0.dots, r1 && r1.dots]));
  check('4: ...relative times', !!r0 && /^\d+ min ago$/.test(r0.when) && /^\d+ min ago$/.test(r1.when), JSON.stringify([r0 && r0.when, r1 && r1.when]));
  check('4: ...the v:2 file is skipped and said', /1 file skipped/.test(s1.runsText || ''), JSON.stringify((s1.runsText || '').slice(-120)));
  check('9: the catalogue is folded below, titled', !!s1.catalogue && s1.catalogue.open === false && /^OpenRouter catalogue/.test(s1.catalogue.title || ''), JSON.stringify(s1.catalogue));
  await sleep(300);
  await shoot(app, '1-council');

  // 5b (PR #279 Dexter F3 and the @word note) ----------------------------------------
  await view(app, 'councilDo', { action: 'type', text: 'C:\\notes\\question.md' });
  const s5md = await waitFor(async () => { const p = await council(app); return p && p.worst === 'worst case shown when the skill plans it' ? p : null; }, 5000);
  check('5b: a question naming a .md file shows no number', !!s5md, '');
  await view(app, 'councilDo', { action: 'type', text: 'look at @src/ma' });
  const s5at = await waitFor(async () => { const p = await council(app); return p && p.send && p.send.disabled === true ? p : null; }, 5000);
  check('5b: ...a question ending in an @word cannot be sent', !!s5at, '');

  // 5 ------------------------------------------------------------------------------
  await view(app, 'councilDo', { action: 'type', text: 'Postgres or\nSQLite?' });
  const s5 = await waitFor(async () => { const p = await council(app); return p && p.send && p.send.disabled === false ? p : null; }, 5000);
  check('5: a typed question shows council-mcp\'s worst case and enables "Ask all 3"', !!s5 && s5.worst === 'worst case \u2248 $0.55', JSON.stringify(s5 && [s5.worst, s5.send]));

  // 6 ------------------------------------------------------------------------------
  await view(app, 'councilDo', { action: 'openRun', index: 1 });
  // PR #279 Miguel F2: the answers are asked for when the row opens, and arrive from the host
  const loaded = await waitFor(async () => { const p = await council(app); return p && p.runs[1] && p.runs[1].seats.length === 3 ? p : null; }, 8000);
  check('6: opening a run fetches its answers from the host', !!loaded, JSON.stringify((await council(app) || { runs: [] }).runs.map(r => r.seats.length)));
  await view(app, 'councilDo', { action: 'openSeat', index: 1, seat: 0 });
  const s6 =await waitFor(async () => { const p = await council(app); return p && p.runs[1] && p.runs[1].open && p.runs[1].seats[0].open ? p : null; }, 5000);
  const opened = s6 && s6.runs[1];
  check('6: a run opens to its verdict', !!opened && opened.verdict === RUN_A.verdict, JSON.stringify(opened && opened.verdict));
  check('6: ...each seat folded until opened; an opened seat shows its answer', !!opened && opened.seats.length === 3 && opened.seats[1].open === false
    && /GPT-6\.2 Astra's long answer/.test(opened.seats[0].text), JSON.stringify(opened && opened.seats.map(s => [s.open, s.text.slice(0, 60)])));
  check('6: ...the note path and the run file are shown', !!opened && opened.paths.some(p => /probe-a\.md/.test(p)) && opened.paths.some(p => /probe-a\.json/.test(p)), JSON.stringify(opened && opened.paths));
  await sleep(300);
  await shoot(app, '2-run-open');

  // 7 ------------------------------------------------------------------------------
  const RUN_C = { ...RUN_A, run_id: 'probe-c', label: 'Written while the window was open', started_at: iso(30000), total_cost_usd: 0.05, note: undefined };
  fs.writeFileSync(path.join(runsDir, 'probe-c.json'), JSON.stringify(RUN_C));
  const s7 = await waitFor(async () => { const p = await council(app); return p && p.runs.length === 3 ? p : null; }, 15000);
  check('7: a run saved while the window is open appears at the top', !!s7 && s7.runs[0].label === RUN_C.label && /^(just now|1 min ago)$/.test(s7.runs[0].when), JSON.stringify(s7 && s7.runs.map(r => [r.label, r.when])));
  check('7: ...the month line moved with it', !!s7 && s7.month === '≥ $0.17 of $20 this month, in saved runs (1 run with cost unknown, 1 file unreadable)', JSON.stringify(s7 && s7.month));
  check('7: ...and the run that was open is still open after the re-read', !!s7 && s7.runs[2].label === RUN_A.label && s7.runs[2].open === true, JSON.stringify(s7 && s7.runs.map(r => r.open)));
  check('7: ...with its opened seat still open (PR #279 Miguel F3: rows are updated by key, not rebuilt)',
    !!s7 && s7.runs[2].seats.length === 3 && s7.runs[2].seats[0].open === true && s7.runs[2].seats[1].open === false, JSON.stringify(s7 && s7.runs[2].seats.map(s => s.open)));

  // 7b (PR #279 Miguel F1) ------------------------------------------------------------
  await view(app, 'councilDo', { action: 'openRun', index: 1 });
  await waitFor(async () => { const p = await council(app); return p && p.runs[1] && p.runs[1].seats.length === 3 ? p : null; }, 8000);
  await view(app, 'councilDo', { action: 'openSeat', index: 1, seat: 2 });
  const s7b = await waitFor(async () => { const p = await council(app); return p && p.runs[1] && p.runs[1].seats[2] && p.runs[1].seats[2].open ? p : null; }, 8000);
  const failed = s7b && s7b.runs[1].seats[2].text;
  check('7b: a failed seat shows its error code and message, as council-save.js writes it', !!failed
    && /pending: the call never settled; the ledger keeps its reservation/.test(failed) && !/no answer saved/.test(failed), JSON.stringify(failed));

  // 8 ------------------------------------------------------------------------------
  await view(app, 'councilDo', { action: 'send' });
  const s8 = await waitFor(async () => { const p = await council(app); return p && /^not sent: /.test(p.status || '') ? p : null; }, 10000);
  check('8: "Ask all" goes through the typing gate: the stand-in CLI has no Claude box, so it is refused and said', !!s8, JSON.stringify((await council(app) || {}).status));
  check('8: ...and the question stays in the box', !!s8 && s8.send.disabled === false, JSON.stringify(s8 && s8.send));
  await shoot(app, '3-refused');

  await command(app, { cmd: 'quit' });
}

main()
  .catch((err) => { console.log(`FAIL  probe crashed: ${err && err.stack}`); failures++; })
  .finally(() => {
    hygiene._emergencyCleanup('done');
    console.log(`screenshots: ${shots}`);
    console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
    process.exit(failures ? 1 : 0);
  });
