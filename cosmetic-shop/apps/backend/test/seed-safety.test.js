// Task 2C.6.2 / 2C.6.2.1 — Prisma seed safety and BigInt money correctness.
//
// The seed upserts reference data (admin, settings, sample catalogue); it does
// not delete rows and never touches Setting.money.unit. These tests prove:
//   * production is refused UNCONDITIONALLY (no flag/env can override it), and
//     nothing is written after a refusal;
//   * a missing database and an INVALID_OR_MIXED / LEGACY_RUPEES state are
//     refused (fail closed) without writes;
//   * on a disposable PAISA database the seed persists EXACT integer paisa
//     (BigInt) — never rupee Numbers — while non-money Int fields stay Numbers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { createMigratedTempDb } from '../test-support/migratedDb.js';
import { makeIsolatedDbPath } from '../test-support/dbGuard.js';
import { createPrismaClient } from '../src/db/prismaClientFactory.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const seedPath = path.join(backendDir, 'prisma', 'seed.js');
const MIGRATIONS_DIR = path.join(backendDir, 'prisma', 'migrations');
const MONEY_MIGRATION = '20261201000000_money_integer_paisa';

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

function settingValue(file, key) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('SELECT value FROM Setting WHERE key = ?').all(key);
    return rows.length ? rows[0].value : null;
  } finally { db.close(); }
}

function count(file, table) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(`SELECT COUNT(*) c FROM "${table}"`).get().c; } finally { db.close(); }
}

/** Build a LEGACY (REAL rupees) database from the real migration chain. */
function buildLegacyDatabase() {
  const dbPath = makeIsolatedDbPath('seed-legacy-');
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

function runSeed(databaseUrl, { env = {}, args = [] } = {}) {
  const childEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    ADMIN_EMAIL: 'seed-test@shop.local',
    ADMIN_PASSWORD: 'SeedTestPassword!2026',
    NODE_ENV: 'test',
    ...env,
  };
  return spawnSync(process.execPath, [seedPath, ...args], {
    cwd: backendDir, encoding: 'utf8', env: childEnv, timeout: 120000,
  });
}

before(async () => {
  ctx = await createMigratedTempDb({ prefix: 'seed-', backendDir });
});

test('seed refuses when DATABASE_URL is not set', () => {
  const r = runSeed('');
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /DATABASE_URL not set/i);
});

test('seed refuses NODE_ENV=production unconditionally (no override) and writes nothing', () => {
  const variants = [
    { args: [], env: {} },
    { args: ['--allow-production'], env: {} },
    { args: ['--force', '--yes', '--i-understand'], env: {} },
    { args: ['--allow-production', '--force'], env: { ALLOW_PRODUCTION: '1', SEED_ALLOW_PRODUCTION: 'true' } },
  ];
  variants.forEach((variant, index) => {
    const target = copyOf(ctx.dbFile, `seed-prod-${index}.db`);
    const r = runSeed(`file:${target}`, {
      env: { NODE_ENV: 'production', ...variant.env },
      args: variant.args,
    });
    assert.notEqual(r.status, 0, `production seed must be refused (variant ${index})`);
    assert.match(`${r.stderr}${r.stdout}`, /production/i, `variant ${index}`);
    // No writes after a refusal.
    assert.equal(settingValue(target, 'money.unit'), 'PAISA', `variant ${index}: marker intact`);
    assert.equal(count(target, 'Product'), 0, `variant ${index}: no products written`);
    assert.equal(count(target, 'User'), 0, `variant ${index}: no users written`);
  });
});

test('seed fails closed on a LEGACY_RUPEES database and writes nothing', () => {
  const legacy = buildLegacyDatabase();
  try {
    const r = runSeed(`file:${legacy}`);
    assert.notEqual(r.status, 0, 'seed must refuse a legacy database');
    assert.match(`${r.stderr}${r.stdout}`, /LEGACY_RUPEES/);
    assert.equal(settingValue(legacy, 'money.unit'), null, 'no marker invented');
    assert.equal(count(legacy, 'Product'), 0, 'no products written');
  } finally {
    fs.rmSync(path.dirname(legacy), { recursive: true, force: true });
  }
});

test('seed refuses an INVALID_OR_MIXED monetary state and leaves money.unit untouched', () => {
  const invalid = copyOf(ctx.dbFile, 'seed-invalid.db');
  withDb(invalid, (db) => { db.prepare("DELETE FROM Setting WHERE key='money.unit'").run(); });
  assert.equal(settingValue(invalid, 'money.unit'), null);

  const r = runSeed(`file:${invalid}`);
  assert.notEqual(r.status, 0, 'seed must refuse an invalid monetary state');
  assert.match(`${r.stderr}${r.stdout}`, /INVALID_OR_MIXED/);
  assert.match(`${r.stderr}${r.stdout}`, /money\.unit/);
  // It must not "fix" the state by creating the marker, and must not write.
  assert.equal(settingValue(invalid, 'money.unit'), null, 'seed must not create money.unit');
  assert.equal(count(invalid, 'Product'), 0, 'no products written after refusal');
  assert.equal(count(invalid, 'User'), 0, 'no users written after refusal');
});

test('seed refuses a database that does not exist yet', () => {
  const missing = path.join(ctx.tmpDir, 'does-not-exist.db');
  const r = runSeed(`file:${missing}`);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /does not exist/i);
  assert.equal(fs.existsSync(missing), false, 'seed must not create the database file');
});

test('seed writes exact integer paisa (BigInt) to a disposable PAISA database', async () => {
  const target = copyOf(ctx.dbFile, 'seed-valid.db');
  assert.equal(settingValue(target, 'money.unit'), 'PAISA');

  const r = runSeed(`file:${target}`);
  assert.equal(r.status, 0, `seed failed: ${r.stderr || r.stdout}`);
  assert.equal(settingValue(target, 'money.unit'), 'PAISA', 'the marker must not be altered');
  assert.ok(count(target, 'User') >= 1, 'the admin user is created');

  // (1) Persisted values are EXACT integer paisa, stored as SQLite integer.
  const raw = new DatabaseSync(target, { readOnly: true });
  const rows = raw.prepare(
    'SELECT sku, costPrice, sellPrice, stock, typeof(costPrice) tc, typeof(sellPrice) ts FROM Product ORDER BY sku',
  ).all();
  raw.close();
  const bySku = Object.fromEntries(rows.map((row) => [row.sku, row]));
  const expected = {
    'COS-001': [20000, 35000, 20],
    'COS-002': [40000, 65000, 15],
    'JWL-001': [30000, 55000, 10],
    'JWL-002': [25000, 45000, 8],
  };
  for (const [sku, [costPaisa, sellPaisa, stock]] of Object.entries(expected)) {
    assert.ok(bySku[sku], `seeded ${sku}`);
    assert.equal(bySku[sku].costPrice, costPaisa, `${sku} costPrice must be integer paisa`);
    assert.equal(bySku[sku].sellPrice, sellPaisa, `${sku} sellPrice must be integer paisa`);
    assert.equal(bySku[sku].tc, 'integer');
    assert.equal(bySku[sku].ts, 'integer');
    assert.equal(bySku[sku].stock, stock, `${sku} stock (non-money Int)`);
  }

  // (2) Prisma reads the money columns as BigInt and Int fields as Number.
  const client = createPrismaClient(`file:${target}`);
  try {
    const product = await client.product.findUnique({ where: { sku: 'COS-001' } });
    assert.equal(typeof product.costPrice, 'bigint');
    assert.equal(product.costPrice, 20000n);
    assert.equal(typeof product.sellPrice, 'bigint');
    assert.equal(product.sellPrice, 35000n);
    assert.notEqual(product.costPrice, 200, 'a rupee Number must never be persisted');
    assert.equal(typeof product.stock, 'number');
    assert.equal(product.stock, 20);
  } finally {
    await client.$disconnect();
  }
});
after(() => { if (ctx) ctx.cleanup(); });