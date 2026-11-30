// Task 2C.7.2 — Products money: request rupees -> BigInt paisa persistence and
// BigInt paisa -> decimal rupee API responses. Isolated temporary database only
// (guard-validated); the live shop.db is never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { createUser, signToken } from '../test-support/auth.js';
import { MAX_MONEY_RUPEES } from '../src/utils/financialPolicy.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;
const ctx = await createTempDb({ prefix: 'product-money-', backendDir });
const { dbUrl, realTmp } = ctx;
process.env.JWT_SECRET = 'test-jwt-secret-that-is-long-enough-0123456789';
process.env.NODE_ENV = 'test';

let prisma;
let app;
let productService;
let token;
let category;
let brand;
let seq = 0;

function tag(prefix) {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}-${Math.floor(Math.random() * 1e9)}`;
}

function doReq(method, full, tok, payload) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const headers = { Accept: 'application/json' };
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
          try { json = data ? JSON.parse(data) : null; } catch { json = { _raw: data }; }
          resolve({ status: res.statusCode, body: json });
        });
      });
      r.on('error', (e) => { server.close(); reject(e); });
      if (payload !== null) r.write(payload);
      r.end();
    });
  });
}

function req(method, urlPath, opts = {}) {
  let full = urlPath;
  if (opts.query) {
    const qs = new URLSearchParams();
    for (const k of Object.keys(opts.query)) {
      if (opts.query[k] !== undefined) qs.set(k, String(opts.query[k]));
    }
    const s = qs.toString();
    if (s) full += '?' + s;
  }
  const payload = opts.body === undefined ? null : JSON.stringify(opts.body);
  return doReq(method, full, opts.token, payload);
}

function newProductBody(over = {}) {
  return {
    sku: tag('SKU'),
    name: 'Money Product',
    type: 'COSMETIC',
    costPrice: 12.34,
    sellPrice: 45.67,
    categoryId: category.id,
    ...over,
  };
}

async function persisted(id) {
  return prisma.product.findUnique({ where: { id } });
}

before(async () => {
  assertTmpDbUrl(dbUrl, realTmp);
  const db = await import(backendUrl + 'src/db/prisma.js');
  prisma = db.prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  app = (await import(backendUrl + 'src/app.js')).createApp();
  productService = await import(backendUrl + 'src/services/product.service.js');
  const admin = await createUser(prisma, { role: 'ADMIN', tag: 'product-money-admin' });
  token = signToken(admin);
  category = await prisma.category.create({ data: { name: tag('Cat'), type: 'COSMETIC' } });
  brand = await prisma.brand.create({ data: { name: tag('Brand') } });
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (ctx) ctx.cleanup();
});

/* ------------------------------------------------------------------ */
/* Create: rupee request -> BigInt paisa persistence + Number response */
/* ------------------------------------------------------------------ */

test('create: decimal rupee request persists exact BigInt paisa and returns Numbers', async () => {
  const body = newProductBody({ costPrice: 12.34, sellPrice: 45.67, brandId: brand.id });
  const res = await req('POST', '/api/products', { token, body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const product = res.body.product;

  // Response contract: decimal rupee Numbers.
  assert.equal(typeof product.costPrice, 'number');
  assert.equal(product.costPrice, 12.34);
  assert.equal(typeof product.sellPrice, 'number');
  assert.equal(product.sellPrice, 45.67);

  // Ordinary Int fields remain Numbers; associations preserved.
  assert.equal(typeof product.id, 'number');
  assert.equal(typeof product.stock, 'number');
  assert.equal(typeof product.lowStockAt, 'number');
  assert.equal(typeof product.categoryId, 'number');
  assert.equal(product.categoryId, category.id);
  assert.equal(typeof product.brandId, 'number');
  assert.equal(product.brandId, brand.id);

  // JSON-safe (no BigInt leaked into the body).
  assert.doesNotThrow(() => JSON.stringify(res.body));

  // Persistence: exact BigInt paisa via Prisma.
  const row = await persisted(product.id);
  assert.equal(typeof row.costPrice, 'bigint');
  assert.equal(row.costPrice, 1234n);
  assert.equal(typeof row.sellPrice, 'bigint');
  assert.equal(row.sellPrice, 4567n);

  // Persistence: stored as SQLite INTEGER (paisa), not REAL rupees.
  const raw = await prisma.$queryRawUnsafe(
    'SELECT typeof("costPrice") AS tc, typeof("sellPrice") AS ts FROM "Product" WHERE id = ?',
    product.id,
  );
  assert.equal(raw[0].tc, 'integer');
  assert.equal(raw[0].ts, 'integer');
});

/* ------------------------------------------------------------------ */
/* Update + trailing zeros                                             */
/* ------------------------------------------------------------------ */

test('update: exact BigInt paisa persistence and decimal rupee response', async () => {
  const created = await req('POST', '/api/products', { token, body: newProductBody({ costPrice: 1, sellPrice: 2 }) });
  const id = created.body.product.id;
  const res = await req('PATCH', '/api/products/' + id, { token, body: { costPrice: 5.5, sellPrice: 9.99 } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.product.costPrice, 5.5);
  assert.equal(res.body.product.sellPrice, 9.99);
  const row = await persisted(id);
  assert.equal(row.costPrice, 550n);
  assert.equal(row.sellPrice, 999n);
});

test('trailing-zero prices are exact (100.5 -> 10050 paisa, returned as 100.5)', async () => {
  const res = await req('POST', '/api/products', { token, body: newProductBody({ costPrice: 100.5, sellPrice: 100.5 }) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const row = await persisted(res.body.product.id);
  assert.equal(row.costPrice, 10050n);
  assert.equal(row.sellPrice, 10050n);
  assert.equal(res.body.product.costPrice, 100.5);
});

/* ------------------------------------------------------------------ */
/* Invalid money is rejected (400) and persists nothing               */
/* ------------------------------------------------------------------ */

test('invalid precision / exponent / negative money is rejected with 400 and persisted', async () => {
  const before = await prisma.product.count();

  const tooPrecise = await req('POST', '/api/products', { token, body: newProductBody({ costPrice: 1.005 }) });
  assert.equal(tooPrecise.status, 400, JSON.stringify(tooPrecise.body));
  assert.match(JSON.stringify(tooPrecise.body), /decimal places|money/i);

  // 1e-7 passes the numeric schema but the money parser rejects exponent form.
  const exponent = await req('POST', '/api/products', { token, body: newProductBody({ costPrice: 1e-7 }) });
  assert.equal(exponent.status, 400, JSON.stringify(exponent.body));

  // Negative is still rejected by the existing schema.
  const negative = await req('POST', '/api/products', { token, body: newProductBody({ costPrice: -5 }) });
  assert.equal(negative.status, 400);

  assert.equal(await prisma.product.count(), before, 'no product persisted for invalid money');
});

test('service maps NaN and beyond-M money to a 400 (only MoneyValidationError -> 400)', async () => {
  await assert.rejects(
    () => productService.createProduct({ ...newProductBody(), costPrice: NaN }),
    (err) => err && err.status === 400 && err.expose === true,
  );
  await assert.rejects(
    () => productService.createProduct({ ...newProductBody(), costPrice: `${MAX_MONEY_RUPEES}.01` }),
    (err) => err && err.status === 400 && err.expose === true,
  );
});

/* ------------------------------------------------------------------ */
/* Detail / list / barcode response contract                           */
/* ------------------------------------------------------------------ */

test('detail and list return decimal rupee Numbers (no BigInt, JSON-safe)', async () => {
  const created = await req('POST', '/api/products', { token, body: newProductBody({ costPrice: 12.34, sellPrice: 45.67, brandId: brand.id }) });
  const id = created.body.product.id;

  const detail = await req('GET', '/api/products/' + id, { token });
  assert.equal(detail.status, 200);
  assert.equal(typeof detail.body.product.costPrice, 'number');
  assert.equal(detail.body.product.costPrice, 12.34);
  assert.equal(typeof detail.body.product.sellPrice, 'number');
  assert.equal(detail.body.product.sellPrice, 45.67);
  assert.equal(typeof detail.body.product.brandId, 'number');
  assert.doesNotThrow(() => JSON.stringify(detail.body));

  const list = await req('GET', '/api/products', { token, query: { search: created.body.product.sku } });
  assert.equal(list.status, 200);
  const found = list.body.products.find((p) => p.id === id);
  assert.ok(found, 'product is listed');
  assert.equal(typeof found.costPrice, 'number');
  assert.equal(found.costPrice, 12.34);
  assert.equal(found.sellPrice, 45.67);
  assert.equal(typeof found.stock, 'number');
  assert.doesNotThrow(() => JSON.stringify(list.body));
});

test('barcode lookup returns decimal rupee Numbers and never leaks costPrice', async () => {
  const barcode = 'BC-' + tag('X');
  await req('POST', '/api/products', { token, body: newProductBody({ barcode, costPrice: 77.5, sellPrice: 99 }) });
  const found = await req('GET', '/api/products/barcode/' + encodeURIComponent(barcode), { token });
  assert.equal(found.status, 200);
  assert.equal(typeof found.body.product.sellPrice, 'number');
  assert.equal(found.body.product.sellPrice, 99);
  assert.equal(Object.prototype.hasOwnProperty.call(found.body.product, 'costPrice'), false);
  assert.doesNotThrow(() => JSON.stringify(found.body));
});

test('duplicate SKU still returns 409 (business rule unchanged)', async () => {
  const sku = tag('DUP');
  const first = await req('POST', '/api/products', { token, body: newProductBody({ sku }) });
  assert.equal(first.status, 201);
  const second = await req('POST', '/api/products', { token, body: newProductBody({ sku }) });
  assert.equal(second.status, 409);
});