import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHarness } from './support/reactHarness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');

let vite;
let SalesHistoryPage;
let SaleDetailPage;
let client;
let invalidation;
let resetSharedIdempotencyStore;
let contexts;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  SalesHistoryPage = (await vite.ssrLoadModule('/src/pages/SalesHistory.jsx')).default;
  SaleDetailPage = (await vite.ssrLoadModule('/src/pages/SaleDetail.jsx')).default;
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
  invalidation.__resetForTests();
  resetSharedIdempotencyStore();
  installStorage();
});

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

function ok(config, data, status = 200) {
  return { data, status, statusText: 'OK', headers: {}, config, request: {} };
}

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

function networkError(config) {
  const error = new Error('Network Error');
  error.config = config;
  return error;
}

function baseSale() {
  return {
    id: 1,
    invoiceNo: 'INV-2026-0001',
    subtotal: 30,
    discount: 0,
    total: 30,
    paymentMethod: 'KHATA',
    customerId: 1,
    customer: { id: 1, name: 'Ali Khan', phone: '0300' },
    createdAt: '2026-01-02T00:00:00.000Z',
    items: [
      {
        id: 101,
        saleId: 1,
        productId: 11,
        manualName: null,
        quantity: 2,
        unitPrice: 10,
        total: 20,
        returnedQuantity: 0,
        product: { id: 11, name: 'Lipstick', sku: 'LIP-1' },
      },
      {
        id: 102,
        saleId: 1,
        productId: null,
        manualName: 'Gift Bag',
        quantity: 1,
        unitPrice: 10,
        total: 10,
        returnedQuantity: 0,
        product: null,
      },
    ],
  };
}

function cashSale() {
  return {
    ...baseSale(),
    paymentMethod: 'CASH',
    customerId: null,
    customer: null,
    cashReceived: 50,
  };
}

function installBackend(sale = baseSale()) {
  const state = {
    sale,
    returns: [],
    requests: [],
    failReturnOnce: false,
    failReturn409Once: false,
    nextReturnId: 200,
    balance: 500,
  };

  client.defaults.adapter = async (config) => {
    const method = String(config.method ?? 'get').toUpperCase();
    const url = String(config.url ?? '');
    const headers = config.headers || {};
    const key = headers['Idempotency-Key'] ?? headers['idempotency-key'] ?? headers.get?.('Idempotency-Key') ?? null;
    state.requests.push({ method, url, key, body: config.data });

    if (method === 'GET' && url.startsWith('/sales?')) {
      const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      const invoiceNo = params.get('invoiceNo');
      const matches = !invoiceNo || state.sale.invoiceNo.includes(invoiceNo);
      return ok(config, {
        ok: true,
        sales: matches ? [{ ...state.sale, items: undefined }] : [],
        total: matches ? 1 : 0,
        page: Number(params.get('page') ?? 1),
        limit: Number(params.get('limit') ?? 20),
      });
    }

    if (method === 'GET' && /^\/sales\/\d+\/returns$/.test(url)) {
      return ok(config, { ok: true, returns: state.returns.map((item) => ({ ...item })) });
    }

    if (method === 'GET' && /^\/sales\/\d+$/.test(url)) {
      return ok(config, { ok: true, sale: state.sale });
    }

    if (method === 'POST' && /^\/sales\/\d+\/returns$/.test(url)) {
      const body = JSON.parse(config.data);
      if (state.failReturnOnce) {
        state.failReturnOnce = false;
        throw networkError(config);
      }
      if (state.failReturn409Once) {
        state.failReturn409Once = false;
        throw fail(config, 409, 'A return with this idempotency key already exists with a different payload');
      }

      const items = body.items.map((item) => {
        const line = state.sale.items.find((candidate) => candidate.id === item.saleItemId);
        line.returnedQuantity += item.quantity;
        const refundAmount = (Number(line.total) / Number(line.quantity)) * item.quantity;
        return { ...item, refundAmount, productId: line.productId };
      });
      const total = items.reduce((sum, item) => sum + item.refundAmount, 0);
      const isKhataSale = state.sale.paymentMethod === 'KHATA';
      const saleReturn = {
        id: state.nextReturnId++,
        saleId: state.sale.id,
        customerId: isKhataSale ? state.sale.customerId : null,
        refundMethod: isKhataSale ? 'KHATA' : 'CASH',
        total,
        reason: body.reason,
        note: body.note,
        createdAt: '2026-01-04T00:00:00.000Z',
        items,
      };
      state.returns = [saleReturn, ...state.returns];
      if (isKhataSale) state.balance = Math.round((state.balance - total) * 100) / 100;
      return ok(
        config,
        { ok: true, saleReturn, items, balance: isKhataSale ? state.balance : null },
        201,
      );
    }

    throw fail(config, 404, `Route not found: ${method} ${url}`);
  };

  return {
    state,
    posts() {
      return state.requests.filter((request) => request.method === 'POST');
    },
  };
}

function navigationStub() {
  const calls = [];
  return {
    calls,
    value: {
      basename: '/',
      navigator: {
        go() {},
        push(...args) { calls.push(args); },
        replace(...args) { calls.push(args); },
        createHref() { return '/'; },
      },
      static: false,
    },
  };
}

function locationStub(pathname) {
  return {
    location: { pathname, search: '', hash: '', state: null, key: 'default' },
    navigationType: 'POP',
  };
}

function mountHistory() {
  const navigation = navigationStub();
  const harness = createHarness(SalesHistoryPage, {}, {
    contexts: new Map([
      [contexts.Route, { isDataRoute: false, matches: [] }],
      [contexts.Navigation, navigation.value],
      [contexts.Location, locationStub('/sales')],
      [contexts.DataRouter, null],
    ]),
  });
  return { harness, navigation };
}

function mountDetail(id = 1) {
  const navigation = navigationStub();
  const route = {
    isDataRoute: false,
    matches: [{
      params: { id: String(id) },
      pathname: `/sales/${id}`,
      pathnameBase: `/sales/${id}`,
      route: {},
    }],
  };
  const harness = createHarness(SaleDetailPage, {}, {
    contexts: new Map([
      [contexts.Route, route],
      [contexts.Navigation, navigation.value],
      [contexts.Location, locationStub(`/sales/${id}`)],
      [contexts.DataRouter, null],
    ]),
  });
  return { harness, navigation };
}

function findTestId(harness, testId) {
  const found = harness.collect().filter((element) => element.props?.['data-testid'] === testId);
  assert.ok(found.length > 0, `no element with data-testid="${testId}"`);
  return found[0];
}

function button(harness, text) {
  const found = harness.findByText((value) => value.trim() === text, 'button');
  assert.ok(found.length > 0, `no button labelled "${text}"`);
  return found[0];
}

async function click(harness, element) {
  assert.equal(typeof element.props.onClick, 'function', 'the element must have an onClick handler');
  element.props.onClick();
  harness.flush();
  await harness.settle();
}

async function setInput(harness, testId, value) {
  const input = findTestId(harness, testId);
  input.props.onChange({ target: { value: String(value) } });
  harness.flush();
  await harness.settle();
}

async function submitForm(harness) {
  const form = harness.collect().find((element) => element.type === 'form');
  assert.ok(form, 'the form must exist');
  await form.props.onSubmit({ preventDefault() {} });
  harness.flush();
  await harness.settle();
}

test('Sales history lists sales, sends the invoice filter, and opens the sale detail', async () => {
  const backend = installBackend();
  const { harness, navigation } = mountHistory();
  await harness.settle();

  let text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Sales history/);
  assert.match(text, /INV-2026-0001/);
  assert.match(text, /Ali Khan/);
  assert.match(text, /Rs\. 30/);

  await setInput(harness, 'sales-history-invoice', 'INV-2026-0001');
  await submitForm(harness);

  const gets = backend.state.requests.filter((request) => request.method === 'GET' && request.url.startsWith('/sales?'));
  assert.ok(gets.length >= 2);
  assert.match(gets.at(-1).url, /invoiceNo=INV-2026-0001/);

  await click(harness, findTestId(harness, 'sales-history-open-1'));
  const lastNavigation = navigation.calls.at(-1);
  assert.equal(lastNavigation[0].pathname, '/sales/1');

  harness.unmount();
});

test('Sale detail shows sold, returned, remaining and net unit price, and disables restock for a manual line', async () => {
  installBackend();
  const { harness } = mountDetail();
  await harness.settle();

  const text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Lipstick/);
  assert.match(text, /Sold 2 · Returned 0 · Remaining 2/);
  assert.match(text, /Net price per unit Rs\. 10/);
  assert.match(text, /Manual item: it can be refunded but cannot be restocked/);

  const manualRestock = findTestId(harness, 'return-restock-102');
  assert.equal(manualRestock.props.disabled, true);
  assert.equal(manualRestock.props.checked, false);

  harness.unmount();
});

test('the return form rejects a quantity above the remaining quantity', async () => {
  const backend = installBackend();
  const { harness } = mountDetail();
  await harness.settle();

  await setInput(harness, 'return-qty-101', 3);
  await submitForm(harness);

  assert.match(harness.text(), /must be between 0 and 2/);
  assert.equal(backend.posts().length, 0, 'an invalid quantity must not be sent');

  harness.unmount();
});

test('a successful return sends the idempotency key and exact body, shows total and balance, and invalidates the right domains', async () => {
  const backend = installBackend();
  const events = [];
  const unsubscribe = invalidation.subscribe(
    ['sales', 'customers', 'khata', 'dashboard', 'reports', 'products', 'inventory'],
    (domain) => events.push(domain),
  );

  const { harness } = mountDetail();
  await harness.settle();

  await setInput(harness, 'return-qty-101', 1);
  await setInput(harness, 'return-qty-102', 1);
  await submitForm(harness);

  const posts = backend.posts();
  assert.equal(posts.length, 1);
  assert.match(posts[0].key, UUID_V4);
  assert.deepEqual(JSON.parse(posts[0].body), {
    items: [
      { saleItemId: 101, quantity: 1, restock: true },
      { saleItemId: 102, quantity: 1, restock: false },
    ],
    reason: null,
    note: null,
  });

  const text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Return recorded/);
  assert.match(text, /Refunded Rs\. 20 by Khata credit/);
  assert.match(text, /New customer balance: Rs\. 480/);
  assert.match(text, /View customer ledger/);
  assert.deepEqual(
    [...new Set(events)].sort(),
    ['customers', 'dashboard', 'inventory', 'khata', 'products', 'reports', 'sales'],
  );

  unsubscribe();
  harness.unmount();
});

test('an ambiguous return is retried with the same key and body', async () => {
  const backend = installBackend();
  backend.state.failReturnOnce = true;
  const { harness } = mountDetail();
  await harness.settle();

  await setInput(harness, 'return-qty-101', 1);
  await submitForm(harness);

  assert.match(harness.text(), /may already have been saved/i);
  assert.ok(button(harness, 'Retry the original request'));

  const first = backend.posts()[0];
  await click(harness, button(harness, 'Retry the original request'));
  const posts = backend.posts();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].key, first.key, 'the retry must reuse the original key');
  assert.equal(posts[1].body, first.body, 'the retry must send the stored body unchanged');
  assert.match(harness.text(), /Return recorded/);

  harness.unmount();
});

test('returns already made for the sale are listed on the detail screen', async () => {
  const backend = installBackend();
  backend.state.returns = [{
    id: 77,
    saleId: 1,
    customerId: 1,
    refundMethod: 'KHATA',
    total: 10,
    reason: 'Damaged',
    note: 'Cap broken',
    createdAt: '2026-01-03T00:00:00.000Z',
    items: [{ id: 1, saleItemId: 101, quantity: 1, refundAmount: 10, restock: true }],
  }];

  const { harness } = mountDetail();
  await harness.settle();

  const text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Returns already made/);
  assert.match(text, /1 × Lipstick/);
  assert.match(text, /Damaged/);
  assert.match(text, /Cap broken/);

  harness.unmount();
});

test('a 409 from the return endpoint is shown as a definitive error, not an ambiguous one', async () => {
  const backend = installBackend();
  backend.state.failReturn409Once = true;
  const { harness } = mountDetail();
  await harness.settle();

  await setInput(harness, 'return-qty-101', 1);
  await submitForm(harness);

  const text = harness.text();
  assert.match(text, /already exists with a different payload/);
  assert.doesNotMatch(
    text,
    /may already have been saved/i,
    'a 409 is a definitive answer: nothing was committed',
  );
  assert.equal(
    harness.findByText('Retry the original request').length,
    0,
    'the ambiguous retry must not be offered',
  );

  // The form stays usable: the key was released, so a new submission is sent.
  const submit = findTestId(harness, 'sale-return-submit');
  assert.equal(submit.props.disabled, false, 'the form must stay usable after a 409');

  await submitForm(harness);
  const posts = backend.posts();
  assert.equal(posts.length, 2, 'the second submission must be a new request');
  assert.notEqual(posts[1].key, posts[0].key, 'a 409 releases the idempotency key');
  assert.match(harness.text(), /Return recorded/);

  harness.unmount();
});

test('a cash sale shows the cash refund wording and not the KHATA wording', async () => {
  const backend = installBackend(cashSale());
  const { harness } = mountDetail();
  await harness.settle();

  let text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Cash refund/);
  assert.doesNotMatch(text, /Khata credit/, 'a cash sale must not be described as a credit');

  await setInput(harness, 'return-qty-101', 1);
  await submitForm(harness);

  text = harness.text().replace(/\s+/g, ' ');
  assert.match(text, /Return recorded/);
  assert.match(text, /Refunded Rs\. 10 by cash\./);
  assert.match(text, /No customer balance change for a cash sale\./);
  assert.doesNotMatch(text, /Khata credit/);

  harness.unmount();
});
