'use strict';
/**
 * BACKLOG #214 (Ricardo's pick A, 2026-12-06): how the app names a model, wherever it names one (the top bar's model chip,
 * the agent cards). Family and version from the id, a small "1M" for the 1M-context suffix, never "Claude":
 *
 *   claude-opus-5-5[1m]          -> "Opus 5.5 · 1M"
 *   claude-sonnet-4-20250514     -> "Sonnet 4"           (a dated snapshot drops its date)
 *   claude-3-5-sonnet-20241022   -> "Sonnet 3.5"         (the older number-first ids)
 *   Claude Opus 5.5              -> "Opus 5.5"           (a display name loses its leading "Claude ")
 *   gpt-5, qwen3:14b, ...        -> as they are           (not a claude-<family> id: shown, never blank)
 *
 * The raw id stays the hover text at each call site. No model (null, blank, not a string) is null: absence is never a name.
 *
 * WRAPPED IN AN IIFE: renderer.html loads it as a plain <script>, and every such file shares ONE global scope.
 */
(function (root) {

const ONE_M = /\[1m\]$/i;
const VERSION = '(\\d{1,2})(?:-(\\d{1,2}))?';
const DATE = '(?:-\\d{8})?';
const FAMILY_FIRST = new RegExp(`^claude-([a-z]+)-${VERSION}${DATE}$`, 'i');
const NUMBER_FIRST = new RegExp(`^claude-${VERSION}-([a-z]+)${DATE}$`, 'i');

const title = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
const version = (major, minor) => (minor === undefined ? major : `${major}.${minor}`);

function modelName(id) {
  if (typeof id !== 'string') return null;
  const raw = id.trim();
  if (raw === '') return null;
  const wide = ONE_M.test(raw);
  const bare = wide ? raw.replace(ONE_M, '') : raw;
  const tail = wide ? ' · 1M' : '';
  let m = FAMILY_FIRST.exec(bare);
  if (m) return `${title(m[1])} ${version(m[2], m[3])}${tail}`;
  m = NUMBER_FIRST.exec(bare);
  if (m) return `${title(m[3])} ${version(m[1], m[2])}${tail}`;
  const named = raw.replace(/^claude\s+/i, '').trim();
  return named !== '' ? named : raw;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { modelName };
} else {
  root.modelName = modelName;
}

})(typeof window !== 'undefined' ? window : globalThis);
