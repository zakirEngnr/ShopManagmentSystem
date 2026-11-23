// Regression tests for the TARGET of a money-writing request.
//
// THE BUG
//
// `useMoneyOperation` wrapped the controller and dropped the `entity`
// argument of `submit()`. The entity is the customer/supplier the request
// targets, and it is what the `send` function puts in the URL
// (`POST /suppliers/:id/payment`). Without it the request went to
// `/suppliers/0/payment` - because `Number(null)` is 0 - and the backend
// refused it with `Validation failed: id: invalid string`.
//
// The bug hit every workflow whose URL carries an id: the supplier payment,
// the customer payment, the manual debt entry and the retry of each of them.
//
// WHAT IS TESTED
//
//   1. the hook hands the entity to the sender;
//   2. the entity is stored with the operation, so a retry rebuilds the same
//      URL instead of guessing it;
//   3. the API helpers refuse a request that has no target and never let it
//      leave the browser;
//   4. a request that was never sent is a DEFINITIVE failure, so no
//      unresolved operation is left behind.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// Install an in-memory sessionStorage before the code under test is imported.
import './support/memoryStorage.js';
import { createHarness } from './support/reactHarness.js';
import {
  useMoneyOperation,
  resetSharedIdempotencyStore,
} from '../src/hooks/useMoneyOperation.js';
import { recordSupplierPayment } from '../src/api/suppliers.js';
import { recordCustomerPayment } from '../src/api/customers.js';
import { MONEY_OUTCOME } from '../src/utils/moneyOperation.js';
import client from '../src/api/client.js';

/** The id the backend accepts: a positive integer, never 0. */
const BACKEND_ID_PATTERN = /^[1-9]\d*$/;

/**
 * Render a probe that exposes the money operation of the hook.
 *
 * The operation is read again after every flush, because the hook returns the
 * unresolved state of the moment it rendered.
 *
 * @param {object} options - The options of `useMoneyOperation`.
 * @returns {{harness: object, operation: object}} The harness and the
 *   operation. The operation is a getter, so it is always the latest one.
 */
function renderOperation(options) {
  let captured = null;

  function Probe() {
    captured = useMoneyOperation(options);
    return null;
  }

  const harness = createHarness(Probe);

  return {
    harness,
    get operation() {
      return captured;
    },
  };
}

/** Every request the API client made while the stub was installed. */
let requests = [];

/** The answer of the stubbed transport. */
let answer = { ok: true, payment: { id: 1, amount: 400 }, supplier: { id: 7, name: 'shakir' } };

beforeEach(() => {
  resetSharedIdempotencyStore();
  requests = [];
  answer = { ok: true, payment: { id: 1, amount: 400 }, supplier: { id: 7, name: 'shakir' } };

  client.defaults.adapter = async (config) => {
    requests.push({ url: String(config.url ?? ''), method: String(config.method ?? 'post') });
    return {
      data: answer,
      status: 201,
      statusText: 'Created',
      headers: {},
      config,
      request: {},
    };
  };
});

afterEach(() => {
  client.defaults.adapter = undefined;
});

/* ------------------------------------------------------------------ */
/* 1. the entity reaches the sender                                     */
/* ------------------------------------------------------------------ */

test('the hook hands the entity of the operation to the sender', async () => {
  const sent = [];

  const handle = renderOperation({
    scope: 'supplier-payment:7',
    operation: 'POST /suppliers/:id/payment',
    label: 'payment',
    send: async (body, key, entity) => {
      sent.push({ body, key, entity });
      return { ok: true };
    },
  });

  const outcome = await handle.operation.submit({ amount: 400 }, 7);

  assert.equal(outcome.outcome, MONEY_OUTCOME.SENT);
  assert.equal(sent.length, 1, 'the request must be sent');
  assert.equal(
    sent[0].entity,
    '7',
    'the supplier id must reach the sender, otherwise the URL has no supplier',
  );
});

test('the id the sender builds is one the backend accepts', async () => {
  const urls = [];

  const handle = renderOperation({
    scope: 'supplier-payment:7',
    operation: 'POST /suppliers/:id/payment',
    label: 'payment',
    send: async (body, key, entity) => {
      urls.push(`/suppliers/${Number(entity)}/payment`);
      return { ok: true };
    },
  });

  await handle.operation.submit({ amount: 400 }, 7);

  const id = urls[0].split('/')[2];
  assert.ok(
    BACKEND_ID_PATTERN.test(id),
    `the backend only accepts a positive integer id, not "${id}"`,
  );
});

/* ------------------------------------------------------------------ */
/* 2. the entity survives for the retry                                 */
/* ------------------------------------------------------------------ */

test('an ambiguous request keeps the entity, so a retry targets the same record', async () => {
  const sent = [];

  const handle = renderOperation({
    scope: 'supplier-payment:9',
    operation: 'POST /suppliers/:id/payment',
    label: 'payment',
    send: async (body, key, entity) => {
      sent.push(entity);
      // No response at all: the outcome is unknown, so the request may
      // already have been committed.
      throw new Error('Network Error');
    },
  });

  const outcome = await handle.operation.submit({ amount: 400 }, 9);
  handle.harness.flush();

  assert.equal(outcome.outcome, MONEY_OUTCOME.AMBIGUOUS);
  assert.equal(
    handle.operation.unresolved?.entity,
    '9',
    'the entity must be kept with the key',
  );

  const retry = await handle.operation.retry();
  handle.harness.flush();

  assert.equal(retry.outcome, MONEY_OUTCOME.AMBIGUOUS);
  assert.equal(sent[1], '9', 'the retry must target the same supplier');
});

/* ------------------------------------------------------------------ */
/* 3. the API helpers refuse a request without a target                */
/* ------------------------------------------------------------------ */

test('the supplier payment API refuses a request that has no supplier', async () => {
  await assert.rejects(
    () => recordSupplierPayment(null, { amount: 400 }, crypto.randomUUID()),
    /Supplier id is required/,
  );

  assert.equal(requests.length, 0, 'no request may leave the browser');
});

test('the supplier payment API refuses the id 0', async () => {
  // `Number(null)` is 0, so a missing id used to become /suppliers/0/payment.
  await assert.rejects(
    () => recordSupplierPayment(0, { amount: 400 }, crypto.randomUUID()),
    /Supplier id is required/,
  );

  assert.equal(requests.length, 0, 'no request may leave the browser');
});

test('the customer payment API refuses a request that has no customer', async () => {
  await assert.rejects(
    () => recordCustomerPayment(undefined, { amount: 400 }, crypto.randomUUID()),
    /Customer id is required/,
  );

  assert.equal(requests.length, 0, 'no request may leave the browser');
});

test('the supplier payment API targets the supplier of the operation', async () => {
  await recordSupplierPayment('7', { amount: 400 }, crypto.randomUUID());

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/suppliers/7/payment');
});

/* ------------------------------------------------------------------ */
/* 4. a request that was never sent is a definitive failure            */
/* ------------------------------------------------------------------ */

test('a request that was never sent is a definitive failure, not an ambiguous one', async () => {
  const handle = renderOperation({
    scope: 'supplier-payment:7',
    operation: 'POST /suppliers/:id/payment',
    label: 'payment',
    send: (body, key, entity) => recordSupplierPayment(entity, body, key),
  });

  const outcome = await handle.operation.submit({ amount: 400 }, null);
  handle.harness.flush();

  assert.equal(outcome.outcome, MONEY_OUTCOME.FAILED);
  assert.match(outcome.message, /Supplier id is required/);
  assert.equal(
    handle.operation.unresolved,
    null,
    'nothing was committed, so nothing stays unresolved',
  );
  assert.equal(requests.length, 0, 'no request may leave the browser');
});
