// Task 2C.6.1-R — maintenance / recovery safety for the monetary unit.
//
// Proves:
//   * clean-shop-data.mjs (an ordinary data-clean operation that can target the
//     production database) does NOT destroy the money.unit marker, so a valid
//     PAISA database stays startable;
//   * an INVALID_OR_MIXED database is refused by the startup guard, yet a
//     legitimate recovery (restore a verified backup over it) is still possible
//     and is NOT blocked by the guard.
//
// Every database is a disposable file inside the designated test directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { createMigratedTempDb } from '../test-support/migratedDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let ctx;
let health;
let restore;

function copyOf(source, name) {
  const dest = path.join(ctx.tmpDir, name);
  fs.copyFileSync(source, dest);
  return dest;
}

function withDb(file, fn) {
  const db = new DatabaseSync(file);
  try { fn(db); } finally { db.close(); }
}

function marker(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("SELECT value FROM Setting WHERE key='money.unit'").all();
    return rows.length ? rows[0].value : null;
  } finally { db.close(); }
}

before(async () => {
  process.env.JWT_SECRET = 'monetary-maintenance-secret-long-enough-0123456789';
  ctx = await createMigratedTempDb({ prefix: 'monetary-maint-', backendDir });
  process.env.DATABASE_URL = ctx.dbUrl;
  process.env.UPLOAD_DIR = ctx.uploadDir;
  health = await import(backendUrl + 'src/services/databaseHealth.service.js');
  restore = await import(backendUrl + 'src/services/restore.service.js');
});

/* ------------------------------------------------------------------ */
/* 1. clean-shop-data must not destroy the monetary unit marker        */
/* ------------------------------------------------------------------ */

test('clean-shop-data preserves the money.unit marker and leaves a startable PAISA database', async () => {
  const target = copyOf(ctx.dbFile, 'clean-target.db');
  withDb(target, (db) => {
    db.exec(`
      INSERT INTO "Category" ("id","name","type","createdAt") VALUES (1,'Cat','COSMETIC','2026-01-01T00:00:00.000Z');
      INSERT INTO "Product" ("id","sku","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","createdAt","updatedAt")
        VALUES (1,'P1','P','COSMETIC',500,1000,5,1,1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
      INSERT INTO "User" ("name","email","password","role","isActive","failedAttempts","tokenVersion","createdAt","updatedAt")
        VALUES ('Owner','admin@shop.local','x','ADMIN',1,0,0,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
      INSERT INTO "Setting" ("key","value") VALUES ('shop.name','Before') ON CONFLICT("key") DO UPDATE SET "value"='Before';
    `);
  });
  assert.equal(marker(target), 'PAISA', 'the migrated database must have the marker before the clean');

  const r = spawnSync(process.execPath, [path.join(backendDir, 'clean-shop-data.mjs'), `--db=${target}`, '--confirm=CLEAN'], {
    cwd: backendDir, encoding: 'utf8', env: { ...process.env, DATABASE_URL: '', NODE_ENV: 'test' },
  });
  assert.equal(r.status, 0, `clean-shop-data failed: ${r.stderr || r.stdout}`);

  assert.equal(marker(target), 'PAISA', 'the money.unit marker must survive a data clean');
  withDb(target, (db) => {
    assert.equal(db.prepare('SELECT COUNT(*) c FROM Product').get().c, 0, 'shop data is cleared');
    assert.equal(db.prepare("SELECT COUNT(*) c FROM Setting WHERE key='shop.name'").get().c, 0, 'shop settings are cleared');
    assert.ok(db.prepare('SELECT COUNT(*) c FROM User').get().c >= 1, 'the admin user is preserved');
  });

  const check = await health.checkDatabaseHealth({ databasePath: target });
  assert.equal(check.ok, true, `the cleaned database must still start: ${check.errors.join(' ')}`);
  assert.equal(check.monetary.code, 'PAISA_INTEGER');
});
/* ------------------------------------------------------------------ */
/* 2. an invalid database is refused, but recovery via restore works   */
/* ------------------------------------------------------------------ */

test('an invalid monetary database is refused yet can be repaired by restoring a valid backup', async () => {
  const backup = copyOf(ctx.dbFile, 'valid-backup.db');
  const target = copyOf(ctx.dbFile, 'invalid-target.db');
  // Turn the target into INVALID_OR_MIXED: integer columns but no PAISA marker.
  withDb(target, (db) => { db.prepare("DELETE FROM Setting WHERE key='money.unit'").run(); });
  assert.equal(marker(target), null);

  const refused = await health.checkDatabaseHealth({ databasePath: target });
  assert.equal(refused.ok, false, 'the invalid target must be refused at startup');
  assert.equal(refused.monetary.code, 'MONETARY_STATE_INVALID');

  // Recovery: restore the verified backup over the invalid database. This must
  // NOT be blocked by the startup guard.
  const result = await restore.performRestore({
    backupPath: backup,
    databasePath: target,
    isApplicationRunning: () => false,
    keep: 1,
  });
  assert.equal(result.outcome, restore.RESTORE_OUTCOME.RESTORED, result.message);
  assert.ok(result.recoveryCopy && fs.existsSync(result.recoveryCopy), 'a recovery copy of the bad database must be kept');

  const recovered = await health.checkDatabaseHealth({ databasePath: target });
  assert.equal(recovered.ok, true, `the restored database must start: ${recovered.errors.join(' ')}`);
  assert.equal(recovered.monetary.code, 'PAISA_INTEGER');
  assert.equal(marker(target), 'PAISA');
});
after(() => { if (ctx) ctx.cleanup(); });