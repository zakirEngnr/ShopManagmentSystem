// Regression tests for the raw SQL monetary aggregate boundary.
//
// The libSQL adapter runs with intMode: 'bigint', so a raw SQL aggregate that
// SQLite computes as INTEGER (an empty COALESCE(SUM(...), 0), a COUNT(*))
// arrives as BigInt. report.service.js normalizes the RUPEES monetary
// aggregates explicitly with rawRupeeAggregateToNumber; the general legacy
// toPaisa helper is Number-only again.
//
// The disposable database is created via test-support/tempDb.js; the
// development database is never opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { toPaisa } from '../src/utils/money.js';
import { rawRupeeAggregateToNumber } from '../src/services/report.service.js';

const backendDir = path.resolve(import.meta.dirname, '..');

let prisma;
let reportService;
let ctx;
let categoryId;

function utc(y, m, d, h = 10, minute = 0) {
  return new Date(Date.UTC(y, m - 1, d, h, minute, 0, 0));
}

async function createProduct(overrides = {}) {
  return prisma.product.create({
    data: {
      sku: `RRAW-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name: 'Raw Aggregate Product',
      type: 'COSMETIC',
      costPrice: 10,
      sellPrice: 20,
      stock: 100,
      categoryId,
      ...overrides,
    },
  });
}

async function createSale({
  invoiceNo,
  createdAt,
  subtotal,
  discount = 0,
  paymentMethod = 'CASH',
  customerId,
  recognizedAmount,
  items = [],
}) {
  const total = Number((subtotal - discount).toFixed(2));
  const sale = await prisma.sale.create({
    data: {
      invoiceNo,
      subtotal,
      discount,
      total,
      recognizedAmount: recognizedAmount !== undefined ? recognizedAmount : paymentMethod === 'KHATA' ? 0 : total,
      paymentMethod,
      customerId: customerId ?? null,
      createdAt,
    },
  });
  for (const item of items) {
    await prisma.saleItem.create({
      data: {
        saleId: sale.id,
        productId: item.productId ?? null,
        manualName: item.manualName ?? null,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unitCost: item.unitCost ?? null,
        total: Number((item.unitPrice * item.quantity).toFixed(2)),
      },
    });
  }
  return sale;
}

before(async () => {
  ctx = await createTempDb({ prefix: 'report-raw-', backendDir });
  assertTmpDbUrl(ctx.dbUrl, ctx.realTmp);
  const db = await import('../src/db/prisma.js');
  prisma = db.prisma;
  reportService = (await import('../src/services/report.service.js')).default;
  categoryId = (
    await prisma.category.create({ data: { name: 'Raw Aggregate Category', type: 'COSMETIC' } })
  ).id;
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (ctx) ctx.cleanup();
});

/* ------------------------------------------------------------------ */
/* toPaisa is Number-only again                                        */
/* ------------------------------------------------------------------ */

test('toPaisa(1n) is rejected with the finite-number error', () => {
  assert.throws(() => toPaisa(1n), /toPaisa: value must be a finite number/);
});

test('toPaisa preserves its Number-only behaviour', () => {
  assert.equal(toPaisa(0), 0);
  assert.equal(toPaisa(1), 100);
  assert.equal(toPaisa(100.5), 10050);
  assert.equal(toPaisa(33.33), 3333);
  assert.equal(toPaisa(-1.5), -150);
});

/* ------------------------------------------------------------------ */
/* rawRupeeAggregateToNumber contract                                  */
/* ------------------------------------------------------------------ */

test('an empty raw monetary aggregate (0n) normalizes to zero rupees / zero paisa', () => {
  assert.equal(rawRupeeAggregateToNumber(0n), 0);
  assert.equal(toPaisa(rawRupeeAggregateToNumber(0n)), 0);
});

test('an ordinary Number aggregate keeps its exact value', () => {
  for (const value of [0, 1, 290, 290.5, -10, 1200.25]) {
    assert.equal(rawRupeeAggregateToNumber(value), value);
  }
  assert.equal(toPaisa(rawRupeeAggregateToNumber(1200)), 120000);
  assert.equal(toPaisa(rawRupeeAggregateToNumber(290.5)), 29050);
  assert.equal(rawRupeeAggregateToNumber(9007199254740991n), Number.MAX_SAFE_INTEGER);
});

test('null/undefined aggregates are zero; unsafe BigInt and non-numeric values are rejected', () => {
  assert.equal(rawRupeeAggregateToNumber(null), 0);
  assert.equal(rawRupeeAggregateToNumber(undefined), 0);

  assert.throws(() => rawRupeeAggregateToNumber(9007199254740992n), /safe integer/);
  assert.throws(() => rawRupeeAggregateToNumber(9007199254740993n), /safe integer/);
  assert.throws(() => rawRupeeAggregateToNumber(-9007199254740992n), /safe integer/);

  assert.throws(() => rawRupeeAggregateToNumber(NaN), /finite number/);
  assert.throws(() => rawRupeeAggregateToNumber(Infinity), /finite number/);
  assert.throws(() => rawRupeeAggregateToNumber('1200'), /unsupported aggregate/);
  assert.throws(() => rawRupeeAggregateToNumber({}), /unsupported aggregate/);
});

/* ------------------------------------------------------------------ */
/* Report behaviour (disposable database)                              */
/* ------------------------------------------------------------------ */

test('an empty day still succeeds and returns zero monetary values', async () => {
  const report = await reportService.getDailyReport('2030-01-01', 'UTC');

  assert.equal(report.salesCount, 0);
  assert.equal(report.revenue, 0);
  assert.equal(report.discount, 0);
  assert.equal(report.collected, 0);
  assert.equal(report.outstanding, 0);
  assert.equal(report.cogs, 0);
  assert.equal(report.grossProfit, 0);
  assert.equal(report.expenses, 0);
  assert.equal(report.stockLosses, 0);
  assert.equal(report.netProfit, 0);
  assert.equal(typeof report.salesCount, 'number');
  assert.equal(typeof report.stockLosses, 'number');
});

test('a discounted non-KHATA sale keeps revenue, discount, collected, outstanding, COGS and gross profit', async () => {
  const product = await createProduct({ name: 'Discounted Raw Product' });
  await createSale({
    invoiceNo: 'RRAW-DISC-1',
    createdAt: utc(2026, 1, 15, 10),
    subtotal: 300,
    discount: 10,
    items: [
      { productId: product.id, quantity: 2, unitPrice: 50, unitCost: 20 },
      { productId: product.id, quantity: 10, unitPrice: 20, unitCost: 5 },
    ],
  });

  const report = await reportService.getDailyReport('2026-01-15', 'UTC');

  assert.equal(report.salesCount, 1, 'salesCount is a count, not money');
  assert.equal(report.revenue, 290);
  assert.equal(report.discount, 10);
  assert.equal(report.collected, 290, 'a CASH sale is collected in full');
  assert.equal(report.outstanding, 0);
  assert.equal(report.cogs, 90);
  assert.equal(report.grossProfit, 200);
  assert.equal(report.costUnknownItemCount, 0);
});

test('a KHATA sale keeps collected and outstanding as ordinary Numbers', async () => {
  const customer = await prisma.customer.create({
    data: { name: 'Raw Khata Customer', phone: `+9200${Date.now()}` },
  });
  await createSale({
    invoiceNo: 'RRAW-KHATA-1',
    createdAt: utc(2026, 1, 16, 10),
    subtotal: 100,
    paymentMethod: 'KHATA',
    customerId: customer.id,
    recognizedAmount: 30,
    items: [{ manualName: 'Khata item', quantity: 1, unitPrice: 100 }],
  });
  await prisma.khataTransaction.create({
    data: {
      customerId: customer.id,
      type: 'PAYMENT',
      amount: 30,
      description: 'part payment',
      createdAt: utc(2026, 1, 16, 12),
    },
  });

  const report = await reportService.getDailyReport('2026-01-16', 'UTC');

  assert.equal(report.revenue, 100);
  assert.equal(report.collected, 30);
  assert.equal(report.outstanding, 70);
  assert.equal(typeof report.collected, 'number');
  assert.equal(typeof report.outstanding, 'number');
});

test('stock losses keep their value and the unknown count stays a count', async () => {
  const product = await createProduct({ name: 'Stock Loss Product' });
  await prisma.stockAdjust.create({
    data: {
      productId: product.id,
      delta: -2,
      reason: 'DAMAGE',
      unitCost: 10,
      createdAt: utc(2026, 1, 17, 10),
    },
  });
  await prisma.stockAdjust.create({
    data: {
      productId: product.id,
      delta: -1,
      reason: 'LOSS',
      unitCost: null,
      createdAt: utc(2026, 1, 17, 11),
    },
  });

  const report = await reportService.getDailyReport('2026-01-17', 'UTC');

  assert.equal(report.stockLosses, 20, '2 units x Rs 10');
  assert.equal(report.stockLossUnknownCount, 1, 'one unvalued adjustment');
  assert.equal(typeof report.stockLosses, 'number');
  assert.equal(typeof report.stockLossUnknownCount, 'number');
  assert.ok(report.stockLossUnknownCount < 100, 'the count must not be multiplied by 100');
});