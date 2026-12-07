'use strict';
// THE ORACLE for Vladimir P5 (refactor/host-cleanup): the literal list host/control.js held as CONTROL_TYPES before the
// allowed set was derived from the registered handlers (host/control-registry.js). Copied verbatim, in its order (the
// hello's `controls` array kept that order). test/control-registry.test.js proves host.js registers exactly these: a
// type added to or dropped from host.js without updating this list fails there, so a change to the allowed set is
// always a visible, reviewed edit of this file.
module.exports = Object.freeze([
  'resize', 'health', 'input', 'models', 'seat', 'fog', 'drop',
  'lean',
  'bugvault', 'projects', 'open', 'style', 'portrait',
  'loadout-equip', 'loadout-unequip',
  'wand-add', 'wand-update', 'wand-delete', 'wand-move', 'wand-skills', 'wand-reset',
  'canvas-get', 'canvas-hosts',
  'roster',
  'agent-log',
  'medal', 'bubbles',
  'usage',
  'lock-override',
  'stop', 'raise',
  'lock-stop-holder',
  'stop-if-idle',
  'layout-override',
  'git-tree',
  'git-graph',
  'repo',
  'docs-drift',
  'ask',
  'changes',
  'map',
  'schedules',
  'program-status',
]);
