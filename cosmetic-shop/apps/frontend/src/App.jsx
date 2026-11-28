import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useCallback, useEffect, useState } from 'react';
import client, { TOKEN_STORAGE_KEY } from './api/client';
import AppLayout from './layouts/AppLayout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import POS from './pages/POS';
import SalesHistory from './pages/SalesHistory';
import SaleDetail from './pages/SaleDetail';
import ReceiptPage from './pages/ReceiptPage';
import Products from './pages/Products';
import Reports from './pages/Reports';
import Expenses from './pages/Expenses';
import Customers from './pages/Customers';
import CustomerLedger from './pages/CustomerLedger';
import OutstandingCustomers from './pages/OutstandingCustomers';
import Suppliers from './pages/Suppliers';
import Purchases from './pages/Purchases';
import Settings from './pages/Settings';

const THEME_STORAGE_KEY = 'eshal-theme';

/**
 * Establish an authenticated session.
 *
 * Called after a successful login and after a successful session validation
 * (`GET /auth/me`). Both are the same event as far as the session-expiration
 * guard is concerned: a NEW session begins, so the guard of the previous
 * session is re-armed and a 401 in the new session expires it again.
 *
 * This is the only place where the guard is re-armed. It is deliberately not
 * tied to "some request succeeded": an ordinary successful request must not
 * re-arm it, and a failed login must not either.
 *
 * @param {object} params
 * @param {object} params.user - The authenticated user.
 * @param {Function} params.setUserFn - Function that sets the current user
 *   state (React setState).
 */
export function establishSession({ user, setUserFn }) {
  client.rearmSessionExpiration();
  setUserFn(user);
}

/**
 * Clear the local session after the server rejected it with HTTP 401.
 *
 * The API client invokes the session-expiration handler at most once per
 * session, so this cleanup runs exactly once for an expired session.
 *
 * @param {object} params
 * @param {Function} params.removeItem - Function that removes a localStorage
 *   key (the real localStorage.removeItem).
 * @param {Function} params.setUserFn - Function that sets the current user
 *   state (React setState).
 * @param {Function} params.navigateFn - Function that navigates to a route
 *   (React Router navigate).
 */
export function performSessionExpiration({ removeItem, setUserFn, navigateFn }) {
  removeItem(TOKEN_STORAGE_KEY);
  setUserFn(null);
  navigateFn('/login', { replace: true });
}

/**
 * Validate a session that was established in ANOTHER tab and adopt it.
 *
 * A `storage` event is a notification, not a proof of authentication: the
 * new session is validated through the authenticated endpoint before it is
 * adopted. A session that cannot be validated leaves this tab
 * unauthenticated - a token is never trusted because another tab reported
 * it.
 *
 * @param {object} params
 * @param {Function} params.requestMe - Resolves with the response of the
 *   authenticated session validation (`GET /auth/me`).
 * @param {Function} params.setUserFn - Function that sets the current user
 *   state (React setState).
 * @returns {Promise<object|null>} The adopted user, or null.
 */
export async function adoptRemoteSession({ requestMe, setUserFn }) {
  try {
    const response = await requestMe();
    establishSession({ user: response.data.user, setUserFn });
    return response.data.user;
  } catch {
    // The session could not be validated: this tab stays unauthenticated.
    // A 401 also expires the session centrally, which clears the token.
    setUserFn(null);
    return null;
  }
}

/**
 * Perform server-side logout invalidation and clean up local authentication
 * state.
 *
 * The backend request is awaited first. Whether it succeeds or fails, local
 * cleanup always runs in the finally block so the user is never left in an
 * apparently-authenticated state because the backend was unavailable.
 *
 * @param {object} params
 * @param {Function} params.post - Function that POSTs to the logout endpoint
 *   and returns a promise (the real Axios client).
 * @param {Function} params.removeItem - Function that removes a localStorage
 *   key (the real localStorage.removeItem).
 * @param {Function} params.setUserFn - Function that sets the current user
 *   state (React setState).
 * @param {Function} params.navigateFn - Function that navigates to a route
 *   (React Router navigate).
 */
export async function performLogout({ post, removeItem, setUserFn, navigateFn }) {
  try {
    await post('/auth/logout');
  } catch {
    // Backend may be unavailable; always clear local state regardless.
  } finally {
    removeItem(TOKEN_STORAGE_KEY);
    setUserFn(null);
    navigateFn('/login', { replace: true });
  }
}

function AppRouter() {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'light';
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (storedTheme === 'dark' || storedTheme === 'light') {
      return storedTheme;
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.title = 'Eshal Cosmetics & Artificial Jewellery';
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  };

  useEffect(() => {
    let mounted = true;

    const validateSession = async () => {
      const token = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (!token) {
        setUser(null);
        setLoading(false);
        return;
      }

      try {
        const response = await client.get('/auth/me');
        if (mounted) {
          // The session is established, so the expiration guard of the
          // previous session is re-armed.
          establishSession({ user: response.data.user, setUserFn: setUser });
        }
      } catch (err) {
        if (mounted) {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          setUser(null);
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    validateSession();
    return () => {
      mounted = false;
    };
  }, []);

  const isAuthenticated = !!user;

  const handleLogin = (authenticatedUser) => {
    establishSession({ user: authenticatedUser, setUserFn: setUser });
  };

  /**
   * Handle an HTTP 401 from a protected API request: the server rejected the
   * current session, so clear local authentication state and redirect to
   * login.
   *
   * The API client calls this at most once per session, so the cleanup runs
   * exactly once even when several requests fail with 401 at the same time.
   */
  const handleSessionExpired = useCallback(() => {
    performSessionExpiration({
      removeItem: (key) => localStorage.removeItem(key),
      setUserFn: setUser,
      navigateFn: navigate,
    });
  }, [setUser, navigate]);

  // Register the session-expiration handler with the API client so a 401
  // from any protected request clears the local session. Unregister on
  // unmount to avoid stale callbacks.
  useEffect(() => {
    client.setSessionExpirationHandler(handleSessionExpired);
    return () => {
      client.setSessionExpirationHandler(null);
    };
  }, [handleSessionExpired]);

  // React to a session change in ANOTHER tab of this origin. The browser
  // fires a `storage` event in every other same-origin document when
  // localStorage changes; the JWT is the only credential the application
  // stores, so its removal (a logout or an expiration elsewhere) and its
  // replacement (a login elsewhere) are the two cross-tab events that
  // matter.
  //
  // A removal ends the session here as well: the API client runs the same
  // expiration path it runs for a 401, so the cleanup happens once and no
  // logout request is sent - the session is already over on the server.
  useEffect(() => {
    client.setSessionSyncHandler(() => {
      void adoptRemoteSession({
        requestMe: () => client.get('/auth/me'),
        setUserFn: setUser,
      });
    });

    const uninstall = client.installSessionSync();
    return () => {
      uninstall();
      client.setSessionSyncHandler(null);
    };
  }, []);

  const handleLogout = async () => {
    await performLogout({
      post: (path) => client.post(path),
      removeItem: (key) => localStorage.removeItem(key),
      setUserFn: setUser,
      navigateFn: navigate,
    });
  };

  if (loading) {
    return null;
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={
          <Login
            isAuthenticated={isAuthenticated}
            onLogin={handleLogin}
            theme={theme}
            onToggleTheme={toggleTheme}
          />
        }
      />
      <Route
        path="/"
        element={
          isAuthenticated ? (
            <AppLayout
              user={user}
              onLogout={handleLogout}
              theme={theme}
              onToggleTheme={toggleTheme}
            />
          ) : (
            <Navigate
              to={`/login?next=${encodeURIComponent(location.pathname)}`}
              replace
            />
          )
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="pos" element={<POS />} />
        <Route path="sales" element={<SalesHistory />} />
        <Route path="sales/:id/receipt" element={<ReceiptPage />} />
        <Route path="sales/:id" element={<SaleDetail />} />
        <Route path="products" element={<Products />} />
        <Route path="customers" element={<Customers />} />
        <Route path="customers/outstanding" element={<OutstandingCustomers />} />
        <Route path="customers/:id" element={<CustomerLedger />} />
        <Route path="suppliers" element={<Suppliers />} />
        <Route path="purchases" element={<Purchases />} />
        <Route path="expenses" element={<Expenses />} />
        <Route path="settings" element={<Settings />} />
        <Route path="reports" element={<Reports />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-slate-500">
      <h2 className="text-xl font-semibold">Not Found</h2>
      <p className="text-sm mt-2">The requested page does not exist.</p>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRouter />
    </BrowserRouter>
  );
}
