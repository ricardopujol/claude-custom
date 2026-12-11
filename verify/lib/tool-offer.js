'use strict';
/**
 * What tools a CLI run OFFERED the model, read from the /v1/messages request bodies a fake endpoint captured
 * (verify/probe-canvas-mcp.js, BACKLOG #188).
 *
 * Measured 2026-12-06 on CLI 2.1.337 (`-p`, a fake endpoint): the first request carries 14 tools, ToolSearch among them, and NO
 * mcp__ tool at all, not even the user's own server's. MCP tools are deferred: the model loads one by calling ToolSearch, whose
 * result carries each matched tool's full definition as `<function>{"description", "name", "parameters"}</function>` lines (the
 * tool's own description says so), and some builds answer with `tool_reference` blocks and put the loaded tool in the next
 * request's `tools`. So a tool counts as offered when it is in any request's `tools` list OR came back from a ToolSearch.
 *
 * offeredTools(requests) -> Map(name -> { description, via: 'tools' | 'toolsearch' })
 */
const FUNCTION_RE = /<function>(\{[\s\S]*?\})<\/function>/g;

const resultText = (c) => (Array.isArray(c.content) ? c.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('')
  : (typeof c.content === 'string' ? c.content : ''));

/** The ids of the ToolSearch calls the assistant made in a request's history. */
function toolSearchIds(messages) {
  const ids = new Set();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m && m.role === 'assistant' && Array.isArray(m.content)) {
      for (const c of m.content) if (c && c.type === 'tool_use' && c.name === 'ToolSearch') ids.add(c.id);
    }
  }
  return ids;
}

function offeredTools(requests) {
  const out = new Map();
  for (const b of requests || []) {
    if (!b || typeof b !== 'object') continue;
    for (const t of Array.isArray(b.tools) ? b.tools : []) {
      if (t && typeof t.name === 'string' && !out.has(t.name)) out.set(t.name, { description: String(t.description || ''), via: 'tools' });
    }
    const ids = toolSearchIds(b.messages);
    for (const m of Array.isArray(b.messages) ? b.messages : []) {
      if (!m || m.role !== 'user' || !Array.isArray(m.content)) continue;
      for (const c of m.content) {
        if (!c || c.type !== 'tool_result' || !ids.has(c.tool_use_id)) continue;
        for (const x of Array.isArray(c.content) ? c.content : []) {
          if (x && x.type === 'tool_reference' && typeof x.tool_name === 'string' && !out.has(x.tool_name)) {
            out.set(x.tool_name, { description: '', via: 'toolsearch' });
          }
        }
        for (const match of resultText(c).matchAll(FUNCTION_RE)) {
          let fn; try { fn = JSON.parse(match[1]); } catch { continue; }
          if (fn && typeof fn.name === 'string') {
            const had = out.get(fn.name);
            if (!had || (had.via === 'toolsearch' && !had.description)) out.set(fn.name, { description: String(fn.description || ''), via: had ? had.via : 'toolsearch' });
          }
        }
      }
    }
  }
  return out;
}

module.exports = { offeredTools, toolSearchIds };
