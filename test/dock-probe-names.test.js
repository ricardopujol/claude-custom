'use strict';
/**
 * Every free name app/dock-probe.js reads is declared at the top level of a script on its page.
 *
 * The probe driver's actions read (and a few assign) renderer.js's top-level names at CALL time: classic scripts share one
 * global scope, and `dockProbe.install()` only runs on a ?probe=1 page. So a rename of `lastPlan` or `railSt` in renderer.js
 * breaks the probe with every other test green -- the trap CLAUDE.md names ("no unit test can see this"), now across two files.
 * test/renderer-scope.test.js loads dock-probe.js but never calls install(), and its "bare calls are exported" check reads
 * renderer.js only.
 *
 * This is the static half (PR #283 Miguel Y1, which closed it once by hand): Babel's scope analysis lists the probe's free
 * names, and each one must be a top-level binding of a script app/renderer.html loads, or a browser global on the list below.
 * Assigning one of them is also checked: a write to a renderer.js `const` throws in strict mode.
 *
 * Babel arrives through @stryker-mutator/core (a devDependency); nothing was installed for this test.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const APP = path.join(__dirname, '..', 'app');
const PROBE = 'dock-probe.js';

// Names the browser gives the page. A renderer.js name never belongs here: listing it would hide its rename.
const BROWSER_GLOBALS = new Set([
  'window', 'document', 'globalThis', 'undefined',
  'Array', 'Date', 'JSON', 'Math', 'Number', 'Object', 'Promise', 'Set', 'String', 'parseFloat',
  'setTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'getComputedStyle',
  'CSS', 'NodeFilter', 'WebSocket', 'DataTransfer',
  'Event', 'DragEvent', 'FocusEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'WheelEvent',
  // The CommonJS footer: reached behind `typeof module !== 'undefined'`, so absent in the page and never a ReferenceError.
  'module',
]);

// The scripts renderer.html loads from ./, in document order (the same reading test/renderer-scope.test.js uses).
function pageScripts() {
  const html = fs.readFileSync(path.join(APP, 'renderer.html'), 'utf8');
  const out = [];
  const re = /<script\s+src="\.\/([^"]+)"><\/script>/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

const programScope = (src) => {
  let scope;
  traverse(parse(src, { sourceType: 'script' }), { Program(p) { scope = p.scope; p.stop(); } });
  return scope;
};

/** name -> Babel binding kind ('var', 'let', 'const', 'hoisted', ...) for every top-level binding of one script. */
function topLevelBindings(src) {
  const out = new Map();
  for (const [name, b] of Object.entries(programScope(src).bindings)) out.set(name, b.kind);
  return out;
}

/** The names a script uses without declaring them: `globals` is Babel's list of unbound references and assignments. */
function freeNames(src) {
  return Object.keys(programScope(src).globals).sort();
}

/** Free names the script assigns (`x = ...`, `x += ...`, `x++`) rather than only reads. */
function assignedFreeNames(src) {
  const out = new Set();
  traverse(parse(src, { sourceType: 'script' }), {
    'AssignmentExpression|UpdateExpression'(p) {
      const target = p.isAssignmentExpression() ? p.get('left') : p.get('argument');
      for (const [name] of Object.entries(target.getBindingIdentifiers())) {
        if (!p.scope.getBinding(name)) out.add(name);
      }
    },
  });
  return out;
}

/**
 * The check itself, on sources rather than files, so the test below can prove it fails on a rename.
 * `page` is [file, source] for every OTHER script on the page.
 */
function check(probeSrc, page) {
  const declared = new Map();                       // name -> { file, kind }
  for (const [file, src] of page) {
    for (const [name, kind] of topLevelBindings(src)) if (!declared.has(name)) declared.set(name, { file, kind });
  }
  const missing = freeNames(probeSrc).filter(n => !declared.has(n) && !BROWSER_GLOBALS.has(n));
  const constWrites = [...assignedFreeNames(probeSrc)]
    .filter(n => declared.has(n) && declared.get(n).kind === 'const')
    .map(n => `${n} (const in ${declared.get(n).file})`);
  return { missing, constWrites, declared };
}

const read = (file) => fs.readFileSync(path.join(APP, file), 'utf8');
const otherScripts = () => pageScripts().filter(f => f !== PROBE).map(f => [f, read(f)]);

test('renderer.html loads app/dock-probe.js, and renderer.js after it', () => {
  const scripts = pageScripts();
  assert.ok(scripts.includes(PROBE), `renderer.html must load ${PROBE}`);
  assert.ok(scripts.indexOf(PROBE) < scripts.indexOf('renderer.js'), 'dock-probe.js must load before renderer.js');
});

test('every free name app/dock-probe.js reads is a top-level name of a script on its page, or a browser global', () => {
  const { missing } = check(read(PROBE), otherScripts());
  assert.deepStrictEqual(missing, [],
    'app/dock-probe.js reads these names, and no script on renderer.html declares them at top level: ' +
    'a ReferenceError the first time a ?probe=1 action runs. Renamed in renderer.js? Rename them here too.');
});

test('app/dock-probe.js assigns no const of the scripts on its page', () => {
  const { constWrites } = check(read(PROBE), otherScripts());
  assert.deepStrictEqual(constWrites, [], 'a write to a const throws a TypeError in strict mode');
});

test('the free-name guard is live: it reads renderer.js names, and it catches a rename', () => {
  const probe = read(PROBE);
  const page = otherScripts();
  const { declared } = check(probe, page);
  const fromRenderer = freeNames(probe).filter(n => declared.get(n)?.file === 'renderer.js');
  // If this drops to zero the guard above checks only browser globals and proves nothing about renderer.js.
  assert.ok(fromRenderer.length > 50, `dock-probe.js should read many renderer.js names, read ${fromRenderer.length}`);
  for (const name of ['lastPlan', 'railSt', 'kbMove', 'term']) {
    assert.ok(fromRenderer.includes(name), `${name}: expected a renderer.js name the probe reads`);
    const renamed = page.map(([f, src]) => [f, f === 'renderer.js' ? src.replace(new RegExp(`\\b${name}\\b`, 'g'), `${name}Renamed`) : src]);
    assert.ok(check(probe, renamed).missing.includes(name), `renaming ${name} in renderer.js must fail the guard`);
  }
});

test('the const-write guard is live: a renderer.js let the probe assigns, made const, is caught', () => {
  const probe = read(PROBE);
  const assigned = [...assignedFreeNames(probe)];
  assert.ok(assigned.includes('globalLayout'), 'the probe assigns globalLayout (an action replaces the pushed layout)');
  const page = otherScripts().map(([f, src]) => [f, f === 'renderer.js' ? src.replace(/^let globalLayout\b/m, 'const globalLayout') : src]);
  assert.ok(check(probe, page).constWrites.some(s => s.startsWith('globalLayout ')), 'making globalLayout const must fail the guard');
});
