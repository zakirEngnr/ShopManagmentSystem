// Task 2C.6.1 — startup monetary compatibility guard.
//
// The startup path may only serve a database whose monetary unit and migration
// history agree. This file proves the decision matrix, exercises the real
// `checkDatabaseHealth()` / `checkStartupReadiness()` against real databases,
// and spawns the actual entrypoint (src/index.js) to prove the shop refuses to
// start on an unsafe monetary state. The guard is read-only: it never migrates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { createMigratedTempDb } from '../test-support/migratedDb.js';
import { makeIsolatedDbPath } from '../test-support/dbGuard.js';
import {
  MONETARY_STATE,
  STARTUP_DECISION,
  MONEY_MIGRATION_NAME,
  classifyMonetaryState,
  decideMonetaryStartup,
} from '../src/utils/databaseCompatibility.js';
import { MONETARY_COLUMNS } from '../src/utils/financialPolicy.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;
const MIGRATIONS_DIR = path.join(backendDir, 'prisma', 'migrations');
const JWT_SECRET = 'startup-monetary-guard-secret-long-enough-0123456789';

let ctx;
let health;

function cleanupDb(dbPath) {
  try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); } catch { /* ignore */ }
}

function copyOf(source, name) {
  const target = path.join(ctx.tmpDir, name);
  fs.copyFileSync(source, target);
  return target;
}

function withDb(file, fn) {
  const db = new DatabaseSync(file);
  try { fn(db); } finally { db.close(); }
}

/* ------------------------------------------------------------------ */
/* 1. the decision matrix (pure function)                              */
/* ------------------------------------------------------------------ */

test('decideMonetaryStartup follows the required allow/refuse matrix', () => {
  const legacy = { state: MONETARY_STATE.LEGACY_RUPEES, reasons: [] };
  const paisa = { state: MONETARY_STATE.PAISA_INTEGER, reasons: [] };
  const invalid = { state: MONETARY_STATE.INVALID_OR_MIXED, reasons: ['mixed'] };
  const history = (applied = [], failed = []) => ({ applied, failed });

  let r = decideMonetaryStartup({ monetary: legacy, history: history() });
  assert.equal(r.decision, STARTUP_DECISION.ALLOW);
  assert.equal(r.code, 'LEGACY_RUPEES');
  assert.equal(r.moneyMigrationPending, true);

  r = decideMonetaryStartup({ monetary: legacy, history: history([MONEY_MIGRATION_NAME]) });
  assert.equal(r.decision, STARTUP_DECISION.REFUSE);
  assert.equal(r.code, 'MONEY_MIGRATION_RECORDED_BUT_NOT_APPLIED');

  r = decideMonetaryStartup({ monetary: legacy, history: history([], [{ name: MONEY_MIGRATION_NAME }]) });
  assert.equal(r.decision, STARTUP_DECISION.REFUSE);
  assert.equal(r.code, 'MONEY_MIGRATION_FAILED');

  r = decideMonetaryStartup({ monetary: paisa, history: history([MONEY_MIGRATION_NAME]) });
  assert.equal(r.decision, STARTUP_DECISION.ALLOW);
  assert.equal(r.code, 'PAISA_INTEGER');
  assert.equal(r.moneyMigrationPending, false);

  r = decideMonetaryStartup({ monetary: paisa, history: history() });
  assert.equal(r.decision, STARTUP_DECISION.REFUSE);
  assert.equal(r.code, 'MONEY_MIGRATION_NOT_RECORDED');

  r = decideMonetaryStartup({ monetary: paisa, history: history([], [{ name: MONEY_MIGRATION_NAME }]) });
  assert.equal(r.decision, STARTUP_DECISION.REFUSE);
  assert.equal(r.code, 'MONEY_MIGRATION_FAILED');

  r = decideMonetaryStartup({ monetary: invalid, history: history([MONEY_MIGRATION_NAME]) });
  assert.equal(r.decision, STARTUP_DECISION.REFUSE);
  assert.equal(r.code, 'MONETARY_STATE_INVALID');

  r = decideMonetaryStartup({ monetary: undefined, history: history() });
  assert.equal(r.decision, STARTUP_DECISION.REFUSE);
  assert.ok(r.reasons.length >= 1);
});

/* ------------------------------------------------------------------ */
/* setup: one fully migrated database (all migrations, incl. monetary) */
/* ------------------------------------------------------------------ */

before(async () => {
  process.env.JWT_SECRET = JWT_SECRET;
  ctx = await createMigratedTempDb({ prefix: 'startup-monetary-', backendDir });
  process.env.DATABASE_URL = ctx.dbUrl;
  process.env.UPLOAD_DIR = ctx.uploadDir;
  health = await import(backendUrl + 'src/services/databaseHealth.service.js');
});

/* ------------------------------------------------------------------ */
/* 2. a correctly migrated PAISA database is allowed to start          */
/* ------------------------------------------------------------------ */

test('a PAISA database with the monetary migration recorded is allowed', async () => {
  const check = await health.checkDatabaseHealth({ databasePath: ctx.dbFile });
  assert.equal(check.ok, true, check.errors.join(' '));
  assert.equal(check.monetary.decision, STARTUP_DECISION.ALLOW);
  assert.equal(check.monetary.code, 'PAISA_INTEGER');
  assert.equal(check.monetary.moneyMigrationRecorded, true);
  assert.equal(check.history.applied.includes(MONEY_MIGRATION_NAME), true);
  assert.deepEqual(check.warnings, [], 'a fully migrated database produces no warning');
  assert.equal(health.getDatabaseHealthSummary().compatible, true);
});

/* ------------------------------------------------------------------ */
/* 3. PAISA but the monetary migration is not recorded -> REFUSE        */
/* ------------------------------------------------------------------ */

test('a PAISA database with the monetary migration unrecorded is refused', async () => {
  const copy = copyOf(ctx.dbFile, 'paisa-unrecorded.db');
  withDb(copy, (db) => {
    db.prepare('DELETE FROM _prisma_migrations WHERE migration_name = ?').run(MONEY_MIGRATION_NAME);
  });

  const check = await health.checkDatabaseHealth({ databasePath: copy });
  assert.equal(check.ok, false, 'incomplete PAISA history must refuse');
  assert.equal(check.monetary.decision, STARTUP_DECISION.REFUSE);
  assert.equal(check.monetary.code, 'MONEY_MIGRATION_NOT_RECORDED');
  assert.match(check.errors.join(' '), /integer paisa/i);
  assert.match(check.errors.join(' '), new RegExp(MONEY_MIGRATION_NAME));

  const index = await import(backendUrl + 'src/index.js');
  const readiness = await index.checkStartupReadiness({
    health: check,
    build: { ok: true, path: 'dist/index.html', reason: null },
  });
  assert.equal(readiness.ok, false, 'startup must be refused');
  assert.match(readiness.errors.join(' '), /integer paisa/i);
});

/* ------------------------------------------------------------------ */
/* 4. PAISA but the monetary migration is recorded as FAILED -> REFUSE  */
/* ------------------------------------------------------------------ */

test('a PAISA database with the monetary migration failed is refused', async () => {
  const copy = copyOf(ctx.dbFile, 'paisa-failed.db');
  withDb(copy, (db) => {
    db.prepare('UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name = ?').run(MONEY_MIGRATION_NAME);
  });

  const check = await health.checkDatabaseHealth({ databasePath: copy });
  assert.equal(check.ok, false);
  assert.equal(check.monetary.decision, STARTUP_DECISION.REFUSE);
  assert.equal(check.monetary.code, 'MONEY_MIGRATION_FAILED');
  assert.equal(check.monetary.moneyMigrationFailed, true);
});
/* ------------------------------------------------------------------ */
/* 5. a legacy (rupee) database whose monetary migration is still      */
/*    pending is allowed (the migration is only reported, never run)   */
/* ------------------------------------------------------------------ */

function buildLegacyDatabase() {
  const dbPath = makeIsolatedDbPath('startup-legacy-');
  const db = new DatabaseSync(dbPath);
  const names = fs.readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.existsSync(path.join(MIGRATIONS_DIR, n, 'migration.sql')))
    .sort();
  for (const name of names) {
    if (name === MONEY_MIGRATION_NAME) continue;
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'));
  }
  db.close();
  return dbPath;
}

test('a legacy (rupee) database with the monetary migration pending is allowed', async () => {
  const legacyPath = buildLegacyDatabase();
  try {
    const state = classifyMonetaryState({
      columns: MONETARY_COLUMNS.map((s) => ({ table: s.table, column: s.column, present: true, declaredType: 'REAL' })),
      unitMarker: null,
    });
    assert.equal(state.state, MONETARY_STATE.LEGACY_RUPEES);

    const check = await health.checkDatabaseHealth({ databasePath: legacyPath });
    assert.equal(check.ok, true, check.errors.join(' '));
    assert.equal(check.monetary.decision, STARTUP_DECISION.ALLOW);
    assert.equal(check.monetary.code, 'LEGACY_RUPEES');
    assert.equal(check.monetary.moneyMigrationPending, true);
    assert.match(check.warnings.join(' '), /integer-paisa migration/i);
    // The guard is read-only: the database is unchanged (still REAL, no marker).
    const db = new DatabaseSync(legacyPath, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT type FROM pragma_table_info('Product') WHERE name='costPrice'").get().type, 'REAL');
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Setting WHERE key='money.unit'").get().c, 0);
    } finally { db.close(); }
  } finally {
    cleanupDb(legacyPath);
  }
});

/* ------------------------------------------------------------------ */
/* 6. the real entrypoint refuses to start on an unsafe PAISA state    */
/* ------------------------------------------------------------------ */

test('the backend entrypoint refuses to start on a PAISA database with unrecorded history', () => {
  const copy = copyOf(ctx.dbFile, 'paisa-unrecorded-entry.db');
  withDb(copy, (db) => {
    db.prepare('DELETE FROM _prisma_migrations WHERE migration_name = ?').run(MONEY_MIGRATION_NAME);
  });

  const result = spawnSync(process.execPath, [path.join(backendDir, 'src', 'index.js')], {
    cwd: backendDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: `file:${copy}`,
      JWT_SECRET,
      PORT: '45991',
      NODE_ENV: 'development',
    },
    timeout: 60000,
    stdio: 'pipe',
  });

  assert.notEqual(result.status, 0, 'the server must not start');
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.match(output, /integer paisa/i, 'the monetary reason must be reported');
  assert.match(output, /server was NOT started/i);
});
after(() => { if (ctx) ctx.cleanup(); });