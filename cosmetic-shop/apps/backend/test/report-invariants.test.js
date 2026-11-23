// Report invariant tests (Phase 2B-fix-A Task A5).
//
// Safety: throw-away SQLite file under os.tmpdir() only via test-support/tempDb.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let reportService;
let ctx;

function toPaisa(v) { return Math.round((v || 0) * 100); }

before(async () => {
  ctx = await createTempDb({ prefix: 'invariants-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  prisma = (await import(backendUrl + 'src/db/prisma.js')).prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  reportService = (await import(backendUrl + 'src/services/report.service.js')).default;

  // Create a category and product.
  const category = await prisma.category.create({ data: { name: 'Inv Cat', type: 'COSMETIC' } });
  const product = await prisma.product.create({
    data: { sku: 'INV-1', name: 'Inv Product', type: 'COSMETIC', costPrice: 10, sellPrice: 20, stock: 100, categoryId: category.id },
  });

  // Sales with known and unknown cost over 5 days.
  // Day 1 (Jan 15): known cost item (price 100, cost 60)
  await prisma.sale.create({
    data: {
      invoiceNo: 'INV-D1', subtotal: 100, discount: 0, total: 100, paymentMethod: 'CASH',
      createdAt: new Date('2026-01-15T10:00:00Z'),
      items: { create: [{ productId: product.id, quantity: 1, unitPrice: 100, unitCost: 60, total: 100 }] },
    },
  });
  // Day 2 (Jan 16): manual item (price 50, no cost)
  await prisma.sale.create({
    data: {
      invoiceNo: 'INV-D2', subtotal: 50, discount: 0, total: 50, paymentMethod: 'CASH',
      createdAt: new Date('2026-01-16T10:00:00Z'),
      items: { create: [{ productId: null, quantity: 1, unitPrice: 50, unitCost: null, total: 50, manualName: 'Manual' }] },
    },
  });
  // Day 3 (Jan 17): known cost item (price 80, cost 30)
  await prisma.sale.create({
    data: {
      invoiceNo: 'INV-D3', subtotal: 80, discount: 0, total: 80, paymentMethod: 'CASH',
      createdAt: new Date('2026-01-17T10:00:00Z'),
      items: { create: [{ productId: product.id, quantity: 1, unitPrice: 80, unitCost: 30, total: 80 }] },
    },
  });
  // Day 4 (Jan 18): mixed known + unknown
  await prisma.sale.create({
    data: {
      invoiceNo: 'INV-D4', subtotal: 150, discount: 0, total: 150, paymentMethod: 'CASH',
      createdAt: new Date('2026-01-18T10:00:00Z'),
      items: {
        create: [
          { productId: product.id, quantity: 1, unitPrice: 100, unitCost: 40, total: 100 },
          { productId: null, quantity: 1, unitPrice: 50, unitCost: null, total: 50, manualName: 'Manual2' },
        ],
      },
    },
  });
  // Day 5 (Jan 19): known cost item (price 60, cost 25)
  await prisma.sale.create({
    data: {
      invoiceNo: 'INV-D5', subtotal: 60, discount: 0, total: 60, paymentMethod: 'CASH',
      createdAt: new Date('2026-01-19T10:00:00Z'),
      items: { create: [{ productId: product.id, quantity: 1, unitPrice: 60, unitCost: 25, total: 60 }] },
    },
  });
  // Day 6 (Jan 20): discounted sale (subtotal 100, discount 10, cost 40)
  await prisma.sale.create({
    data: {
      invoiceNo: 'INV-D6', subtotal: 100, discount: 10, total: 90, paymentMethod: 'CASH',
      createdAt: new Date('2026-01-20T10:00:00Z'),
      items: { create: [{ productId: product.id, quantity: 1, unitPrice: 100, unitCost: 40, total: 100 }] },
    },
  });

  // Two expenses
  await prisma.expense.create({ data: { date: new Date('2026-01-15T00:00:00Z'), category: 'RENT', description: 'Rent', amount: 50 } });
  await prisma.expense.create({ data: { date: new Date('2026-01-18T00:00:00Z'), category: 'UTILITIES', description: 'Utilities', amount: 30 } });

  // One DAMAGE adjustment (negative, costPrice 10)
  await prisma.product.update({ where: { id: product.id }, data: { stock: 100 } });
  await prisma.stockAdjust.create({
    data: { productId: product.id, delta: -2, reason: 'DAMAGE', unitCost: 10, createdAt: new Date('2026-01-17T10:00:00Z') },
  });
  await prisma.product.update({ where: { id: product.id }, data: { stock: 98 } });
});

after(async () => {
  if (prisma) { try { await prisma.$disconnect(); } catch {} }
  if (ctx) ctx.cleanup();
});

test('Invariants: netProfit = grossProfit - expenses - stockLosses for the month', async () => {
  const monthly = await reportService.getPnlReport('2026-01-15', '2026-01-20', 'UTC');
  const expected = monthly.grossProfit - monthly.expenses - monthly.stockLosses;
  assert.equal(monthly.netProfit, Math.round(expected * 100) / 100, 'netProfit must equal grossProfit - expenses - stockLosses');
});

test('Invariants: daily totals equal the monthly report', async () => {
  const monthly = await reportService.getPnlReport('2026-01-15', '2026-01-20', 'UTC');
  const days = ['2026-01-15', '2026-01-16', '2026-01-17', '2026-01-18', '2026-01-19', '2026-01-20'];
  const dailyReports = await Promise.all(days.map((d) => reportService.getDailyReport(d, 'UTC')));

  const sum = (field) => dailyReports.reduce((acc, r) => acc + toPaisa(r[field]), 0);

  assert.equal(sum('revenue'), toPaisa(monthly.revenue), 'daily revenue sum must equal monthly');
  assert.equal(sum('cogs'), toPaisa(monthly.cogs), 'daily cogs sum must equal monthly');
  assert.equal(sum('grossProfit'), toPaisa(monthly.grossProfit), 'daily grossProfit sum must equal monthly');
  assert.equal(sum('expenses'), toPaisa(monthly.expenses), 'daily expenses sum must equal monthly');
  assert.equal(sum('stockLosses'), toPaisa(monthly.stockLosses), 'daily stockLosses sum must equal monthly');
  assert.equal(sum('netProfit'), toPaisa(monthly.netProfit), 'daily netProfit sum must equal monthly');
});

test('Invariants: grossProfit = knownRevenue - cogs and revenue = knownRevenue + costUnknownRevenue', async () => {
  const monthly = await reportService.getPnlReport('2026-01-15', '2026-01-20', 'UTC');
  // knownRevenue = (100-0) + 0 + (80-0) + (100-0) + (60-0) + (100-10) = 100+0+80+100+60+90 = 430
  // costUnknownRevenue = 0 + 50 + 0 + 50 + 0 + 0 = 100
  // revenue = 100 + 50 + 80 + 150 + 60 + 90 = 530 = 430 + 100
  // cogs = 60 + 0 + 30 + 40 + 25 + 40 = 195
  // grossProfit = 430 - 195 = 235
  // stockLosses = 20
  // expenses = 80
  // netProfit = 235 - 80 - 20 = 135
  assert.equal(monthly.revenue, 530, 'revenue must be 530');
  assert.equal(monthly.costUnknownRevenue, 100, 'costUnknownRevenue must be 100');
  assert.equal(monthly.costUnknownItemCount, 2, 'costUnknownItemCount must be 2');
  assert.equal(monthly.cogs, 195, 'cogs must be 195');
  assert.equal(monthly.grossProfit, 235, 'grossProfit must be 235');
  assert.equal(monthly.stockLosses, 20, 'stockLosses must be 20');
  assert.equal(monthly.expenses, 80, 'expenses must be 80');
  assert.equal(monthly.netProfit, 135, 'netProfit must be 135');
  assert.equal(monthly.profitIsComplete, false, 'profitIsComplete must be false (unknown cost + stock loss with cost)');
});