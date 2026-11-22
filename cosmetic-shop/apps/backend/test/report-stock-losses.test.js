// Report stock-loss tests (Phase 2B-fix-A Task A4).
//
// Safety: throw-away SQLite file under os.tmpdir() only via test-support/tempDb.js.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let reportService;
let stockService;
let ctx;
let userId;
let productId;

before(async () => {
  ctx = await createTempDb({ prefix: 'stock-loss-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  prisma = (await import(backendUrl + 'src/db/prisma.js')).prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  reportService = (await import(backendUrl + 'src/services/report.service.js')).default;
  stockService = await import(backendUrl + 'src/services/stock.service.js');

  const user = await prisma.user.create({
    data: { name: 'Admin', email: 'admin@stockloss.local', password: 'hash', role: 'ADMIN', isActive: true },
  });
  userId = user.id;

  const category = await prisma.category.create({ data: { name: 'StockLoss Cat', type: 'COSMETIC' } });
  const product = await prisma.product.create({
    data: { sku: 'SL-1', name: 'StockLoss Product', type: 'COSMETIC', costPrice: 40, sellPrice: 100, stock: 100, categoryId: category.id },
  });
  productId = product.id;
});

after(async () => {
  if (prisma) { try { await prisma.$disconnect(); } catch {} }
  if (ctx) ctx.cleanup();
});

beforeEach(async () => {
  // Reset stock and adjustments between tests.
  await prisma.stockAdjust.deleteMany({});
  await prisma.product.update({ where: { id: productId }, data: { stock: 100 } });
  await prisma.expense.deleteMany({});
  await prisma.saleItem.deleteMany({});
  await prisma.sale.deleteMany({});
});

test('DAMAGE adjustment of -3 on costPrice 40 reduces netProfit by exactly 120', async () => {
  const before = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  const baseNetProfit = before.netProfit;

  await stockService.adjustStock(userId, { productId, delta: -3, reason: 'DAMAGE' });

  const after = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  assert.equal(after.stockLosses, 120, 'stockLosses must be 120');
  assert.equal(after.netProfit, baseNetProfit - 120, 'netProfit must drop by 120');
});

test('LOSS behaves the same; CORRECTION and RETURN do not change stockLosses', async () => {
  // LOSS
  const base1 = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  await stockService.adjustStock(userId, { productId, delta: -2, reason: 'LOSS' });
  const afterLoss = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  assert.equal(afterLoss.stockLosses, 80, 'LOSS stockLosses must be 80');
  assert.equal(afterLoss.netProfit, base1.netProfit - 80, 'LOSS reduces netProfit by 80');

  // CORRECTION (negative) - should NOT affect stockLosses
  const beforeCorr = afterLoss.stockLosses;
  await stockService.adjustStock(userId, { productId, delta: -1, reason: 'CORRECTION' });
  const afterCorr = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  assert.equal(afterCorr.stockLosses, beforeCorr, 'CORRECTION must not change stockLosses');

  // RETURN (negative) - should NOT affect stockLosses
  await stockService.adjustStock(userId, { productId, delta: -1, reason: 'RETURN' });
  const afterRet = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  assert.equal(afterRet.stockLosses, beforeCorr, 'RETURN must not change stockLosses');
});

test('A positive adjustment never changes stockLosses', async () => {
  const before = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  await stockService.adjustStock(userId, { productId, delta: 5, reason: 'DAMAGE', unitCost: 40 });
  const after = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  assert.equal(after.stockLosses, before.stockLosses, 'positive adjustment must not change stockLosses');
});

test('A historic DAMAGE row with null unitCost is counted but not valued', async () => {
  // Insert a historic DAMAGE row directly with null unitCost.
  await prisma.stockAdjust.create({
    data: { productId, delta: -2, reason: 'DAMAGE', unitCost: null },
  });

  const report = await reportService.getPnlReport('2026-01-01', '2026-12-31');
  assert.equal(report.stockLossUnknownCount, 1, 'stockLossUnknownCount must be 1');
  assert.equal(report.profitIsComplete, false, 'profitIsComplete must be false');
  // stockLosses should not include the null-cost row.
  assert.equal(report.stockLosses, 0, 'null-cost loss must not be valued');
});

test('Atomicity: trigger on StockAdjust insert leaves stock unchanged', async () => {
  const stockBefore = (await prisma.product.findUnique({ where: { id: productId } })).stock;

  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_stock_adjust_failure"');
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "force_stock_adjust_failure"
    BEFORE INSERT ON "StockAdjust"
    BEGIN
      SELECT RAISE(ABORT, 'forced StockAdjust insert failure');
    END;
  `);

  try {
    let thrown = null;
    try {
      await stockService.adjustStock(userId, { productId, delta: -2, reason: 'DAMAGE' });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, 'adjustment must throw when trigger fires');

    const stockAfter = (await prisma.product.findUnique({ where: { id: productId } })).stock;
    assert.equal(stockAfter, stockBefore, 'product.stock must be unchanged');

    const adjustCount = await prisma.stockAdjust.count({ where: { productId } });
    assert.equal(adjustCount, 0, 'no StockAdjust row must remain');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_stock_adjust_failure"');
  }
});

test('Atomicity: trigger on Product update leaves no StockAdjust row', async () => {
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_product_update_failure"');
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "force_product_update_failure"
    BEFORE UPDATE ON "Product"
    BEGIN
      SELECT RAISE(ABORT, 'forced Product update failure');
    END;
  `);

  try {
    let thrown = null;
    try {
      await stockService.adjustStock(userId, { productId, delta: -2, reason: 'DAMAGE' });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, 'adjustment must throw when trigger fires');

    const adjustCount = await prisma.stockAdjust.count({ where: { productId } });
    assert.equal(adjustCount, 0, 'no StockAdjust row must remain');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_product_update_failure"');
  }
});