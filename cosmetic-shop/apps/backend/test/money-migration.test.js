// Task 2C.6 — REAL-rupees -> INTEGER-paisa migration tests (disposable DBs only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { makeIsolatedDbPath } from '../test-support/dbGuard.js';
import { MONETARY_COLUMNS } from '../src/utils/financialPolicy.js';
import {
  MONETARY_STATE,
  UNIT_MARKER_PAISA,
  classifyMonetaryState,
  readMonetaryState,
  inspectDatabaseCompatibility,
} from '../src/utils/databaseCompatibility.js';
import { createPrismaClient } from '../src/db/prismaClientFactory.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const MIGRATIONS_DIR = path.join(backendDir, 'prisma', 'migrations');
const MONEY_MIGRATION = '20261201000000_money_integer_paisa';

function migrationNames() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.existsSync(path.join(MIGRATIONS_DIR, n, 'migration.sql')))
    .sort();
}

function applyMigrations(db, { includeMoney = false } = {}) {
  for (const name of migrationNames()) {
    if (!includeMoney && name === MONEY_MIGRATION) continue;
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'));
  }
}

function applyMoneyMigration(db) {
  db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, MONEY_MIGRATION, 'migration.sql'), 'utf8'));
}

function parseExact2dp(text) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (m === null) return null;
  const frac = (m[3] ?? '').replace(/0+$/, '');
  if (frac.length > 2) return null;
  return (m[1] === '-' ? -1n : 1n) * (BigInt(m[2]) * 100n + BigInt((frac + '00').slice(0, 2)));
}

function cleanup(dbPath) {
  try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); } catch { /* ignore */ }
}

function snapshotMoney(db) {
  const out = {};
  for (const s of MONETARY_COLUMNS) {
    const rows = db.prepare(`SELECT id, "${s.column}" AS v FROM "${s.table}" ORDER BY id`).all();
    out[`${s.table}.${s.column}`] = rows.map((r) => ({ id: r.id, decimal: r.v === null ? null : String(r.v) }));
  }
  return out;
}

function indexNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all().map((r) => r.name);
}

function triggerNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().map((r) => r.name);
}

function fkLines(db) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE name IN ('KhataTransaction','ExpenseHistory')").all()
    .flatMap((r) => r.sql.split('\n')).filter((l) => l.includes('FOREIGN KEY')).map((l) => l.trim()).sort();
}

function invariants(db) {
  const one = (sql) => db.prepare(sql).get().c;
  return {
    saleTotal: one('SELECT COUNT(*) AS c FROM "Sale" WHERE total <> subtotal - discount'),
    saleSubtotalItems: one('SELECT COUNT(*) AS c FROM (SELECT s.id, s.subtotal a, COALESCE((SELECT SUM(si.total) FROM "SaleItem" si WHERE si.saleId=s.id),0) b FROM "Sale" s) WHERE a<>b'),
    recognized: one('SELECT COUNT(*) AS c FROM "Sale" WHERE recognizedAmount > total'),
    returnTotal: one('SELECT COUNT(*) AS c FROM (SELECT r.id, r.total a, COALESCE((SELECT SUM(ri.refundAmount) FROM "SaleReturnItem" ri WHERE ri.saleReturnId=r.id),0) b FROM "SaleReturn" r) WHERE a<>b'),
    customer: one(`SELECT COUNT(*) AS c FROM (SELECT cu.id, cu.balance b, COALESCE(SUM(CASE WHEN kt.type IN ('SALE','DEBT') THEN kt.amount WHEN kt.type IN ('PAYMENT','RETURN') THEN -kt.amount ELSE 0 END),0) l FROM "Customer" cu LEFT JOIN "KhataTransaction" kt ON kt.customerId=cu.id GROUP BY cu.id) WHERE b<>l`),
    supplier: one(`SELECT COUNT(*) AS c FROM (SELECT s.id, s.balance b, COALESCE((SELECT SUM(p.totalAmount) FROM "Purchase" p WHERE p.supplierId=s.id),0) - COALESCE((SELECT SUM(sp.amount) FROM "SupplierPayment" sp WHERE sp.supplierId=s.id),0) n FROM "Supplier" s) WHERE b<>n`),
    purchase: one('SELECT COUNT(*) AS c FROM (SELECT p.id, p.totalAmount a, COALESCE((SELECT SUM(pi.total) FROM "PurchaseItem" pi WHERE pi.purchaseId=p.id),0) b FROM "Purchase" p) WHERE a<>b'),
    paymentAllocation: one(`SELECT COUNT(*) AS c FROM (SELECT kt.id, kt.amount a, COALESCE((SELECT SUM(pa.amount) FROM "PaymentAllocation" pa WHERE pa.paymentId=kt.id),0) s FROM "KhataTransaction" kt WHERE kt.type='PAYMENT') WHERE s > a`),
    supplierAllocation: one(`SELECT COUNT(*) AS c FROM (SELECT sp.id, sp.amount a, COALESCE((SELECT SUM(spa.amount) FROM "SupplierPaymentAllocation" spa WHERE spa.supplierPaymentId=sp.id),0) s FROM "SupplierPayment" sp) WHERE s > a`),
  };
}

const ZERO_INVARIANTS = { saleTotal: 0, saleSubtotalItems: 0, recognized: 0, returnTotal: 0, customer: 0, supplier: 0, purchase: 0, paymentAllocation: 0, supplierAllocation: 0 };

const SEED = `
PRAGMA foreign_keys=OFF;
INSERT INTO "Category" ("id","name","type","createdAt") VALUES (1,'Cat','COSMETIC','2026-01-01T00:00:00.000Z');
INSERT INTO "Brand" ("id","name","createdAt") VALUES (1,'Brand','2026-01-01T00:00:00.000Z');
INSERT INTO "Product" ("id","sku","barcode","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","brandId","createdAt","updatedAt")
  VALUES (1,'SKU1',NULL,'Product','COSMETIC',100.50,150.25,10,2,1,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
INSERT INTO "Customer" ("id","name","phone","balance","type","createdAt","updatedAt")
  VALUES (1,'Cust','03001234567',250.25,'RETAIL','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
INSERT INTO "Supplier" ("id","name","balance","createdAt","updatedAt")
  VALUES (1,'Sup',300.00,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
INSERT INTO "Sale" ("id","invoiceNo","subtotal","discount","total","paymentMethod","createdAt","customerId","recognizedAmount","idempotencyKey","cashReceived")
  VALUES (1,'INV-1',300.50,10.25,290.25,'KHATA','2026-01-01T00:00:00.000Z',1,40.00,NULL,NULL);
INSERT INTO "SaleItem" ("id","saleId","productId","manualName","quantity","unitPrice","unitCost","total","returnedQuantity")
  VALUES (1,1,1,NULL,2,100.50,60.25,201.00,0),(2,1,1,NULL,1,99.50,NULL,99.50,0);
INSERT INTO "SaleReturn" ("id","saleId","customerId","refundMethod","total","createdAt")
  VALUES (1,1,NULL,'CASH',50.00,'2026-01-01T00:00:00.000Z');
INSERT INTO "SaleReturnItem" ("id","saleReturnId","saleItemId","productId","quantity","refundAmount","unitCost","restock")
  VALUES (1,1,1,1,1,50.00,60.25,1);
INSERT INTO "KhataTransaction" ("id","customerId","type","amount","saleId","createdAt")
  VALUES (1,1,'SALE',290.25,1,'2026-01-01T00:00:00.000Z'),(2,1,'PAYMENT',40.00,NULL,'2026-01-01T00:00:00.000Z');
INSERT INTO "PaymentAllocation" ("id","paymentId","saleId","amount","createdAt")
  VALUES (1,2,1,40.00,'2026-01-01T00:00:00.000Z');
INSERT INTO "Purchase" ("id","supplierId","totalAmount","paidAmount","status","createdAt")
  VALUES (1,1,500.00,200.00,'PARTIAL','2026-01-01T00:00:00.000Z');
INSERT INTO "PurchaseItem" ("id","purchaseId","productId","quantity","unitCost","total")
  VALUES (1,1,1,2,250.00,500.00);
INSERT INTO "SupplierPayment" ("id","supplierId","amount","createdAt")
  VALUES (1,1,200.00,'2026-01-01T00:00:00.000Z');
INSERT INTO "SupplierPaymentAllocation" ("id","supplierPaymentId","purchaseId","amount","createdAt")
  VALUES (1,1,1,200.00,'2026-01-01T00:00:00.000Z');
INSERT INTO "Expense" ("id","date","category","expenseName","description","amount","createdAt")
  VALUES (1,'2026-01-01T00:00:00.000Z','OTHER','Misc','test',75.50,'2026-01-01T00:00:00.000Z');
INSERT INTO "ExpenseHistory" ("id","expenseId","action","snapshot","createdAt")
  VALUES (1,1,'UPDATE','{"amount":75.50,"note":"rupees snapshot"}','2026-01-01T00:00:00.000Z');
INSERT INTO "StockAdjust" ("id","productId","delta","reason","unitCost","createdAt")
  VALUES (1,1,-1,'DAMAGE',60.25,'2026-01-01T00:00:00.000Z');
PRAGMA foreign_keys=ON;
`;

function buildLegacy() {
  const dbPath = makeIsolatedDbPath('money-migration-');
  const db = new DatabaseSync(dbPath);
  applyMigrations(db);
  db.exec(SEED);
  return { dbPath, db };
}

function readPaisa(db, table, column) {
  return db.prepare(`SELECT id, "${column}" AS v FROM "${table}" ORDER BY id`).all().map((r) => ({
    id: r.id,
    paisa: r.v === null ? null : (typeof r.v === 'bigint' ? r.v : BigInt(r.v)),
  }));
}

test('converts all 25 monetary columns exactly and preserves structure', () => {
  const { dbPath, db } = buildLegacy();
  try {
    const beforeMoney = snapshotMoney(db);
    const beforeIndexes = indexNames(db);
    const beforeTriggers = triggerNames(db);
    const beforeFk = fkLines(db);
    const beforeSnapshots = db.prepare('SELECT id, snapshot FROM "ExpenseHistory" ORDER BY id').all();
    const beforeInvariants = invariants(db);
    assert.deepEqual(beforeInvariants, ZERO_INVARIANTS, 'seed must be consistent in rupees');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const beforeCounts = Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c]));

    applyMoneyMigration(db);

    // marker exactly once
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Setting WHERE key='money.unit' AND value='PAISA'").get().c, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Setting WHERE key='money.unit'").get().c, 1);

    // every money column is INTEGER and every value is exact paisa
    let checked = 0;
    for (const spec of MONETARY_COLUMNS) {
      const type = db.prepare(`SELECT type FROM pragma_table_info('${spec.table}') WHERE name='${spec.column}'`).get()?.type;
      assert.equal(type, 'INTEGER', `${spec.table}.${spec.column} must be INTEGER`);
      const before = beforeMoney[`${spec.table}.${spec.column}`];
      const after = readPaisa(db, spec.table, spec.column);
      assert.equal(after.length, before.length);
      for (let i = 0; i < before.length; i += 1) {
        checked += 1;
        const expected = before[i].decimal === null ? null : parseExact2dp(before[i].decimal);
        if (expected === null) assert.equal(before[i].decimal, null);
        assert.equal(after[i].paisa, expected, `${spec.table}.${spec.column} id=${before[i].id}`);
      }
    }
    assert.equal(checked, MONETARY_COLUMNS.reduce((n, s) => n + beforeMoney[`${s.table}.${s.column}`].length, 0));

    // exactly the integer values we expect for the seeded rows
    assert.equal(readPaisa(db, 'Product', 'costPrice')[0].paisa, 10050n);
    assert.equal(readPaisa(db, 'Sale', 'total')[0].paisa, 29025n);
    assert.equal(readPaisa(db, 'Sale', 'cashReceived')[0].paisa, null);
    assert.equal(readPaisa(db, 'SaleItem', 'unitCost')[1].paisa, null);
    assert.equal(readPaisa(db, 'SaleItem', 'unitPrice')[0].paisa, 10050n);
    assert.equal(readPaisa(db, 'Supplier', 'balance')[0].paisa, 30000n);
    assert.equal(readPaisa(db, 'Expense', 'amount')[0].paisa, 7550n);

    // unrelated rows unchanged (Setting gains the single marker)
    const afterTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    assert.deepEqual(afterTables, tables);
    for (const t of tables) {
      const after = db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;
      if (t === 'Setting') assert.equal(after, beforeCounts[t] + 1, 'Setting gains exactly the marker');
      else assert.equal(after, beforeCounts[t], `${t} row count unchanged`);
    }

    // structure preserved
    assert.deepEqual(indexNames(db), beforeIndexes);
    assert.deepEqual(triggerNames(db), beforeTriggers);
    assert.deepEqual(fkLines(db), beforeFk);
    assert.ok(fkLines(db).some((l) => l.includes('customerId') && l.includes('ON DELETE RESTRICT')));
    assert.ok(fkLines(db).some((l) => l.includes('expenseId') && l.includes('ON DELETE RESTRICT')));

    // ExpenseHistory snapshots byte-identical
    assert.deepEqual(db.prepare('SELECT id, snapshot FROM "ExpenseHistory" ORDER BY id').all(), beforeSnapshots);

    // invariants in integer paisa
    assert.deepEqual(invariants(db), ZERO_INVARIANTS);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
    cleanup(dbPath);
  }
});

test('rejects a quarantined genuine sub-paisa value and leaves the DB legacy', () => {
  const { dbPath, db } = buildLegacy();
  try {
    db.exec("UPDATE Product SET costPrice = 1.005 WHERE id = 1");
    assert.throws(() => applyMoneyMigration(db), /constraint failed/i);
    try { db.exec('ROLLBACK'); } catch { /* the transaction may already be closed */ }
    assert.equal(db.prepare("SELECT type FROM pragma_table_info('Product') WHERE name='costPrice'").get().type, 'REAL');
    assert.equal(db.prepare('SELECT costPrice FROM Product WHERE id=1').get().costPrice, 1.005);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Setting WHERE key='money.unit'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name='_money_migration_guard'").get().c, 0);
  } finally {
    db.close();
    cleanup(dbPath);
  }
});

test('re-applying the migration on a converted database aborts without double conversion', () => {
  const { dbPath, db } = buildLegacy();
  try {
    applyMoneyMigration(db);
    assert.equal(BigInt(db.prepare('SELECT total FROM Sale WHERE id=1').get().total), 29025n);
    assert.throws(() => applyMoneyMigration(db), /constraint failed/i);
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    assert.equal(BigInt(db.prepare('SELECT total FROM Sale WHERE id=1').get().total), 29025n);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Setting WHERE key='money.unit'").get().c, 1);
  } finally {
    db.close();
    cleanup(dbPath);
  }
});

test('monetary state matrix: LEGACY, PAISA, contradictory and incomplete history', async () => {
  const columnsOf = (type) => MONETARY_COLUMNS.map((s) => ({ table: s.table, column: s.column, present: true, declaredType: type }));
  assert.equal(classifyMonetaryState({ columns: columnsOf('REAL'), unitMarker: null }).state, MONETARY_STATE.LEGACY_RUPEES);
  assert.equal(classifyMonetaryState({ columns: columnsOf('BIGINT'), unitMarker: UNIT_MARKER_PAISA }).state, MONETARY_STATE.PAISA_INTEGER);
  assert.equal(classifyMonetaryState({ columns: columnsOf('BIGINT'), unitMarker: null }).state, MONETARY_STATE.INVALID_OR_MIXED);
  assert.equal(classifyMonetaryState({ columns: columnsOf('REAL'), unitMarker: UNIT_MARKER_PAISA }).state, MONETARY_STATE.INVALID_OR_MIXED);
  const mixed = columnsOf('REAL').map((c, i) => ({ ...c, declaredType: i % 2 === 0 ? 'REAL' : 'BIGINT' }));
  assert.equal(classifyMonetaryState({ columns: mixed, unitMarker: UNIT_MARKER_PAISA }).state, MONETARY_STATE.INVALID_OR_MIXED);

  const legacy = buildLegacy();
  try {
    legacy.db.close();
    const state = await readMonetaryState(legacy.dbPath);
    assert.equal(state.state, MONETARY_STATE.LEGACY_RUPEES);
    assert.equal(state.unitMarker, null);
  } finally { cleanup(legacy.dbPath); }

  const conv = buildLegacy();
  try {
    applyMoneyMigration(conv.db);
    conv.db.close();
    const state = await readMonetaryState(conv.dbPath);
    assert.equal(state.state, MONETARY_STATE.PAISA_INTEGER);
    const db = new DatabaseSync(conv.dbPath);
    db.exec('CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY NOT NULL, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "applied_steps_count" INTEGER NOT NULL DEFAULT 0)');
    const ins = db.prepare('INSERT INTO "_prisma_migrations" ("id","checksum","finished_at","migration_name","started_at","applied_steps_count") VALUES (?,?,CURRENT_TIMESTAMP,?,CURRENT_TIMESTAMP,1)');
    for (const name of migrationNames().filter((n) => n !== MONEY_MIGRATION)) ins.run(`${name}-id`, 'x', name);
    db.close();
    const compat = await inspectDatabaseCompatibility(conv.dbPath);
    assert.equal(compat.structure.compatible, true);
    assert.ok(compat.history.unrecorded.includes(MONEY_MIGRATION), 'money migration must be unrecorded');
    const stateWithIncompleteHistory = await readMonetaryState(conv.dbPath);
    assert.equal(stateWithIncompleteHistory.state, MONETARY_STATE.PAISA_INTEGER);
  } finally { cleanup(conv.dbPath); }

  const contra = buildLegacy();
  try {
    contra.db.exec("INSERT INTO Setting (key,value) VALUES ('money.unit','PAISA')");
    contra.db.close();
    const state = await readMonetaryState(contra.dbPath);
    assert.equal(state.state, MONETARY_STATE.INVALID_OR_MIXED);
  } finally { cleanup(contra.dbPath); }
});

test('BigInt Prisma read/write, SUM, NULL and Int behaviour on the converted DB', async () => {
  const { dbPath, db } = buildLegacy();
  try { applyMoneyMigration(db); } finally { db.close(); }
  const client = createPrismaClient(`file:${dbPath}`);
  try {
    const sale = await client.sale.findUnique({ where: { id: 1 } });
    assert.equal(typeof sale.total, 'bigint');
    assert.equal(sale.total, 29025n);
    const sum = await client.$queryRawUnsafe('SELECT SUM("total") AS s FROM "Sale"');
    assert.equal(typeof sum[0].s, 'bigint');
    assert.equal(sum[0].s, 29025n);
    const empty = await client.$queryRawUnsafe('SELECT SUM("total") AS s FROM "Sale" WHERE 0');
    assert.equal(empty[0].s, null);
    const item = await client.saleItem.findUnique({ where: { id: 2 } });
    assert.equal(item.unitCost, null);
    const key = `mm-${Date.now()}`;
    await client.counter.create({ data: { key, value: 7 } });
    const counter = await client.counter.findUnique({ where: { key } });
    assert.equal(typeof counter.value, 'number');
    assert.equal(counter.value, 7);
    const agg = await client.counter.aggregate({ _sum: { value: true } });
    assert.equal(typeof agg._sum.value, 'number');
    const updated = await client.sale.update({ where: { id: 1 }, data: { total: 99999n } });
    assert.equal(updated.total, 99999n);
    assert.throws(() => JSON.stringify({ total: updated.total }), /serialize a BigInt/);
  } finally {
    await client.$disconnect();
    cleanup(dbPath);
  }
});