// Frontend multi-tab session synchronization tests (F-12.6).
//
// The application stores its JWT in localStorage under TOKEN_STORAGE_KEY.
// The browser fires a `storage` event in every OTHER same-origin document
// when localStorage changes, so the token itself is the cross-tab signal:
//
//   * the token was REMOVED  -> another tab logged out or its session expired;
//   * the token was REPLACED -> another tab logged in.
//
// WHAT IS TESTED
//
// The real Axios client with its real interceptors, the real session
// lifecycle of src/App.jsx and the real `storage` handling of
// src/api/client.js.
//
// WHAT IS SIMULATED
//
// Node.js has no window and no `storage` event, so the browser is simulated
// faithfully but it is NOT a browser:
//
//   * one storage store is shared by two tabs, exactly like the browser
//     shares localStorage per origin;
//   * a write through one tab fires the event in the OTHER tab and NEVER in
//     the tab that performed the change;
//   * a write that does not change a value fires no event (removing an
//     absent key, clearing an empty storage).
//
// The receiving side - the code under test - therefore runs against real
// events. What is NOT verified here is the browser's own event delivery; see
// the report for that limitation.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');

let vite;
let client;
let TOKEN_STORAGE_KEY;
let performSessionExpiration;
let performLogout;
let adoptRemoteSession;

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  const clientModule = await vite.ssrLoadModule('/src/api/client.js');
  client = clientModule.default;
  TOKEN_STORAGE_KEY = clientModule.TOKEN_STORAGE_KEY;

  const appModule = await vite.ssrLoadModule('/src/App.jsx');
  performSessionExpiration = appModule.performSessionExpiration;
  performLogout = appModule.performLogout;
  adoptRemoteSession = appModule.adoptRemoteSession;
});

after(async () => {
  if (vite) await vite.close();
});

/* ------------------------------------------------------------------ */
/* the browser simulation                                              */
/* ------------------------------------------------------------------ */

/**
 * A localStorage stand-in with the cross-tab semantics of the browser.
 *
 * Every tab of an origin shares ONE store. A write through the handle of a
 * tab fires a `storage` event in the OTHER tabs and never in the tab that
 * performed the change.
 *
 * @returns {object} The simulator.
 */
function createStorageSimulator() {
  const data = new Map();
  const windows = [];

  /** Every event that was DELIVERED to a tab. */
  const delivered = [];

  /**
   * Create a tab (a window) of this origin.
   *
   * @returns {object} The window.
   */
  function createWindow() {
    const listeners = new Map();

    const win = {
      addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(handler);
      },
      removeEventListener(type, handler) {
        listeners.get(type)?.delete(handler);
      },
      _listeners: listeners,
    };

    windows.push(win);
    return win;
  }

  /**
   * Deliver a `storage` event to every tab except the one that wrote.
   *
   * @param {object} source - The tab that performed the write.
   * @param {string|null} key - The changed key, null when the whole storage
   *   was cleared.
   * @param {string|null} newValue - The new value, null when the key was
   *   removed.
   */
  function notify(source, key, newValue) {
    const event = { key, newValue, storageArea: null, url: 'https://shop.test/' };

    for (const win of windows) {
      // The browser never fires the event in the document that changed the
      // storage.
      if (win === source) continue;

      const handlers = win._listeners.get('storage');
      if (!handlers) continue;

      for (const handler of [...handlers]) {
        delivered.push(event);
        handler(event);
      }
    }
  }

  /**
   * The storage handle of one tab.
   *
   * @param {object} source - The tab that owns the handle.
   * @returns {object} The handle.
   */
  function handleFor(source) {
    return {
      getItem: (key) => (data.has(key) ? data.get(key) : null),
      setItem: (key, value) => {
        const next = String(value);
        const previous = data.has(key) ? data.get(key) : null;
        data.set(key, next);
        // A write that does not change the value fires no event.
        if (previous !== next) notify(source, key, next);
      },
      removeItem: (key) => {
        // Removing an absent key changes nothing, so no event is fired.
        if (!data.has(key)) return;
        data.delete(key);
        notify(source, key, null);
      },
      clear: () => {
        if (data.size === 0) return;
        data.clear();
        notify(source, null, null);
      },
    };
  }

  return { createWindow, handleFor, data, delivered };
}

let simulator = null;
let otherTab = null;
let uninstall = null;
let originalWindow = undefined;
let originalLocalStorage = undefined;
let originalAdapter = null;
let requests = [];

/**
 * Install the two tabs of the simulation and wire the application reactions
 * to the API client, exactly as src/App.jsx does.
 *
 * @param {object} options
 * @param {Function} options.setUserFn - Sets the current user state.
 * @param {Function} options.navigateFn - Navigates to a route.
 * @returns {object} The state of the simulation.
 */
function setupTabs({ setUserFn, navigateFn }) {
  simulator = createStorageSimulator();
  const appWindow = simulator.createWindow();
  const otherWindow = simulator.createWindow();

  originalWindow = globalThis.window;
  originalLocalStorage = globalThis.localStorage;

  globalThis.window = appWindow;
  globalThis.localStorage = simulator.handleFor(appWindow);
  otherTab = simulator.handleFor(otherWindow);

  uninstall = client.installSessionSync();

  // The application reactions, wired as App.jsx wires them.
  client.setSessionExpirationHandler(() => {
    performSessionExpiration({
      removeItem: (key) => globalThis.localStorage.removeItem(key),
      setUserFn,
      navigateFn,
    });
  });

  client.setSessionSyncHandler(() => {
    void adoptRemoteSession({
      requestMe: () => client.get('/auth/me'),
      setUserFn,
    });
  });

  return { simulator, appTab: globalThis.localStorage, otherTab };
}

/** Install a fake Axios adapter that records requests and answers as given. */
function installAdapter(answer) {
  originalAdapter = client.defaults.adapter;
  requests = [];
  client.defaults.adapter = async (config) => {
    const request = {
      url: String(config.url ?? ''),
      method: String(config.method ?? 'get').toLowerCase(),
      headers: { ...config.headers },
      data: config.data,
    };
    requests.push(request);
    return answer(request);
  };
}

/** A successful response. */
function answerSuccess(data = { ok: true }) {
  return async () => ({ data, status: 200, statusText: 'OK', headers: {}, config: {}, request: {} });
}

/** A response with the given status code. */
function answerStatus(status, data = { ok: false }) {
  return async (config) => {
    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data, statusText: 'Error', headers: {}, config };
    err.config = config;
    throw err;
  };
}

/** Let the pending promises of the session handlers settle. */
async function settle(rounds = 12) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * The state of the simulated application tab.
 *
 * @returns {object} The recorded state.
 */
function createAppState() {
  const state = {
    user: { id: 1, name: 'admin' },
    navigations: [],
    setUserFn: (value) => { state.user = value; },
    navigateFn: (path, opts) => { state.navigations.push({ path, opts }); },
  };
  return state;
}

beforeEach(() => {
  requests = [];
});

afterEach(() => {
  if (uninstall) uninstall();
  uninstall = null;

  client.setSessionExpirationHandler(null);
  client.setSessionSyncHandler(null);
  client.rearmSessionExpiration();

  client.defaults.adapter = originalAdapter;

  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;

  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;
});

/* ------------------------------------------------------------------ */
/* A. Logout synchronization                                           */
/* ------------------------------------------------------------------ */

test('token removal in another tab clears this tab\'s session', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  // Another tab logs out: it removes the token.
  otherTab.removeItem(TOKEN_STORAGE_KEY);
  await settle();

  assert.equal(app.user, null, 'the user state must be cleared');
  assert.equal(
    globalThis.localStorage.getItem(TOKEN_STORAGE_KEY),
    null,
    'the token must be gone',
  );
});

test('token removal in another tab redirects this tab to /login', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  otherTab.removeItem(TOKEN_STORAGE_KEY);
  await settle();

  assert.equal(app.navigations.length, 1, 'the user must be redirected exactly once');
  assert.equal(app.navigations[0].path, '/login');
  assert.equal(app.navigations[0].opts.replace, true);
});

test('a storage event for another key is ignored', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());

  otherTab.setItem('some-other-key', 'value');
  await settle();

  assert.equal(app.user.id, 1, 'an unrelated key must not end the session');
  assert.equal(app.navigations.length, 0, 'an unrelated key must not navigate');
});

/* ------------------------------------------------------------------ */
/* B. Session expiration synchronization                               */
/* ------------------------------------------------------------------ */

test('a 401 in another tab ends this tab\'s session', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  // Another tab expired: its centralized 401 handling removed the token.
  otherTab.removeItem(TOKEN_STORAGE_KEY);
  await settle();

  assert.equal(app.user, null, 'the user state must be cleared');
  assert.equal(app.navigations.length, 1);
  assert.equal(app.navigations[0].path, '/login');
});

test('a receiving tab does not call the backend logout endpoint', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  otherTab.removeItem(TOKEN_STORAGE_KEY);
  await settle();

  const logoutCalls = requests.filter((request) => request.url.endsWith('/auth/logout'));
  assert.equal(logoutCalls.length, 0, 'the session is already over on the server');
});

test('receiving a synchronization event does not rebroadcast it', async () => {
  const app = createAppState();
  const { simulator: sim } = setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  otherTab.removeItem(TOKEN_STORAGE_KEY);
  await settle();

  assert.equal(
    sim.delivered.length,
    1,
    'the receiving tab must not cause another storage event',
  );
});

test('repeated removal events do not cause repeated cleanup', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  // An unrelated key, so that the clear() below really changes the storage.
  otherTab.setItem('unrelated-key', 'x');
  otherTab.removeItem(TOKEN_STORAGE_KEY);
  // A clear() of the whole storage is a removal of the token as well.
  otherTab.clear();
  await settle();

  assert.equal(app.navigations.length, 1, 'the cleanup must run exactly once');
  assert.equal(app.user, null);
});

/* ------------------------------------------------------------------ */
/* C. Successful login synchronization                                 */
/* ------------------------------------------------------------------ */

test('token replacement in another tab triggers the session validation', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess({ ok: true, user: { id: 2, name: 'second-admin' } }));

  // Another tab logged in: it stored a new token.
  otherTab.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-b');
  await settle();

  const validations = requests.filter((request) => request.url.endsWith('/auth/me'));
  assert.equal(validations.length, 1, 'the session must be validated once');
});

test('a successful validation establishes the new session', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess({ ok: true, user: { id: 2, name: 'second-admin' } }));

  otherTab.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-b');
  await settle();

  assert.deepEqual(app.user, { id: 2, name: 'second-admin' }, 'the new user must be adopted');
  assert.equal(app.navigations.length, 0, 'a validated session must not navigate to /login');
});

test('a failed validation leaves the receiving tab unauthenticated', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerStatus(500));

  otherTab.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-b');
  await settle();

  assert.equal(app.user, null, 'the tab must not keep a user it could not validate');
});

test('a failed login does not trigger the successful-login synchronization', async () => {
  const app = createAppState();
  const { simulator: sim } = setupTabs(app);

  installAdapter(answerStatus(401));

  // The login fails: the token is never stored, so no storage event is
  // dispatched and no other tab validates anything.
  await assert.rejects(
    () => client.post('/auth/login', { email: 'a@b.c', password: 'wrong' }),
    /401/,
  );
  await settle();

  assert.equal(sim.delivered.length, 0, 'a failed login must not notify the other tabs');
  const validations = requests.filter((request) => request.url.endsWith('/auth/me'));
  assert.equal(validations.length, 0, 'a failed login must not trigger a validation');
  assert.equal(app.user.id, 1, 'the session of this tab is untouched');
});

/* ------------------------------------------------------------------ */
/* D. The existing single-tab behaviour is unchanged                   */
/* ------------------------------------------------------------------ */

test('the single-tab logout behaviour is unchanged', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerSuccess());
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  await performLogout({
    post: (path) => client.post(path),
    removeItem: (key) => globalThis.localStorage.removeItem(key),
    setUserFn: app.setUserFn,
    navigateFn: app.navigateFn,
  });

  assert.equal(requests.length, 1, 'exactly one request must be made');
  assert.equal(requests[0].url, '/auth/logout');
  assert.equal(app.user, null, 'the user state must be cleared');
  assert.equal(app.navigations.length, 1);
  assert.equal(app.navigations[0].path, '/login');
  assert.equal(
    globalThis.localStorage.getItem(TOKEN_STORAGE_KEY),
    null,
    'the token must be removed',
  );
});

test('the centralized 401 behaviour is unchanged', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerStatus(401));
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  await assert.rejects(() => client.get('/protected'), /401/);
  await settle();

  assert.equal(app.user, null, 'the session must be expired');
  assert.equal(app.navigations.length, 1);
  assert.equal(app.navigations[0].path, '/login');
  assert.equal(
    globalThis.localStorage.getItem(TOKEN_STORAGE_KEY),
    null,
    'the token must be removed',
  );
});

test('HTTP 403 remains unchanged', async () => {
  const app = createAppState();
  setupTabs(app);

  installAdapter(answerStatus(403));
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, 'jwt-in-tab-a');

  await assert.rejects(() => client.get('/protected'), /403/);
  await settle();

  assert.equal(app.user.id, 1, 'a 403 must not end the session');
  assert.equal(app.navigations.length, 0, 'a 403 must not navigate');
  assert.equal(
    globalThis.localStorage.getItem(TOKEN_STORAGE_KEY),
    'jwt-in-tab-a',
    'a 403 must not remove the token',
  );
});
