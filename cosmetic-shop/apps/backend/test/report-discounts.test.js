// Report discount-awareness tests (Phase 2B-fix-A3 Task A2).
//
// Safety: throw-away SQLite file under os.tmpdir() only via test-support/tempDb.js.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { signToken } from '../test-support/auth.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let app;
let adminToken;
let ctx;
let categoryId;
let reportService;

const REPORTS = '/api/reports';

function utc(y, m, d, h = 10, minute = 0, s = 0, ms = 0) {
  return new Date(Date.UTC(y, m - 1, d, h, minute, s, ms));
}

async function createProduct(data = {}) {
  return prisma.product.create({
    data: {
      sku: `RP-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name: 'Discount Product',
      type: 'COSMETIC',
      costPrice: 10,
      sellPrice: 20,
      stock: 10,
      categoryId,
      ...data,
    },
  });
}

async function createSaleDirect({ invoiceNo, createdAt, subtotal, discount = 0, items = [] }) {
  const sale = await prisma.sale.create({
    data: {
      invoiceNo,
      subtotal,
      discount,
      total: Number((subtotal - discount).toFixed(2)),
      paymentMethod: 'CASH',
      createdAt,
    },
  });
  for (const it of items) {
    await prisma.saleItem.create({
      data: {
        saleId: sale.id,
        productId: it.productId === undefined ? null : it.productId,
        manualName: it.manualName === undefined ? null : it.manualName,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        unitCost: it.unitCost === undefined ? null : it.unitCost,
        total: Number((it.unitPrice * it.quantity).toFixed(2)),
      },
    });
  }
  return sale;
}

before(async () => {
  ctx = await createTempDb({ prefix: 'report-disc-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  const db = await import(backendUrl + 'src/db/prisma.js');
  prisma = db.prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  reportService = (await import(backendUrl + 'src/services/report.service.js')).default;
  const mod = await import(backendUrl + 'src/app.js');
  app = mod.createApp();
  const admin = await prisma.user.create({
    data: { name: 'Admin', email: 'admin@disc.local', password: 'hash', role: 'ADMIN', isActive: true },
  });
  adminToken = signToken(admin);
  categoryId = (await prisma.category.create({ data: { name: 'Discount Category', type: 'COSMETIC' } })).id;
});

beforeEach(async () => {
  await prisma.saleItem.deleteMany();
  await prisma.sale.deleteMany();
  await prisma.expense.deleteMany();
  await prisma.product.deleteMany();
});

after(async () => {
  if (prisma) { try { await prisma.$disconnect(); } catch {} }
  if (ctx) ctx.cleanup();
});

function req(method, urlPath, opts = {}) {
  let full = urlPath;
  if (opts.query) full += '?' + new URLSearchParams(opts.query).toString();
  const payload = opts.body === undefined ? null : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const headers = { Accept: 'application/json' };
      if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
      if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
      const r = http.request({ host: '127.0.0.1', port, path: full, method, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => { server.close(); let body = {}; try { body = data ? JSON.parse(data) : {}; } catch { body = { _raw: data }; } resolve({ status: res.statusCode, body }); });
      });
      r.on('error', (e) => { server.close(); reject(e); });
      if (payload) r.write(payload);
      r.end();
    });
  });
}

// ---------------------------------------------------------------------------
// 1. Sale with known-cost lines and a discount
// ---------------------------------------------------------------------------
test('Discount: known-cost sale with discount gives correct grossProfit', async () => {
  // Sale: line totals 100 (50x2, unitCost 20) and 200 (20x10, unitCost 5);
  // subtotal 300, discount 10, revenue = 300 - 10 = 290.
  // In paisa: 1000 discount over 10000 + 20000 line paisa.
  //   exact shares: 333.33 and 666.67; floors 333 + 666 = 999; the one
  //   remaining paisa goes to the larger remainder -> 333 and 667 paisa.
  // allocated discount: 3.33 and 6.67
  // knownRevenue = (100 - 3.33) + (200 - 6.67) = 96.67 + 193.33 = 290
  // cogs = 20*2 + 5*10 = 40 + 50 = 90
  // grossProfit = 290 - 90 = 200
  const product = await createProduct({ name: 'Disc Product', sku: 'RP-DISC-1' });
  await createSaleDirect({
    invoiceNo: 'INV-DISC-1',
    createdAt: utc(2026, 1, 15, 10, 0, 0),
    subtotal: 300,
    discount: 10,
    items: [
      { productId: product.id, quantity: 2, unitPrice: 50, unitCost: 20 },
      { productId: product.id, quantity: 10, unitPrice: 20, unitCost: 5 },
    ],
  });

  const res = await req('GET', `${REPORTS}/daily`, {
    token: adminToken,
    query: { date: '2026-01-15' },
  });
  assert.equal(res.status, 200);
  const report = res.body.report;
  assert.equal(report.revenue, 290, 'revenue must be 290');
  assert.equal(report.cogs, 90, 'cogs must be 90');
  assert.equal(report.grossProfit, 200, 'grossProfit must be 200');
  assert.equal(report.costUnknownRevenue, 0, 'costUnknownRevenue must be 0');
  assert.equal(report.costUnknownItemCount, 0, 'costUnknownItemCount must be 0');
  assert.equal(report.profitIsComplete, true, 'profitIsComplete must be true');
});

// ---------------------------------------------------------------------------
// 2. Mixed sale: known + manual, with discount
// ---------------------------------------------------------------------------
test('Discount: mixed sale allocates discount proportionally', async () => {
  // Sale: known line 100 (cost 60), manual line 50 (no cost), discount 15
  // line totals: 100, 50. total = 150. discount = 15
  // allocated: 100/150 * 15 = 10, 50/150 * 15 = 5
  // knownRevenue = 100 - 10 = 90
  // costUnknownRevenue = 50 - 5 = 45
  // revenue = 150 - 15 = 135
  // cogs = 60
  // grossProfit = 90 - 60 = 30
  // profitIsComplete = false
  const product = await createProduct({ name: 'Disc Mixed', sku: 'RP-DISC-MIXED' });
  await createSaleDirect({
    invoiceNo: 'INV-DISC-MIXED',
    createdAt: utc(2026, 1, 16, 10, 0, 0),
    subtotal: 150,
    discount: 15,
    items: [
      { productId: product.id, quantity: 1, unitPrice: 100, unitCost: 60 },
      { productId: null, manualName: 'Manual', quantity: 1, unitPrice: 50, unitCost: null },
    ],
  });

  const res = await req('GET', `${REPORTS}/daily`, {
    token: adminToken,
    query: { date: '2026-01-16' },
  });
  assert.equal(res.status, 200);
  const report = res.body.report;
  assert.equal(report.revenue, 135, 'revenue must be 135');
  assert.equal(report.cogs, 60, 'cogs must be 60');
  assert.equal(report.grossProfit, 30, 'grossProfit must be 30');
  assert.equal(report.costUnknownRevenue, 45, 'costUnknownRevenue must be 45');
  assert.equal(report.costUnknownItemCount, 1, 'costUnknownItemCount must be 1');
  assert.equal(report.profitIsComplete, false, 'profitIsComplete must be false');
  // Invariant: revenue = knownRevenue + costUnknownRevenue
  // knownRevenue = 90, costUnknownRevenue = 45, total = 135 = revenue
});

// ---------------------------------------------------------------------------
// 3. Discount that does not divide evenly
// ---------------------------------------------------------------------------
test('Discount: uneven allocation sums back exactly to the discount', async () => {
  // Three lines with discount 10.00 (1000 paisa) that doesn't divide evenly.
  // Line totals: 100, 100, 100 (10000 paisa each). Total = 300.
  // Each exact share is 333.33 paisa; floors 333 + 333 + 333 = 999, so the
  // one remaining paisa goes to the first line -> 334, 333, 333 paisa.
  // allocated discount: 3.34, 3.33, 3.33
  // knownRevenue = (100-3.34) + (100-3.33) + (100-3.33) = 96.66 + 96.67 + 96.67 = 290
  // revenue = 300 - 10 = 290
  // cogs = 10*3 = 30
  // grossProfit = 290 - 30 = 260
  const product = await createProduct({ name: 'Disc Uneven', sku: 'RP-DISC-UNEVEN' });
  await createSaleDirect({
    invoiceNo: 'INV-DISC-UNEVEN',
    createdAt: utc(2026, 1, 17, 10, 0, 0),
    subtotal: 300,
    discount: 10,
    items: [
      { productId: product.id, quantity: 1, unitPrice: 100, unitCost: 10 },
      { productId: product.id, quantity: 1, unitPrice: 100, unitCost: 10 },
      { productId: product.id, quantity: 1, unitPrice: 100, unitCost: 10 },
    ],
  });

  const res = await req('GET', `${REPORTS}/daily`, {
    token: adminToken,
    query: { date: '2026-01-17' },
  });
  assert.equal(res.status, 200);
  const report = res.body.report;
  assert.equal(report.revenue, 290, 'revenue must be 290');
  assert.equal(report.cogs, 30, 'cogs must be 30');
  assert.equal(report.grossProfit, 260, 'grossProfit must be 260');
  assert.equal(report.costUnknownRevenue, 0, 'costUnknownRevenue must be 0');
  assert.equal(report.profitIsComplete, true, 'profitIsComplete must be true');
});

// ---------------------------------------------------------------------------
// 4. Daily reports sum to monthly report (with discounts)
// ---------------------------------------------------------------------------
test('Discount: daily totals equal monthly report with discounted sales', async () => {
  const product = await createProduct({ name: 'Disc Inv', sku: 'RP-DISC-INV' });
  // Day 1: known cost, discount
  await createSaleDirect({
    invoiceNo: 'INV-DI-1',
    createdAt: utc(2026, 1, 18, 10, 0, 0),
    subtotal: 100,
    discount: 10,
    items: [{ productId: product.id, quantity: 1, unitPrice: 100, unitCost: 40 }],
  });
  // Day 2: mixed, discount
  await createSaleDirect({
    invoiceNo: 'INV-DI-2',
    createdAt: utc(2026, 1, 19, 10, 0, 0),
    subtotal: 150,
    discount: 15,
    items: [
      { productId: product.id, quantity: 1, unitPrice: 100, unitCost: 60 },
      { productId: null, manualName: 'Manual', quantity: 1, unitPrice: 50, unitCost: null },
    ],
  });

  const monthly = await reportService.getPnlReport('2026-01-18', '2026-01-19', 'UTC');
  const days = ['2026-01-18', '2026-01-19'];
  const dailyReports = await Promise.all(days.map((d) => reportService.getDailyReport(d, 'UTC')));

  function toPaisa(v) { return Math.round((v || 0) * 100); }
  const sum = (field) => dailyReports.reduce((acc, r) => acc + toPaisa(r[field]), 0);

  assert.equal(sum('revenue'), toPaisa(monthly.revenue), 'daily revenue sum must equal monthly');
  assert.equal(sum('cogs'), toPaisa(monthly.cogs), 'daily cogs sum must equal monthly');
  assert.equal(sum('grossProfit'), toPaisa(monthly.grossProfit), 'daily grossProfit sum must equal monthly');
  assert.equal(sum('netProfit'), toPaisa(monthly.netProfit), 'daily netProfit sum must equal monthly');
  assert.equal(monthly.revenue, 225, 'revenue must be 225 (90 + 135)');
  assert.equal(monthly.grossProfit, 80, 'grossProfit must be 80 (50 + 30)');
});