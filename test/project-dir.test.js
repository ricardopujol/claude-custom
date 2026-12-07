'use strict';
/**
 * How Claude Code names the folder it keeps a project's transcripts in.
 *
 * Two reviewers found the same defect here independently, which is the signal
 * that it was a guess rather than a measurement: the harness replaced only `/`
 * and `:`, while Claude Code replaces EVERY non-alphanumeric character with a
 * dash. Any project path containing a space, a dot or an underscore therefore
 * resolved to a directory that does not exist -- and because a missing
 * directory is indistinguishable from a project with no history, the failure
 * rendered as a confident, wrong answer rather than as an error.
 *
 * The `.claude` case is not exotic: CLAUDE.md MANDATES git worktrees for
 * parallel agents, and every worktree path contains `.claude/worktrees`.
 *
 * The expected values below are copied from real directory names on this
 * machine, not derived from the same assumption twice.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { projectDirName } = require('../host/project-dir');

test('encodes a plain project path', () => {
  assert.strictEqual(
    projectDirName('C:\\Users\\ricar\\VibeCode\\claude-custom'),
    'C--Users-ricar-VibeCode-claude-custom');
});

test('a DOT becomes a dash, which is what broke worktrees', () => {
  // Real directory on this machine:
  //   C--Users-ricar-VibeCode-music-tagging--claude-worktrees-frosty-banzai-0d7073
  // Note the double dash: `/.claude` is two non-alphanumerics in a row.
  assert.strictEqual(
    projectDirName('C:/Users/ricar/VibeCode/music-tagging/.claude/worktrees/frosty-banzai-0d7073'),
    'C--Users-ricar-VibeCode-music-tagging--claude-worktrees-frosty-banzai-0d7073');
});

test('a SPACE becomes a dash', () => {
  assert.strictEqual(
    projectDirName('C:\\Users\\ricar\\Unreal Projects\\ThirdPersonSOVGA'),
    'C--Users-ricar-Unreal-Projects-ThirdPersonSOVGA');
});

test('an UNDERSCORE becomes a dash', () => {
  assert.strictEqual(projectDirName('C:/w/my_project'), 'C--w-my-project');
});

test('existing dashes survive unchanged', () => {
  assert.strictEqual(projectDirName('C:/w/claude-custom'), 'C--w-claude-custom');
});

test('slash direction does not matter', () => {
  assert.strictEqual(projectDirName('C:\\w\\a'), projectDirName('C:/w/a'));
});

test('the result contains only characters Claude Code actually uses', () => {
  // Every one of the 38 project directories on this machine matches this shape.
  const encoded = projectDirName('C:/Users/ricar/Some Odd (Path)/x.y_z');
  assert.ok(/^[A-Za-z0-9-]+$/.test(encoded), encoded);
});

// NOTE FOR MUTATION RUNS: this test asserts about the real filesystem, so it
// fails inside any sandboxed copy of the tree -- StrykerJS's .stryker-tmp, and
// mutmut's mutants/ for the same reason. It aborts the dry run and must be
// deselected by name. It kills no mutant: its subject is this machine, not a
// function. CLAUDE.md records this exact failure shape costing two full runs
// on another project; it cost two here before Mortimer identified it.
test('AGREES WITH THE REAL DIRECTORIES ON THIS MACHINE', () => {
  // The check that matters: every folder Claude Code has actually created must
  // be reproducible from some path. A unit test against my own assumption is
  // what let this ship in the first place, so this one reads the real thing.
  const projects = path.join(os.homedir(), '.claude', 'projects');
  let dirs;
  try {
    dirs = fs.readdirSync(projects);
  } catch {
    return;                       // another machine; the unit tests still hold
  }
  const bad = badProjectDirs(dirs);
  assert.deepStrictEqual(bad, [],
    'Claude Code used characters the encoder does not produce: ' + bad.join(', '));

  // And this project's own directory must be exactly what we compute. "This
  // project" is the MAIN checkout, not process.cwd(): a git worktree is a
  // folder Claude Code may never have run in, and CLAUDE.md mandates worktrees
  // for parallel agents -- so a cwd-based check failed for every one of them.
  let commonDir;
  try {
    commonDir = execFileSync('git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return;                       // no git, or not a clone: same as no projects dir
  }
  // The CLI names the folder from the cwd AS IT WAS SPELLED when the session started. For a session the host starts,
  // the host spawns it with its own CWD, so the two agree; a session started in a terminal through another spelling
  // is in a folder the host never looks in. git, though, reports the REAL path. The same checkout can be spelled
  // with another letter case (`vibecode`), or through a junction to the user folder (Raider: C:\Users\ricar ->
  // C:\Users\Ricardo Pujol), and each spelling gives its own folder (#227). So this proves only that SOME spelling of
  // the checkout has a folder, not the encoder's space rule (the junction spelling has no space; "a SPACE becomes a
  // dash" above covers that). Letter case is folded only where the file system folds it, as host/recent.js does.
  const fold = process.platform === 'win32' ? (s) => s.toLowerCase() : (s) => s;
  const have = new Set(dirs.map(fold));
  const spellings = checkoutSpellings(path.dirname(commonDir));
  const names = spellings.map(projectDirName);
  assert.ok(names.some(n => have.has(fold(n))), `none of ${names.join(', ')} is among the real project dirs`);
});

// Names the encoder can't make. Katana holds `C--Users-ricar-canada-sponsorship.8869ba92089f9d38` and
// `C--Users-ricar-vibecode-resume-adapter.e6218c61ce6743a1` (#227), and Raider (the projects folder syncs) holds the same
// names in another letter case. So the suffix is most likely a sync tool's rename when two case twins met on a
// case-insensitive file system, not a form the CLI writes (PR #277 Miguel M3; to be confirmed on Katana, BACKLOG #227).
// A suffixed folder passes ONLY beside its case twin; alone it is a naming form this test must report.
function badProjectDirs(dirs) {
  return dirs.filter(d => {
    const m = /^([A-Za-z0-9-]+)\.[0-9a-f]{16}$/.exec(d);
    if (m) return !dirs.some(o => o !== d && o.toLowerCase() === m[1].toLowerCase());
    return !/^[A-Za-z0-9-]+$/.test(d);
  });
}

test('badProjectDirs: a `.<16 hex>` folder passes only beside its case twin (a sync collision), never alone', () => {
  const twin = 'C--Users-ricar-canada-sponsorship.8869ba92089f9d38';
  assert.deepStrictEqual(badProjectDirs(['C--Users-ricar-Canada-Sponsorship', twin]), []);
  assert.deepStrictEqual(badProjectDirs([twin]), [twin], 'no twin: a naming form the encoder does not make');
  assert.deepStrictEqual(badProjectDirs(['C--a', 'C--a.0123456789abcdeg', 'C--a b']), ['C--a.0123456789abcdeg', 'C--a b']);
});

// The main checkout's path, plus the same path reached through each junction or link that stands next to the
// user folder and leads to it (C:\Users\ricar on Raider). Found by looking, not by a name written here.
function checkoutSpellings(checkout) {
  const out = [checkout];
  let home;
  try { home = fs.realpathSync.native(os.homedir()); } catch { return out; }
  const rel = path.relative(home, checkout);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return out;
  const parent = path.dirname(home);
  let siblings = [];
  try { siblings = fs.readdirSync(parent); } catch { return out; }
  for (const name of siblings) {
    const p = path.join(parent, name);
    try {
      if (!fs.lstatSync(p).isSymbolicLink()) continue;
      if (fs.realpathSync.native(p).toLowerCase() === home.toLowerCase()) out.push(path.join(p, rel));
    } catch { /* not readable: not a spelling */ }
  }
  return out;
}

test('checkoutSpellings: a junction next to the user folder is one more spelling of the checkout', () => {
  if (process.platform !== 'win32') return;   // the junction is the Windows case
  const { tmpDir } = require('./tmp-dir');
  const base = fs.realpathSync.native(tmpDir('cc-spell-'));
  // Not os.homedir() itself: a stand-in home with a junction beside it, read through the same function.
  const home = path.join(base, 'Long Name');
  fs.mkdirSync(path.join(home, 'repo'), { recursive: true });
  fs.symlinkSync(home, path.join(base, 'short'), 'junction');
  const real = os.homedir;
  os.homedir = () => home;
  try {
    assert.deepStrictEqual(checkoutSpellings(path.join(home, 'repo')),
      [path.join(home, 'repo'), path.join(base, 'short', 'repo')]);
    assert.deepStrictEqual(checkoutSpellings(path.join(base, 'elsewhere')), [path.join(base, 'elsewhere')]);
  } finally { os.homedir = real; }
});
