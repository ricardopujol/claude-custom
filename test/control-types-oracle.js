'use strict';
// THE ORACLE for Vladimir P5: the approved allowed set of control types. A change to it is a reviewed edit of this file.
// test/control-registry-oracle.test.js proves host.js registers exactly these (host/control-registry.js): a type added
// to or dropped from host.js without updating this list fails there.
// Order is pinned on purpose: it is the hello's `controls` order, so a new type goes at the same position here and in host.js.
module.exports = Object.freeze([
  'resize', 'health', 'input', 'models', 'seat', 'fog', 'drop',
  'council', 'council-run',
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
