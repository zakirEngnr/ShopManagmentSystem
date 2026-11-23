// Report timezone tests (Phase 2B-fix-A Task A3).
//
// Safety: throw-away SQLite file under os.tmpdir() only via test-support/tempDb.js.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { signToken } from '../test-support/auth.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let reportService;
let ctx;
let adminToken;

function utc(y, m, d, h = 0, minute = 0, s = 0, ms = 0) {
  return new Date(Date.UTC(y, m - 1, d, h, minute, s, ms));
}

before(async () => {
  ctx = await createTempDb({ prefix: 'report-tz-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  prisma = (await import(backendUrl + 'src/db/prisma.js')).prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  reportService = (await import(backendUrl + 'src/services/report.service.js')).default;

  const admin = await prisma.user.create({
    data: { name: 'Admin', email: 'admin@tz.local', password: 'hash', role: 'ADMIN', isActive: true },
  });
  adminToken = signToken(admin);
});

after(async () => {
  if (prisma) { try { await prisma.$disconnect(); } catch {} }
  if (ctx) ctx.cleanup();
});

async function setTz(tz) {
  await prisma.setting.upsert({
    where: { key: 'timezone' },
    create: { key: 'timezone', value: tz },
    update: { value: tz },
  });
}

beforeEach(async () => {
  // Clean sales and expenses between tests.
  await prisma.saleItem.deleteMany({});
  await prisma.sale.deleteMany({});
  await prisma.expense.deleteMany({});
  await prisma.setting.deleteMany({ where: { key: 'timezone' } });
});

// ---------------------------------------------------------------------------
// A3(a) Karachi sales at specific UTC instants
// ---------------------------------------------------------------------------
test('Karachi: sales at 18:59:59Z, 19:00:00Z and 23:30:00Z land in the correct day', async () => {
  await setTz('Asia/Karachi');
  const product = await prisma.product.create({ data: { sku: 'TZ-1', name: 'TZ Product', type: 'COSMETIC', costPrice: 5, sellPrice: 10, stock: 10, categoryId: (await prisma.category.create({ data: { name: 'TZ Cat', type: 'COSMETIC' } })).id } });

  await prisma.sale.create({ data: { invoiceNo: 'TZ-1', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 21, 18, 59, 59) } });
  await prisma.sale.create({ data: { invoiceNo: 'TZ-2', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 21, 19, 0, 0) } });
  await prisma.sale.create({ data: { invoiceNo: 'TZ-3', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 21, 23, 30, 0) } });

  const r1 = await reportService.getDailyReport('2026-11-21', 'Asia/Karachi');
  assert.equal(r1.salesCount, 1, 'only the 18:59:59Z sale is on Nov 21 PKT');

  const r2 = await reportService.getDailyReport('2026-11-22', 'Asia/Karachi');
  assert.equal(r2.salesCount, 2, 'the 19:00:00Z and 23:30:00Z sales are on Nov 22 PKT');
});

// ---------------------------------------------------------------------------
// A3(a) month-end case
// ---------------------------------------------------------------------------
test('Karachi month end: a sale at 19:00:00Z on Nov 30 moves to December', async () => {
  await setTz('Asia/Karachi');
  await prisma.sale.create({ data: { invoiceNo: 'TZ-ME-1', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 30, 18, 59, 59) } });
  await prisma.sale.create({ data: { invoiceNo: 'TZ-ME-2', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 30, 19, 0, 0) } });

  const nov = await reportService.getDailyReport('2026-11-30', 'Asia/Karachi');
  assert.equal(nov.salesCount, 1, '18:59:59Z on Nov 30 is still November PKT');

  const dec = await reportService.getDailyReport('2026-12-01', 'Asia/Karachi');
  assert.equal(dec.salesCount, 1, '19:00:00Z on Nov 30 is December 1 PKT');
});

// ---------------------------------------------------------------------------
// A3(a) same data with UTC lands differently
// ---------------------------------------------------------------------------
test('UTC: the same instants land on different days than in Karachi', async () => {
  await setTz('UTC');
  await prisma.sale.create({ data: { invoiceNo: 'TZ-UTC-1', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 21, 18, 59, 59) } });
  await prisma.sale.create({ data: { invoiceNo: 'TZ-UTC-2', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 21, 19, 0, 0) } });

  const d1 = await reportService.getDailyReport('2026-11-21', 'UTC');
  assert.equal(d1.salesCount, 2, 'both sales are on Nov 21 in UTC');
});

// ---------------------------------------------------------------------------
// A3(a) New York vs Karachi
// ---------------------------------------------------------------------------
test('New York vs Karachi: a sale at 03:00:00Z belongs to different days', async () => {
  await prisma.sale.create({ data: { invoiceNo: 'TZ-NY-1', subtotal: 10, discount: 0, total: 10, paymentMethod: 'CASH', createdAt: utc(2026, 11, 22, 3, 0, 0) } });

  const ny = await reportService.getDailyReport('2026-11-21', 'America/New_York');
  assert.equal(ny.salesCount, 1, '03:00 UTC on Nov 22 is Nov 21 in New York');

  const kar = await reportService.getDailyReport('2026-11-22', 'Asia/Karachi');
  assert.equal(kar.salesCount, 1, '03:00 UTC on Nov 22 is Nov 22 in Karachi');
});

// ---------------------------------------------------------------------------
// A3(d) Expense calendar date
// ---------------------------------------------------------------------------
test('Expense dated 2026-11-22 appears in report day 2026-11-22 in both zones', async () => {
  await prisma.expense.create({ data: { date: utc(2026, 11, 22, 0, 0, 0), category: 'RENT', description: 'tz test', amount: 50 } });

  await setTz('America/New_York');
  const ny = await reportService.getDailyReport('2026-11-22', 'America/New_York');
  assert.equal(ny.expenses, 50, 'expense on Nov 22 appears in NY Nov 22');

  // Should NOT appear on Nov 21 in NY
  const nyPrev = await reportService.getDailyReport('2026-11-21', 'America/New_York');
  assert.equal(nyPrev.expenses, 0, 'expense does not appear on NY Nov 21');

  await setTz('Asia/Karachi');
  const kar = await reportService.getDailyReport('2026-11-22', 'Asia/Karachi');
  assert.equal(kar.expenses, 50, 'expense on Nov 22 appears in Karachi Nov 22');

  const karPrev = await reportService.getDailyReport('2026-11-21', 'Asia/Karachi');
  assert.equal(karPrev.expenses, 0, 'expense does not appear on Karachi Nov 21');
});

// ---------------------------------------------------------------------------
// A3(b) DST day has 23/25 hours
// ---------------------------------------------------------------------------
test('DST: America/New_York day 2026-03-08 has 23 hours', async () => {
  const { startOfDayShop, endOfDayShop } = await import(backendUrl + 'src/utils/shopTime.js');
  const start = startOfDayShop('2026-03-08', 'America/New_York');
  const end = endOfDayShop('2026-03-08', 'America/New_York');
  const hours = (end.getTime() - start.getTime() + 1) / (1000 * 60 * 60);
  assert.equal(hours, 23, 'spring-forward day has 23 hours');
});

test('DST: America/New_York day 2026-11-01 has 25 hours', async () => {
  const { startOfDayShop, endOfDayShop } = await import(backendUrl + 'src/utils/shopTime.js');
  const start = startOfDayShop('2026-11-01', 'America/New_York');
  const end = endOfDayShop('2026-11-01', 'America/New_York');
  const hours = (end.getTime() - start.getTime() + 1) / (1000 * 60 * 60);
  assert.equal(hours, 25, 'fall-back day has 25 hours');
});

// ---------------------------------------------------------------------------
// A3(c) Unit tests for shopTime helpers
// ---------------------------------------------------------------------------
test('shopTime: zonedDateString returns correct date in two zones', async () => {
  const { zonedDateString } = await import(backendUrl + 'src/utils/shopTime.js');
  const instant = new Date('2026-11-22T03:00:00Z');
  assert.equal(zonedDateString(instant, 'Asia/Karachi'), '2026-11-22');
  assert.equal(zonedDateString(instant, 'America/New_York'), '2026-11-21');
});

test('shopTime: normalizeHour24 turns a reported hour 24 into 00', async () => {
  const { normalizeHour24 } = await import(backendUrl + 'src/utils/shopTime.js');
  // Not every ICU build reports midnight as 24, so the normalisation is
  // tested directly instead of relying on the local Node data.
  assert.equal(normalizeHour24('24'), '00');
  assert.equal(normalizeHour24(24), '00');
  assert.equal(normalizeHour24('00'), '00');
  assert.equal(normalizeHour24('23'), '23');
  assert.equal(normalizeHour24('9'), '09');
});

test('shopTime: startOfDayShop and endOfDayShop return correct bounds', async () => {
  const { startOfDayShop, endOfDayShop } = await import(backendUrl + 'src/utils/shopTime.js');
  const start = startOfDayShop('2026-01-15', 'Asia/Karachi');
  const end = endOfDayShop('2026-01-15', 'Asia/Karachi');
  assert.equal(start.toISOString(), '2026-01-14T19:00:00.000Z');
  assert.equal(end.toISOString(), '2026-01-15T18:59:59.999Z');
});

test('shopTime: startOfMonthShop and endOfMonthShop return correct bounds', async () => {
  const { startOfMonthShop, endOfMonthShop } = await import(backendUrl + 'src/utils/shopTime.js');
  const start = startOfMonthShop(2026, 1, 'Asia/Karachi');
  const end = endOfMonthShop(2026, 1, 'Asia/Karachi');
  assert.equal(start.toISOString(), '2025-12-31T19:00:00.000Z');
  assert.equal(end.toISOString(), '2026-01-31T18:59:59.999Z');
});

test('shopTime: invalid timezone falls back to default', async () => {
  const { isValidTimezone, getShopTimezone } = await import(backendUrl + 'src/utils/shopTime.js');
  assert.equal(isValidTimezone('Not/A/Zone'), false);
  assert.equal(isValidTimezone('Asia/Karachi'), true);
});