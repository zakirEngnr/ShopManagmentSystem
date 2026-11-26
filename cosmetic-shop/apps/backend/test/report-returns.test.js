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
let khataService;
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
  khataService = await import(backendUrl + 'src/services/khata.service.js');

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

async function createCustomer({ name, type = 'RETAIL' }) {
  return prisma.customer.create({
    data: {
      name,
      phone: `+92312${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`,
      type,
      balance: 0,
    },
  });
}

async function createKhataSale({ invoiceNo, createdAt, customerId, items, subtotal, discount = 0, total }) {
  return prisma.sale.create({
    data: {
      invoiceNo,
      paymentMethod: 'KHATA',
      subtotal,
      discount,
      total,
      recognizedAmount: 0,
      customerId,
      createdAt,
      items: { create: items },
    },
    include: { items: { orderBy: { id: 'asc' } } },
  });
}

async function recordKhataSale(customerId, sale, amount, createdAt) {
  const result = await khataService.recordSale(customerId, sale.id, amount, `KHATA sale ${sale.invoiceNo}`);
  await prisma.khataTransaction.update({
    where: { id: result.transaction.id },
    data: { createdAt },
  });
  return result;
}

async function recordKhataPayment(customerId, amount, createdAt) {
  const result = await khataService.recordPayment(customerId, amount, 'Payment');
  await prisma.khataTransaction.update({
    where: { id: result.transaction.id },
    data: { createdAt },
  });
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

test('collected money ignores RETURN ledger rows', async () => {
  const customer = await prisma.customer.create({
    data: {
      name: 'Report Return Ledger Customer',
      phone: `+92300${Date.now()}`,
      type: 'RETAIL',
      balance: 0,
    },
  });
  const sale = await prisma.sale.create({
    data: {
      invoiceNo: 'REPORT-RET-KHATA-1',
      paymentMethod: 'KHATA',
      subtotal: 100,
      discount: 0,
      total: 100,
      recognizedAmount: 0,
      customerId: customer.id,
      createdAt: new Date('2026-04-05T10:00:00Z'),
      items: {
        create: [{ productId: product.id, quantity: 5, unitPrice: 20, unitCost: 10, total: 100 }],
      },
    },
    include: { items: { orderBy: { id: 'asc' } } },
  });

  await khataService.recordSale(customer.id, sale.id, 100, 'KHATA sale');
  const payment = await khataService.recordPayment(customer.id, 40, 'Payment');
  await prisma.khataTransaction.update({
    where: { id: payment.transaction.id },
    data: { createdAt: new Date('2026-04-10T10:00:00Z') },
  });

  await createReturn(sale, sale.items[0], 1, true, new Date('2026-04-20T10:00:00Z'));

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), 40);
  const saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 60);

  const apr = await reportService.getPnlReport('2026-04-01', '2026-04-30', 'UTC');
  assert.equal(apr.revenue, 80);
  assert.equal(apr.salesReturns, 20);
  assert.equal(apr.collected, 40, 'a RETURN row must not be counted as collected money');
  assert.equal(apr.outstanding, 40);
});

test('a. a KHATA return reduces revenue, collected stays payments-only and outstanding follows recognizedAmount', async () => {
  const customer = await createCustomer({ name: 'Report KHATA A' });
  const sale = await createKhataSale({
    invoiceNo: 'REPORT-RET-A-1',
    createdAt: new Date('2026-05-05T10:00:00Z'),
    customerId: customer.id,
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
  });
  await recordKhataSale(customer.id, sale, 100, new Date('2026-05-05T10:00:00Z'));
  await recordKhataPayment(customer.id, 40, new Date('2026-05-10T10:00:00Z'));
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-05-20T10:00:00Z'));

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), 10);
  const saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 90);

  const may = await reportService.getPnlReport('2026-05-01', '2026-05-31', 'UTC');
  assert.equal(may.revenue, 50);
  assert.equal(may.salesReturns, 50);
  assert.equal(may.collected, 40);
  assert.equal(may.outstanding, 10);
  assert.equal(may.knownRevenue, 50);
  assert.equal(may.cogs, 10);
  assert.equal(may.grossProfit, 40);
  assert.equal(may.netProfit, 40);
  assertInvariants(may);
});

test('b. a fully paid KHATA return creates an advance but collected and outstanding stay correct', async () => {
  const customer = await createCustomer({ name: 'Report KHATA B' });
  const sale = await createKhataSale({
    invoiceNo: 'REPORT-RET-B-1',
    createdAt: new Date('2026-06-05T10:00:00Z'),
    customerId: customer.id,
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 1, unitPrice: 100, unitCost: 10, total: 100 }],
  });
  await recordKhataSale(customer.id, sale, 100, new Date('2026-06-05T10:00:00Z'));
  await recordKhataPayment(customer.id, 100, new Date('2026-06-10T10:00:00Z'));
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-06-20T10:00:00Z'));

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), -100);

  const jun = await reportService.getPnlReport('2026-06-01', '2026-06-30', 'UTC');
  assert.equal(jun.revenue, 0);
  assert.equal(jun.salesReturns, 100);
  assert.equal(jun.collected, 100);
  assert.equal(jun.outstanding, 0);
  assert.equal(jun.knownRevenue, 0);
  assert.equal(jun.cogs, 0);
  assert.equal(jun.grossProfit, 0);
  assert.equal(jun.netProfit, 0);
  assertInvariants(jun);
});

test('c. a manual debt is excluded from report outstanding after a KHATA return', async () => {
  const customer = await createCustomer({ name: 'Report KHATA C', type: 'BUSINESS' });
  const sale = await createKhataSale({
    invoiceNo: 'REPORT-RET-C-1',
    createdAt: new Date('2026-07-05T10:00:00Z'),
    customerId: customer.id,
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
  });
  await recordKhataSale(customer.id, sale, 100, new Date('2026-07-05T10:00:00Z'));
  const debt = await khataService.recordDebt(customer.id, 30, 'Manual debt');
  await prisma.khataTransaction.update({
    where: { id: debt.transaction.id },
    data: { createdAt: new Date('2026-07-06T10:00:00Z') },
  });
  await recordKhataPayment(customer.id, 40, new Date('2026-07-10T10:00:00Z'));
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-07-20T10:00:00Z'));

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), 40);

  const jul = await reportService.getPnlReport('2026-07-01', '2026-07-31', 'UTC');
  assert.equal(jul.revenue, 50);
  assert.equal(jul.salesReturns, 50);
  assert.equal(jul.collected, 40);
  assert.equal(jul.outstanding, 10);
  assert.equal(jul.knownRevenue, 50);
  assert.equal(jul.cogs, 10);
  assert.equal(jul.grossProfit, 40);
  assertInvariants(jul);
});

test('d. daily reports for a KHATA return day sum to the month', async () => {
  const customer = await createCustomer({ name: 'Report KHATA D' });
  const sale = await createKhataSale({
    invoiceNo: 'REPORT-RET-D-1',
    createdAt: new Date('2026-08-05T10:00:00Z'),
    customerId: customer.id,
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
  });
  await recordKhataSale(customer.id, sale, 100, new Date('2026-08-05T10:00:00Z'));
  await recordKhataPayment(customer.id, 40, new Date('2026-08-10T10:00:00Z'));
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-08-20T10:00:00Z'));

  const aug5 = await reportService.getDailyReport('2026-08-05', 'UTC');
  const aug10 = await reportService.getDailyReport('2026-08-10', 'UTC');
  const aug20 = await reportService.getDailyReport('2026-08-20', 'UTC');
  const aug = await reportService.getPnlReport('2026-08-01', '2026-08-31', 'UTC');

  assert.equal(aug5.revenue, 100);
  assert.equal(aug5.collected, 0);
  assert.equal(aug5.outstanding, 10);
  assert.equal(aug10.revenue, 0);
  assert.equal(aug10.collected, 40);
  assert.equal(aug20.revenue, -50);
  assert.equal(aug20.salesReturns, 50);
  assert.equal(aug20.collected, 0);
  assert.equal(aug5.revenue + aug10.revenue + aug20.revenue, aug.revenue);
  assert.equal(aug5.collected + aug10.collected + aug20.collected, aug.collected);
  assert.equal(aug.revenue, 50);
  assert.equal(aug.collected, 40);
  assert.equal(aug.outstanding, 10);
  assertInvariants(aug);
});

test('e. a discounted KHATA return refunds the net line and reports it', async () => {
  const customer = await createCustomer({ name: 'Report KHATA E' });
  const sale = await createKhataSale({
    invoiceNo: 'REPORT-RET-E-1',
    createdAt: new Date('2026-09-05T10:00:00Z'),
    customerId: customer.id,
    subtotal: 150,
    discount: 30,
    total: 120,
    items: [{ productId: product.id, quantity: 3, unitPrice: 50, unitCost: 10, total: 150 }],
  });
  await recordKhataSale(customer.id, sale, 120, new Date('2026-09-05T10:00:00Z'));
  await recordKhataPayment(customer.id, 60, new Date('2026-09-10T10:00:00Z'));
  const returned = await createReturn(sale, sale.items[0], 1, true, new Date('2026-09-20T10:00:00Z'));
  assert.equal(Number(returned.total), 40);

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), 20);
  const saleRow = await prisma.sale.findUnique({ where: { id: sale.id } });
  assert.equal(Number(saleRow.recognizedAmount), 100);

  const sep = await reportService.getPnlReport('2026-09-01', '2026-09-30', 'UTC');
  assert.equal(sep.revenue, 80);
  assert.equal(sep.salesReturns, 40);
  assert.equal(sep.collected, 60);
  assert.equal(sep.outstanding, 20);
  assert.equal(sep.knownRevenue, 80);
  assert.equal(sep.cogs, 20);
  assert.equal(sep.grossProfit, 60);
  assert.equal(sep.netProfit, 60);
  assertInvariants(sep);
});

test('f. a manual KHATA line return affects unknown-cost revenue and profit completeness', async () => {
  const customer = await createCustomer({ name: 'Report KHATA F' });
  const sale = await createKhataSale({
    invoiceNo: 'REPORT-RET-F-1',
    createdAt: new Date('2026-10-05T10:00:00Z'),
    customerId: customer.id,
    subtotal: 100,
    total: 100,
    items: [{ manualName: 'Manual KHATA line', quantity: 2, unitPrice: 50, total: 100 }],
  });
  await recordKhataSale(customer.id, sale, 100, new Date('2026-10-05T10:00:00Z'));
  await recordKhataPayment(customer.id, 40, new Date('2026-10-10T10:00:00Z'));
  const adjustmentsBefore = await prisma.stockAdjust.count();
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-10-20T10:00:00Z'));
  assert.equal(await prisma.stockAdjust.count(), adjustmentsBefore);

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), 10);

  const oct = await reportService.getPnlReport('2026-10-01', '2026-10-31', 'UTC');
  assert.equal(oct.revenue, 50);
  assert.equal(oct.salesReturns, 50);
  assert.equal(oct.knownRevenue, 0);
  assert.equal(oct.costUnknownRevenue, 50);
  assert.equal(oct.cogs, 0);
  assert.equal(oct.costUnknownItemCount, 1);
  assert.equal(oct.profitIsComplete, false);
  assert.equal(oct.collected, 40);
  assert.equal(oct.outstanding, 10);
  assertInvariants(oct);
});

test('g. a cash return writes no RETURN ledger and does not reduce collected', async () => {
  const customer = await createCustomer({ name: 'Report Cash G' });
  const sale = await prisma.sale.create({
    data: {
      invoiceNo: 'REPORT-RET-G-1',
      paymentMethod: 'CASH',
      subtotal: 100,
      discount: 0,
      total: 100,
      cashReceived: 100,
      recognizedAmount: 100,
      customerId: customer.id,
      createdAt: new Date('2026-11-05T10:00:00Z'),
      items: {
        create: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
      },
    },
    include: { items: { orderBy: { id: 'asc' } } },
  });
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-11-20T10:00:00Z'));

  const customerRow = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(Number(customerRow.balance), 0);
  assert.equal(await prisma.khataTransaction.count({ where: { customerId: customer.id } }), 0);

  const nov = await reportService.getPnlReport('2026-11-01', '2026-11-30', 'UTC');
  assert.equal(nov.revenue, 50);
  assert.equal(nov.salesReturns, 50);
  assert.equal(nov.collected, 100);
  assert.equal(nov.outstanding, 0);
  assert.equal(nov.knownRevenue, 50);
  assert.equal(nov.cogs, 10);
  assert.equal(nov.grossProfit, 40);
  assert.equal(nov.netProfit, 40);
  assertInvariants(nov);
});

test('R4 a discounted sale partial return refunds the net price and matches the refund rows', async () => {
  const sale = await createSale({
    invoiceNo: 'REPORT-RET-R4-1',
    createdAt: new Date('2027-04-05T10:00:00Z'),
    subtotal: 150,
    discount: 30,
    total: 120,
    items: [{ productId: product.id, quantity: 3, unitPrice: 50, unitCost: 10, total: 150 }],
  });
  const returned = await createReturn(sale, sale.items[0], 1, true, new Date('2027-04-20T10:00:00Z'));
  assert.equal(Number(returned.total), 40);

  const refundRows = await prisma.saleReturnItem.findMany({ where: { saleItemId: sale.items[0].id } });
  assert.equal(refundRows.length, 1);
  const refundPaisa = refundRows.reduce(
    (sum, row) => sum + Math.round(Number(row.refundAmount) * 100),
    0,
  );
  assert.equal(refundPaisa, 4000);

  const apr = await reportService.getPnlReport('2027-04-01', '2027-04-30', 'UTC');
  assert.equal(apr.revenue, 80);
  assert.equal(apr.salesReturns, 40);
  assert.equal(apr.salesReturns, refundPaisa / 100, 'the report agrees with the refund rows');
  assert.equal(apr.revenue, Math.round(Number(sale.total) * 100 - refundPaisa) / 100);
  assert.equal(apr.cogs, 20);
  assert.equal(apr.grossProfit, 60);
  assert.equal(apr.netProfit, 60);
  assertInvariants(apr);
});

test('R6 a three-month P&L equals the sum of the three monthly P&Ls', async () => {
  const janSale = await createSale({
    invoiceNo: 'REPORT-RET-R6-JAN',
    createdAt: new Date('2027-01-05T10:00:00Z'),
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
  });
  await createReturn(janSale, janSale.items[0], 1, true, new Date('2027-01-20T10:00:00Z'));

  await createSale({
    invoiceNo: 'REPORT-RET-R6-FEB',
    createdAt: new Date('2027-02-05T10:00:00Z'),
    subtotal: 30,
    total: 30,
    items: [{ manualName: 'R6 manual line', quantity: 1, unitPrice: 30, unitCost: null, total: 30 }],
  });

  const marSale = await createSale({
    invoiceNo: 'REPORT-RET-R6-MAR',
    createdAt: new Date('2027-03-05T10:00:00Z'),
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 1, unitPrice: 100, unitCost: 10, total: 100 }],
  });
  await createReturn(marSale, marSale.items[0], 1, false, new Date('2027-03-20T10:00:00Z'));

  const months = [
    await reportService.getPnlReport('2027-01-01', '2027-01-31', 'UTC'),
    await reportService.getPnlReport('2027-02-01', '2027-02-28', 'UTC'),
    await reportService.getPnlReport('2027-03-01', '2027-03-31', 'UTC'),
  ];
  const range = await reportService.getPnlReport('2027-01-01', '2027-03-31', 'UTC');

  assert.equal(months[0].revenue, 50);
  assert.equal(months[0].salesReturns, 50);
  assert.equal(months[1].revenue, 30);
  assert.equal(months[1].costUnknownRevenue, 30);
  assert.equal(months[2].revenue, 0);
  assert.equal(months[2].salesReturns, 100);
  assert.equal(range.revenue, 80);
  assert.equal(range.salesReturns, 150);
  assert.equal(range.knownRevenue, 50);
  assert.equal(range.costUnknownRevenue, 30);
  assert.equal(range.cogs, 20);
  assert.equal(range.grossProfit, 30);
  assert.equal(range.netProfit, 30);

  const fields = [
    'revenue',
    'salesReturns',
    'knownRevenue',
    'costUnknownRevenue',
    'cogs',
    'grossProfit',
    'netProfit',
    'discount',
    'expenses',
    'stockLosses',
  ];
  for (const field of fields) {
    const sum = months.reduce((total, month) => total + Math.round(month[field] * 100), 0) / 100;
    assert.equal(sum, range[field], `${field} must equal the sum of the three monthly P&Ls`);
  }
  assertInvariants(range);
  for (const month of months) assertInvariants(month);
});

test('R2 returns at the Karachi month boundary land in the correct month', async () => {
  const beforeNov = await reportService.getPnlReport('2026-11-01', '2026-11-30', 'Asia/Karachi');
  const beforeDec = await reportService.getPnlReport('2026-12-01', '2026-12-31', 'Asia/Karachi');

  const sale = await createSale({
    invoiceNo: 'REPORT-RET-R2-1',
    createdAt: new Date('2026-10-05T10:00:00Z'),
    subtotal: 100,
    total: 100,
    items: [{ productId: product.id, quantity: 2, unitPrice: 50, unitCost: 10, total: 100 }],
  });
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-11-30T18:59:59Z'));
  await createReturn(sale, sale.items[0], 1, true, new Date('2026-11-30T19:00:00Z'));

  const nov = await reportService.getPnlReport('2026-11-01', '2026-11-30', 'Asia/Karachi');
  const dec = await reportService.getPnlReport('2026-12-01', '2026-12-31', 'Asia/Karachi');
  const delta = (after, before, field) =>
    Math.round((after[field] - before[field]) * 100) / 100;

  for (const [field, expected] of Object.entries({
    revenue: -50,
    salesReturns: 50,
    cogs: -10,
    grossProfit: -40,
    netProfit: -40,
  })) {
    assert.equal(delta(nov, beforeNov, field), expected, `November ${field}`);
    assert.equal(delta(dec, beforeDec, field), expected, `December ${field}`);
  }
  assertInvariants(nov);
  assertInvariants(dec);
});
