// Task 2C.6.2 — dev-tools database-target safety.
//
// The write-capable dev tools must require an explicit target, refuse the
// production environment and the protected shop.db, require confirmation, and
// never destroy monetary metadata. The disposable harnesses (race-test/race2)
// already use test-support/tempDb.js and are not exercised here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { createMigratedTempDb } from '../test-support/migratedDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const deleteTool = path.join(backendDir, 'dev-tools', 'delete_product.mjs');
const insertTool = path.join(backendDir, 'dev-tools', 'insert-test-products.mjs');
const shopDb = path.join(backendDir, 'shop.db');

let ctx;

function copyOf(source, name) {
  const dest = path.join(ctx.tmpDir, name);
  fs.copyFileSync(source, dest);
  return dest;
}

function withDb(file, fn) {
  const db = new DatabaseSync(file);
  try { fn(db); } finally { db.close(); }
}

function scalar(file, sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { const row = db.prepare(sql).get(); return row ? Object.values(row)[0] : null; } finally { db.close(); }
}

function seedCategoryAndProduct(file) {
  withDb(file, (db) => {
    const now = '2026-01-01T00:00:00.000Z';
    db.exec(`
      INSERT INTO "Category" ("id","name","type","createdAt") VALUES (1,'Cat','COSMETIC','${now}');
      INSERT INTO "Product" ("id","sku","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","createdAt","updatedAt")
        VALUES (1,'SKU1','P','COSMETIC',500,1000,5,1,1,'${now}','${now}');
    `);
  });
}

function runTool(script, args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: backendDir, encoding: 'utf8', timeout: 120000,
    // DATABASE_URL is cleared so a missing --db cannot silently resolve to the
    // shop via .env; each call either passes --db or is meant to be refused.
    env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'test', ...env },
  });
}

before(async () => {
  ctx = await createMigratedTempDb({ prefix: 'devtools-', backendDir });
});

/* ------------------------------------------------------------------ */
/* delete_product.mjs                                                  */
/* ------------------------------------------------------------------ */

test('delete_product refuses NODE_ENV=production', () => {
  const target = copyOf(ctx.dbFile, 'dp-prod.db');
  seedCategoryAndProduct(target);
  const r = runTool(deleteTool, [`--db=${target}`, '--confirm', 'DELETE-PRODUCT'], { NODE_ENV: 'production' });
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /production/i);
  assert.equal(scalar(target, 'SELECT COUNT(*) AS c FROM Product'), 1, 'nothing deleted');
});

test('delete_product refuses the protected shop.db', () => {
  const r = runTool(deleteTool, [`--db=${shopDb}`, '--confirm', 'DELETE-PRODUCT']);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /protected/i);
});

test('delete_product refuses a missing target (no hard-coded fallback)', () => {
  const r = runTool(deleteTool, ['--confirm', 'DELETE-PRODUCT']);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /DATABASE_URL is not set|never selects a database/i);
});

test('delete_product refuses without confirmation', () => {
  const target = copyOf(ctx.dbFile, 'dp-noconfirm.db');
  seedCategoryAndProduct(target);
  const r = runTool(deleteTool, [`--db=${target}`]);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /confirmation/i);
  assert.equal(scalar(target, 'SELECT COUNT(*) AS c FROM Product'), 1, 'nothing deleted');
});

test('delete_product works on a disposable target and keeps money.unit', () => {
  const target = copyOf(ctx.dbFile, 'dp-ok.db');
  seedCategoryAndProduct(target);
  assert.equal(scalar(target, "SELECT value FROM Setting WHERE key='money.unit'"), 'PAISA');

  const r = runTool(deleteTool, [`--db=${target}`, '--confirm', 'DELETE-PRODUCT']);
  assert.equal(r.status, 0, `delete_product failed: ${r.stderr || r.stdout}`);
  assert.equal(scalar(target, 'SELECT COUNT(*) AS c FROM Product'), 0, 'product deleted');
  assert.equal(scalar(target, "SELECT value FROM Setting WHERE key='money.unit'"), 'PAISA', 'money.unit untouched');
});
/* ------------------------------------------------------------------ */
/* insert-test-products.mjs                                            */
/* ------------------------------------------------------------------ */

test('insert-test-products refuses NODE_ENV=production', () => {
  const target = copyOf(ctx.dbFile, 'itp-prod.db');
  const r = runTool(insertTool, [`--db=${target}`, '--confirm', 'INSERT-TEST-PRODUCTS'], { NODE_ENV: 'production' });
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /production/i);
  assert.equal(scalar(target, 'SELECT COUNT(*) AS c FROM Product'), 0, 'nothing written');
});

test('insert-test-products refuses the protected shop.db', () => {
  const r = runTool(insertTool, [`--db=${shopDb}`, '--confirm', 'INSERT-TEST-PRODUCTS']);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /protected/i);
});

test('insert-test-products refuses without confirmation', () => {
  const target = copyOf(ctx.dbFile, 'itp-noconfirm.db');
  const r = runTool(insertTool, [`--db=${target}`]);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /confirmation/i);
  assert.equal(scalar(target, 'SELECT COUNT(*) AS c FROM Product'), 0, 'nothing written');
});

test('insert-test-products writes to a disposable target and keeps money.unit', () => {
  const target = copyOf(ctx.dbFile, 'itp-ok.db');
  const r = runTool(insertTool, [`--db=${target}`, '--confirm', 'INSERT-TEST-PRODUCTS']);
  assert.equal(r.status, 0, `insert-test-products failed: ${r.stderr || r.stdout}`);
  assert.ok(scalar(target, 'SELECT COUNT(*) AS c FROM Product') >= 3, 'test products created');
  assert.equal(scalar(target, "SELECT COUNT(*) AS c FROM Category WHERE name='Test Cosmetics'"), 1);
  assert.equal(scalar(target, "SELECT value FROM Setting WHERE key='money.unit'"), 'PAISA', 'money.unit untouched');
});
after(() => { if (ctx) ctx.cleanup(); });