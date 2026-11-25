// The sale returns migration rebuilds SaleItem. This test proves the rebuild
// is additive: a database at the previous schema state keeps every SaleItem
// row, gains returnedQuantity = 0, keeps its indexes and foreign keys, and
// accepts a SaleReturnItem that points at an existing SaleItem.
//
// The database is built with the REAL `prisma migrate deploy`, first on a
// temporary copy of the migrations folder with the sale returns migration
// removed, then again after that migration is copied in. Every database and
// every temporary migration project lives in the designated test locations;
// the development database is never opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { TEST_DB_ROOT, ensureTestDbRoot, assertIsolatedDatabaseUrl } from '../test-support/dbGuard.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const migrationsDir = path.join(backendDir, 'prisma', 'migrations');
const prismaBin = path.join(backendDir, 'node_modules', '.bin', 'prisma');

const RETURNS_MIGRATION = '20261125090000_add_sale_returns';
const migrationNames = fs
  .readdirSync(migrationsDir)
  .filter((name) => fs.existsSync(path.join(migrationsDir, name, 'migration.sql')))
  .sort();

let workDir;
let projectDir;
let dbFile;
let saleItemsBefore;
let countsBefore;

function runPrismaDeploy() {
  execFileSync(
    prismaBin,
    ['migrate', 'deploy', '--config', path.join(projectDir, 'prisma.config.ts')],
    {
      cwd: backendDir,
      env: {
        ...process.env,
        DATABASE_URL: `file:${dbFile}`,
        CHECKPOINT_DISABLE: '1',
      },
      stdio: 'pipe',
    },
  );
}

function copyMigrations(names) {
  for (const name of names) {
    fs.cpSync(
      path.join(migrationsDir, name),
      path.join(projectDir, 'prisma', 'migrations', name),
      { recursive: true },
    );
  }
}

function insertOldData() {
  const db = new DatabaseSync(dbFile);
  const now = new Date().toISOString();
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(`
      INSERT INTO "Category" ("id","name","type") VALUES (1,'Migration Category','COSMETIC');
      INSERT INTO "Product" ("id","sku","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","updatedAt")
        VALUES (1,'MIG-PROD-1','Migration Product','COSMETIC',4.5,10,7,5,1,'${now}');
      INSERT INTO "Customer" ("id","name","phone","balance","type","updatedAt")
        VALUES (1,'Migration Customer','+920000000001',20,'RETAIL','${now}');

      INSERT INTO "Sale" ("id","invoiceNo","subtotal","discount","total","recognizedAmount","cashReceived","paymentMethod","customerId")
        VALUES (1,'MIG-CASH-1',25,2,23,23,23,'CASH',NULL);
      INSERT INTO "Sale" ("id","invoiceNo","subtotal","discount","total","recognizedAmount","cashReceived","paymentMethod","customerId")
        VALUES (2,'MIG-KHATA-1',30,0,30,10,NULL,'KHATA',1);

      INSERT INTO "SaleItem" ("id","saleId","productId","manualName","quantity","unitPrice","unitCost","total")
        VALUES (1,1,1,NULL,2,10,4.5,20);
      INSERT INTO "SaleItem" ("id","saleId","productId","manualName","quantity","unitPrice","unitCost","total")
        VALUES (2,1,NULL,'Manual migration line',1,5,NULL,5);
      INSERT INTO "SaleItem" ("id","saleId","productId","manualName","quantity","unitPrice","unitCost","total")
        VALUES (3,2,1,NULL,3,10,4.5,30);

      INSERT INTO "KhataTransaction" ("id","customerId","type","amount","description","saleId")
        VALUES (1,1,'SALE',30,'Migration credit sale',2);
      INSERT INTO "KhataTransaction" ("id","customerId","type","amount","description","saleId")
        VALUES (2,1,'PAYMENT',10,'Migration payment',NULL);
      INSERT INTO "PaymentAllocation" ("id","paymentId","saleId","amount")
        VALUES (1,2,2,10);
    `);
  } finally {
    db.close();
  }
}

function readSaleItems() {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db
      .prepare(
        'SELECT "id","saleId","productId","manualName","quantity","unitPrice","unitCost","total" FROM "SaleItem" ORDER BY "id"',
      )
      .all()
      .map((row) => ({
        id: row.id,
        saleId: row.saleId,
        productId: row.productId,
        manualName: row.manualName,
        quantity: row.quantity,
        unitPrice: row.unitPrice,
        unitCost: row.unitCost,
        total: row.total,
      }));
  } finally {
    db.close();
  }
}

function tableCount(db, table) {
  return db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
}

function readCounts() {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return {
      Sale: tableCount(db, 'Sale'),
      SaleItem: tableCount(db, 'SaleItem'),
      Product: tableCount(db, 'Product'),
      Customer: tableCount(db, 'Customer'),
      KhataTransaction: tableCount(db, 'KhataTransaction'),
      PaymentAllocation: tableCount(db, 'PaymentAllocation'),
    };
  } finally {
    db.close();
  }
}

before(() => {
  ensureTestDbRoot();
  const returnsIndex = migrationNames.indexOf(RETURNS_MIGRATION);
  assert.ok(returnsIndex >= 0, `the ${RETURNS_MIGRATION} migration must exist`);
  const migrationsBefore = migrationNames.slice(0, returnsIndex);
  const migrationsFromReturns = migrationNames.slice(returnsIndex);

  workDir = fs.mkdtempSync(path.join(TEST_DB_ROOT, 'migration-sale-returns-'));
  dbFile = path.join(workDir, 'migrated.db');
  assertIsolatedDatabaseUrl(`file:${dbFile}`);

  // A temporary Prisma project under apps/backend so `prisma/config` resolves
  // from the backend node_modules, with a private copy of the migrations.
  projectDir = fs.mkdtempSync(path.join(backendDir, '.migration-sale-returns-'));
  fs.mkdirSync(path.join(projectDir, 'prisma', 'migrations'), { recursive: true });
  fs.copyFileSync(
    path.join(backendDir, 'prisma', 'schema.prisma'),
    path.join(projectDir, 'prisma', 'schema.prisma'),
  );
  fs.copyFileSync(
    path.join(backendDir, 'prisma.config.ts'),
    path.join(projectDir, 'prisma.config.ts'),
  );
  fs.copyFileSync(
    path.join(migrationsDir, 'migration_lock.toml'),
    path.join(projectDir, 'prisma', 'migrations', 'migration_lock.toml'),
  );

  // 1. Previous schema state through the real migration mechanism.
  copyMigrations(migrationsBefore);
  runPrismaDeploy();
  insertOldData();

  saleItemsBefore = readSaleItems();
  countsBefore = readCounts();
  assert.equal(saleItemsBefore.length, 3, 'three old SaleItem rows must exist before the migration');
  assert.equal(countsBefore.PaymentAllocation, 1);

  // 2. Apply the sale returns migration (and anything after it) the same way.
  copyMigrations(migrationsFromReturns);
  runPrismaDeploy();
});

after(() => {
  if (projectDir) fs.rmSync(projectDir, { recursive: true, force: true });
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
});

test('existing SaleItem rows survive the sale returns migration unchanged', () => {
  const afterRows = readSaleItems();
  assert.deepEqual(afterRows, saleItemsBefore, 'every old SaleItem field must be identical');
  assert.deepEqual(readCounts(), countsBefore, 'the migration must not change any row count');

  const db = new DatabaseSync(dbFile, { readOnly: true });
  const returned = db
    .prepare('SELECT "id","returnedQuantity" FROM "SaleItem" ORDER BY "id"')
    .all()
    .map((row) => ({ id: row.id, returnedQuantity: row.returnedQuantity }));
  db.close();

  assert.deepEqual(
    returned,
    [
      { id: 1, returnedQuantity: 0 },
      { id: 2, returnedQuantity: 0 },
      { id: 3, returnedQuantity: 0 },
    ],
    'every existing line must start with returnedQuantity = 0',
  );
});

test('the migration recreates the SaleItem indexes and leaves foreign_key_check clean', () => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const indexes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('SaleItem_saleId_idx','SaleItem_productId_idx') ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  const foreignKeyProblems = db.prepare('PRAGMA foreign_key_check').all();
  db.close();

  assert.deepEqual(indexes, ['SaleItem_productId_idx', 'SaleItem_saleId_idx']);
  assert.deepEqual(foreignKeyProblems, [], 'PRAGMA foreign_key_check must return no rows');
});

test('foreign keys are enforced after the swap and SaleReturnItem can reference a SaleItem', () => {
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA foreign_keys=ON');

    let deleteError = null;
    try {
      db.exec('DELETE FROM "Product" WHERE "id" = 1');
    } catch (err) {
      deleteError = err;
    }
    assert.ok(deleteError, 'deleting a product that has sale items must be refused');
    assert.match(String(deleteError.message), /FOREIGN KEY constraint failed/i);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS c FROM "Product" WHERE "id" = 1').get().c,
      1,
      'the refused delete must leave the product in place',
    );

    db.exec(
      `INSERT INTO "SaleReturn" ("id","saleId","refundMethod","total","idempotencyKey")
       VALUES (1,1,'CASH',0,'migration-sale-returns-key')`,
    );
    db.exec(
      `INSERT INTO "SaleReturnItem" ("saleReturnId","saleItemId","productId","quantity","refundAmount","unitCost","restock")
       VALUES (1,1,1,1,0,4.5,0)`,
    );
    const linked = db
      .prepare('SELECT "saleReturnId","saleItemId","quantity","refundAmount" FROM "SaleReturnItem" WHERE "saleItemId" = 1')
      .get();
    assert.deepEqual(
      { ...linked },
      { saleReturnId: 1, saleItemId: 1, quantity: 1, refundAmount: 0 },
    );
  } finally {
    db.close();
  }
});

test('no other table has a foreign key to SaleItem except SaleReturnItem', () => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const referencing = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND sql LIKE '%REFERENCES "SaleItem"%'
       ORDER BY name`,
    )
    .all()
    .map((row) => row.name);
  db.close();

  assert.deepEqual(referencing, ['SaleReturnItem']);
});

test('the migration disables foreign keys around the SaleItem table swap', () => {
  const sql = fs.readFileSync(
    path.join(migrationsDir, RETURNS_MIGRATION, 'migration.sql'),
    'utf8',
  );
  const off = sql.indexOf('PRAGMA foreign_keys=OFF');
  const rebuild = sql.indexOf('CREATE TABLE "new_SaleItem"');
  const drop = sql.indexOf('DROP TABLE "SaleItem"');
  const rename = sql.indexOf('ALTER TABLE "new_SaleItem" RENAME TO "SaleItem"');
  const on = sql.indexOf('PRAGMA foreign_keys=ON');

  assert.ok(off >= 0, 'the migration must disable foreign keys');
  assert.ok(rebuild > off, 'foreign keys are disabled before the rebuild');
  assert.ok(drop > rebuild && rename > drop, 'the rebuild creates, drops and renames');
  assert.ok(on > rename, 'foreign keys are enabled again after the rename');
});
