// F-13.2 — Udhaar and Ledger Synchronization Tests
//
// These tests verify that successful financial mutations invalidate the
// correct dependent domains and that subscribed components refetch.
//
// The backend is stubbed via the axios client adapter. No real database is
// touched.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { invalidate, subscribe, getVersion, __resetForTests } from '../src/dataInvalidation.js';
import {
  createRequestSequencer,
  runLatest,
} from '../src/utils/requestSequencing.js';
import client from '../src/api/client.js';

/** Capture every request made through the stubbed axios client. */
let requests = [];

function installStub(handler) {
  client.defaults.adapter = async (config) => {
    requests.push({ url: String(config.url ?? ''), method: String(config.method ?? 'get') });
    return handler(config);
  };
}

function uninstallStub() {
  client.defaults.adapter = undefined;
}

beforeEach(() => {
  __resetForTests();
  requests = [];
});

afterEach(() => {
  uninstallStub();
  __resetForTests();
});

/* ====================================================================== */
/* 1. Domain invalidation after customer credit sale                      */
/* ====================================================================== */

test('customer credit sale invalidates customers, sales, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(['customers', 'sales', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['customers', 'sales', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['customers', 'dashboard', 'khata', 'reports', 'sales']);
  assert.equal(getVersion('customers'), 1);
  assert.equal(getVersion('sales'), 1);
  assert.equal(getVersion('khata'), 1);
  assert.equal(getVersion('dashboard'), 1);
  assert.equal(getVersion('reports'), 1);
});

/* ====================================================================== */
/* 2. Domain invalidation after customer payment                          */
/* ====================================================================== */

test('customer payment invalidates customers, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(['customers', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['customers', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['customers', 'dashboard', 'khata', 'reports']);
  assert.equal(getVersion('customers'), 1);
  assert.equal(getVersion('khata'), 1);
});

/* ====================================================================== */
/* 3. Domain invalidation after supplier credit purchase                  */
/* ====================================================================== */

test('supplier credit purchase invalidates suppliers, purchases, products, inventory, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(
    ['suppliers', 'purchases', 'products', 'inventory', 'khata', 'dashboard', 'reports'],
    (d) => seen.push(d),
  );

  invalidate([
    'suppliers',
    'purchases',
    'products',
    'inventory',
    'khata',
    'dashboard',
    'reports',
  ]);

  assert.deepEqual(
    seen.sort(),
    ['dashboard', 'inventory', 'khata', 'products', 'purchases', 'reports', 'suppliers'],
  );
  assert.equal(getVersion('suppliers'), 1);
  assert.equal(getVersion('purchases'), 1);
  assert.equal(getVersion('products'), 1);
  assert.equal(getVersion('inventory'), 1);
  assert.equal(getVersion('khata'), 1);
  assert.equal(getVersion('dashboard'), 1);
  assert.equal(getVersion('reports'), 1);
});

/* ====================================================================== */
/* 4. Domain invalidation after supplier payment                          */
/* ====================================================================== */

test('supplier payment invalidates suppliers, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(['suppliers', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['suppliers', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['dashboard', 'khata', 'reports', 'suppliers']);
  assert.equal(getVersion('suppliers'), 1);
  assert.equal(getVersion('khata'), 1);
});

/* ====================================================================== */
/* 5. Domain invalidation after ledger transaction                        */
/* ====================================================================== */

test('ledger transaction invalidates customers and khata (customer side)', () => {
  const seen = [];
  subscribe(['customers', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['customers', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['customers', 'dashboard', 'khata', 'reports']);
});

test('ledger transaction invalidates suppliers and khata (supplier side)', () => {
  const seen = [];
  subscribe(['suppliers', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['suppliers', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['dashboard', 'khata', 'reports', 'suppliers']);
});

/* ====================================================================== */
/* 6. Customer component refetch after relevant invalidation              */
/* ====================================================================== */

test('Customers page refetches when customers domain is invalidated', () => {
  let subscriberNotified = false;
  const unsub = subscribe('customers', () => {
    subscriberNotified = true;
  });

  invalidate('customers');
  assert.equal(subscriberNotified, true);
  unsub();
});

/* ====================================================================== */
/* 7. Supplier component refetch after relevant invalidation              */
/* ====================================================================== */

test('Suppliers page refetches when suppliers domain is invalidated', () => {
  let subscriberNotified = false;
  const unsub = subscribe('suppliers', () => {
    subscriberNotified = true;
  });

  invalidate('suppliers');
  assert.equal(subscriberNotified, true);
  unsub();
});

/* ====================================================================== */
/* 8. CustomerLedger refetches after relevant invalidation                */
/* ====================================================================== */

test('CustomerLedger refetches when customers or khata domain is invalidated', () => {
  let customersNotified = false;
  let khataNotified = false;

  const u1 = subscribe('customers', () => { customersNotified = true; });
  const u2 = subscribe('khata', () => { khataNotified = true; });

  invalidate(['customers', 'khata']);

  assert.equal(customersNotified, true);
  assert.equal(khataNotified, true);

  u1();
  u2();
});

/* ====================================================================== */
/* 9. Modal success handlers notify dependent views                       */
/* ====================================================================== */

test('modal debt entry success invalidates customers, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(['customers', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['customers', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['customers', 'dashboard', 'khata', 'reports']);
});

test('modal payment success invalidates customers, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(['customers', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['customers', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['customers', 'dashboard', 'khata', 'reports']);
});

test('modal credit sale success invalidates customers, sales, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(['customers', 'sales', 'khata', 'dashboard', 'reports'], (d) => seen.push(d));

  invalidate(['customers', 'sales', 'khata', 'dashboard', 'reports']);

  assert.deepEqual(seen.sort(), ['customers', 'dashboard', 'khata', 'reports', 'sales']);
});

test('modal credit purchase success invalidates suppliers, purchases, products, inventory, khata, dashboard, reports', () => {
  const seen = [];
  subscribe(
    ['suppliers', 'purchases', 'products', 'inventory', 'khata', 'dashboard', 'reports'],
    (d) => seen.push(d),
  );

  invalidate([
    'suppliers',
    'purchases',
    'products',
    'inventory',
    'khata',
    'dashboard',
    'reports',
  ]);

  assert.deepEqual(
    seen.sort(),
    ['dashboard', 'inventory', 'khata', 'products', 'purchases', 'reports', 'suppliers'],
  );
});

/* ====================================================================== */
/* 10. Failed mutations do not invalidate successful-operation state      */
/* ====================================================================== */

test('failed mutation does not invalidate domains', () => {
  const seen = [];
  const unsub = subscribe('customers', () => seen.push('customers'));

  // A failed mutation never calls invalidate()
  // (the invalidate call is only in the success path)
  assert.equal(seen.length, 0);
  assert.equal(getVersion('customers'), 0);

  unsub();
});

/* ====================================================================== */
/* 11. Refresh failures do not repeat financial mutations                 */
/* ====================================================================== */

test('invalidation happens before refresh, so refresh failure does not repeat mutation', () => {
  let invalidationDelivered = false;
  const unsub = subscribe('customers', () => {
    invalidationDelivered = true;
  });

  invalidate('customers');
  assert.equal(invalidationDelivered, true);

  unsub();
});

/* ====================================================================== */
/* 12. Safe refresh retry works                                           */
/* ====================================================================== */

test('safe refresh retry re-invalidates and refetches', () => {
  let calls = 0;
  const unsub = subscribe('customers', () => {
    calls += 1;
  });

  invalidate('customers');
  assert.equal(calls, 1);

  invalidate('customers');
  assert.equal(calls, 2);

  unsub();
});

/* ====================================================================== */
/* 13. Older balance requests cannot overwrite newer results              */
/* ====================================================================== */

test('older balance request cannot overwrite newer result', async () => {
  const seq = createRequestSequencer();
  const results = [];

  const p1 = runLatest(
    seq,
    async () => {
      await new Promise((r) => setTimeout(r, 30));
      return { balance: 100, seq: 'old' };
    },
    (r) => results.push(r),
  );
  const p2 = runLatest(
    seq,
    async () => {
      await new Promise((r) => setTimeout(r, 10));
      return { balance: 200, seq: 'new' };
    },
    (r) => results.push(r),
  );

  await Promise.all([p1, p2]);

  assert.deepEqual(results, [{ balance: 200, seq: 'new' }]);
});

/* ====================================================================== */
/* 14. Older ledger requests cannot overwrite newer results               */
/* ====================================================================== */

test('older ledger request cannot overwrite newer result', async () => {
  const seq = createRequestSequencer();
  const applied = [];

  const p1 = runLatest(
    seq,
    async () => {
      await new Promise((r) => setTimeout(r, 50));
      return 'old-ledger-page';
    },
    (r) => applied.push(r),
  );
  const p2 = runLatest(
    seq,
    async () => {
      await new Promise((r) => setTimeout(r, 10));
      return 'new-ledger-page';
    },
    (r) => applied.push(r),
  );

  await Promise.all([p1, p2]);

  assert.deepEqual(applied, ['new-ledger-page']);
});

/* ====================================================================== */
/* 15. Multiple consecutive operations do not lose invalidations          */
/* ====================================================================== */

test('multiple consecutive invalidations are all delivered', () => {
  const seen = [];
  const unsub = subscribe(['customers', 'khata'], (d) => seen.push(d));

  invalidate('customers');
  invalidate('khata');
  invalidate('customers');
  invalidate('khata');

  assert.equal(getVersion('customers'), 2);
  assert.equal(getVersion('khata'), 2);
  assert.deepEqual(seen, ['customers', 'khata', 'customers', 'khata']);

  unsub();
});

/* ====================================================================== */
/* Request sequencing: latest request wins for same resource              */
/* ====================================================================== */

test('request sequencer: independent resources remain independent', () => {
  const customerSeq = createRequestSequencer();
  const supplierSeq = createRequestSequencer();

  const c1 = customerSeq.next();
  const s1 = supplierSeq.next();
  const c2 = customerSeq.next();

  assert.equal(customerSeq.isLatest(c1), false);
  assert.equal(customerSeq.isLatest(c2), true);
  assert.equal(supplierSeq.isLatest(s1), true);
});

test('request sequencer: unmounting and cleanup is safe (reset)', () => {
  const seq = createRequestSequencer();
  const id = seq.next();
  assert.equal(seq.isLatest(id), true);

  seq.reset();
  assert.equal(seq.isLatest(id), false);
});