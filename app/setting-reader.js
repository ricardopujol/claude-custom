'use strict';
/**
 * "Ask main until it answers" for one install-wide setting the Style tab shows (the panel's MCP switch, the mod's switch, the tray
 * switches, the window chrome, the fonts).
 *
 * An answer the setting does not `accept` (main couldn't read the file just then) is never taken as a value: the page stays unknown and
 * asks again after `delay(attempt)` ms, until `delay` says null. A rejected read retries the same way. `settle(value)` is for main's
 * answer to a save: an accepted value is applied, anything else (a failed save) re-reads the truth instead of trusting the click.
 *
 * `oneLoop`: a refresh while a loop is already waiting does not start a second one (a failed save could stack a loop on a running
 * one), and a fresh loop may start once an answer is accepted or the loop gives up.
 *
 *   const reader = settingReader.create({ available, get, accept, apply, delay, oneLoop });
 *   reader.refresh();          // ask now, and keep asking
 *   reader.settle(saved);      // main's answer to a save
 *
 * Loaded as a plain <script> before renderer.js: one name leaves the IIFE, `settingReader`.
 */
(function (root) {

const EVERY_SECOND = () => 1000;

/**
 * @param {object} o
 * @param {() => boolean} o.available  whether the bridge is there to ask (checked on every ask)
 * @param {() => Promise<*>} o.get     one read from main
 * @param {(v: *) => boolean} o.accept whether an answer is a value (anything else: unknown, ask again)
 * @param {(v: *) => void} o.apply    take an accepted value
 * @param {(attempt: number) => (number|null)} [o.delay]  ms before the next ask, null to stop; default every second, forever
 * @param {boolean} [o.oneLoop]        never run two loops at once
 * @param {(fn: Function, ms: number) => void} [o.schedule]  the timer (tests pass a fake one)
 */
function create({ available, get, accept, apply, delay = EVERY_SECOND, oneLoop = false, schedule = (fn, ms) => setTimeout(fn, ms) }) {
  let looping = false;
  // `attempt` stays in here: a caller's argument (`.catch(reader.refresh)` hands it the Error) must not pose as the loop's counter.
  const ask = (attempt) => {
    if (!available()) return;
    if (oneLoop && attempt === 0) { if (looping) return; looping = true; }
    const again = () => {
      const wait = delay(attempt);
      if (wait === null) { looping = false; return; }
      schedule(() => ask(attempt + 1), wait);
    };
    get().then((v) => {
      if (accept(v)) { looping = false; apply(v); } else again();
    }).catch(again);
  };
  // Methods on one object, never `this`: the page hands `reader.settle` to a .then on its own. (Not `function refresh`: a module's
  // declared names are matched against renderer.js's bare calls by test/renderer-scope.test.js, and a string there says "refresh (".)
  const reader = {
    refresh() { ask(0); },
    settle(value) {
      if (accept(value)) apply(value); else reader.refresh();
    },
  };
  return reader;
}

const settingReader = { create };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { settingReader };
} else {
  root.settingReader = settingReader;
}

})(typeof window !== 'undefined' ? window : globalThis);
