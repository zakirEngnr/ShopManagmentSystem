// Profiling-engine tests on a synthetic temp schema (never the live DB).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { profileDatabase } from '../lib/profile.mjs';
import { MONETARY_COLUMNS } from '../lib/policy.mjs';

const require = createRequire(import.meta.url);
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* skip */ }

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'money-profiler-engine-'));
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignore */ } });

const DDL = `
CREATE TABLE "Product" (id INTEGER PRIMARY KEY, sku TEXT, name TEXT, costPrice REAL NOT NULL, sellPrice REAL NOT NULL);
CREATE TABLE "Supplier" (id INTEGER PRIMARY KEY, name TEXT, balance REAL NOT NULL DEFAULT 0);
CREATE TABLE "Purchase" (id INTEGER PRIMARY KEY, supplierId INTEGER NOT NULL, totalAmount REAL NOT NULL, paidAmount REAL NOT NULL DEFAULT 0);
CREATE TABLE "PurchaseItem" (id INTEGER PRIMARY KEY, purchaseId INTEGER NOT NULL, unitCost REAL NOT NULL, total REAL NOT NULL);
CREATE TABLE "SupplierPayment" (id INTEGER PRIMARY KEY, supplierId INTEGER NOT NULL, amount REAL NOT NULL);
CREATE TABLE "SupplierPaymentAllocation" (id INTEGER PRIMARY KEY, supplierPaymentId INTEGER NOT NULL, purchaseId INTEGER, amount REAL NOT NULL);
CREATE TABLE "Sale" (id INTEGER PRIMARY KEY, subtotal REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL, recognizedAmount REAL NOT NULL DEFAULT 0, cashReceived REAL, paymentMethod TEXT, customerId INTEGER);
CREATE TABLE "SaleItem" (id INTEGER PRIMARY KEY, saleId INTEGER NOT NULL, unitPrice REAL NOT NULL, unitCost REAL, total REAL NOT NULL);
CREATE TABLE "SaleReturn" (id INTEGER PRIMARY KEY, total REAL NOT NULL);
CREATE TABLE "SaleReturnItem" (id INTEGER PRIMARY KEY, saleReturnId INTEGER NOT NULL, refundAmount REAL NOT NULL, unitCost REAL);
CREATE TABLE "StockAdjust" (id INTEGER PRIMARY KEY, productId INTEGER, delta INTEGER, unitCost REAL);
CREATE TABLE "Expense" (id INTEGER PRIMARY KEY, amount REAL NOT NULL);
CREATE TABLE "Customer" (id INTEGER PRIMARY KEY, name TEXT, balance REAL NOT NULL DEFAULT 0);
CREATE TABLE "KhataTransaction" (id INTEGER PRIMARY KEY, customerId INTEGER NOT NULL, type TEXT NOT NULL, amount REAL NOT NULL, saleId INTEGER);
CREATE TABLE "PaymentAllocation" (id INTEGER PRIMARY KEY, paymentId INTEGER NOT NULL, saleId INTEGER, amount REAL NOT NULL);
`;

function newDb(name, seedSql) {
  const p = path.join(ROOT, name);
  const db = new DatabaseSync(p);
  db.exec(DDL);
  if (seedSql) db.exec(seedSql);
  return db;
}

const CLEAN_SEED = `
INSERT INTO "Product"(id,sku,name,costPrice,sellPrice) VALUES (1,'P1','P1',500.00,600.00);
INSERT INTO "Supplier"(id,name,balance) VALUES (1,'S1',150.00);
INSERT INTO "Purchase"(id,supplierId,totalAmount,paidAmount) VALUES (1,1,200.00,50.00);
INSERT INTO "PurchaseItem"(id,purchaseId,unitCost,total) VALUES (1,1,100.00,200.00);
INSERT INTO "SupplierPayment"(id,supplierId,amount) VALUES (1,1,50.00);
INSERT INTO "SupplierPaymentAllocation"(id,supplierPaymentId,purchaseId,amount) VALUES (1,1,1,50.00);
INSERT INTO "Customer"(id,name,balance) VALUES (1,'C1',70.00);
INSERT INTO "Sale"(id,subtotal,discount,total,recognizedAmount,cashReceived,paymentMethod,customerId) VALUES (1,100.00,0.00,100.00,100.00,NULL,'CASH',NULL);
INSERT INTO "SaleItem"(id,saleId,unitPrice,unitCost,total) VALUES (1,1,100.00,50.00,100.00);
INSERT INTO "SaleReturn"(id,total) VALUES (1,20.00);
INSERT INTO "SaleReturnItem"(id,saleReturnId,refundAmount,unitCost) VALUES (1,1,20.00,10.00);
INSERT INTO "StockAdjust"(id,productId,delta,unitCost) VALUES (1,1,-1,10.00);
INSERT INTO "Expense"(id,amount) VALUES (1,100.00);
INSERT INTO "KhataTransaction"(id,customerId,type,amount,saleId) VALUES (1,1,'DEBT',100.00,NULL),(2,1,'PAYMENT',30.00,NULL);
INSERT INTO "PaymentAllocation"(id,paymentId,saleId,amount) VALUES (1,2,NULL,30.00);
`;

test('clean synthetic database: all 25 monetary columns are CLEAN and every invariant holds', { skip: !DatabaseSync }, () => {
  const db = newDb('clean.db', CLEAN_SEED);
  const report = profileDatabase(db, {});
  db.close();
  assert.equal(report.monetaryColumnCount, 25);
  assert.equal(report.monetaryColumnCount, MONETARY_COLUMNS.length);
  assert.equal(report.columns.length, 25);
  assert.equal(report.summary.overall, 'CLEAN');
  assert.equal(report.summary.cleanColumns, 25);
  for (const c of report.columns) {
    assert.equal(c.status, 'CLEAN', `${c.table}.${c.column} should be CLEAN: ${c.quarantineReasons.join('; ')}`);
  }
  const mismatches = report.invariants.filter((i) => i.status === 'MISMATCH' || i.status === 'ERROR');
  assert.deepEqual(mismatches, []);
  const okNames = report.invariants.filter((i) => i.status === 'OK').map((i) => i.name);
  assert.ok(okNames.includes('customer_balance_equals_signed_ledger'), 'customer ledger invariant should run and pass');
  assert.ok(okNames.includes('sale_total_equals_subtotal_minus_discount'));
  assert.ok(report.database.integrityCheck[0] === 'ok');
  assert.equal(report.database.foreignKeyViolationCount, 0);
});

test('genuine sub-paisa value quarantines the column and is never converted', { skip: !DatabaseSync }, () => {
  const db = newDb('genuine.db', `${CLEAN_SEED}\nUPDATE "Product" SET costPrice = 1.005 WHERE id = 1;`);
  const report = profileDatabase(db, {});
  db.close();
  const col = report.columns.find((c) => c.table === 'Product' && c.column === 'costPrice');
  assert.equal(col.status, 'QUARANTINED');
  assert.equal(col.quarantinedRows, 1);
  assert.equal(col.classes.GENUINE_SUB_PAISA, 1);
  assert.equal(col.distinctOffenders[0].class, 'GENUINE_SUB_PAISA');
  assert.equal(report.summary.overall, 'QUARANTINED');
});

test('a NULL in a NOT NULL monetary column quarantines it', { skip: !DatabaseSync }, () => {
  const ddl = DDL.replace(
    '"Sale" (id INTEGER PRIMARY KEY, subtotal REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL',
    '"Sale" (id INTEGER PRIMARY KEY, subtotal REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, total REAL',
  );
  const p = path.join(ROOT, 'nullable.db');
  const db = new DatabaseSync(p);
  db.exec(ddl);
  db.exec(CLEAN_SEED.replace("VALUES (1,100.00,0.00,100.00,100.00,NULL,'CASH',NULL);", "VALUES (1,100.00,0.00,NULL,100.00,NULL,'CASH',NULL);"));
  const report = profileDatabase(db, {});
  db.close();
  const col = report.columns.find((c) => c.table === 'Sale' && c.column === 'total');
  assert.equal(col.status, 'QUARANTINED');
  assert.equal(col.nullInNotNull, 1);
  assert.ok(col.quarantineReasons.some((r) => r.includes('NULL value')));
});

test('a broken invariant is reported as MISMATCH and fails the overall result', { skip: !DatabaseSync }, () => {
  const db = newDb('mismatch.db', `${CLEAN_SEED}\nUPDATE "Sale" SET discount = 5.00 WHERE id = 1;`);
  const report = profileDatabase(db, {});
  db.close();
  const inv = report.invariants.find((i) => i.name === 'sale_total_equals_subtotal_minus_discount');
  assert.equal(inv.status, 'MISMATCH');
  assert.equal(inv.mismatchedRows, 1);
  assert.equal(report.summary.overall, 'QUARANTINED');
});

test('a non-REAL (integer) monetary column is quarantined (partial-migration / unit ambiguity)', { skip: !DatabaseSync }, () => {
  const ddl = DDL.replace('costPrice REAL NOT NULL', 'costPrice INTEGER NOT NULL');
  const p = path.join(ROOT, 'nonreal.db');
  const db = new DatabaseSync(p);
  db.exec(ddl);
  db.exec(CLEAN_SEED.replace('costPrice,sellPrice) VALUES (1,\'P1\',\'P1\',500.00,600.00)', 'costPrice,sellPrice) VALUES (1,\'P1\',\'P1\',500,600.00)'));
  const report = profileDatabase(db, {});
  db.close();
  const col = report.columns.find((c) => c.table === 'Product' && c.column === 'costPrice');
  assert.equal(col.status, 'QUARANTINED');
  assert.equal(col.nonRealStorage, 1);
});

test('predicted paisa and fingerprints are deterministic and change when data changes', { skip: !DatabaseSync }, () => {
  const a = newDb('fp-a.db', CLEAN_SEED);
  const r1 = profileDatabase(a, {});
  const r2 = profileDatabase(a, {});
  a.close();
  for (let i = 0; i < r1.columns.length; i += 1) {
    assert.equal(r1.columns[i].prediction.fingerprint, r2.columns[i].prediction.fingerprint, `${r1.columns[i].column} fingerprint not deterministic`);
    assert.equal(r1.columns[i].prediction.paisaSum, r2.columns[i].prediction.paisaSum);
  }
  const b = newDb('fp-b.db', `${CLEAN_SEED}\nUPDATE "SaleItem" SET total = 101.00 WHERE id = 1;`);
  const r3 = profileDatabase(b, {});
  b.close();
  const before = r1.columns.find((c) => c.table === 'SaleItem' && c.column === 'total');
  const after = r3.columns.find((c) => c.table === 'SaleItem' && c.column === 'total');
  assert.notEqual(before.prediction.fingerprint, after.prediction.fingerprint);
  assert.equal(after.prediction.paisaSum, '10100');
});