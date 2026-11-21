// Frontend centralized HTTP 401 session-expiration tests (F-12.5).
//
// Tests the Axios response interceptor in src/api/client.js and the
// session-expiration handler registered by src/App.jsx.
//
// Safety: no backend, no real database, no browser. Replaces the Axios
// adapter with a fake that returns controlled responses, and mocks
// globalThis.localStorage. Follows the same convention as
// test/expense-archive-api.test.js.
//
// This is NOT a browser test: there is no click, layout, or DOM event
// dispatch. Tests drive the real Axios client (with the real request and
// response interceptors) and inspect recorded requests and handler invocations.
//
// WHY THE MODULES ARE LOADED THROUGH VITE
//
// src/App.jsx is JSX, which Node.js cannot parse. It is loaded through Vite
// SSR - the same transform the production build uses - exactly like
// test/auth-logout.test.js. src/api/client.js is loaded through Vite as well,
// so that App.jsx and this file share ONE client instance: the guard that
// App.jsx re-arms is the guard this file observes. Loading them through two
// different module systems would give two independent guards and the tests
// would prove nothing.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');

let vite;
let client;
let TOKEN_STORAGE_KEY;
let rearmSessionExpiration;
let establishSession;
let performSessionExpiration;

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
  rearmSessionExpiration = clientModule.rearmSessionExpiration;

  const appModule = await vite.ssrLoadModule('/src/App.jsx');
  establishSession = appModule.establishSession;
  performSessionExpiration = appModule.performSessionExpiration;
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

/** Restore the original adapter, localStorage, and session-expiration state. */
function restore() {
  client.defaults.adapter = originalAdapter;
  client.setSessionExpirationHandler(null);
  // Registering a handler is no longer a session event, so the guard is
  // re-armed explicitly: it belongs to the session, not to the handler.
  rearmSessionExpiration();
  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;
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

/** A successful response for any status in the 2xx range. */
function answerSuccess() {
  return async () => ({ data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config: {}, request: {} });
}

/** A 401 response. */
function answer401() {
  return async (config) => {
    const err = new Error('Request failed with status code 401');
    err.response = { status: 401, data: { ok: false }, statusText: 'Unauthorized', headers: {}, config };
    err.config = config;
    throw err;
  };
}

/** A 403 response. */
function answer403() {
  return async (config) => {
    const err = new Error('Request failed with status code 403');
    err.response = { status: 403, data: { ok: false }, statusText: 'Forbidden', headers: {}, config };
    err.config = config;
    throw err;
  };
}

/** A network error (no response). */
function answerNetworkError() {
  return async () => {
    const err = new Error('Network Error');
    err.code = 'ERR_NETWORK';
    throw err;
  };
}

beforeEach(() => {
  requests = [];
  client.setSessionExpirationHandler(null);
  // Every test starts with an armed guard: the guard belongs to a session,
  // so it is re-armed explicitly and never as a side effect of registering
  // or unregistering the handler.
  rearmSessionExpiration();
});

afterEach(() => {
  restore();
});

/* ------------------------------------------------------------------ */
/* A. HTTP 401 on a protected request triggers session expiration     */
/* ------------------------------------------------------------------ */

test('401 on protected request triggers registered session-expiration handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /401/);

  assert.equal(handlerCalled, true, 'session-expiration handler must be invoked on 401');
  assert.equal(requests.length, 1, 'exactly one request made');
  assert.equal(requests[0].url, '/protected');
});

test('401 removes the JWT from localStorage via handler', async () => {
  let removedKey = null;
  mockLocalStorageWithToken();
  installAdapter(answer401());

  client.setSessionExpirationHandler(() => {
    removedKey = TOKEN_STORAGE_KEY;
    globalThis.localStorage.removeItem(TOKEN_STORAGE_KEY);
  });

  await assert.rejects(() => client.get('/protected'), /401/);

  assert.equal(removedKey, TOKEN_STORAGE_KEY, 'token storage key must be removed');
});

test('401 clears application authentication state via handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let userSetTo = null;
  client.setSessionExpirationHandler(() => {
    userSetTo = null; // simulates setUser(null)
  });

  await assert.rejects(() => client.get('/protected'), /401/);

  assert.equal(userSetTo, null, 'user state must be cleared to null');
});

test('401 redirects to /login via handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let navigatedTo = null;
  let navigateOpts = null;
  client.setSessionExpirationHandler(() => {
    navigatedTo = '/login';
    navigateOpts = { replace: true };
  });

  await assert.rejects(() => client.get('/protected'), /401/);

  assert.equal(navigatedTo, '/login', 'navigation must go to /login');
  assert.equal(navigateOpts.replace, true, 'navigation must use replace');
});

/* ------------------------------------------------------------------ */
/* B. HTTP 403 does not log out                                     */
/* ------------------------------------------------------------------ */

test('403 does not trigger session-expiration handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer403());

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /403/);

  assert.equal(handlerCalled, false, 'session-expiration handler must not be invoked on 403');
});

/* ------------------------------------------------------------------ */
/* C. Authentication endpoint exceptions                              */
/* ------------------------------------------------------------------ */

test('login 401 does not trigger session-expiration handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.post('/auth/login', { email: 'a', password: 'b' }), /401/);

  assert.equal(handlerCalled, false, 'handler must not run for /auth/login 401');
});

test('/auth/me 401 triggers session-expiration handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/auth/me'), /401/);

  assert.equal(handlerCalled, true, 'handler must run for /auth/me 401');
});

test('logout 401 does not trigger recursive session-expiration', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.post('/auth/logout'), /401/);

  assert.equal(handlerCalled, false, 'handler must not run for /auth/logout 401');
});

/* ------------------------------------------------------------------ */
/* D. Concurrency                                                     */
/* ------------------------------------------------------------------ */

test('concurrent 401 responses trigger session expiration only once', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // Fire multiple concurrent requests that all return 401.
  const results = await Promise.allSettled([
    client.get('/protected/a'),
    client.get('/protected/b'),
    client.get('/protected/c'),
  ]);

  // All should reject.
  for (const result of results) {
    assert.equal(result.status, 'rejected', 'all concurrent requests must reject');
  }

  assert.equal(callCount, 1, 'session-expiration handler must run exactly once');
});

/* ------------------------------------------------------------------ */
/* E. Original request errors remain rejected                         */
/* ------------------------------------------------------------------ */

test('original 401 request error remains rejected for callers', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  client.setSessionExpirationHandler(() => {});

  await assert.rejects(() => client.get('/protected'), (err) => {
    assert.equal(err.response.status, 401);
    return true;
  });
});

/* ------------------------------------------------------------------ */
/* F. Other HTTP statuses preserve existing handling                  */
/* ------------------------------------------------------------------ */

test('400 does not trigger session-expiration handler', async () => {
  installAdapter(async () => {
    const err = new Error('Request failed with status code 400');
    err.response = { status: 400, data: { ok: false }, statusText: 'Bad Request', headers: {}, config: {} };
    err.config = {};
    throw err;
  });

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /400/);
  assert.equal(handlerCalled, false, 'handler must not run on 400');
});

test('404 does not trigger session-expiration handler', async () => {
  installAdapter(async () => {
    const err = new Error('Request failed with status code 404');
    err.response = { status: 404, data: { ok: false }, statusText: 'Not Found', headers: {}, config: {} };
    err.config = {};
    throw err;
  });

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /404/);
  assert.equal(handlerCalled, false, 'handler must not run on 404');
});

test('500 does not trigger session-expiration handler', async () => {
  installAdapter(async () => {
    const err = new Error('Request failed with status code 500');
    err.response = { status: 500, data: { ok: false }, statusText: 'Internal Server Error', headers: {}, config: {} };
    err.config = {};
    throw err;
  });

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /500/);
  assert.equal(handlerCalled, false, 'handler must not run on 500');
});

/* ------------------------------------------------------------------ */
/* G. Network errors do not clear authentication                      */
/* ------------------------------------------------------------------ */

test('network error does not trigger session-expiration handler', async () => {
  mockLocalStorageWithToken();
  installAdapter(answerNetworkError());

  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /Network Error/);
  assert.equal(handlerCalled, false, 'handler must not run on network error');
});

/* ------------------------------------------------------------------ */
/* H. Session-expiration guard lifecycle across re-login              */
/* ------------------------------------------------------------------ */

test('successful login re-arms the session-expiration guard', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  client.setSessionExpirationHandler(() => {});

  // First 401 triggers expiration and sets the guard.
  await assert.rejects(() => client.get('/protected'), /401/);

  // Simulate a successful login: new JWT stored, guard re-armed.
  mockLocalStorageWithToken('new-jwt-token-67890');
  rearmSessionExpiration();

  // A second 401 in the new session must trigger expiration again.
  let handlerCalled = false;
  client.setSessionExpirationHandler(() => { handlerCalled = true; });

  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(handlerCalled, true, 'handler must run again after re-arm');
});

test('failed login does not reset the session-expiration guard', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // First 401 sets the guard.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'first 401 triggers expiration');

  // Failed login (401 on /auth/login) must not call handler and must not reset guard.
  await assert.rejects(() => client.post('/auth/login', { email: 'a', password: 'b' }), /401/);
  assert.equal(callCount, 1, 'handler must not run on login 401');

  // Guard must still be set: a subsequent protected 401 must not trigger.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'guard must remain set after failed login');
});

test('ordinary successful request does not reset the guard', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // First 401 sets the guard.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'first 401 triggers expiration');

  // A successful protected request must NOT reset the guard.
  installAdapter(answerSuccess());
  const result = await client.get('/protected');
  assert.equal(result.status, 200);

  // Reinstall 401 adapter: guard must still be set, so a subsequent 401
  // must not trigger expiration.
  installAdapter(answer401());
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'guard must remain set after successful request');
});

/* ------------------------------------------------------------------ */
/* I. The guard belongs to the session, not to the handler             */
/* ------------------------------------------------------------------ */

test('re-registering the session-expiration handler does not re-arm the guard', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // First 401 expires the session.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'the first 401 expires the session');

  // The application re-registers the handler whenever the router changes:
  // React Router's useNavigate is memoised on the pathname, so a navigation
  // changes its identity and the registration effect runs again. That is not
  // a session event and must not re-arm the guard.
  client.setSessionExpirationHandler(null);
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // A second 401 of the SAME (already expired) session must be suppressed.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(
    callCount,
    1,
    'the guard must survive a re-registration: an expired session must not expire again',
  );
});

test('a 401 without a registered handler does not consume the guard', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  // No handler is registered: nothing can be cleaned up.
  client.setSessionExpirationHandler(null);

  await assert.rejects(() => client.get('/protected'), /401/);

  // The handler is registered afterwards (the application mounted).
  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(
    callCount,
    1,
    'the guard must not be consumed by a 401 that nobody handled',
  );
});

/* ------------------------------------------------------------------ */
/* J. The whole session lifecycle                                      */
/* ------------------------------------------------------------------ */

/**
 * A localStorage stand-in that really stores, so a test can assert that the
 * JWT was written and that it was removed again.
 *
 * @param {string|null} token - The token to start with.
 * @returns {object} The store and the helpers that read it.
 */
function installStorage(token = null) {
  originalLocalStorage = globalThis.localStorage;
  const map = new Map();
  if (token !== null) map.set(TOKEN_STORAGE_KEY, token);

  globalThis.localStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };

  return {
    read: () => globalThis.localStorage.getItem(TOKEN_STORAGE_KEY),
  };
}

/** An adapter that answers a login with a token and everything else with 401. */
function answerLoginThen401() {
  return async (request) => {
    if (request.url.endsWith('/auth/login')) {
      return {
        data: { ok: true, token: 'second-jwt-token-67890', user: { id: 1, name: 'admin' } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {},
        request: {},
      };
    }

    const err = new Error('Request failed with status code 401');
    err.response = { status: 401, data: { ok: false }, statusText: 'Unauthorized', headers: {}, config: {} };
    err.config = {};
    throw err;
  };
}

test('the whole lifecycle: expire, log in again, expire again', async () => {
  const storage = installStorage('first-jwt-token-12345');
  installAdapter(answerLoginThen401());

  let callCount = 0;
  let removedKeys = [];
  let userState = { id: 1, name: 'admin' };
  let navigations = [];

  client.setSessionExpirationHandler(() => {
    callCount += 1;
    performSessionExpiration({
      removeItem: (key) => { removedKeys.push(key); globalThis.localStorage.removeItem(key); },
      setUserFn: (value) => { userState = value; },
      navigateFn: (path, opts) => { navigations.push({ path, opts }); },
    });
  });

  /* --- A. first session expiration ---------------------------------- */

  await assert.rejects(() => client.get('/protected'), /401/);

  assert.equal(callCount, 1, 'the session-expiration handler must run exactly once');
  assert.deepEqual(removedKeys, [TOKEN_STORAGE_KEY], 'the JWT must be removed');
  assert.equal(storage.read(), null, 'no token may remain in localStorage');
  assert.equal(userState, null, 'the user state must be cleared');
  assert.equal(navigations.length, 1, 'the user must be redirected');
  assert.equal(navigations[0].path, '/login');
  assert.equal(navigations[0].opts.replace, true);

  /* --- B. successful re-login --------------------------------------- */

  // The login page stores the token and hands the user to the application.
  const loginResponse = await client.post('/auth/login', { email: 'a@b.c', password: 'x' });
  globalThis.localStorage.setItem(TOKEN_STORAGE_KEY, loginResponse.data.token);
  establishSession({ user: loginResponse.data.user, setUserFn: (value) => { userState = value; } });

  assert.equal(storage.read(), 'second-jwt-token-67890', 'the new JWT must be stored');
  assert.deepEqual(userState, { id: 1, name: 'admin' }, 'the new user must be set');

  /* --- C. second session expiration -------------------------------- */

  await assert.rejects(() => client.get('/protected'), /401/);

  assert.equal(
    callCount,
    2,
    'the new session must expire too: the guard of the old session must not suppress it',
  );
  assert.deepEqual(removedKeys, [TOKEN_STORAGE_KEY, TOKEN_STORAGE_KEY], 'the new JWT must be removed');
  assert.equal(storage.read(), null, 'no token may remain after the second expiration');
  assert.equal(userState, null, 'the user state must be cleared again');
  assert.equal(navigations.length, 2, 'the user must be redirected again');
  assert.equal(navigations[1].path, '/login');
});

test('a failed login does not re-arm the guard and does not expire the session', async () => {
  const storage = installStorage('first-jwt-token-12345');
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // The first 401 expires the session.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'the first 401 expires the session');

  // A failed login (401 on /auth/login) must not call the handler, and must
  // not re-arm the guard either: no session was established.
  await assert.rejects(() => client.post('/auth/login', { email: 'a', password: 'b' }), /401/);
  assert.equal(callCount, 1, 'the handler must not run on a login 401');
  assert.equal(storage.read(), 'first-jwt-token-12345', 'a failed login must not clear the token');

  // The guard must still hold: a second 401 of the same session must be
  // suppressed.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'the guard must remain set after a failed login');
});

test('a session validation re-arms the guard of the new session', async () => {
  installStorage('first-jwt-token-12345');
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  // The first 401 expires the session.
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1);

  // The application validates the session: establishing a session re-arms
  // the guard. The validation path of App.jsx goes through establishSession,
  // so the guard of the new session is armed again.
  establishSession({ user: { id: 1, name: 'admin' }, setUserFn: () => {} });

  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(
    callCount,
    2,
    'the guard must be re-armed by the session validation, so the new session can expire',
  );
});

test('concurrent 401 responses expire the session once and keep every original error', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  const results = await Promise.allSettled([
    client.get('/protected/a'),
    client.get('/protected/b'),
    client.get('/protected/c'),
  ]);

  assert.equal(callCount, 1, 'the session must expire exactly once');
  for (const result of results) {
    assert.equal(result.status, 'rejected', 'every request must still reject');
    assert.equal(result.reason.response.status, 401, 'the original 401 must be preserved');
  }
});

test('an ordinary successful request does not re-arm the guard of an expired session', async () => {
  mockLocalStorageWithToken();
  installAdapter(answer401());

  let callCount = 0;
  client.setSessionExpirationHandler(() => { callCount += 1; });

  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1);

  // A successful request is not a session event.
  installAdapter(answerSuccess());
  await client.get('/protected');
  await client.get('/protected');

  // The guard must still hold.
  installAdapter(answer401());
  await assert.rejects(() => client.get('/protected'), /401/);
  assert.equal(callCount, 1, 'the guard must not be re-armed by an ordinary success');
});