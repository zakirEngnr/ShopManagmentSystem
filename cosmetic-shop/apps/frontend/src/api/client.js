import axios from 'axios';

// Storage key for the Bearer token issued by the backend.
// The backend authenticates via Authorization: Bearer <token> (not HttpOnly cookies).
export const TOKEN_STORAGE_KEY = 'cosmetic-shop-token';

const getToken = () => {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

const client = axios.create({
  baseURL: '/api',
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

// Attach the stored Bearer token to outgoing requests.
// Multipart uploads must not keep the default JSON Content-Type, or the
// browser will send FormData as a plain JSON object and the server will not
// receive the uploaded file.
client.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  if (config.data instanceof FormData) {
    delete config.headers['Content-Type'];
    delete config.headers['content-type'];
  }

  return config;
});

// ---------------------------------------------------------------------------
// Session-expiration coordination on HTTP 401.
//
// The response interceptor below detects when the server rejects the current
// session (401 Unauthorized) and invokes a handler registered by the
// application (App.jsx). The handler performs local session cleanup — token
// removal, user-state clear, navigation to /login — without the interceptor
// ever calling React hooks directly.
//
// Session expiration is idempotent: concurrent 401 responses trigger the
// handler once. The login and logout endpoints are excluded so a failed
// login or a 401 on logout never starts a recursive session-expiration loop.
// HTTP 403 (forbidden but authenticated) and all other statuses pass through
// unchanged so callers keep handling their own errors.
// ---------------------------------------------------------------------------

/**
 * Handler invoked when the server rejects the session with HTTP 401.
 * Registered by the application via setSessionExpirationHandler().
 * @type {Function|null}
 */
let sessionExpirationHandler = null;

/**
 * Guards against multiple concurrent 401 responses triggering session
 * expiration more than once per active session.
 * @type {boolean}
 */
let isSessionExpiring = false;

/**
 * Register a handler that is invoked when the server rejects the current
 * session with HTTP 401. The handler receives no arguments and performs
 * local session cleanup (token removal, state clear, navigation). It is
 * invoked at most once per active session.
 *
 * Registering a handler is NOT a session event. The application re-registers
 * it whenever the router changes, and a guard that was reset by every
 * registration would never hold for a whole session: the first 401 of an
 * expired session would be followed by another one that expired it again.
 *
 * @param {Function|null} handler - The session-expiration handler, or null
 *   to unregister (e.g. on component unmount).
 */
export function setSessionExpirationHandler(handler) {
  sessionExpirationHandler = handler;
}

/**
 * Re-arm the session-expiration guard.
 *
 * This is the ONE operation that resets the guard, and the application calls
 * it exactly where a session is established: after a successful login and
 * after a successful session validation (`GET /auth/me`). A 401 that arrives
 * in the new session expires it again.
 *
 * An arbitrary successful request does NOT re-arm the guard, and a failed
 * login does NOT either.
 */
export function rearmSessionExpiration() {
  isSessionExpiring = false;
}

/**
 * Invoke the registered session-expiration handler exactly once. Safe to
 * call concurrently; subsequent calls after the first are no-ops until the
 * session is re-armed.
 */
function expireSession() {
  if (isSessionExpiring) return;

  // Without a handler there is nothing to clean up, so the guard must NOT be
  // consumed: a later 401 would be suppressed and the session would never
  // expire.
  if (typeof sessionExpirationHandler !== 'function') return;

  isSessionExpiring = true;
  sessionExpirationHandler();
}

client.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const url = String(error?.config?.url ?? '');

    // HTTP 401: the server rejected the current session. Clear local session
    // state unless this is the login or logout endpoint itself, to avoid
    // recursive expiration on a failed login or on logout. The URL may carry
    // the baseURL prefix (e.g. /api/auth/login) so match on the path suffix.
    if (status === 401) {
      const path = url.split('?')[0];
      const isAuthEndpoint =
        path.endsWith('/auth/login') || path.endsWith('/auth/logout');
      if (!isAuthEndpoint) {
        expireSession();
      }
    }

    // HTTP 403: forbidden but authenticated — do not clear the session.
    // All other statuses (400, 404, 409, 422, 429, 500, network errors,
    // etc.) pass through untouched so callers handle their own errors.
    return Promise.reject(error);
  }
);

// ---------------------------------------------------------------------------
// Session synchronization across the tabs of this origin.
//
// The browser fires a `storage` event in every OTHER same-origin document
// when localStorage changes. The JWT is the only credential the application
// stores, so two changes carry meaning:
//
//   * the token was REMOVED - another tab logged out, or its session expired.
//     The session is over in this tab as well, so the SAME expiration path
//     runs: the local state is cleared and the user goes to /login. No
//     logout request is made - the session is already over on the server -
//     and no storage write happens, so the event is not rebroadcast.
//
//   * the token was REPLACED - another tab logged in. The event is NOT proof
//     of authentication, so the session is validated through the
//     authenticated endpoint before it is adopted.
//
// The event never fires in the document that performed the change, so a tab
// never receives its own event. The value carried by the event is never
// read: only the fact that the token is gone is used.
// ---------------------------------------------------------------------------

/**
 * Handler invoked when ANOTHER tab established a new session.
 * Registered by the application via setSessionSyncHandler().
 * @type {Function|null}
 */
let sessionSyncHandler = null;

/**
 * Register the handler that adopts a session established in another tab.
 *
 * The handler receives no arguments. It must validate the session through
 * the authenticated endpoint: a storage event is a notification, not a proof
 * of authentication.
 *
 * @param {Function|null} handler - The handler, or null to unregister.
 */
export function setSessionSyncHandler(handler) {
  sessionSyncHandler = handler;
}

/**
 * React to a session change in another tab.
 *
 * @param {object} event - The `storage` event of the browser.
 */
function handleStorageEvent(event) {
  if (!event) return;

  // Only the token matters. A `key` of null means the whole storage was
  // cleared, which removes the token too.
  if (event.key !== null && event.key !== TOKEN_STORAGE_KEY) return;

  if (event.newValue === null) {
    // Another tab ended the session. The token must really be gone: a newer
    // token may already have replaced it, and that session is the live one.
    if (getToken() !== null) return;

    // The same path a 401 takes, so the expiration guard keeps the cleanup
    // to once per session.
    expireSession();
    return;
  }

  // Another tab stored a new token. The event is NOT proof of
  // authentication: the session is validated before it is adopted.
  if (typeof sessionSyncHandler === 'function') sessionSyncHandler();
}

/**
 * Listen for session changes in the other tabs of this origin.
 *
 * @returns {Function} The function that removes the listener again.
 */
export function installSessionSync() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }

  window.addEventListener('storage', handleStorageEvent);
  return () => window.removeEventListener('storage', handleStorageEvent);
}

client.setSessionExpirationHandler = setSessionExpirationHandler;
client.rearmSessionExpiration = rearmSessionExpiration;
client.setSessionSyncHandler = setSessionSyncHandler;
client.installSessionSync = installSessionSync;

export default client;
