// Task 2C.6.2 — wipe-data monetary integrity and database-target safety.
//
// Tests the shared wipe core (scripts/lib/wipe-shop-data.mjs) that the
// committed wipe-data.mjs uses, and the shared target-safety helper
// (scripts/lib/maintenance-safety.mjs). No maintenance CLI is executed here;
// the pre-existing uncommitted working-tree wipe-data.mjs is never run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { createMigratedTempDb } from '../test-support/migratedDb.js';
import { makeIsolatedDbPath } from '../test-support/dbGuard.js';
import { createPrismaClient } from '../src/db/prismaClientFactory.js';
import {
  wipeShopData,
  WIPE_TABLES,
  PRESERVED_SETTING_KEYS,
} from '../scripts/lib/wipe-shop-data.mjs';
import {
  resolveTargetPath,
  assertSafeTarget,
} from '../scripts/lib/maintenance-safety.mjs';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;
const MIGRATIONS_DIR = path.join(backendDir, 'prisma', 'migrations');
const MONEY_MIGRATION = '20261201000000_money_integer_paisa';

let ctx;
let health;
let compat;

function withDb(file, fn) {
  const db = new DatabaseSync(file);
  try { fn(db); } finally { db.close(); }
}

function settingValue(file, key) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('SELECT value FROM Setting WHERE key = ?').all(key);
    return rows.length ? rows[0].value : null;
  } finally { db.close(); }
}

function columnType(file, table, column) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(`SELECT type FROM pragma_table_info('${table}') WHERE name='${column}'`).get()?.type;
  } finally { db.close(); }
}

/** Seed ordinary shop data (plus settings) into an existing schema. */
function seedShopData(file) {
  withDb(file, (db) => {
    const now = '2026-01-01T00:00:00.000Z';
    db.exec(`
      INSERT INTO "Category" ("id","name","type","createdAt") VALUES (1,'Cat','COSMETIC','${now}');
      INSERT INTO "Product" ("id","sku","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","createdAt","updatedAt")
        VALUES (1,'SKU1','P','COSMETIC',500,1000,5,1,1,'${now}','${now}');
      INSERT INTO "User" ("name","email","password","role","isActive","failedAttempts","tokenVersion","createdAt","updatedAt")
        VALUES ('Owner','admin@shop.local','x','ADMIN',1,0,0,'${now}','${now}');
      INSERT INTO "Setting" ("key","value") VALUES ('shop.name','Before') ON CONFLICT("key") DO UPDATE SET "value"='Before';
    `);
  });
}

/** Build a LEGACY (REAL rupees) database from the real migration chain. */
function buildLegacyDatabase() {
  const dbPath = makeIsolatedDbPath('wipe-legacy-');
  const db = new DatabaseSync(dbPath);
  const names = fs.readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.existsSync(path.join(MIGRATIONS_DIR, n, 'migration.sql'))).sort();
  for (const name of names) {
    if (name === MONEY_MIGRATION) continue;
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'));
  }
  db.close();
  return dbPath;
}

before(async () => {
  process.env.JWT_SECRET = 'wipe-monetary-secret-long-enough-0123456789';
  ctx = await createMigratedTempDb({ prefix: 'wipe-', backendDir });
  process.env.DATABASE_URL = ctx.dbUrl;
  process.env.UPLOAD_DIR = ctx.uploadDir;
  health = await import(backendUrl + 'src/services/databaseHealth.service.js');
  compat = await import(backendUrl + 'src/utils/databaseCompatibility.js');
});

/* ------------------------------------------------------------------ */
/* Target safety: no hard-coded live database, explicit confirmation   */
/* ------------------------------------------------------------------ */

test('the maintenance target resolver never falls back to a database', () => {
  const saved = process.env.DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;
    assert.throws(() => resolveTargetPath(null), /never selects a database automatically|not set/i);
    assert.throws(() => resolveTargetPath(''), /never selects a database automatically|not set/i);

    process.env.DATABASE_URL = 'file:./shop.db';
    const resolved = resolveTargetPath(null);
    assert.ok(path.isAbsolute(resolved));
    assert.equal(path.basename(resolved), 'shop.db');

    // The real shop.db is refused unless explicitly authorised.
    assert.throws(() => assertSafeTarget(resolved, { nodeEnv: 'test' }), /protected database/i);
    // Production is refused unless explicitly authorised.
    assert.throws(() => assertSafeTarget(resolved, { nodeEnv: 'production', allowRealShop: true }), /production/i);
    // The backups directory is refused even with the real-shop override.
    const backups = path.join(backendDir, 'backups', 'x.db');
    assert.throws(() => assertSafeTarget(backups, { nodeEnv: 'test', allowRealShop: true }), /backups directory/i);

    // A disposable path is allowed.
    const disposable = makeIsolatedDbPath('wipe-guard-');
    assert.doesNotThrow(() => assertSafeTarget(disposable, { nodeEnv: 'test' }));
    fs.rmSync(path.dirname(disposable), { recursive: true, force: true });
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
  }
});

test('the wipe table inventory covers the shop data and preserves only money.unit', () => {
  const models = WIPE_TABLES.map(([, model]) => model);
  assert.ok(models.includes('setting'));
  assert.ok(models.includes('product'));
  assert.deepEqual([...PRESERVED_SETTING_KEYS], ['money.unit']);
});
/* ------------------------------------------------------------------ */
/* Wipe behaviour on PAISA and LEGACY databases                        */
/* ------------------------------------------------------------------ */

test('wiping a PAISA database preserves money.unit and keeps it startable', async () => {
  const target = path.join(ctx.tmpDir, 'wipe-paisa.db');
  fs.copyFileSync(ctx.dbFile, target);
  seedShopData(target);
  assert.equal(settingValue(target, 'money.unit'), 'PAISA');
  assert.equal(settingValue(target, 'shop.name'), 'Before');

  const client = createPrismaClient(`file:${target}`);
  try { await wipeShopData(client); } finally { await client.$disconnect(); }

  assert.equal(settingValue(target, 'money.unit'), 'PAISA', 'money.unit must survive the wipe');
  assert.equal(settingValue(target, 'shop.name'), null, 'ordinary settings are cleared');
  assert.equal(columnType(target, 'Product', 'costPrice'), 'INTEGER');

  const db = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) c FROM Product').get().c, 0, 'products cleared');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM Category').get().c, 0, 'categories cleared');
    assert.ok(db.prepare('SELECT COUNT(*) c FROM User').get().c >= 1, 'admin user preserved');
  } finally { db.close(); }

  const state = await compat.readMonetaryState(target);
  assert.equal(state.state, compat.MONETARY_STATE.PAISA_INTEGER);
  const check = await health.checkDatabaseHealth({ databasePath: target });
  assert.equal(check.ok, true, check.errors.join(' '));
  assert.equal(check.monetary.code, 'PAISA_INTEGER');
});

test('wiping a LEGACY database keeps it legacy and never invents a marker', async () => {
  const legacy = buildLegacyDatabase();
  try {
    seedShopData(legacy);
    assert.equal(columnType(legacy, 'Product', 'costPrice'), 'REAL');

    const client = createPrismaClient(`file:${legacy}`);
    try { await wipeShopData(client); } finally { await client.$disconnect(); }

    assert.equal(columnType(legacy, 'Product', 'costPrice'), 'REAL', 'monetary columns stay REAL');
    const db = new DatabaseSync(legacy, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT COUNT(*) c FROM Setting WHERE key='money.unit'").get().c, 0, 'no marker invented');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM Product').get().c, 0, 'products cleared');
    } finally { db.close(); }

    const state = await compat.readMonetaryState(legacy);
    assert.equal(state.state, compat.MONETARY_STATE.LEGACY_RUPEES);
  } finally {
    fs.rmSync(path.dirname(legacy), { recursive: true, force: true });
  }
});
after(() => { if (ctx) ctx.cleanup(); });