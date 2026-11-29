// BigInt money foundation tests.
//
// 1. Exact decimal parsing + BigInt arithmetic (no database).
// 2. A disposable adapter integration probe: the REAL project Prisma client
//    (src/db/prisma.js, now intMode: 'bigint') reads, writes and aggregates a
//    temporary BIGINT table, including a value above Number.MAX_SAFE_INTEGER.
//
// The disposable database lives inside the designated test directory; the
// development database is never opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import {
  MAX_MONEY_PAISA,
  MAX_MONEY_RUPEES,
  MoneyValidationError,
  parseRupeesToPaisa,
  parseOptionalRupeesToPaisa,
  paisaToRupees,
  assertMoneyPaisa,
  isMoneyPaisa,
  addPaisa,
  subtractPaisa,
  multiplyPaisa,
  sumPaisa,
  absPaisa,
} from '../src/utils/money.js';

const backendDir = path.resolve(import.meta.dirname, '..');

let prisma;
let ctx;

before(async () => {
  ctx = await createTempDb({ prefix: 'money-bigint-', backendDir });
  assertTmpDbUrl(ctx.dbUrl, ctx.realTmp);
  const db = await import('../src/db/prisma.js');
  prisma = db.prisma;
  await prisma.$executeRawUnsafe(
    'CREATE TABLE "BigIntProbe" (' +
      '"id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, ' +
      '"amount" BIGINT NOT NULL, "note" TEXT)',
  );
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (ctx) ctx.cleanup();
});

/* ------------------------------------------------------------------ */
/* Exact parsing                                                       */
/* ------------------------------------------------------------------ */

test('parseRupeesToPaisa: 0.01 -> 1n, 0.10 -> 10n, 100.50 -> 10050n', () => {
  assert.equal(parseRupeesToPaisa(0.01), 1n);
  assert.equal(parseRupeesToPaisa(0.1), 10n);
  assert.equal(parseRupeesToPaisa(100.5), 10050n);
  assert.equal(parseRupeesToPaisa('100.50'), 10050n);
  assert.equal(parseRupeesToPaisa('0.10'), 10n);
});

test('parseRupeesToPaisa rejects a third meaningful decimal without rounding', () => {
  assert.throws(() => parseRupeesToPaisa(1.005), /more than 2 decimal places/);
  assert.throws(() => parseRupeesToPaisa('1.005'), /more than 2 decimal places/);
  assert.throws(() => parseRupeesToPaisa('0.001'), /more than 2 decimal places/);
  // Trailing zeros are not meaningful: 1.050 is 1.05.
  assert.equal(parseRupeesToPaisa('1.050'), 105n);
  assert.equal(parseRupeesToPaisa('1.0500'), 105n);
});

test('parseRupeesToPaisa: negative, zero and invalid input', () => {
  assert.equal(parseRupeesToPaisa(-1.5), -150n);
  assert.equal(parseRupeesToPaisa('-0.01'), -1n);
  assert.equal(parseRupeesToPaisa(0), 0n);
  assert.equal(parseRupeesToPaisa('0.00'), 0n);
  assert.equal(parseRupeesToPaisa('007.50'), 750n);

  for (const bad of [NaN, Infinity, -Infinity, '', '   ', 'abc', '1e3', '0x10', {}, [], 1n, undefined, null]) {
    assert.throws(
      () => parseRupeesToPaisa(bad),
      MoneyValidationError,
      `expected ${String(bad)} to be rejected`,
    );
  }

  // Float residue is not a valid decimal input.
  assert.throws(() => parseRupeesToPaisa(0.1 + 0.2), /more than 2 decimal places/);
});

test('parseOptionalRupeesToPaisa preserves null separately from zero', () => {
  assert.equal(parseOptionalRupeesToPaisa(null), null);
  assert.equal(parseOptionalRupeesToPaisa(undefined), null);
  assert.equal(parseOptionalRupeesToPaisa(0), 0n);
  assert.equal(parseOptionalRupeesToPaisa('0.00'), 0n);
  assert.equal(parseOptionalRupeesToPaisa(1.23), 123n);
});

/* ------------------------------------------------------------------ */
/* BigInt arithmetic                                                   */
/* ------------------------------------------------------------------ */

test('BigInt paisa arithmetic is exact', () => {
  assert.equal(addPaisa(1n, 2n), 3n);
  assert.equal(addPaisa(10050n, 50n), 10100n);
  assert.equal(subtractPaisa(10050n, 50n), 10000n);
  assert.equal(subtractPaisa(50n, 10050n), -10000n);
  assert.equal(sumPaisa([1n, 2n, 3n]), 6n);
  assert.equal(absPaisa(-150n), 150n);
  assert.equal(absPaisa(150n), 150n);

  assert.equal(multiplyPaisa(10050n, 3), 30150n);
  assert.equal(multiplyPaisa(10050n, 3n), 30150n);
  assert.equal(multiplyPaisa(10050n, 0), 0n);

  assert.throws(() => multiplyPaisa(10050n, 1.5), MoneyValidationError);
  assert.throws(() => multiplyPaisa(10050n, -1), /negative/);
  assert.throws(() => addPaisa(1, 2n), MoneyValidationError);
  assert.throws(() => subtractPaisa(1n, 2), MoneyValidationError);
  assert.throws(() => multiplyPaisa(1n, 2.5), MoneyValidationError);
});

test('the approved maximum is enforced on inputs and results', () => {
  assert.equal(MAX_MONEY_PAISA, 1_000_000_000_000_000n);
  assert.equal(MAX_MONEY_RUPEES, 10_000_000_000_000);

  assert.equal(parseRupeesToPaisa(MAX_MONEY_RUPEES), MAX_MONEY_PAISA);
  assert.equal(parseRupeesToPaisa(-MAX_MONEY_RUPEES), -MAX_MONEY_PAISA);
  assert.equal(paisaToRupees(MAX_MONEY_PAISA), MAX_MONEY_RUPEES);

  assert.throws(() => parseRupeesToPaisa('10000000000000.01'), /approved maximum/);
  assert.throws(() => parseRupeesToPaisa('-10000000000000.01'), /approved maximum/);
  assert.throws(() => addPaisa(MAX_MONEY_PAISA, 1n), /approved maximum/);
  assert.throws(() => subtractPaisa(-MAX_MONEY_PAISA, 1n), /approved maximum/);
  assert.throws(() => multiplyPaisa(MAX_MONEY_PAISA, 2), /approved maximum/);

  assert.equal(assertMoneyPaisa(MAX_MONEY_PAISA), MAX_MONEY_PAISA);
  assert.equal(isMoneyPaisa(MAX_MONEY_PAISA), true);
  assert.equal(isMoneyPaisa(MAX_MONEY_PAISA + 1n), false);
  assert.equal(isMoneyPaisa(0), false);
});

test('paisaToRupees returns a safe JSON-compatible Number', () => {
  assert.equal(paisaToRupees(1n), 0.01);
  assert.equal(paisaToRupees(10n), 0.1);
  assert.equal(paisaToRupees(10050n), 100.5);
  assert.equal(paisaToRupees(-150n), -1.5);

  assert.throws(() => paisaToRupees(MAX_MONEY_PAISA + 1n), /approved maximum/);
  assert.throws(() => paisaToRupees(10050), MoneyValidationError);

  assert.equal(JSON.stringify({ amount: paisaToRupees(10050n) }), '{"amount":100.5}');
  assert.throws(() => JSON.stringify({ amount: 10050n }), /serialize a BigInt/);
});

/* ------------------------------------------------------------------ */
/* Disposable adapter integration probe (intMode: 'bigint')            */
/* ------------------------------------------------------------------ */

test('the project adapter writes, reads and aggregates BIGINT exactly', async () => {
  await prisma.$executeRawUnsafe('DELETE FROM "BigIntProbe"');

  const maxSafe = 9007199254740991n; // 2^53 - 1
  const aboveSafe = 9007199254740993n; // 2^53 + 1

  await prisma.$executeRawUnsafe(
    'INSERT INTO "BigIntProbe" ("amount","note") VALUES (?, ?)',
    1n,
    'one',
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "BigIntProbe" ("amount","note") VALUES (?, ?)',
    maxSafe,
    'max safe',
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "BigIntProbe" ("amount","note") VALUES (?, ?)',
    aboveSafe,
    'above safe',
  );

  const rows = await prisma.$queryRawUnsafe(
    'SELECT "amount" FROM "BigIntProbe" ORDER BY "id"',
  );
  assert.ok(
    rows.every((row) => typeof row.amount === 'bigint'),
    'every BIGINT must be a JavaScript bigint',
  );
  assert.deepEqual(rows.map((row) => row.amount), [1n, maxSafe, aboveSafe]);
  assert.ok(rows.some((row) => row.amount > BigInt(Number.MAX_SAFE_INTEGER)));

  const sum = await prisma.$queryRawUnsafe(
    'SELECT SUM("amount") AS "total" FROM "BigIntProbe"',
  );
  assert.equal(typeof sum[0].total, 'bigint');
  assert.equal(sum[0].total, 1n + maxSafe + aboveSafe);
  assert.ok(sum[0].total > BigInt(Number.MAX_SAFE_INTEGER));

  const empty = await prisma.$queryRawUnsafe(
    'SELECT SUM("amount") AS "total" FROM "BigIntProbe" WHERE 0',
  );
  assert.equal(empty[0].total, null, 'an empty SUM must stay null');

  // Raw BigInt values are never JSON-serialized directly.
  assert.throws(() => JSON.stringify(rows), /serialize a BigInt/);
});

test('intMode bigint keeps ordinary Int field types as numbers', async () => {
  const key = `money-bigint-probe-${Date.now()}`;
  await prisma.counter.create({ data: { key, value: 7 } });

  const read = await prisma.counter.findUnique({ where: { key } });
  assert.equal(typeof read.value, 'number');
  assert.equal(read.value, 7);

  const agg = await prisma.counter.aggregate({ _sum: { value: true } });
  assert.equal(typeof agg._sum.value, 'number');
  assert.ok(agg._sum.value >= 7);
});