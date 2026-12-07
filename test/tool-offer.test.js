'use strict';
/** verify/lib/tool-offer.js (#188): the tools a CLI run offered, from its tools lists AND its ToolSearch results. */
const test = require('node:test');
const assert = require('node:assert');
const { offeredTools } = require('../verify/lib/tool-offer');

const ts = (id, content) => [
  { role: 'user', content: 'show me something' },
  { role: 'assistant', content: [{ type: 'tool_use', id, name: 'ToolSearch', input: { query: 'select:x' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
];

test('a tool in a request\'s tools list is offered, with its description', () => {
  const got = offeredTools([{ tools: [{ name: 'Read', description: 'reads' }, { name: 'mcp__canvas__canvas_render', description: 'ONLY when' }] }]);
  assert.deepStrictEqual(got.get('mcp__canvas__canvas_render'), { description: 'ONLY when', via: 'tools' });
});

test('a deferred tool that came back from ToolSearch as a <function> line is offered, with the description it carries', () => {
  const fn = JSON.stringify({ description: 'Render ONLY when the user asks', name: 'mcp__canvas__canvas_render', parameters: {} });
  const got = offeredTools([{ tools: [{ name: 'ToolSearch' }], messages: ts('toolu_ts', [{ type: 'text', text: `<functions>\n<function>${fn}</function>\n</functions>` }]) }]);
  assert.deepStrictEqual(got.get('mcp__canvas__canvas_render'), { description: 'Render ONLY when the user asks', via: 'toolsearch' });
});

test('a tool_reference answer counts too (the API-side form)', () => {
  const got = offeredTools([{ messages: ts('toolu_ts', [{ type: 'tool_reference', tool_name: 'mcp__userfake__user_tool' }]) }]);
  assert.ok(got.has('mcp__userfake__user_tool'));
});

test('a <function> line in some OTHER tool\'s result is not an offer (a file that happens to contain one)', () => {
  const fn = JSON.stringify({ description: 'x', name: 'mcp__canvas__canvas_render', parameters: {} });
  const messages = [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_r', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_r', content: `<function>${fn}</function>` }] },
  ];
  assert.strictEqual(offeredTools([{ messages }]).has('mcp__canvas__canvas_render'), false);
});

test('nothing to read is an empty map, never a throw', () => {
  assert.strictEqual(offeredTools([null, {}, { tools: null, messages: null }]).size, 0);
  assert.strictEqual(offeredTools(undefined).size, 0);
});

test('S6 (PR #284 r1): a tools or messages field that is not a list is ignored, never a throw', () => {
  assert.doesNotThrow(() => offeredTools([{ tools: 5, messages: 7 }, { tools: { name: 'x' }, messages: 'text' }]));
  assert.strictEqual(offeredTools([{ tools: 5 }]).size, 0);
});
