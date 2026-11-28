'use strict';
/** Tiny TTL cache for read endpoints; cleared on any successful write. */
function createCache(ttlMs, max = 200) {
  const m = new Map();
  return {
    get(k) { const e = m.get(k); if (!e) return undefined; if (e.exp < Date.now()) { m.delete(k); return undefined; } return e.v; },
    set(k, v) { if (ttlMs <= 0) return; if (m.size >= max) m.delete(m.keys().next().value); m.set(k, { v, exp: Date.now() + ttlMs }); },
    clear() { m.clear(); },
  };
}
module.exports = { createCache };
