// Returns in the daily and P&L reports (Phase 3A).
//
// Safety: every database is a throw-away file under
// <os.tmpdir()>/cosmetic-shop-backend-tests/ via test-support/tempDb.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let reportService;
let returnService;
let ctx;
let categoryId;
let brandId;
let product;

before(async () => {
  ctx = await createTempDb({ prefix: 'report-returns-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  prisma = (await import(backendUrl + 'src/db/prisma.js')).prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  reportService = await import(backendUrl + 'src/services/report.service.js');
  returnService = await import(backendUrl + 'src/services/saleReturn.service.js');

  categoryId = (await prisma.category.create({ data: { name: 'Report Return Category', type: 'COSMETIC' } })).id;
  brandId = (await prisma.brand.create({ data: { name: 'Report Return Brand' } })).id;
  product = await prisma.product.create({
    data: {
      sku: 'REPORT-RETURN-1',
      name: 'Report Return Product',
      type: 'COSMETIC',
      costPrice: 10,
      sellPrice: 50,
      stock: 100,
      categoryId,
      brandId,
    },
  });
});

after(async () => {
  if (prisma) {
    try {
      await prisma.$disconnect();
    } catch {}
  }
  if (ctx) ctx.cleanup();
});

async function createSale({ invoiceNo, createdAt, items, subtotal, discount = 0, total }) {
  return prisma.sale.create({
    data: {
      invoiceNo,
      paymentMethod: 'CASH',
      subtotal,
      discount,
      total,
      cashReceived: total,
      recognizedAmount: total,
      createdAt,
      items: { create: items },
    },
    include: { items: { orderBy: { id: 'asc' } } },
  });
}

async function createReturn(sale, saleItem, quantity, restock, createdAt) {
  const result = await returnService.createSaleReturn(
    sale.id,
    { items: [{ saleItemId: saleItem.id, quantity, restock }] },
    crypto.randomUUID(),
  );
  await prisma.saleReturn.update({ where: { id: result.id }, data: { createdAt } });
  return result;
}

const assertInvariants = (report) => {
  assert.equal(
    report.revenue,
    Math.round((report.knownRevenue + report.costUnknownRevenue) * 100) / 100,
    'revenue = knownRevenue + costUnknownRevenue',
  );
  assert.equal(
    report.grossProfit,
    Math.round((report.knownRevenue - report.cogs) * 100) / 100,
    'grossProfit = knownRevenue - cogs',
  );
  assert.equal(
    report.netProfit,
    Math.round((report.grossProfit - report.expenses - report.stockLosses) * 100) / 100,
    'netProfit = grossProfit - expenses - stockLosses',
  );
  assert.equal(report.netSales, report.revenue, 'netSales aliases revenue');
};

test('returns reduce revenue in the return period and daily reports sum to the month', async () => {
  // S1: Jan 5, known-cost line, 2 x 50 = 100.
  const s1 = await createSale({
    invoiceNo: 'REPORT-RET-1',
    createdAt: new Date('2026-01-05T10:00:00Z'),
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
  });
  // S2: Jan 10, manual/unknown-cost line, 1 x 30 = 30.
  const s2 = await createSale({
    invoiceNo: 'REPORT-RET-2',
    createdAt: new Date('2026-01-10T10:00:00Z'),
    subtotal: 30,
    total: 30,
    items: [{ manualName: 'Manual report line', quantity: 1, unitPrice: 30, unitCost: null, total: 30 }],
  });
  // S3: Feb 3, known-cost line, 3 x 40 = 120 with a 20 discount -> net 100.
  const s3 = await createSale({
    invoiceNo: 'REPORT-RET-3',
    createdAt: new Date('2026-02-03T10:00:00Z'),
    subtotal: 120,
    discount: 20,
    total: 100,
    items: [{ productId: product.id, quantity: 3, unitPrice: 40, unitCost: 10, total: 120 }],
  });

  // R1: Jan 20, 1 of S1's 2 units, restocked -> refund 50, COGS reversal 10.
  await createReturn(s1, s1.items[0], 1, true, new Date('2026-01-20T10:00:00Z'));
  // R2: Jan 25, the manual line, restock forced off -> refund 30, no COGS.
  await createReturn(s2, s2.items[0], 1, true, new Date('2026-01-25T10:00:00Z'));
  // R3: Mar 15, 1 of S3's 3 units, unsellable -> refund 33.33, no COGS reversal.
  await createReturn(s3, s3.items[0], 1, false, new Date('2026-03-15T10:00:00Z'));
  // R4: Mar 20, 1 more unit, restocked -> cumulative 66.67, so refund 33.34,
  // COGS reversal 10.
  await createReturn(s3, s3.items[0], 1, true, new Date('2026-03-20T10:00:00Z'));
  // R5: Mar 25, the last unit, restocked -> exact remainder 33.33, COGS reversal 10.
  await createReturn(s3, s3.items[0], 1, true, new Date('2026-03-25T10:00:00Z'));

  /* ---------------- January ---------------- */

  const jan5 = await reportService.getDailyReport('2026-01-05', 'UTC');
  assert.equal(jan5.revenue, 100);
  assert.equal(jan5.salesReturns, 0);
  assert.equal(jan5.knownRevenue, 100);
  assert.equal(jan5.costUnknownRevenue, 0);
  assert.equal(jan5.cogs, 20);
  assert.equal(jan5.grossProfit, 80);
  assert.equal(jan5.netProfit, 80);
  assert.equal(jan5.salesCount, 1);
  assert.equal(jan5.profitIsComplete, true);
  assertInvariants(jan5);

  const jan10 = await reportService.getDailyReport('2026-01-10', 'UTC');
  assert.equal(jan10.revenue, 30);
  assert.equal(jan10.knownRevenue, 0);
  assert.equal(jan10.costUnknownRevenue, 30);
  assert.equal(jan10.cogs, 0);
  assert.equal(jan10.costUnknownItemCount, 1);
  assert.equal(jan10.profitIsComplete, false);
  assertInvariants(jan10);

  const jan20 = await reportService.getDailyReport('2026-01-20', 'UTC');
  assert.equal(jan20.revenue, -50);
  assert.equal(jan20.salesReturns, 50);
  assert.equal(jan20.knownRevenue, -50);
  assert.equal(jan20.costUnknownRevenue, 0);
  assert.equal(jan20.cogs, -10);
  assert.equal(jan20.grossProfit, -40);
  assert.equal(jan20.netProfit, -40);
  assert.equal(jan20.salesCount, 0);
  assertInvariants(jan20);

  const jan25 = await reportService.getDailyReport('2026-01-25', 'UTC');
  assert.equal(jan25.revenue, -30);
  assert.equal(jan25.salesReturns, 30);
  assert.equal(jan25.knownRevenue, 0);
  assert.equal(jan25.costUnknownRevenue, -30);
  assert.equal(jan25.cogs, 0);
  assert.equal(jan25.grossProfit, 0);
  assert.equal(jan25.netProfit, 0);
  assert.equal(jan25.salesCount, 0);
  assertInvariants(jan25);

  const jan = await reportService.getPnlReport('2026-01-01', '2026-01-31', 'UTC');
  assert.equal(jan.revenue, 50);
  assert.equal(jan.salesReturns, 80);
  assert.equal(jan.discount, 0);
  assert.equal(jan.knownRevenue, 50);
  assert.equal(jan.costUnknownRevenue, 0);
  assert.equal(jan.cogs, 10);
  assert.equal(jan.grossProfit, 40);
  assert.equal(jan.expenses, 0);
  assert.equal(jan.stockLosses, 0);
  assert.equal(jan.netProfit, 40);
  assert.equal(jan.collected, 130);
  assert.equal(jan.outstanding, 0);
  assert.equal(jan.costUnknownItemCount, 1);
  assert.equal(jan.profitIsComplete, false);
  assertInvariants(jan);

  // Daily reports sum exactly to the month.
  const janDays = [jan5, jan10, jan20, jan25];
  const sum = (field) => janDays.reduce((total, day) => total + Math.round(day[field] * 100), 0) / 100;
  for (const field of ['revenue', 'salesReturns', 'knownRevenue', 'costUnknownRevenue', 'cogs', 'grossProfit', 'netProfit']) {
    assert.equal(sum(field), jan[field], `${field} must sum exactly to the January P&L`);
  }

  /* ---------------- February ---------------- */

  const feb3 = await reportService.getDailyReport('2026-02-03', 'UTC');
  assert.equal(feb3.revenue, 100);
  assert.equal(feb3.salesReturns, 0);
  assert.equal(feb3.discount, 20);
  assert.equal(feb3.knownRevenue, 100);
  assert.equal(feb3.costUnknownRevenue, 0);
  assert.equal(feb3.cogs, 30);
  assert.equal(feb3.grossProfit, 70);
  assert.equal(feb3.netProfit, 70);
  assert.equal(feb3.profitIsComplete, true);
  assertInvariants(feb3);

  const feb = await reportService.getPnlReport('2026-02-01', '2026-02-28', 'UTC');
  assert.equal(feb.revenue, 100, 'the sale month is not reduced by a later return');
  assert.equal(feb.salesReturns, 0);
  assert.equal(feb.discount, 20);
  assert.equal(feb.knownRevenue, 100);
  assert.equal(feb.cogs, 30);
  assert.equal(feb.grossProfit, 70);
  assert.equal(feb.netProfit, 70);
  assert.equal(feb.collected, 100);
  assert.equal(feb.outstanding, 0);
  assertInvariants(feb);

  /* ---------------- March ---------------- */

  const mar15 = await reportService.getDailyReport('2026-03-15', 'UTC');
  assert.equal(mar15.revenue, -33.33);
  assert.equal(mar15.salesReturns, 33.33);
  assert.equal(mar15.knownRevenue, -33.33);
  assert.equal(mar15.costUnknownRevenue, 0);
  assert.equal(mar15.cogs, 0, 'an unsellable return does not reverse COGS');
  assert.equal(mar15.grossProfit, -33.33);
  assert.equal(mar15.netProfit, -33.33);
  assertInvariants(mar15);

  const mar20 = await reportService.getDailyReport('2026-03-20', 'UTC');
  assert.equal(mar20.revenue, -33.34);
  assert.equal(mar20.salesReturns, 33.34);
  assert.equal(mar20.cogs, -10, 'a restocked return reverses its COGS');
  assert.equal(mar20.grossProfit, -23.34);
  assert.equal(mar20.netProfit, -23.34);
  assertInvariants(mar20);

  const mar25 = await reportService.getDailyReport('2026-03-25', 'UTC');
  assert.equal(mar25.revenue, -33.33, 'the final return takes the exact remainder');
  assert.equal(mar25.salesReturns, 33.33);
  assert.equal(mar25.cogs, -10);
  assert.equal(mar25.grossProfit, -23.33);
  assert.equal(mar25.netProfit, -23.33);
  assertInvariants(mar25);

  const mar = await reportService.getPnlReport('2026-03-01', '2026-03-31', 'UTC');
  assert.equal(mar.revenue, -100);
  assert.equal(mar.salesReturns, 100);
  assert.equal(mar.discount, 0);
  assert.equal(mar.knownRevenue, -100);
  assert.equal(mar.costUnknownRevenue, 0);
  assert.equal(mar.cogs, -20, 'two of the three returned units were restocked');
  assert.equal(mar.grossProfit, -80);
  assert.equal(mar.netProfit, -80);
  assert.equal(mar.collected, 0);
  assert.equal(mar.outstanding, 0);
  assert.equal(mar.profitIsComplete, true);
  assertInvariants(mar);

  const marDays = [mar15, mar20, mar25];
  const marSum = (field) => marDays.reduce((total, day) => total + Math.round(day[field] * 100), 0) / 100;
  for (const field of ['revenue', 'salesReturns', 'knownRevenue', 'costUnknownRevenue', 'cogs', 'grossProfit', 'netProfit']) {
    assert.equal(marSum(field), mar[field], `${field} must sum exactly to the March P&L`);
  }
});
