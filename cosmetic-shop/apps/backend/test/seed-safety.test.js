// Task 2C.6.2 — Prisma seed safety.
//
// The seed upserts reference data (admin, settings, sample catalogue); it does
// not delete rows and never touches Setting.money.unit. These tests prove it
// refuses production, a missing database and an INVALID_OR_MIXED state, that it
// never invents/alters the marker, and that a disposable PAISA database seeds.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { createMigratedTempDb } from '../test-support/migratedDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const seedPath = path.join(backendDir, 'prisma', 'seed.js');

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

test('seed refuses NODE_ENV=production unless explicitly authorised', () => {
  const r = runSeed(ctx.dbUrl, { env: { NODE_ENV: 'production' } });
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /production/i);
});

test('seed refuses an INVALID_OR_MIXED monetary state and leaves money.unit untouched', () => {
  const invalid = copyOf(ctx.dbFile, 'seed-invalid.db');
  withDb(invalid, (db) => { db.prepare("DELETE FROM Setting WHERE key='money.unit'").run(); });
  assert.equal(settingValue(invalid, 'money.unit'), null);

  const r = runSeed(`file:${invalid}`);
  assert.notEqual(r.status, 0, 'seed must refuse an invalid monetary state');
  assert.match(`${r.stderr}${r.stdout}`, /INVALID_OR_MIXED/);
  assert.match(`${r.stderr}${r.stdout}`, /money\.unit/);
  // It must not "fix" the state by creating the marker.
  assert.equal(settingValue(invalid, 'money.unit'), null, 'seed must not create money.unit');
});

test('seed refuses a database that does not exist yet', () => {
  const missing = path.join(ctx.tmpDir, 'does-not-exist.db');
  const r = runSeed(`file:${missing}`);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, /does not exist/i);
  assert.equal(fs.existsSync(missing), false, 'seed must not create the database file');
});

test('seed works on a disposable PAISA database and preserves the marker', () => {
  const target = copyOf(ctx.dbFile, 'seed-valid.db');
  assert.equal(settingValue(target, 'money.unit'), 'PAISA');

  const r = runSeed(`file:${target}`);
  assert.equal(r.status, 0, `seed failed: ${r.stderr || r.stdout}`);

  assert.equal(settingValue(target, 'money.unit'), 'PAISA', 'the marker must not be altered');
  assert.ok(count(target, 'User') >= 1, 'the admin user is created');
  assert.ok(count(target, 'Product') >= 1, 'sample products are created');
});
after(() => { if (ctx) ctx.cleanup(); });