
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHarness, textOf } from './support/reactHarness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');

let vite;
let CustomerLedgerPage;
let client;
let invalidation;
let resetSharedIdempotencyStore;
let contexts;

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  // Everything the page touches is loaded through Vite, so the component, the
  // API helpers, the Axios client, the invalidation store and the money
  // operation hook are all the SAME module instances the page uses.
  CustomerLedgerPage = (await vite.ssrLoadModule('/src/pages/CustomerLedger.jsx')).default;
  client = (await vite.ssrLoadModule('/src/api/client.js')).default;
  invalidation = await vite.ssrLoadModule('/src/dataInvalidation.js');
  ({ resetSharedIdempotencyStore } = await vite.ssrLoadModule('/src/hooks/useMoneyOperation.js'));

  const router = await import('react-router-dom');
  contexts = {
    Route: router.UNSAFE_RouteContext,
    Navigation: router.UNSAFE_NavigationContext,
    Location: router.UNSAFE_LocationContext,
    DataRouter: router.UNSAFE_DataRouterContext,
  };
});

after(async () => {
  if (client) client.defaults.adapter = undefined;
  if (vite) await vite.close();
});

beforeEach(() => {
  // Every test starts from a clean invalidation store, a clean idempotency
  // store and disposable storage. Nothing survives between tests.
  invalidation.__resetForTests();
  resetSharedIdempotencyStore();
  installStorage();
});

/** A sessionStorage/localStorage stand-in. Nothing leaves the process. */
function installStorage() {
  const make = () => {
    const map = new Map();
    return {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => { map.set(key, String(value)); },
      removeItem: (key) => { map.delete(key); },
      clear: () => { map.clear(); },
    };
  };
  Object.defineProperty(globalThis, 'sessionStorage', { value: make(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: make(), configurable: true, writable: true });
}

/* ------------------------------------------------------------------ */
/* The fake backend                                                    */
/* ------------------------------------------------------------------ */

/** An Axios-shaped success response. */
function ok(config, data, status = 200) {
  return { data, status, statusText: 'OK', headers: {}, config, request: {} };
}

/** An Axios-shaped rejection for a status outside 2xx. */
function fail(config, status, message) {
  const error = new Error(`Request failed with status code ${status}`);
  error.response = {
    status,
    data: { ok: false, error: { message } },
    statusText: 'Error',
    headers: {},
    config,
  };
  error.config = config;
  return error;
}

/**
 * Install a fake backend on the REAL Axios client.
 *
 * The behaviour mirrors the real backend: a payment reduces the balance and
 * adds a PAYMENT row at the top of the ledger, and the customer row and the
 * ledger are both read fresh on every GET.
 *
 * `state.holdCustomerGets` makes `GET /customers/:id` answer through a held
 * promise, so the tests can control the order of two answers.
 * `state.failCustomerGetOnce` makes the next customer GET fail.
 */
function installBackend() {
  const state = {
    customers: new Map([
      [1, { id: 1, name: 'Ali Khan', phone: '0300', type: 'BUSINESS', balance: 1000 }],
      [2, { id: 2, name: 'Bilal Ahmed', phone: '0311', type: 'BUSINESS', balance: 500 }],
    ]),
    ledgers: new Map([
      [1, [{
        id: 10,
        customerId: 1,
        type: 'SALE',
        amount: 1000,
        description: 'Credit sale',
        saleId: 5,
        createdAt: '2026-01-02T00:00:00.000Z',
      }]],
      [2, [{
        id: 20,
        customerId: 2,
        type: 'SALE',
        amount: 500,
        description: 'Credit sale',
        saleId: 6,
        createdAt: '2026-01-02T00:00:00.000Z',
      }]],
    ]),
    requests: [],
    held: new Map(),
    holdCustomerGets: false,
    failCustomerGetOnce: false,
    nextTransactionId: 100,
  };

  client.defaults.adapter = async (config) => {
    const method = String(config.method ?? 'get').toUpperCase();
    const url = String(config.url ?? '');
    state.requests.push({ method, url });

    // GET /customers/:id — the request that was never repeated before the fix.
    if (method === 'GET' && /^\/customers\/\d+$/.test(url)) {
      const id = Number(url.split('/')[2]);
      if (state.failCustomerGetOnce) {
        state.failCustomerGetOnce = false;
        throw fail(config, 500, 'Internal server error');
      }
      const answer = () => ok(config, { ok: true, customer: { ...state.customers.get(id) } });
      if (!state.holdCustomerGets) return answer();
      return new Promise((resolve) => {
        const list = state.held.get(id) ?? [];
        list.push(() => resolve(answer()));
        state.held.set(id, list);
      });
    }

    // GET /customers/:id/ledger?page=&limit=
    if (method === 'GET' && /^\/customers\/\d+\/ledger\?/.test(url)) {
      const id = Number(url.split('/')[2]);
      const rows = state.ledgers.get(id) ?? [];
      const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      return ok(config, {
        ok: true,
        transactions: rows.map((row) => ({ ...row })),
        total: rows.length,
        page: Number(params.get('page') ?? 1),
        limit: Number(params.get('limit') ?? 50),
        totalPages: 1,
      });
    }

    // POST /customers/:id/payment
    if (method === 'POST' && /^\/customers\/\d+\/payment$/.test(url)) {
      const id = Number(url.split('/')[2]);
      const body = JSON.parse(config.data);
      const customer = state.customers.get(id);
      customer.balance = Math.round((customer.balance - Number(body.amount)) * 100) / 100;
      const transaction = {
        id: state.nextTransactionId++,
        customerId: id,
        type: 'PAYMENT',
        amount: Number(body.amount),
        description: body.description ?? null,
        createdAt: '2026-01-03T00:00:00.000Z',
      };
      state.ledgers.set(id, [transaction, ...(state.ledgers.get(id) ?? [])]);
      return ok(config, {
        ok: true,
        transaction: { ...transaction },
        customer: { ...customer },
      });
    }

    throw fail(config, 404, `Route not found: ${method} ${url}`);
  };

  return {
    state,
    count(method, url) {
      return state.requests.filter((request) => request.method === method && request.url === url).length;
    },
    ledgerGets(id) {
      return state.requests.filter(
        (request) => request.method === 'GET' && request.url.startsWith(`/customers/${id}/ledger?`),
      ).length;
    },
    releaseCustomerGet(id) {
      const list = state.held.get(Number(id)) ?? [];
      const next = list.shift();
      assert.ok(next, `no held GET /customers/${id} to release`);
      next();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Mounting the real page                                              */
/* ------------------------------------------------------------------ */

/**
 * Mount the real page on the real harness, with the router contexts it reads.
 *
 * The route object is returned so a test can change the `:id` of the page
 * (a navigation to another customer) and force one render.
 */
function mountLedger(id = 1) {
  const route = {
    isDataRoute: false,
    matches: [{
      params: { id: String(id) },
      pathname: `/customers/${id}`,
      pathnameBase: `/customers/${id}`,
      route: {},
    }],
  };
  const navigation = {
    basename: '/',
    navigator: { go() {}, push() {}, replace() {}, createHref() { return '/'; } },
    static: false,
  };
  const location = {
    location: { pathname: `/customers/${id}`, search: '', hash: '', state: null, key: 'default' },
    navigationType: 'POP',
  };

  const harness = createHarness(CustomerLedgerPage, {}, {
    contexts: new Map([
      [contexts.Route, route],
      [contexts.Navigation, navigation],
      [contexts.Location, location],
      [contexts.DataRouter, null],
    ]),
  });

  return { harness, route };
}

/** The button whose only text is `text`. */
function button(harness, text) {
  const found = harness.findByText((value) => value.trim() === text, 'button');
  assert.ok(found.length > 0, `no button labelled "${text}"`);
  return found[0];
}

/** Click a button and let the resulting promises settle. */
async function click(harness, element) {
  assert.equal(typeof element.props.onClick, 'function', 'the button must have an onClick handler');
  element.props.onClick();
  harness.flush();
  await harness.settle();
}

/** The value of the `Current Udhaar` hero, as text. */
function heroBalance(text) {
  const match = /Current Udhaar\s*(Rs\.\s*[\d,.]+)/.exec(text);
  return match ? match[1] : null;
}

/** Fill the payment form of the open modal and submit it. */
async function recordPayment(harness, amount) {
  await click(harness, button(harness, 'Record Payment'));

  const amountInput = harness.collect().find(
    (element) => element.type === 'input' && element.props.type === 'number',
  );
  assert.ok(amountInput, 'the payment amount field must exist');
  amountInput.props.onChange({ target: { value: String(amount) } });
  harness.flush();
  await harness.settle();

  const form = harness.collect().find((element) => element.type === 'form');
  assert.ok(form, 'the payment form must exist');
  await form.props.onSubmit({ preventDefault() {} });
  harness.flush();
  await harness.settle();
}

/* ------------------------------------------------------------------ */
/* 1. the reported defect                                             */
/* ------------------------------------------------------------------ */

test('F-13.2.2: a recorded payment updates the balance and the running balances without a reload', async () => {
  const backend = installBackend();
  const events = [];
  const unsubscribe = invalidation.subscribe(['customers', 'khata'], (domain) => events.push(domain));

  const { harness } = mountLedger(1);
  await harness.settle();

  // Mount: only ONE customer GET is sent, although two callers ask for it
  // (`fetchCustomerData` and `fetchLedger`). Concurrent callers share it.
  assert.equal(backend.count('GET', '/customers/1'), 1, 'the two callers of the mount must share one customer GET');
  assert.equal(heroBalance(harness.text()), 'Rs. 1,000', 'the initial balance must be shown');

  await recordPayment(harness, 250);

  // 1. the payment is sent exactly once.
  assert.equal(backend.count('POST', '/customers/1/payment'), 1, 'the payment must be sent exactly once');

  // 2. the real invalidation store notified the real subscribers.
  assert.deepEqual(
    [...new Set(events)].sort(),
    ['customers', 'khata'],
    'a payment must invalidate the customers and the khata domains',
  );

  // 3. a FRESH customer GET follows the payment. This is the fix: before it,
  //    the resolved mount promise was replayed and this stayed at 1.
  assert.equal(
    backend.count('GET', '/customers/1'),
    2,
    'exactly one fresh GET /customers/1 must follow the payment',
  );

  // 4. the ledger is refetched too.
  assert.ok(backend.ledgerGets(1) >= 2, 'the ledger must be refetched after the payment');

  // 5 + 6. the authoritative balance is the new one.
  assert.equal(heroBalance(harness.text()), 'Rs. 750', 'Current Udhaar must show the new balance');

  // 7. the payment row is there.
  const text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Payment Received/, 'the payment row must be shown');
  assert.match(text, /Rs\. 250/, 'the payment amount must be shown');
  assert.match(text, /Payment of Rs\. 250 recorded for Ali Khan\./, 'the success message must be shown');

  // 8. the running balances are derived from the NEW balance:
  //    the newest row is the payment -> 750;
  //    the sale row is 750 - (-250) = 1,000.
  const paymentRow = text.slice(text.indexOf('Payment Received'), text.indexOf('Credit Sale'));
  assert.match(paymentRow, /Bal: Rs\. 750/, 'the newest row must show the new balance');
  const saleRow = text.slice(text.indexOf('Credit Sale'));
  assert.match(saleRow, /Bal: Rs\. 1,000/, 'the sale row must keep its historical balance');

  // 9. no reload and no remount. The same harness was mounted once, and a
  //    remount would have produced an extra GET /customers/1 (asserted above)
  //    and another ledger GET at mount.
  assert.equal(
    harness.findByText((value) => value.trim() === 'Record payment', 'button').length,
    0,
    'the success handler must close the payment modal',
  );

  unsubscribe();
  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* 2. the entry is dropped after a successful request                  */
/* ------------------------------------------------------------------ */

test('F-13.2.2: a manual refresh after a completed request fetches the customer again', async () => {
  const backend = installBackend();
  const { harness } = mountLedger(1);
  await harness.settle();

  assert.equal(backend.count('GET', '/customers/1'), 1);

  await click(harness, button(harness, 'Refresh'));
  assert.equal(backend.count('GET', '/customers/1'), 2, 'a manual refresh must fetch the customer again');

  await click(harness, button(harness, 'Refresh'));
  assert.equal(backend.count('GET', '/customers/1'), 3, 'every later refresh must fetch again');

  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* 3. concurrent callers share one in-flight request                   */
/* ------------------------------------------------------------------ */

test('F-13.2.2: concurrent callers share one in-flight customer request', async () => {
  const backend = installBackend();
  backend.state.holdCustomerGets = true;

  const { harness } = mountLedger(1);
  await harness.settle();
  assert.equal(backend.count('GET', '/customers/1'), 1, 'the mount must issue one shared GET');

  // One invalidation notifies BOTH subscribed domains, so the component
  // refetches twice. Both calls must share the in-flight request.
  invalidation.invalidate(['customers', 'khata']);
  await harness.settle();
  assert.equal(
    backend.count('GET', '/customers/1'),
    1,
    'the two subscriber calls must share the in-flight GET instead of starting a second one',
  );

  // Once it settles the entry is dropped: the next call fetches again.
  backend.releaseCustomerGet(1);
  await harness.settle();

  invalidation.invalidate('customers');
  await harness.settle();
  assert.equal(
    backend.count('GET', '/customers/1'),
    2,
    'after the shared request settles the next call must fetch fresh data',
  );

  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* 4. a failure is not cached either                                   */
/* ------------------------------------------------------------------ */

test('F-13.2.2: a failed customer request is not cached - the next invalidation retries', async () => {
  const backend = installBackend();
  backend.state.failCustomerGetOnce = true;

  const { harness } = mountLedger(1);
  await harness.settle();

  assert.equal(backend.count('GET', '/customers/1'), 1, 'the mount must try once');
  assert.match(harness.text(), /Loading customer ledger/, 'without a customer the page cannot render the balance');

  // The same event that follows another component's mutation.
  invalidation.invalidate('customers');
  await harness.settle();

  assert.equal(backend.count('GET', '/customers/1'), 2, 'the retry must send a new request, not replay the failure');
  assert.equal(heroBalance(harness.text()), 'Rs. 1,000', 'the retry must render the customer');

  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* 5. a failed refresh never repeats the payment                       */
/* ------------------------------------------------------------------ */

test('F-13.2.2: a refresh that fails does not repeat the payment POST', async () => {
  const backend = installBackend();
  const { harness } = mountLedger(1);
  await harness.settle();

  await recordPayment(harness, 250);
  assert.equal(backend.count('POST', '/customers/1/payment'), 1);

  backend.state.failCustomerGetOnce = true;
  await click(harness, button(harness, 'Refresh'));

  assert.equal(
    backend.count('POST', '/customers/1/payment'),
    1,
    'a failed refresh must never resend the payment',
  );
  assert.match(harness.text(), /Internal server error/, 'the failure of the refresh must reach the user');

  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* 6. another customer never reuses this customer's data               */
/* ------------------------------------------------------------------ */

test('F-13.2.2: switching customer ids does not reuse another customer, and an older answer cannot clear the newer request', async () => {
  const backend = installBackend();
  backend.state.holdCustomerGets = true;

  const { harness, route } = mountLedger(1);
  await harness.settle();
  assert.equal(backend.count('GET', '/customers/1'), 1);

  // The user opens the ledger of another customer while the first customer
  // request is still in flight.
  route.matches[0].params.id = '2';
  route.matches[0].pathname = '/customers/2';
  route.matches[0].pathnameBase = '/customers/2';
  harness.forceRender();
  await harness.settle();

  assert.equal(backend.count('GET', '/customers/2'), 1, 'the new customer must be fetched');
  assert.equal(backend.count('GET', '/customers/1'), 1, 'the first customer must not be fetched again');

  // The OLD answer arrives now. Its entry must not clear the NEW one.
  backend.releaseCustomerGet(1);
  await harness.settle();

  invalidation.invalidate('customers');
  await harness.settle();
  assert.equal(
    backend.count('GET', '/customers/2'),
    1,
    'the newer in-flight request must still be shared, not restarted by the late answer of the older one',
  );

  backend.releaseCustomerGet(2);
  await harness.settle();

  const text = harness.text();
  assert.match(text, /Bilal Ahmed/, "the second customer's name must be shown");
  assert.doesNotMatch(text, /Ali Khan/, "the first customer's data must not be reused");
  assert.equal(heroBalance(text), 'Rs. 500', "the second customer's balance must be shown");
  assert.doesNotMatch(text, /Rs\. 1,000/, "the first customer's balance must not leak into the second ledger");

  harness.unmount();
});

test('F-13.2.2: RETURN is shown as a credit, reduces the running balance, and is not counted as a payment', async () => {
  const backend = installBackend();
  backend.state.customers.get(1).balance = 700;
  backend.state.ledgers.set(1, [
    {
      id: 11,
      customerId: 1,
      type: 'RETURN',
      amount: 300,
      description: 'Return for invoice INV-2026-0001',
      saleId: 5,
      createdAt: '2026-01-03T00:00:00.000Z',
    },
    {
      id: 10,
      customerId: 1,
      type: 'SALE',
      amount: 1000,
      description: 'Credit sale INV-2026-0001',
      saleId: 5,
      createdAt: '2026-01-02T00:00:00.000Z',
    },
  ]);

  const { harness } = mountLedger(1);
  await harness.settle();
  const text = harness.text().replace(/\s+/g, ' ');
  // The stat cards are function components; the harness's text() does not
  // descend into them, so collect the rendered host text as well.
  const collectedText = harness.collect().map((element) => textOf(element)).join(' ').replace(/\s+/g, ' ');

  assert.match(text, /Return/, 'the RETURN row must have its own Return label');
  assert.match(text, /Return for invoice INV-2026-0001/, 'the invoice must be visible');
  assert.match(text, /-Rs\. 300/, 'RETURN must be rendered with a negative sign');
  assert.match(collectedText, /Total credits \(this page\) Rs\. 300/, 'RETURN must be included in credits');
  assert.match(collectedText, /Total debits \(this page\) Rs\. 1,000/, 'RETURN must not be included in debits');
  assert.match(collectedText, /Payments received \+ returns/, 'the credits hint must not call returns payments received');

  const returnRow = text.slice(text.indexOf('Return'), text.indexOf('Credit Sale'));
  assert.match(returnRow, /Bal: Rs\. 700/, 'the newest RETURN row must show the reduced balance');
  const saleRow = text.slice(text.indexOf('Credit Sale'));
  assert.match(saleRow, /Bal: Rs\. 1,000/, 'the older sale must keep its historical balance');

  harness.unmount();
});
