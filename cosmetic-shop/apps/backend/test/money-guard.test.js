// Task 2C.6.1 — the migration pre-flight guard vs the profiler classifier.
//
// Every test builds a throw-away legacy (REAL rupees) database from the real
// migration chain (all migrations EXCEPT the monetary one), injects the exact
// fixture value, and then runs the REAL migration SQL. The guard must:
//   * ABORT (constraint failed, full rollback) for a genuine sub-paisa value;
//   * CONVERT (exactly) for an exact 2-decimal value or harmless binary residue;
//   * preserve NULL, and never leave the guard tables or the PAISA marker behind.
//
// Databases live only inside the designated test directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { makeIsolatedDbPath } from '../test-support/dbGuard.js';
import { MONETARY_COLUMNS } from '../src/utils/financialPolicy.js';
import { classify, CLASS } from '../scripts/money-profiler/lib/classify.mjs';

const backendDir = path.resolve(import.meta.dirname, '..');
const MIGRATIONS_DIR = path.join(backendDir, 'prisma', 'migrations');
const MONEY_MIGRATION = '20261201000000_money_integer_paisa';

function migrationNames() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.existsSync(path.join(MIGRATIONS_DIR, n, 'migration.sql')))
    .sort();
}

function applyLegacyMigrations(db) {
  for (const name of migrationNames()) {
    if (name === MONEY_MIGRATION) continue;
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'));
  }
}

function moneySql() {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, MONEY_MIGRATION, 'migration.sql'), 'utf8');
}

const SEED = `
PRAGMA foreign_keys=OFF;
INSERT INTO "Category" ("id","name","type","createdAt") VALUES (1,'Cat','COSMETIC','2026-01-01T00:00:00.000Z');
INSERT INTO "Brand" ("id","name","createdAt") VALUES (1,'Brand','2026-01-01T00:00:00.000Z');
INSERT INTO "Product" ("id","sku","barcode","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","brandId","createdAt","updatedAt")
  VALUES (1,'SKU1',NULL,'Product','COSMETIC',100.50,150.25,10,2,1,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
INSERT INTO "Customer" ("id","name","phone","balance","type","createdAt","updatedAt") VALUES (1,'Cust','03001234567',250.25,'RETAIL','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
INSERT INTO "Supplier" ("id","name","balance","createdAt","updatedAt") VALUES (1,'Sup',300.00,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
INSERT INTO "Sale" ("id","invoiceNo","subtotal","discount","total","paymentMethod","createdAt","customerId","recognizedAmount","idempotencyKey","cashReceived")
  VALUES (1,'INV-1',300.50,10.25,290.25,'CASH','2026-01-01T00:00:00.000Z',1,40.00,NULL,NULL);
INSERT INTO "SaleItem" ("id","saleId","productId","manualName","quantity","unitPrice","unitCost","total","returnedQuantity")
  VALUES (1,1,1,NULL,2,100.50,NULL,201.00,0);
INSERT INTO "SaleReturn" ("id","saleId","customerId","refundMethod","total","createdAt")
  VALUES (1,1,NULL,'CASH',50.00,'2026-01-01T00:00:00.000Z');
INSERT INTO "SaleReturnItem" ("id","saleReturnId","saleItemId","productId","quantity","refundAmount","unitCost","restock")
  VALUES (1,1,1,1,1,50.00,NULL,1);
INSERT INTO "StockAdjust" ("id","productId","delta","reason","unitCost","createdAt")
  VALUES (1,1,-1,'DAMAGE',NULL,'2026-01-01T00:00:00.000Z');
PRAGMA foreign_keys=ON;
`;

function buildLegacy() {
  const dbPath = makeIsolatedDbPath('money-guard-');
  const db = new DatabaseSync(dbPath);
  applyLegacyMigrations(db);
  db.exec(SEED);
  return { dbPath, db };
}

function cleanup(dbPath) {
  try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); } catch { /* ignore */ }
}

function columnType(db, table, column) {
  return db.prepare(`SELECT type FROM pragma_table_info('${table}') WHERE name='${column}'`).get()?.type;
}

function markerCount(db) {
  return db.prepare("SELECT COUNT(*) AS c FROM Setting WHERE key='money.unit'").get().c;
}

function leftoverGuardTables(db) {
  return db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name IN ('_money_scan','_money_migration_guard')").get().c;
}

/** Run the real migration. Returns 'converted' or 'aborted' (after rollback). */
function runMigration(db) {
  try {
    db.exec(moneySql());
    return 'converted';
  } catch (err) {
    assert.match(String(err.message), /constraint failed/i, `unexpected failure: ${err.message}`);
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    return 'aborted';
  }
}

function readPaisa(db, table, id, column) {
  const row = db.prepare(`SELECT "${column}" AS v FROM "${table}" WHERE id = ?`).get(id);
  if (row.v === null) return null;
  return typeof row.v === 'bigint' ? row.v : BigInt(row.v);
}

// Required fixtures (Task 2C.6.1 A). expectedClass is what the profiler reports;
// expectedPaisa is the exact conversion for the acceptable ones.
const FIXTURES = [
  [10.001, CLASS.GENUINE_SUB_PAISA, null],
  [1.005, CLASS.GENUINE_SUB_PAISA, null],
  [2.675, CLASS.GENUINE_SUB_PAISA, null],
  [-1.005, CLASS.GENUINE_SUB_PAISA, null],
  [0.005, CLASS.GENUINE_SUB_PAISA, null],
  [-0.005, CLASS.GENUINE_SUB_PAISA, null],
  [0.001, CLASS.GENUINE_SUB_PAISA, null],
  [0.00001, CLASS.GENUINE_SUB_PAISA, null],
  [123.456, CLASS.GENUINE_SUB_PAISA, null],
  [5000000000.005, CLASS.GENUINE_SUB_PAISA, null],
  [9999999.999, CLASS.GENUINE_SUB_PAISA, null],
  [9999999999999.995, CLASS.GENUINE_SUB_PAISA, null],
  [-9999999999999.995, CLASS.GENUINE_SUB_PAISA, null],
  [0.30000000000000004, CLASS.RESIDUE, 30n],
  [1.2000000000000002, CLASS.RESIDUE, 120n],
  [0.1 + 0.2, CLASS.RESIDUE, 30n],
  [100.5, CLASS.EXACT_2DP, 10050n],
  [0.01, CLASS.EXACT_2DP, 1n],
  [-100.5, CLASS.EXACT_2DP, -10050n],
  [0, CLASS.EXACT_2DP, 0n],
  [1, CLASS.EXACT_2DP, 100n],
  [9999999999999.99, CLASS.EXACT_2DP, 999999999999999n],
  [-9999999999999.99, CLASS.EXACT_2DP, -999999999999999n],
  [10000000000000, CLASS.EXACT_2DP, 1000000000000000n],
  [-10000000000000, CLASS.EXACT_2DP, -1000000000000000n],
  [10000000000000.01, CLASS.OUT_OF_RANGE, null],
  [-10000000000000.01, CLASS.OUT_OF_RANGE, null],
];

test('every required fixture has the classifier class the migration guard assumes', () => {
  for (const [value, expectedClass, expectedPaisa] of FIXTURES) {
    const c = classify(value);
    assert.equal(c.class, expectedClass, `${value}: class`);
    assert.equal(c.paisa === null ? null : c.paisa, expectedPaisa, `${value}: paisa`);
  }
});
test('the guard aborts genuine sub-paisa and converts exact/residue, per fixture', () => {
  for (const [value, expectedClass, expectedPaisa] of FIXTURES) {
    const { dbPath, db } = buildLegacy();
    try {
      db.prepare('UPDATE Product SET costPrice = ? WHERE id = 1').run(value);
      db.prepare('UPDATE Sale SET cashReceived = ? WHERE id = 1').run(value);

      const acceptable = expectedClass === CLASS.EXACT_2DP || expectedClass === CLASS.RESIDUE;
      const outcome = runMigration(db);

      if (!acceptable) {
        assert.equal(outcome, 'aborted', `${value} must ABORT the migration`);
        assert.equal(columnType(db, 'Product', 'costPrice'), 'REAL', `${value}: column stays REAL`);
        assert.equal(markerCount(db), 0, `${value}: no marker`);
        assert.equal(leftoverGuardTables(db), 0, `${value}: no leftover guard tables`);
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
        assert.equal(db.prepare('SELECT costPrice AS v FROM Product WHERE id=1').get().v, value,
          `${value}: injected value unchanged`);
      } else {
        assert.equal(outcome, 'converted', `${value} must be accepted`);
        assert.equal(columnType(db, 'Product', 'costPrice'), 'INTEGER', `${value}: converted`);
        assert.equal(markerCount(db), 1, `${value}: exactly one marker`);
        assert.equal(leftoverGuardTables(db), 0, `${value}: guard tables dropped`);
        assert.equal(readPaisa(db, 'Product', 1, 'costPrice'), expectedPaisa, `${value}: exact paisa`);
        assert.equal(readPaisa(db, 'Sale', 1, 'cashReceived'), expectedPaisa, `${value}: nullable exact paisa`);
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
      }
    } finally {
      db.close();
      cleanup(dbPath);
    }
  }
});
test('the guard preserves NULL in every nullable money column', () => {
  const { dbPath, db } = buildLegacy();
  try {
    for (const spec of MONETARY_COLUMNS.filter((s) => s.nullable)) {
      const row = db.prepare(`SELECT COUNT(*) AS c FROM "${spec.table}" WHERE "${spec.column}" IS NULL`).get().c;
      assert.ok(row >= 1, `seed must contain a NULL in ${spec.table}.${spec.column}`);
    }
    assert.equal(runMigration(db), 'converted');
    assert.equal(readPaisa(db, 'Sale', 1, 'cashReceived'), null);
    assert.equal(readPaisa(db, 'SaleItem', 1, 'unitCost'), null);
    assert.equal(readPaisa(db, 'SaleReturnItem', 1, 'unitCost'), null);
    assert.equal(readPaisa(db, 'StockAdjust', 1, 'unitCost'), null);
    assert.equal(readPaisa(db, 'Product', 1, 'costPrice'), 10050n);
  } finally {
    db.close();
    cleanup(dbPath);
  }
});

test('the guard converts a large corpus of exact/residue values exactly', () => {
  const { dbPath, db } = buildLegacy();
  try {
    const values = [];
    const push = (v) => { if (Number.isFinite(v) && Math.abs(v) <= 10000000000000) values.push(v); };
    for (let i = 0; i < 120; i += 1) {
      const scale = 10 ** (i % 14);
      push(((i % 2 ? 1 : -1) * Math.round(Math.random() * scale * 100)) / 100);
      push((Math.round(Math.random() * 1e10) / 100) + (Math.round(Math.random() * 1e10) / 100));
    }
    push(0); push(0.01); push(9999999999999.99); push(0.30000000000000004); push(1.2000000000000002);
    const convertible = values.filter((v) => {
      const k = classify(v).class;
      return k === CLASS.EXACT_2DP || k === CLASS.RESIDUE;
    });
    assert.ok(convertible.length > 100, `corpus too small: ${convertible.length}`);

    const insert = db.prepare('INSERT INTO "Product" ("id","sku","barcode","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","brandId","createdAt","updatedAt") VALUES (?,?,NULL,?,?,?,?,?,?,?,?,?,?)');
    const expected = new Map();
    convertible.forEach((v, i) => {
      const id = 1000 + i;
      insert.run(id, `SKU-${i}`, `P${i}`, 'COSMETIC', v, 0, 0, 0, 1, null,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      expected.set(id, { v, paisa: classify(v).paisa });
    });

    assert.equal(runMigration(db), 'converted');
    for (const [id, { v, paisa }] of expected) {
      assert.equal(readPaisa(db, 'Product', id, 'costPrice'), paisa, `value ${v}`);
    }
  } finally {
    db.close();
    cleanup(dbPath);
  }
});

test('the guard finds a genuine sub-paisa hidden in a far-down table and aborts', () => {
  const { dbPath, db } = buildLegacy();
  try {
    db.prepare('INSERT INTO "KhataTransaction" ("id","customerId","type","amount","saleId","createdAt") VALUES (1,1,\'SALE\',?,NULL,?)')
      .run(7.0001, '2026-01-01T00:00:00.000Z');
    const outcome = runMigration(db);
    assert.equal(outcome, 'aborted');
    for (const spec of MONETARY_COLUMNS) {
      assert.equal(columnType(db, spec.table, spec.column), 'REAL', `${spec.table}.${spec.column} stays REAL`);
    }
    assert.equal(markerCount(db), 0);
    assert.equal(leftoverGuardTables(db), 0);
  } finally {
    db.close();
    cleanup(dbPath);
  }
});