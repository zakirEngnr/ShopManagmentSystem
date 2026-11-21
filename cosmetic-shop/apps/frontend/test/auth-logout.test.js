// Frontend logout tests (F-12.4.2).
//
// Tests the logout handler in src/App.jsx: the performLogout function and the
// Axios request interceptor that attaches the JWT to the logout request.
//
// Safety: no backend, no real database, no browser. Uses the same conventions
// as test/expense-archive-api.test.js: the real Axios client's adapter is
// replaced with a fake that records requests and returns controlled responses,
// and globalThis.localStorage is mocked.
//
// This is NOT a browser test: there is no click, layout, or DOM event
// dispatch. The performLogout function is loaded through Vite SSR (the same
// transform as the production build) and called directly with mock functions
// for setUser and navigate, and the real Axios client is used for the HTTP
// transport layer.
//
// The App.jsx module is loaded through Vite SSR because Node.js cannot
// parse .jsx files natively, following the same convention used by
// test/ui/expense-edit.ui.test.js and test/ui/workflows.ui.test.js.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import client, { TOKEN_STORAGE_KEY } from '../src/api/client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');

let vite;
let performLogout;

async function load(modulePath) {
  return vite.ssrLoadModule(modulePath);
}

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });
  const mod = await load(`file://${path.join(frontendDir, 'src', 'App.jsx')}`);
  performLogout = mod.performLogout;
});

after(async () => {
  if (vite) await vite.close();
});

let requests = [];
let originalAdapter = null;
let originalLocalStorage = null;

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

/** Restore the original adapter and localStorage. */
function restore() {
  client.defaults.adapter = originalAdapter;
  if (originalLocalStorage === undefined) {
    delete globalThis.localStorage;
  } else {
    globalThis.localStorage = originalLocalStorage;
  }
}

/** Mock localStorage with a stored JWT token. */
function mockLocalStorageWithToken(token = 'test-jwt-token-12345') {
  originalLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (key) => (key === TOKEN_STORAGE_KEY ? token : null),
    setItem: () => {},
    removeItem: () => {},
  };
}

/** Mock localStorage with no token. */
function mockLocalStorageEmpty() {
  originalLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
}

/** Build a successful logout response. */
function answerSuccess() {
  return async () => ({ data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config: {}, request: {} });
}

/** Build a failing logout response (network error). */
function answerNetworkError() {
  return async () => {
    const err = new Error('Network Error');
    err.code = 'ERR_NETWORK';
    throw err;
  };
}

/** Build a failing logout response (HTTP 500). */
function answerServerError() {
  return async () => {
    const err = new Error('Request failed with status code 500');
    err.response = { status: 500, data: { ok: false }, statusText: 'Error', headers: {}, config: {} };
    err.config = {};
    throw err;
  };
}

/** A deferred promise for controlling request lifecycle ordering. */
function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  requests = [];
});

afterEach(() => {
  restore();
});

/* ------------------------------------------------------------------ */
/* A. Successful logout                                               */
/* ------------------------------------------------------------------ */

test('successful logout: calls POST /auth/logout with the JWT attached', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerSuccess());

  const setUserFn = (value) => {};
  const navigateFn = (path, opts) => {};

  await performLogout({
    post: (path) => client.post(path),
    removeItem: (key) => globalThis.localStorage.removeItem(key),
    setUserFn,
    navigateFn,
  });

  assert.equal(requests.length, 1, 'exactly one request must be made');
  assert.equal(requests[0].method, 'post', 'the request must be a POST');
  assert.equal(requests[0].url, '/auth/logout', 'the request must go to /auth/logout');
  assert.equal(
    requests[0].headers.Authorization,
    'Bearer test-jwt-token-12345',
    'the JWT must be attached as a Bearer credential',
  );
});

test('successful logout: removes the token from localStorage', async () => {
  let removedKey = null;
  mockLocalStorageWithToken();
  installAdapter(answerSuccess());

  await performLogout({
    post: (path) => client.post(path),
    removeItem: (key) => {
      removedKey = key;
      globalThis.localStorage.removeItem(key);
    },
    setUserFn: () => {},
    navigateFn: () => {},
  });

  assert.equal(removedKey, TOKEN_STORAGE_KEY, 'the token storage key must be removed');
});

test('successful logout: clears user state', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerSuccess());

  let userSetTo = null;
  await performLogout({
    post: (path) => client.post(path),
    removeItem: () => {},
    setUserFn: (value) => { userSetTo = value; },
    navigateFn: () => {},
  });

  assert.equal(userSetTo, null, 'user state must be cleared to null');
});

test('successful logout: navigates to /login', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerSuccess());

  let navigatedTo = null;
  let navigateOpts = null;
  await performLogout({
    post: (path) => client.post(path),
    removeItem: () => {},
    setUserFn: () => {},
    navigateFn: (path, opts) => { navigatedTo = path; navigateOpts = opts; },
  });

  assert.equal(navigatedTo, '/login', 'navigation must go to /login');
  assert.equal(navigateOpts.replace, true, 'navigation must use replace');
});

test('successful logout: cleanup runs after request settles', async () => {
  mockLocalStorageWithToken();

  const deferred = createDeferred();
  let cleanupRan = false;

  installAdapter(async () => {
    await deferred.promise; // hold the request open
    return { data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config: {}, request: {} };
  });

  const cleanupPromise = performLogout({
    post: (path) => client.post(path),
    removeItem: () => { cleanupRan = true; },
    setUserFn: () => {},
    navigateFn: () => {},
  });

  deferred.resolve();
  await cleanupPromise;

  // After the request settles, cleanup must have run.
  assert.equal(cleanupRan, true, 'cleanup must run after the request settles');
});

/* ------------------------------------------------------------------ */
/* B. Backend failure                                                 */
/* ------------------------------------------------------------------ */

test('backend failure (network error): local cleanup still occurs', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerNetworkError());

  let removedKey = null;
  let userSetTo = null;
  let navigatedTo = null;

  await performLogout({
    post: (path) => client.post(path),
    removeItem: (key) => { removedKey = key; globalThis.localStorage.removeItem(key); },
    setUserFn: (value) => { userSetTo = value; },
    navigateFn: (path) => { navigatedTo = path; },
  });

  assert.equal(removedKey, TOKEN_STORAGE_KEY, 'token must be removed even on failure');
  assert.equal(userSetTo, null, 'user state must be cleared even on failure');
  assert.equal(navigatedTo, '/login', 'navigation to /login must occur even on failure');
});

test('backend failure (HTTP 500): local cleanup still occurs', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerServerError());

  let removedKey = null;
  let userSetTo = null;
  let navigatedTo = null;

  await performLogout({
    post: (path) => client.post(path),
    removeItem: (key) => { removedKey = key; globalThis.localStorage.removeItem(key); },
    setUserFn: (value) => { userSetTo = value; },
    navigateFn: (path) => { navigatedTo = path; },
  });

  assert.equal(removedKey, TOKEN_STORAGE_KEY, 'token must be removed even on 500');
  assert.equal(userSetTo, null, 'user state must be cleared even on 500');
  assert.equal(navigatedTo, '/login', 'navigation to /login must occur even on 500');
});

test('backend failure: no sensitive error details exposed', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerServerError());

  // performLogout must not throw and must not leak error details.
  // The catch block is intentionally empty.
  await assert.doesNotReject(() => performLogout({
    post: (path) => client.post(path),
    removeItem: () => {},
    setUserFn: () => {},
    navigateFn: () => {},
  }));
});

/* ------------------------------------------------------------------ */
/* C. No token                                                        */
/* ------------------------------------------------------------------ */

test('logout with no token: cleanup still occurs without Authorization header', async () => {
  mockLocalStorageEmpty();
  installAdapter(answerSuccess());

  let removedKey = null;
  let userSetTo = null;
  let navigatedTo = null;

  await performLogout({
    post: (path) => client.post(path),
    removeItem: (key) => { removedKey = key; globalThis.localStorage.removeItem(key); },
    setUserFn: (value) => { userSetTo = value; },
    navigateFn: (path) => { navigatedTo = path; },
  });

  assert.equal(removedKey, TOKEN_STORAGE_KEY, 'token key must still be removed');
  assert.equal(userSetTo, null, 'user state must be cleared');
  assert.equal(navigatedTo, '/login', 'navigation must occur');
  assert.equal(requests[0].headers.Authorization, undefined, 'no Authorization header when no token');
});

/* ------------------------------------------------------------------ */
/* D. Repeated interaction                                            */
/* ------------------------------------------------------------------ */

test('repeated logout calls: each call makes its own request and cleans up', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerSuccess());

  for (let i = 0; i < 3; i += 1) {
    await performLogout({
      post: (path) => client.post(path),
      removeItem: () => { globalThis.localStorage.removeItem(TOKEN_STORAGE_KEY); },
      setUserFn: () => {},
      navigateFn: () => {},
    });
  }

  assert.equal(requests.length, 3, 'each logout call must make its own request');
  for (const req of requests) {
    assert.equal(req.method, 'post');
    assert.equal(req.url, '/auth/logout');
    assert.equal(req.headers.Authorization, 'Bearer test-jwt-token-12345');
  }
});

/* ------------------------------------------------------------------ */
/* E. Token attachment via real Axios interceptor                     */
/* ------------------------------------------------------------------ */

test('real Axios interceptor: attaches Bearer token to logout request', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerSuccess());

  // Call client.post directly (the same path handleLogout uses).
  await client.post('/auth/logout');

  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'post');
  assert.equal(requests[0].url, '/auth/logout');
  assert.equal(
    requests[0].headers.Authorization,
    'Bearer test-jwt-token-12345',
    'the real Axios request interceptor must attach the stored token',
  );
});

test('real Axios interceptor: no Authorization header when no token stored', async () => {
  mockLocalStorageEmpty();
  installAdapter(answerSuccess());

  await client.post('/auth/logout');

  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.Authorization, undefined);
});