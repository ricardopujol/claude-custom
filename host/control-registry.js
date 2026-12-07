'use strict';
/**
 * The client->host control types and their handlers, in ONE place (Vladimir P5). SECURITY BOUNDARY.
 *
 * A text frame is control only if its type is registered here (host/control.js handleFrame, given `isControlType`);
 * anything else is the person's own input and goes to the pty. The allowed set IS the set of registered handlers, so a
 * type can never be allowed with no handler, nor handled without being allowed. When they were two lists (CONTROL_TYPES
 * and host.js's dispatch if-chain), a type on one and not the other typed verbatim JSON into a session that may be
 * running --dangerously-skip-permissions: it happened twice (#24's `drop`, #29's `bugvault`).
 *
 *   createControlRegistry() -> { register(type, handler), isControlType(type), types(), dispatch(msg, ctx) }
 *     register   throws on a duplicate type (two handlers for one type is a merge gone wrong), on a type that is not a
 *                non-empty string, and on a handler that is not a function.
 *     dispatch   calls handler(msg, ctx); throws for a type that is not registered (handleFrame never asks for one).
 *     types()    a copy, in registration order (the hello's `controls`).
 */
function createControlRegistry() {
  const handlers = new Map();

  function register(type, handler) {
    if (typeof type !== 'string' || type === '') throw new TypeError(`control type must be a non-empty string, got ${String(type)}`);
    if (typeof handler !== 'function') throw new TypeError(`control type ${type}: the handler must be a function`);
    if (handlers.has(type)) throw new Error(`control type ${type} is already registered`);
    handlers.set(type, handler);
  }

  const isControlType = (type) => typeof type === 'string' && handlers.has(type);

  function dispatch(msg, ctx) {
    const type = msg && msg.type;
    if (!isControlType(type)) throw new Error(`not a registered control type: ${String(type)}`);
    handlers.get(type)(msg, ctx);
  }

  const types = () => [...handlers.keys()];

  return { register, isControlType, types, dispatch };
}

module.exports = { createControlRegistry };
