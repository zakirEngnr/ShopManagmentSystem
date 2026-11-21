import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invalidate, subscribe, getVersion, __resetForTests } from '../src/dataInvalidation.js';

test.beforeEach(() => __resetForTests());

test('single-domain invalidation increments version and notifies subscriber', () => {
  let calls = 0;
  const unsub = subscribe('sales', () => { calls += 1; });
  invalidate('sales');
  assert.equal(getVersion('sales'), 1);
  assert.equal(calls, 1);
  unsub();
});

test('multiple-domain invalidation notifies each relevant subscriber', () => {
  const seen = [];
  const u1 = subscribe('sales', (d) => seen.push(d));
  const u2 = subscribe('dashboard', (d) => seen.push(d));
  invalidate(['sales', 'dashboard']);
  assert.deepEqual(seen.sort(), ['dashboard', 'sales']);
  u1(); u2();
});

test('unrelated subscriber is not notified', () => {
  let calls = 0;
  const unsub = subscribe('purchases', () => { calls += 1; });
  invalidate('sales');
  assert.equal(calls, 0);
  unsub();
});

test('multiple subscribers all notified', () => {
  let a = 0, b = 0;
  const u1 = subscribe('expenses', () => { a += 1; });
  const u2 = subscribe('expenses', () => { b += 1; });
  invalidate('expenses');
  assert.equal(a, 1);
  assert.equal(b, 1);
  u1(); u2();
});

test('unsubscribe prevents further notifications', () => {
  let calls = 0;
  const unsub = subscribe('customers', () => { calls += 1; });
  unsub();
  invalidate('customers');
  assert.equal(calls, 0);
});

test('repeated invalidation increments and notifies each time', () => {
  let calls = 0;
  const unsub = subscribe('products', () => { calls += 1; });
  invalidate('products');
  invalidate('products');
  assert.equal(getVersion('products'), 2);
  assert.equal(calls, 2);
  unsub();
});

test('invalid domain is ignored', () => {
  const result = invalidate('not-a-domain');
  assert.deepEqual(result, []);
  assert.equal(getVersion('sales'), 0);
});

test('subscriber identity stability: callback updates via ref not required at core level', () => {
  let calls = 0;
  const cb = () => { calls += 1; };
  const unsub = subscribe(['sales', 'reports'], cb);
  invalidate('sales');
  invalidate('reports');
  assert.equal(calls, 2);
  unsub();
});
