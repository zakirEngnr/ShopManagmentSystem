// Task 2C.6.1-R — the migration pre-flight must agree with the ACTUAL money
// profiler classifier. This test imports the real classifier module
// (scripts/money-profiler/lib/classify.mjs) and reads the real committed
// migration.sql, then compares the classifier's decision with the SQL
// predicate that the migration actually runs. Nothing here is a re-typed
// approximation: the predicate is sliced verbatim out of the migration file.
//
// It also runs the whole migration.sql end-to-end on disposable databases for
// the required fixtures (genuine sub-paisa aborts, exact/residue converts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { makeIsolatedDbPath } from '../test-support/dbGuard.js';
import { classify, CLASS } from '../scripts/money-profiler/lib/classify.mjs';

const backendDir = path.resolve(import.meta.dirname, '..');
const MIGRATIONS_DIR = path.join(backendDir, 'prisma', 'migrations');
const MONEY_MIGRATION = '20261201000000_money_integer_paisa';
const MONEY_SQL = fs.readFileSync(path.join(MIGRATIONS_DIR, MONEY_MIGRATION, 'migration.sql'), 'utf8');

const acceptable = (klass) => klass === CLASS.EXACT_2DP || klass === CLASS.RESIDUE;

/** Slice the exact value predicate (SELECT "v","fd" ... WHERE ...) out of the file. */
function extractValuePredicate() {
  const lines = MONEY_SQL.split('\n');
  const start = lines.findIndex((l) => l.trim().startsWith('SELECT "v", "fd" FROM ('));
  const end = lines.findIndex((l) => l.includes('OR ("fd" >= 6 AND ABS("v"*100 - ROUND("v"*100)) > 0.25)'));
  assert.ok(start >= 0 && end > start, 'the value predicate must be present in migration.sql');
  const predicate = lines.slice(start, end + 1).join('\n');
  assert.ok(MONEY_SQL.includes(predicate), 'the predicate must be an exact substring of migration.sql');
  return predicate;
}

// Required fixtures plus the extra classes the reviewer asked for.
const FIXTURES = [
  ['10.001', 10.001],
  ['1.005', 1.005],
  ['2.675', 2.675],
  ['-1.005', -1.005],
  ['0.005', 0.005],
  ['-0.005', -0.005],
  ['0.00001', 0.00001],
  ['0.30000000000000004', 0.30000000000000004],
  ['1.2000000000000002', 1.2000000000000002],
  ['10.000000000000001', 10.000000000000001],
  ['17sig +', 1234567890.1234567],
  ['17sig -', -1234567890.1234567],
  ['17sig <1', 0.12345678901234567],
  ['17sig 2', 9999999.999999999],
  ['near-max .99', 9999999999999.99],
  ['near-max .991', 9999999999999.991],
  ['near-max .999', 9999999999999.999],
  ['max', 10000000000000],
  ['over-max', 10000000000000.01],
];

/** A deterministic corpus (no Math.random) of the classes the classifier sees. */
function buildCorpus() {
  const set = new Set();
  const add = (v) => { if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 10000000000000) set.add(v); };
  for (const [, v] of FIXTURES) add(v);
  for (const scale of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) {
    const base = 10 ** scale;
    for (let k = 0; k < 60; k += 1) {
      const cents = Math.round(base * 100 * ((k + 1) / 61)) + k * 7919;
      add(cents / 100); add(-cents / 100);
    }
  }
  const twoDp = [...set];
  for (let i = 0; i < 3000; i += 1) {
    add(twoDp[(i * 13) % twoDp.length] + twoDp[(i * 29 + 7) % twoDp.length]);
  }
  for (const scale of [0, 1, 2, 3, 4, 5, 6, 8, 10, 12]) {
    const base = 10 ** scale;
    for (let k = 0; k < 40; k += 1) {
      const whole = Math.round(base * ((k + 1) / 41)) + k * 131;
      for (const d of [1, 5, 9, 25, 499, 4999]) {
        add(whole + d / 1000); add(-(whole + d / 1000));
        add(whole + d / 100000); add(whole + d / 10000000);
      }
    }
  }
  return [...set];
}

test('the SQL predicate agrees with the profiler on the expanded corpus', () => {
  const predicate = extractValuePredicate();
  const corpus = buildCorpus();
  assert.ok(corpus.length > 5000, `corpus too small: ${corpus.length}`);

  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE "_money_scan" ("col" TEXT NOT NULL, "v")');
  const ins = db.prepare('INSERT INTO "_money_scan" ("col","v") VALUES (?,?)');
  db.exec('BEGIN');
  for (const v of corpus) ins.run('x', v);
  db.exec('COMMIT');

  // Rows returned by the predicate are exactly the ones that abort the migration.
  const violated = new Set(db.prepare(`SELECT "v" FROM (${predicate})`).all().map((r) => r.v));
  // Classify the SAME values as stored by SQLite (read back, not the input literal).
  const stored = db.prepare('SELECT "v" AS v FROM "_money_scan" ORDER BY rowid').all();
  db.close();

  let accepts = 0;
  const mismatches = [];
  for (const row of stored) {
    const v = row.v;
    const profilerRejects = !acceptable(classify(v).class);
    const sqlRejects = violated.has(v);
    if (!profilerRejects) accepts += 1;
    if (profilerRejects !== sqlRejects) {
      mismatches.push({ value: v, class: classify(v).class, sqlRejects });
    }
  }
  assert.ok(accepts > 1000, `corpus has too few acceptable values: ${accepts}`);
  assert.ok(violated.size > 100, `corpus has too few violations: ${violated.size}`);
  assert.deepEqual(mismatches, [], `SQL and profiler disagree: ${JSON.stringify(mismatches.slice(0, 5))}`);
});

test('NULL is never flagged by the SQL predicate', () => {
  const predicate = extractValuePredicate();
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE "_money_scan" ("col" TEXT NOT NULL, "v")');
  db.prepare('INSERT INTO "_money_scan" ("col","v") VALUES (?,?)').run('x', null);
  const rows = db.prepare(`SELECT "v" FROM (${predicate})`).all();
  db.close();
  assert.equal(rows.length, 0, 'a NULL monetary value must not abort the migration');
});
/* ------------------------------------------------------------------ */
/* End-to-end: the whole migration.sql on a disposable legacy database */
/* ------------------------------------------------------------------ */

function migrationNames() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.existsSync(path.join(MIGRATIONS_DIR, n, 'migration.sql'))).sort();
}

function buildLegacy() {
  const dbPath = makeIsolatedDbPath('money-guard-profiler-');
  const db = new DatabaseSync(dbPath);
  for (const name of migrationNames()) {
    if (name === MONEY_MIGRATION) continue;
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'));
  }
  db.exec(`
    PRAGMA foreign_keys=OFF;
    INSERT INTO "Category" ("id","name","type","createdAt") VALUES (1,'Cat','COSMETIC','2026-01-01T00:00:00.000Z');
    INSERT INTO "Product" ("id","sku","barcode","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","brandId","createdAt","updatedAt")
      VALUES (1,'SKU1',NULL,'P','COSMETIC',100.50,150.25,10,2,1,NULL,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO "Sale" ("id","invoiceNo","subtotal","discount","total","paymentMethod","createdAt","customerId","recognizedAmount","idempotencyKey","cashReceived")
      VALUES (1,'INV-1',10.00,0.00,10.00,'CASH','2026-01-01T00:00:00.000Z',NULL,0.00,NULL,NULL);
    PRAGMA foreign_keys=ON;
  `);
  return { dbPath, db };
}

function runMoney(db) {
  try { db.exec(MONEY_SQL); return 'converted'; }
  catch (err) {
    assert.match(String(err.message), /constraint failed/i, `unexpected failure: ${err.message}`);
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    return 'aborted';
  }
}

test('the migration aborts genuine sub-paisa and converts exact/residue end-to-end', () => {
  const results = [];
  for (const [label, v] of FIXTURES) {
    const { dbPath, db } = buildLegacy();
    try {
      db.prepare('UPDATE Product SET costPrice = ? WHERE id = 1').run(v);
      const stored = db.prepare('SELECT costPrice AS v FROM Product WHERE id = 1').get().v;
      const profiler = classify(stored);
      const outcome = runMoney(db);
      let paisa = null;
      if (outcome === 'converted') {
        const row = db.prepare('SELECT costPrice AS v FROM Product WHERE id = 1').get();
        paisa = typeof row.v === 'bigint' ? row.v : BigInt(row.v);
      }
      const expectAccept = acceptable(profiler.class);
      assert.equal(outcome, expectAccept ? 'converted' : 'aborted', `${label}: SQL outcome`);
      if (expectAccept) assert.equal(paisa, profiler.paisa, `${label}: converted paisa`);
      // Nullable money must stay NULL regardless.
      const cash = db.prepare('SELECT cashReceived AS v FROM Sale WHERE id = 1').get().v;
      assert.equal(cash, null, `${label}: nullable money preserved as NULL`);
      results.push(`${label}=${outcome}`);
    } finally {
      db.close();
      try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  assert.equal(results.length, FIXTURES.length);
});