// An in-memory Web Storage implementation for the frontend tests.
//
// WHY THIS EXISTS
//
// The idempotency store persists an unresolved money operation in
// `sessionStorage` and refuses to send the request when it cannot be stored
// (src/utils/idempotencyStore.js:126 writes only when a storage exists, and
// src/utils/idempotency.js:498 aborts the submission when the write fails).
//
// Node 22 has no global `sessionStorage`, while Node 25 exposes one by
// default. A test that relies on the Node built-in therefore behaves
// differently on the two versions: on Node 22 the store is memory-only and the
// request is refused as "unsafe", on Node 25 it passes. This module installs
// the SAME in-memory storage on every Node version, so the tests exercise the
// persistence path deterministically and do not depend on a Node global.
//
// Import this module BEFORE the code under test is imported.
function createMemoryStorage() {
  const map = new Map();

  return {
    get length() {
      return map.size;
    },
    key(index) {
      const keys = [...map.keys()];
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    getItem(key) {
      const name = String(key);
      return map.has(name) ? map.get(name) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    entries() {
      return [...map.entries()];
    },
  };
}

/**
 * Install a fresh in-memory `sessionStorage` on the global object.
 *
 * Overwrites an existing Node built-in on purpose, so every supported Node
 * version runs the same storage implementation.
 *
 * @param {object} [options]
 * @param {object} [options.target] - The object to install on (defaults to
 *   `globalThis`).
 * @returns {object} The installed storage.
 */
export function installMemoryStorage({ target = globalThis } = {}) {
  const storage = createMemoryStorage();
  target.sessionStorage = storage;
  return storage;
}

installMemoryStorage();

export { createMemoryStorage };
export default { installMemoryStorage, createMemoryStorage };
