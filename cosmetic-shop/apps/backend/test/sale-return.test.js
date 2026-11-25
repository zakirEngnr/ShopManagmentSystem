// Sale returns and refunds (Phase 3A).
//
// Safety: every database is a throw-away file under
// <os.tmpdir()>/cosmetic-shop-backend-tests/ via test-support/tempDb.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { createUser, signToken } from '../test-support/auth.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let app;
let adminToken;
let ctx;
let categoryId;
let brandId;

before(async () => {
  ctx = await createTempDb({ prefix: 'sale-return-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  prisma = (await import(backendUrl + 'src/db/prisma.js')).prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  app = (await import(backendUrl + 'src/app.js')).createApp();
  const admin = await createUser(prisma, { role: 'ADMIN', tag: 'return-admin' });
  adminToken = signToken(admin);
  categoryId = (await prisma.category.create({ data: { name: 'Return Category', type: 'COSMETIC' } })).id;
  brandId = (await prisma.brand.create({ data: { name: 'Return Brand' } })).id;
});

after(async () => {
  if (prisma) {
    try {
      await prisma.$disconnect();
    } catch {}
  }
  if (ctx) ctx.cleanup();
});

function doReq(method, full, tok, payload, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const headers = { Accept: 'application/json', ...extraHeaders };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (tok) headers.Authorization = 'Bearer ' + tok;
      const r = http.request({ host: '127.0.0.1', port, path: full, method, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          server.close();
          let json = null;
          try {
            json = data ? JSON.parse(data) : null;
          } catch {
            json = { _raw: data };
          }
          resolve({ status: res.statusCode, body: json });
        });
      });
      r.on('error', (e) => {
        server.close();
        reject(e);
      });
      if (payload !== null) r.write(payload);
      r.end();
    });
  });
}

function req(method, urlPath, opts = {}) {
  let full = urlPath;
  if (opts.query) {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(opts.query)) {
      if (value === undefined) continue;
      qs.set(key, String(value));
    }
    const s = qs.toString();
    if (s) full += '?' + s;
  }
  const payload = opts.body === undefined ? null : JSON.stringify(opts.body);
  return doReq(method, full, opts.token, payload, opts.headers);
}

function returnKey() {
  return crypto.randomUUID();
}

async function createProduct(overrides = {}) {
  return prisma.product.create({
    data: {
      sku: `RET-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name: 'Return Product',
      type: 'COSMETIC',
      costPrice: 4,
      sellPrice: 10,
      stock: 20,
      categoryId,
      brandId,
      ...overrides,
    },
  });
}

async function createCustomer(overrides = {}) {
  return prisma.customer.create({
    data: {
      name: 'Return Customer',
      phone: `+92${Date.now()}${Math.floor(Math.random() * 1000)}`,
      type: 'RETAIL',
      ...overrides,
    },
  });
}

async function createCashSale(body) {
  const res = await req('POST', '/api/sales', { token: adminToken, body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const items = await prisma.saleItem.findMany({
    where: { saleId: res.body.sale.id },
    orderBy: { id: 'asc' },
  });
  return { sale: res.body.sale, items };
}

async function postReturn(saleId, items, { key = returnKey(), reason, note } = {}) {
  const body = { items };
  if (reason !== undefined) body.reason = reason;
  if (note !== undefined) body.note = note;
  return req('POST', `/api/sales/${saleId}/returns`, {
    token: adminToken,
    body,
    headers: { 'Idempotency-Key': key },
  });
}

/* ------------------------------------------------------------------ */
/* 1. full return of a cash sale                                       */
/* ------------------------------------------------------------------ */

test('1 full cash return refunds the net total, restores stock and writes a RETURN adjustment', async () => {
  const product = await createProduct({ name: 'Full Return Product', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 20,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });
  assert.equal(items.length, 1);

  const beforeStock = (await prisma.product.findUnique({ where: { id: product.id } })).stock;
  assert.equal(beforeStock, 8, 'the sale decremented the stock');

  const res = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 2, restock: true },
  ]);

  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.saleReturn.total, 20);
  assert.equal(res.body.saleReturn.refundMethod, 'CASH');
  assert.equal(res.body.saleReturn.items.length, 1);
  assert.equal(res.body.saleReturn.items[0].refundAmount, 20);
  assert.equal(res.body.saleReturn.items[0].restock, true);
  assert.equal(res.body.balance, null, 'a cash return has no customer balance');

  const after = await prisma.saleItem.findUnique({ where: { id: items[0].id } });
  assert.equal(after.returnedQuantity, 2);
  const stock = (await prisma.product.findUnique({ where: { id: product.id } })).stock;
  assert.equal(stock, 10, 'restock increased the stock back to 10');

  const adjustments = await prisma.stockAdjust.findMany({
    where: { productId: product.id, reason: 'RETURN' },
  });
  assert.equal(adjustments.length, 1);
  assert.equal(adjustments[0].delta, 2);
  assert.equal(Number(adjustments[0].unitCost), 4, 'the sale item unitCost snapshot is stored');

  const list = await req('GET', `/api/sales/${sale.id}/returns`, { token: adminToken });
  assert.equal(list.status, 200);
  assert.equal(list.body.returns.length, 1);

  const period = await req('GET', '/api/returns', {
    token: adminToken,
    query: { from: '2000-01-01', to: '2100-12-31' },
  });
  assert.equal(period.status, 200);
  assert.equal(
    period.body.returns.filter((row) => row.saleId === sale.id).length,
    1,
    'the period list includes the new return',
  );
});

/* ------------------------------------------------------------------ */
/* 2. partial return (2 of 5) then the rest, discounted sale           */
/* ------------------------------------------------------------------ */

test('2 partial returns of a discounted sale add up exactly to the line net amount', async () => {
  const productA = await createProduct({ name: 'Disc A', costPrice: 3, stock: 20 });
  const productB = await createProduct({ name: 'Disc B', costPrice: 3, stock: 20 });

  // Line totals 30 + 20 = 50; discount 7.00 -> allocated 4.20 to A, 2.80 to B
  // (proportional). Net A = 25.80, net B = 17.20.
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 43,
    discount: 7,
    items: [
      { productId: productA.id, quantity: 3, unitPrice: 10 },
      { productId: productB.id, quantity: 2, unitPrice: 10 },
    ],
  });
  assert.equal(sale.total, 43);
  const lineA = items.find((item) => item.productId === productA.id);

  const first = await postReturn(sale.id, [
    { saleItemId: lineA.id, quantity: 2, restock: true },
  ]);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  // 2 of the 3 units of the 25.80 net line: round(2580 * 2 / 3) = 1720 paisa.
  assert.equal(first.body.saleReturn.total, 17.2);
  assert.equal(first.body.saleReturn.items[0].refundAmount, 17.2);

  const second = await postReturn(sale.id, [
    { saleItemId: lineA.id, quantity: 1, restock: true },
  ]);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  // The final return takes the exact remainder: 25.80 - 17.20 = 8.60.
  assert.equal(second.body.saleReturn.items[0].refundAmount, 8.6);

  const refunds = await prisma.saleReturnItem.findMany({ where: { saleItemId: lineA.id } });
  const totalPaisa = refunds.reduce((sum, row) => sum + Math.round(Number(row.refundAmount) * 100), 0);
  assert.equal(totalPaisa, 2580, 'all refunds of the line add up exactly to its net amount');

  const after = await prisma.saleItem.findUnique({ where: { id: lineA.id } });
  assert.equal(after.returnedQuantity, 3);
});

test('2b partial refunds never over-refund when rounding up repeatedly', async () => {
  const product = await createProduct({ name: 'Tiny Net', costPrice: 0, stock: 20 });
  // 5 units at 1.00 = 5.00; discount 4.97 -> a net line of 3 paisa.
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 0.03,
    discount: 4.97,
    items: [{ productId: product.id, quantity: 5, unitPrice: 1 }],
  });
  assert.equal(sale.total, 0.03);
  const line = items[0];

  const refunds = [];
  for (let i = 0; i < 4; i += 1) {
    const res = await postReturn(sale.id, [
      { saleItemId: line.id, quantity: 1, restock: true },
    ]);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    refunds.push(Math.round(Number(res.body.saleReturn.items[0].refundAmount) * 100));
  }
  const final = await postReturn(sale.id, [
    { saleItemId: line.id, quantity: 1, restock: true },
  ]);
  assert.equal(final.status, 201, JSON.stringify(final.body));
  refunds.push(Math.round(Number(final.body.saleReturn.items[0].refundAmount) * 100));

  assert.equal(
    refunds.reduce((total, value) => total + value, 0),
    3,
    `the refunds (${refunds.join(', ')} paisa) must add up to the 3 paisa net line`,
  );
  assert.ok(refunds.every((value) => value >= 0), 'no refund may be negative');
  const after = await prisma.saleItem.findUnique({ where: { id: line.id } });
  assert.equal(after.returnedQuantity, 5);
});

/* ------------------------------------------------------------------ */
/* 3. over-return and invalid quantities                               */
/* ------------------------------------------------------------------ */

test('3 over-return is rejected and changes nothing', async () => {
  const product = await createProduct({ name: 'Over Return', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 10,
    items: [{ productId: product.id, quantity: 1, unitPrice: 10 }],
  });

  const res = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 2, restock: true },
  ]);
  assert.equal(res.status, 409, JSON.stringify(res.body));

  assert.equal((await prisma.saleReturn.count({ where: { saleId: sale.id } })), 0);
  assert.equal(
    (await prisma.saleReturnItem.count({ where: { saleItemId: items[0].id } })),
    0,
  );
  const line = await prisma.saleItem.findUnique({ where: { id: items[0].id } });
  assert.equal(line.returnedQuantity, 0);
  const stock = (await prisma.product.findUnique({ where: { id: product.id } })).stock;
  assert.equal(stock, 9, 'the rejected return did not restock');
});

test('3b empty, zero, negative and fractional quantities are rejected', async () => {
  const product = await createProduct({ name: 'Invalid Qty', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 20,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });
  const saleItemId = items[0].id;

  const cases = [
    { items: [], label: 'empty' },
    { items: [{ saleItemId, quantity: 0, restock: true }], label: 'zero' },
    { items: [{ saleItemId, quantity: -1, restock: true }], label: 'negative' },
    { items: [{ saleItemId, quantity: 1.5, restock: true }], label: 'fractional' },
    { items: [{ saleItemId, quantity: 1, restock: true }, { saleItemId, quantity: 1, restock: true }], label: 'duplicate line' },
  ];

  for (const testCase of cases) {
    const res = await postReturn(sale.id, testCase.items);
    assert.equal(res.status, 400, `${testCase.label}: ${JSON.stringify(res.body)}`);
  }

  const missingKey = await req('POST', `/api/sales/${sale.id}/returns`, {
    token: adminToken,
    body: { items: [{ saleItemId, quantity: 1, restock: true }] },
  });
  assert.equal(missingKey.status, 400, 'the Idempotency-Key header is required');

  const notFound = await postReturn(sale.id, [
    { saleItemId: 999999, quantity: 1, restock: true },
  ]);
  assert.equal(notFound.status, 404);

  assert.equal(await prisma.saleReturn.count({ where: { saleId: sale.id } }), 0);
  assert.equal((await prisma.saleItem.findUnique({ where: { id: saleItemId } })).returnedQuantity, 0);
});

/* ------------------------------------------------------------------ */
/* 4. unsellable return                                                */
/* ------------------------------------------------------------------ */

test('4 an unsellable return does not change stock and writes no stock adjustment', async () => {
  const product = await createProduct({ name: 'Unsellable', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 20,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });
  const before = (await prisma.product.findUnique({ where: { id: product.id } })).stock;

  const res = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 2, restock: false },
  ]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.saleReturn.items[0].restock, false);
  assert.equal(res.body.saleReturn.total, 20);

  const after = (await prisma.product.findUnique({ where: { id: product.id } })).stock;
  assert.equal(after, before, 'stock is unchanged for an unsellable return');
  assert.equal(await prisma.stockAdjust.count({ where: { productId: product.id, reason: 'RETURN' } }), 0);
  assert.equal(
    await prisma.stockAdjust.count({
      where: { productId: product.id, delta: { lt: 0 }, reason: { in: ['DAMAGE', 'LOSS'] } },
    }),
    0,
    'an unsellable return writes no stock-loss entry',
  );
});

/* ------------------------------------------------------------------ */
/* 5. manual line return                                               */
/* ------------------------------------------------------------------ */

test('5 a manual sale line can be refunded but is never restocked', async () => {
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 30,
    items: [{ manualName: 'Manual item', quantity: 2, unitPrice: 15 }],
  });
  assert.equal(items[0].productId, null);
  assert.equal(items[0].unitCost, null);

  const adjustmentsBefore = await prisma.stockAdjust.count();
  const res = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 2, restock: true },
  ]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.saleReturn.total, 30);
  assert.equal(res.body.saleReturn.items[0].restock, false, 'a manual line is never restocked');
  assert.equal(await prisma.stockAdjust.count(), adjustmentsBefore, 'no stock adjustment is written');
});

/* ------------------------------------------------------------------ */
/* 6. KHATA return and the customer ledger                             */
/* ------------------------------------------------------------------ */

test('6 a KHATA return writes a RETURN ledger entry and reduces the balance exactly', async () => {
  const customer = await createCustomer();
  const product = await createProduct({ name: 'Khata Return', costPrice: 4, stock: 10 });

  const { sale, items } = await createCashSale({
    paymentMethod: 'KHATA',
    customerId: customer.id,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });
  assert.equal(sale.total, 20);

  let balance = Number((await prisma.customer.findUnique({ where: { id: customer.id } })).balance);
  assert.equal(balance, 20, 'the credit sale increased the balance by the total');

  const first = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 1, restock: true },
  ]);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.saleReturn.refundMethod, 'KHATA');
  assert.equal(first.body.saleReturn.total, 10);
  assert.equal(first.body.balance, 10);

  balance = Number((await prisma.customer.findUnique({ where: { id: customer.id } })).balance);
  assert.equal(balance, 10, 'the balance was reduced by exactly the refund');

  const ledger = await prisma.khataTransaction.findMany({
    where: { customerId: customer.id, type: 'RETURN' },
  });
  assert.equal(ledger.length, 1);
  assert.equal(Number(ledger[0].amount), 10);
  assert.equal(ledger[0].saleId, sale.id);

  let saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 10);
  assert.ok(Number(saleRow.recognizedAmount) <= Number(saleRow.total));
  assert.equal(
    Number(saleRow.total) - Number(saleRow.recognizedAmount),
    balance,
    'per-sale outstanding equals the customer balance',
  );

  const second = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 1, restock: true },
  ]);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.balance, 0);

  saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 20);
  assert.equal(
    Number(saleRow.total) - Number(saleRow.recognizedAmount),
    0,
    'the fully returned credit sale has no outstanding',
  );
});

test('6b a KHATA return may make the balance negative and never exceeds the sale total', async () => {
  const customer = await createCustomer({ name: 'Advance Customer' });
  const product = await createProduct({ name: 'Advance Product', costPrice: 4, stock: 10 });

  const { sale, items } = await createCashSale({
    paymentMethod: 'KHATA',
    customerId: customer.id,
    items: [{ productId: product.id, quantity: 1, unitPrice: 10 }],
  });

  // Pay the credit sale in full first: recognized = 10, balance = 0.
  const payment = await req('POST', `/api/customers/${customer.id}/payment`, {
    token: adminToken,
    body: { amount: 10, description: 'Full payment' },
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.body));
  assert.equal(Number(payment.body.customer.balance), 0);

  const allocationsBefore = await prisma.paymentAllocation.count({ where: { saleId: sale.id } });
  assert.equal(allocationsBefore, 1);

  const res = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 1, restock: true },
  ]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.balance, -10, 'the refund becomes a negative (advance) balance');

  const saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 10, 'recognizedAmount stays at the sale total');
  assert.ok(
    Number(saleRow.recognizedAmount) <= Number(saleRow.total),
    'recognizedAmount never exceeds the sale total',
  );
  assert.equal(
    await prisma.paymentAllocation.count({ where: { saleId: sale.id } }),
    allocationsBefore,
    'a return does not create or change PaymentAllocation rows',
  );
});

test('6c a partially paid KHATA return credits the outstanding only up to the total', async () => {
  const customer = await createCustomer({ name: 'Partial Customer' });
  const product = await createProduct({ name: 'Partial Product', costPrice: 4, stock: 10 });

  const { sale, items } = await createCashSale({
    paymentMethod: 'KHATA',
    customerId: customer.id,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });

  // Pay 5 of the 20: recognized 5, balance 15.
  const payment = await req('POST', `/api/customers/${customer.id}/payment`, {
    token: adminToken,
    body: { amount: 5, description: 'Partial payment' },
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.body));
  assert.equal(Number(payment.body.customer.balance), 15);
  const allocationsBefore = await prisma.paymentAllocation.count({ where: { saleId: sale.id } });
  assert.equal(allocationsBefore, 1);

  // Return 1 unit (refund 10): the outstanding due is 15, so recognized
  // rises by 10 to 15 and the balance falls to 5.
  const first = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 1, restock: true },
  ]);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.balance, 5);
  let saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 15);
  assert.equal(
    Number(saleRow.total) - Number(saleRow.recognizedAmount),
    5,
    'per-sale outstanding matches the customer balance after the first return',
  );

  // Return the last unit (refund 10): only 5 is still due, so recognized is
  // capped at the total and the remaining 5 becomes a negative balance.
  const second = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 1, restock: true },
  ]);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.balance, -5);
  saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 20, 'recognizedAmount is capped at the total');
  assert.ok(Number(saleRow.recognizedAmount) <= Number(saleRow.total));
  assert.equal(Number(saleRow.total) - Number(saleRow.recognizedAmount), 0);

  assert.equal(
    await prisma.paymentAllocation.count({ where: { saleId: sale.id } }),
    allocationsBefore,
    'returns never create or change PaymentAllocation rows',
  );

  const ledger = await prisma.khataTransaction.findMany({
    where: { customerId: customer.id, type: 'RETURN' },
    orderBy: { id: 'asc' },
  });
  assert.equal(ledger.length, 2);
  assert.equal(
    ledger.reduce((total, row) => total + Math.round(Number(row.amount) * 100), 0),
    2000,
    'the RETURN ledger entries sum to the refunded amount',
  );
});

/* ------------------------------------------------------------------ */
/* 7. idempotency                                                      */
/* ------------------------------------------------------------------ */

test('7 the same idempotency key replays the stored return and one set of rows', async () => {
  const product = await createProduct({ name: 'Idem Product', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 20,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });
  const key = returnKey();
  const body = [{ saleItemId: items[0].id, quantity: 1, restock: true }];

  const first = await postReturn(sale.id, body, { key });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const second = await postReturn(sale.id, body, { key });
  assert.equal(second.status, 201, JSON.stringify(second.body));

  assert.equal(second.body.saleReturn.id, first.body.saleReturn.id);
  assert.equal(second.body.saleReturn.total, first.body.saleReturn.total);
  assert.equal(await prisma.saleReturn.count({ where: { saleId: sale.id } }), 1);
  assert.equal(await prisma.saleReturnItem.count({ where: { saleItemId: items[0].id } }), 1);
  assert.equal(
    (await prisma.saleItem.findUnique({ where: { id: items[0].id } })).returnedQuantity,
    1,
    'the quantity was claimed once',
  );
  const stock = (await prisma.product.findUnique({ where: { id: product.id } })).stock;
  assert.equal(stock, 9, 'the stock was restored once (10 - 2 + 1)');

  // null and undefined text are the same request.
  const noText = await postReturn(sale.id, body, { key });
  assert.equal(noText.status, 201, JSON.stringify(noText.body));
  const nullText = await postReturn(sale.id, body, { key, reason: null, note: null });
  assert.equal(nullText.status, 201, JSON.stringify(nullText.body));
  assert.equal(nullText.body.saleReturn.id, first.body.saleReturn.id);
});

test('7b the same idempotency key with a different payload or sale is a 409', async () => {
  const product = await createProduct({ name: 'Idem Conflict', costPrice: 4, stock: 20 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 20,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });
  const key = returnKey();
  const first = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 1, restock: true },
  ], { key });
  assert.equal(first.status, 201, JSON.stringify(first.body));

  const differentPayload = await postReturn(sale.id, [
    { saleItemId: items[0].id, quantity: 2, restock: true },
  ], { key });
  assert.equal(differentPayload.status, 409, JSON.stringify(differentPayload.body));

  const other = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 10,
    items: [{ productId: product.id, quantity: 1, unitPrice: 10 }],
  });
  const differentSale = await postReturn(other.sale.id, [
    { saleItemId: other.items[0].id, quantity: 1, restock: true },
  ], { key });
  assert.equal(differentSale.status, 409, JSON.stringify(differentSale.body));

  assert.equal(await prisma.saleReturn.count({ where: { saleId: sale.id } }), 1);
  assert.equal(await prisma.saleReturn.count({ where: { saleId: other.sale.id } }), 0);
});

/* ------------------------------------------------------------------ */
/* 8. atomicity                                                        */
/* ------------------------------------------------------------------ */

test('8 a failure while inserting SaleReturnItem rolls back every effect', async () => {
  const customer = await createCustomer({ name: 'Atomic Customer' });
  const product = await createProduct({ name: 'Atomic Product', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'KHATA',
    customerId: customer.id,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });

  const before = {
    stock: (await prisma.product.findUnique({ where: { id: product.id } })).stock,
    returned: (await prisma.saleItem.findUnique({ where: { id: items[0].id } })).returnedQuantity,
    balance: Number((await prisma.customer.findUnique({ where: { id: customer.id } })).balance),
    ledger: await prisma.khataTransaction.count({ where: { customerId: customer.id } }),
    returns: await prisma.saleReturn.count(),
  };

  await prisma.$executeRawUnsafe(
    'CREATE TRIGGER "abort_return_item" BEFORE INSERT ON "SaleReturnItem" BEGIN SELECT RAISE(ABORT, \'forced return item failure\'); END;',
  );
  try {
    const res = await postReturn(sale.id, [
      { saleItemId: items[0].id, quantity: 2, restock: true },
    ]);
    assert.notEqual(res.status, 201, 'the forced failure must not report success');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "abort_return_item"');
  }

  const after = {
    stock: (await prisma.product.findUnique({ where: { id: product.id } })).stock,
    returned: (await prisma.saleItem.findUnique({ where: { id: items[0].id } })).returnedQuantity,
    balance: Number((await prisma.customer.findUnique({ where: { id: customer.id } })).balance),
    ledger: await prisma.khataTransaction.count({ where: { customerId: customer.id } }),
    returns: await prisma.saleReturn.count(),
  };
  assert.deepEqual(after, before, 'nothing may change when the item insert fails');
});

test('8b a failure while updating Product rolls back every effect', async () => {
  const customer = await createCustomer({ name: 'Atomic Product Customer' });
  const product = await createProduct({ name: 'Atomic Update Product', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'KHATA',
    customerId: customer.id,
    items: [{ productId: product.id, quantity: 2, unitPrice: 10 }],
  });

  const before = {
    stock: (await prisma.product.findUnique({ where: { id: product.id } })).stock,
    returned: (await prisma.saleItem.findUnique({ where: { id: items[0].id } })).returnedQuantity,
    balance: Number((await prisma.customer.findUnique({ where: { id: customer.id } })).balance),
    ledger: await prisma.khataTransaction.count({ where: { customerId: customer.id } }),
    returns: await prisma.saleReturn.count(),
    items: await prisma.saleReturnItem.count(),
  };

  await prisma.$executeRawUnsafe(
    'CREATE TRIGGER "abort_product_update" BEFORE UPDATE ON "Product" BEGIN SELECT RAISE(ABORT, \'forced product update failure\'); END;',
  );
  try {
    const res = await postReturn(sale.id, [
      { saleItemId: items[0].id, quantity: 2, restock: true },
    ]);
    assert.notEqual(res.status, 201, 'the forced failure must not report success');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "abort_product_update"');
  }

  const after = {
    stock: (await prisma.product.findUnique({ where: { id: product.id } })).stock,
    returned: (await prisma.saleItem.findUnique({ where: { id: items[0].id } })).returnedQuantity,
    balance: Number((await prisma.customer.findUnique({ where: { id: customer.id } })).balance),
    ledger: await prisma.khataTransaction.count({ where: { customerId: customer.id } }),
    returns: await prisma.saleReturn.count(),
    items: await prisma.saleReturnItem.count(),
  };
  assert.deepEqual(after, before, 'nothing may change when the product update fails');
});

/* ------------------------------------------------------------------ */
/* 9. concurrency                                                      */
/* ------------------------------------------------------------------ */

test('9 two simultaneous returns of the last unit: exactly one succeeds', async () => {
  const product = await createProduct({ name: 'Race Product', costPrice: 4, stock: 10 });
  const { sale, items } = await createCashSale({
    paymentMethod: 'CASH',
    cashReceived: 10,
    items: [{ productId: product.id, quantity: 1, unitPrice: 10 }],
  });

  const [a, b] = await Promise.all([
    postReturn(sale.id, [{ saleItemId: items[0].id, quantity: 1, restock: true }]),
    postReturn(sale.id, [{ saleItemId: items[0].id, quantity: 1, restock: true }]),
  ]);

  const successes = [a, b].filter((res) => res.status === 201);
  const failures = [a, b].filter((res) => res.status !== 201);
  assert.equal(successes.length, 1, `exactly one return must succeed: ${JSON.stringify([a.status, b.status])}`);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].status, 409, `the loser must be a conflict: ${JSON.stringify(failures[0].body)}`);

  const line = await prisma.saleItem.findUnique({ where: { id: items[0].id } });
  assert.equal(line.returnedQuantity, 1);
  assert.ok(line.returnedQuantity <= line.quantity, 'returnedQuantity never exceeds quantity');
  assert.equal(await prisma.saleReturn.count({ where: { saleId: sale.id } }), 1);
  assert.equal(await prisma.saleReturnItem.count({ where: { saleItemId: items[0].id } }), 1);
});

/* ------------------------------------------------------------------ */
/* 11. authentication                                                  */
/* ------------------------------------------------------------------ */

test('11 all three return endpoints require authentication', async () => {
  const post = await req('POST', '/api/sales/1/returns', {
    body: { items: [{ saleItemId: 1, quantity: 1, restock: true }] },
    headers: { 'Idempotency-Key': returnKey() },
  });
  assert.equal(post.status, 401);

  const forSale = await req('GET', '/api/sales/1/returns');
  assert.equal(forSale.status, 401);

  const list = await req('GET', '/api/returns', {
    query: { from: '2026-01-01', to: '2026-12-31' },
  });
  assert.equal(list.status, 401);
});
