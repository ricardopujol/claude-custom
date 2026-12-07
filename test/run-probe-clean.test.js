'use strict';
/**
 * scripts/run-probe-clean.js (#219): a probe started from inside a claude-custom session must not inherit the session's
 * ELECTRON_RUN_AS_NODE or any CLAUDE_CUSTOM_* (with them, probe-worktree-tabs failed 5 more checks and probe-tab-strip-lanes 3).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./tmp-dir');
const { cleanEnv } = require('../scripts/run-probe-clean');

test('cleanEnv drops ELECTRON_RUN_AS_NODE and every CLAUDE_CUSTOM_* but the probe launcher\'s own visible switch', () => {
  const out = cleanEnv({ PATH: 'p', ELECTRON_RUN_AS_NODE: '1', CLAUDE_CUSTOM_PORT: '7774', CLAUDE_CUSTOM_PROJECT_STATE: 'C:\\dev',
    CLAUDE_CUSTOM_PROBE_VISIBLE: '1', HEAVY_LOCK_HELD: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'g' });
  assert.deepStrictEqual(out, { PATH: 'p', CLAUDE_CUSTOM_PROBE_VISIBLE: '1', HEAVY_LOCK_HELD: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'g' });
});

test('the child really runs without them, and its exit code comes back', () => {
  const script = path.join(__dirname, '..', 'scripts', 'run-probe-clean.js');
  const child = path.join(tmpDir('cc-run-probe-clean-'), 'print-env-keys.js');
  fs.writeFileSync(child, 'process.stdout.write(JSON.stringify(Object.keys(process.env))); process.exitCode = 3;\n');
  const r = spawnSync(process.execPath, [script, child], { encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CUSTOM_TOKEN: 'secret' } });
  assert.strictEqual(r.status, 3);
  const keys = JSON.parse(r.stdout);
  assert.ok(!keys.includes('ELECTRON_RUN_AS_NODE'));
  assert.ok(!keys.some((k) => k.startsWith('CLAUDE_CUSTOM_') && k !== 'CLAUDE_CUSTOM_PROBE_VISIBLE'));
});
