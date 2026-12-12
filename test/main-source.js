'use strict';
/**
 * The main process's source as the wiring tests read it.
 *
 * Since the per-project state moved out of app/main.js into app/project-window.js, a test that pins a fact about "the main
 * process" has to read every file it lives in, or it silently tests less. This is the one place that says which. Flat in test/ (no
 * subfolders: test/renderer-scope.test.js walks it), and not a *.test.js file, so the runner doesn't run it.
 *
 *   mainProcessSource()              main.js + project-window.js + project-window-probe.js, CRLF-normalised
 *   mainProcessSource({ strip: 1 })  the same with block and whole-line comments removed (what main-shell-wiring reads)
 *   mainOnly() / windowOnly()        one file, for a fact that is about that file's own top level
 *   bodyAt(src, at)                  the braced body that starts at/after `at`, string-aware; a missing end FAILS
 *
 * bodyAt's two limits: (1) it does not understand regex literals, so one holding a quote or a brace (/'/, /\{/) throws "no closing
 * brace" (loud, never silent): anchor on the `function name(` itself, and keep such regexes out of the body being sliced;
 * (2) if `at` points at text with no brace of its own, it returns the NEXT function's body: always anchor on `function name(`.
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert');

const APP = path.join(__dirname, '..', 'app');
const read = (name) => fs.readFileSync(path.join(APP, name), 'utf8').replace(/\r\n/g, '\n');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');

const mainOnly = ({ strip = false } = {}) => (strip ? stripComments(read('main.js')) : read('main.js'));
const windowOnly = ({ strip = false } = {}) => (strip ? stripComments(read('project-window.js')) : read('project-window.js'));
const windowProbeOnly = ({ strip = false } = {}) => (strip ? stripComments(read('project-window-probe.js')) : read('project-window-probe.js'));

/** main.js, project-window.js, then project-window-probe.js (the window's probe-only half, Vladimir P2), joined by newlines. */
function mainProcessSource({ strip = false } = {}) {
  return `${mainOnly({ strip })}\n${windowOnly({ strip })}\n${windowProbeOnly({ strip })}`;
}

/**
 * The text from `at` through the `}` that closes the first top-level `{` at or after it. Skips strings, template literals and
 * comments, so a brace inside one doesn't end the body early. Fails (instead of reading to EOF) when there's no start or no end.
 */
function bodyAt(src, at) {
  assert.ok(Number.isInteger(at) && at >= 0, 'bodyAt: the body must start somewhere');
  let parens = 0;
  let depth = 0;
  let opened = false;
  for (let i = at; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') { const nl = src.indexOf('\n', i); if (nl === -1) break; i = nl; continue; }
    if (ch === '/' && next === '*') { const end = src.indexOf('*/', i + 2); if (end === -1) break; i = end + 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (!opened) {
      if (ch === '(') parens++;
      else if (ch === ')') parens--;
      else if (ch === '{' && parens <= 0) { opened = true; depth = 1; }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  assert.fail(`bodyAt: no closing brace for the body at ${at}`);
}

/** The index of `needle` in `src`, failing if it's missing or occurs more than once (a bare indexOf silently takes the first). */
function uniqueAt(src, needle) {
  const first = src.indexOf(needle);
  assert.ok(first !== -1, `uniqueAt: ${JSON.stringify(needle)} not found`);
  const second = src.indexOf(needle, first + 1);     // by ONE, not by the needle's length: overlapping occurrences count too
  assert.ok(second === -1, `uniqueAt: ${JSON.stringify(needle)} occurs more than once (at ${first} and ${second})`);
  return first;
}

/** The index of the one match of `regex` in `src` (a bare `.search` silently takes the first). Fails on none or on a second (overlapping starts count). */
function uniqueMatch(src, regex) {
  const re = new RegExp(regex.source, regex.flags.replace(/[gy]/g, '') + 'g');
  const first = re.exec(src);
  assert.ok(first !== null, `uniqueMatch: ${regex} not found`);
  re.lastIndex = first.index + 1;
  const second = re.exec(src);
  assert.ok(second === null, `uniqueMatch: ${regex} matches more than once (at ${first.index} and ${second && second.index})`);
  return first.index;
}

module.exports = { mainProcessSource, mainOnly, windowOnly, windowProbeOnly, bodyAt, stripComments, uniqueAt, uniqueMatch };
