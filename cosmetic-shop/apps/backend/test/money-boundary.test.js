// Task 2C.7.1 — explicit BigInt-paisa boundary codecs.
//
// Focused tests for src/utils/moneyBoundary.js: request parsing (rupees ->
// BigInt paisa), raw-aggregate normalization (paisa), response serialization
// (BigInt paisa -> rupee Number / exact string), and MoneyValidationError ->
// HTTP 400 mapping. The adapter behaviour is proven on an isolated temporary
// database only; the live database is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  parseRequestMoney,
  parseOptionalRequestMoney,
  normalizeAggregatePaisa,
  serializeIndividualPaisa,
  serializeOptionalIndividualPaisa,
  serializeAggregatePaisa,
  serializeOptionalAggregatePaisa,
  toHttpMoneyError,
} from '../src/utils/moneyBoundary.js';
import {
  MoneyValidationError,
  MAX_MONEY_RUPEES,
  MAX_MONEY_PAISA,
  NUMBER_EXACT_BOUND_PAISA,
  AGGREGATE_CEILING_PAISA,
} from '../src/utils/financialPolicy.js';
import { toPaisa as legacyToPaisa, fromPaisa as legacyFromPaisa } from '../src/utils/money.js';
import { createPrismaClient } from '../src/db/prismaClientFactory.js';
import { makeIsolatedDbPath } from '../test-support/dbGuard.js';

/* ------------------------------------------------------------------ */
/* Request parsing: decimal rupees -> BigInt paisa                     */
/* ------------------------------------------------------------------ */

test('parseRequestMoney: exact rupee inputs become exact BigInt paisa', () => {
  assert.equal(parseRequestMoney(0), 0n);
  assert.equal(parseRequestMoney(100), 10000n);
  assert.equal(parseRequestMoney(100.5), 10050n);
  assert.equal(parseRequestMoney(-12.34), -1234n);
  assert.equal(parseRequestMoney('99.99'), 9999n);
  assert.equal(parseRequestMoney('0.01'), 1n);
  assert.equal(parseRequestMoney('1.20'), 120n); // trailing zero is not meaningful
  assert.equal(typeof parseRequestMoney(1), 'bigint');
});

test('parseRequestMoney rejects >2 meaningful decimals and never rounds', () => {
  for (const value of [1.005, 2.675, '10.001', '-0.005', '0.005']) {
    assert.throws(() => parseRequestMoney(value), MoneyValidationError, String(value));
  }
  // A trailing zero is not a meaningful decimal place.
  assert.equal(parseRequestMoney('1.050'), 105n);
});

test('parseRequestMoney rejects exponent, non-finite, ambiguous and unsupported input', () => {
  for (const value of ['1e3', '1E3', '1e-3']) {
    assert.throws(() => parseRequestMoney(value), MoneyValidationError, String(value));
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.throws(() => parseRequestMoney(value), MoneyValidationError);
  }
  assert.throws(() => parseRequestMoney(1n), MoneyValidationError); // BigInt input = unit ambiguity
  assert.throws(() => parseRequestMoney(null), MoneyValidationError);
  assert.throws(() => parseRequestMoney(undefined), MoneyValidationError);
  assert.throws(() => parseRequestMoney({}), MoneyValidationError);
  assert.throws(() => parseRequestMoney(''), MoneyValidationError);
});

test('parseOptionalRequestMoney preserves null and undefined distinctly from zero', () => {
  assert.equal(parseOptionalRequestMoney(null), null);
  assert.equal(parseOptionalRequestMoney(undefined), null);
  assert.equal(parseOptionalRequestMoney(0), 0n);
  assert.equal(parseOptionalRequestMoney(5), 500n);
  assert.throws(() => parseOptionalRequestMoney(1.005), MoneyValidationError);
});

test('parseRequestMoney enforces the individual maximum M (inclusive at M)', () => {
  assert.equal(parseRequestMoney(MAX_MONEY_RUPEES), MAX_MONEY_PAISA);
  assert.equal(parseRequestMoney(String(MAX_MONEY_RUPEES)), MAX_MONEY_PAISA);
  assert.equal(parseRequestMoney(-MAX_MONEY_RUPEES), -MAX_MONEY_PAISA);
  assert.throws(() => parseRequestMoney(`${MAX_MONEY_RUPEES}.01`), MoneyValidationError); // > M
});

/* ------------------------------------------------------------------ */
/* Aggregate normalization: raw SUM (paisa) -> BigInt paisa            */
/* ------------------------------------------------------------------ */

test('normalizeAggregatePaisa accepts bigint and safe-integer Number inputs', () => {
  assert.equal(normalizeAggregatePaisa(0n), 0n);
  assert.equal(normalizeAggregatePaisa(6n), 6n);
  assert.equal(normalizeAggregatePaisa(-500n), -500n);
  assert.equal(normalizeAggregatePaisa(6), 6n);
  assert.equal(normalizeAggregatePaisa(-5), -5n);
  assert.equal(typeof normalizeAggregatePaisa(6), 'bigint');
  assert.equal(normalizeAggregatePaisa(5000000000000000), 5000000000000000n);
});

test('normalizeAggregatePaisa preserves null and rejects everything else', () => {
  assert.equal(normalizeAggregatePaisa(null), null);
  for (const value of [1.5, NaN, Infinity, -Infinity, '5', undefined, {}, [], true]) {
    assert.throws(() => normalizeAggregatePaisa(value), MoneyValidationError);
  }
  // A non-safe integer Number may already have lost precision: reject.
  assert.throws(() => normalizeAggregatePaisa(Number.MAX_SAFE_INTEGER + 1), MoneyValidationError);
});

test('normalizeAggregatePaisa does NOT apply the individual limit M', () => {
  const aboveM = MAX_MONEY_PAISA * 2n; // 2e15 paisa, still < B
  assert.equal(normalizeAggregatePaisa(aboveM), aboveM);
});

test('normalizeAggregatePaisa enforces the aggregate bound B (not R, not M)', () => {
  assert.equal(
    normalizeAggregatePaisa(NUMBER_EXACT_BOUND_PAISA - 1n),
    NUMBER_EXACT_BOUND_PAISA - 1n,
  );
  assert.throws(() => normalizeAggregatePaisa(NUMBER_EXACT_BOUND_PAISA), MoneyValidationError);
  assert.throws(() => normalizeAggregatePaisa(-NUMBER_EXACT_BOUND_PAISA), MoneyValidationError);
  assert.equal(
    normalizeAggregatePaisa(-(NUMBER_EXACT_BOUND_PAISA - 1n)),
    -(NUMBER_EXACT_BOUND_PAISA - 1n),
  );
  // R is a SERIALIZATION concern; R and R+1 are accepted here as BigInt.
  assert.equal(normalizeAggregatePaisa(AGGREGATE_CEILING_PAISA), AGGREGATE_CEILING_PAISA);
  assert.equal(normalizeAggregatePaisa(AGGREGATE_CEILING_PAISA + 1n), AGGREGATE_CEILING_PAISA + 1n);
});

/* ------------------------------------------------------------------ */
/* Response serialization: BigInt paisa -> JSON-safe value             */
/* ------------------------------------------------------------------ */

test('serializeIndividualPaisa returns decimal rupee Numbers (M-checked)', () => {
  assert.equal(serializeIndividualPaisa(0n), 0);
  assert.equal(serializeIndividualPaisa(10050n), 100.5);
  assert.equal(serializeIndividualPaisa(-1234n), -12.34);
  assert.equal(typeof serializeIndividualPaisa(150n), 'number');
  assert.equal(serializeIndividualPaisa(MAX_MONEY_PAISA), Number(MAX_MONEY_PAISA) / 100);
  assert.throws(() => serializeIndividualPaisa(MAX_MONEY_PAISA + 1n), MoneyValidationError);
});

test('serializeIndividualPaisa rejects non-BigInt input instead of guessing a unit', () => {
  for (const value of [100.5, '100', 100, null, undefined, {}]) {
    assert.throws(() => serializeIndividualPaisa(value), MoneyValidationError);
  }
});

test('serializeOptionalIndividualPaisa preserves null/undefined and converts BigInt', () => {
  assert.equal(serializeOptionalIndividualPaisa(null), null);
  assert.equal(serializeOptionalIndividualPaisa(undefined), null);
  assert.equal(serializeOptionalIndividualPaisa(0n), 0);
  assert.equal(serializeOptionalIndividualPaisa(10050n), 100.5);
});

test('serializeAggregatePaisa: Number up to R, exact decimal strings above R', () => {
  assert.equal(serializeAggregatePaisa(100n), 1);
  assert.equal(serializeAggregatePaisa(0n), 0);
  assert.equal(serializeAggregatePaisa(-100n), -1);

  const atR = serializeAggregatePaisa(AGGREGATE_CEILING_PAISA);
  assert.equal(typeof atR, 'number');
  assert.equal(atR, Number(AGGREGATE_CEILING_PAISA) / 100);

  const aboveR = serializeAggregatePaisa(AGGREGATE_CEILING_PAISA + 1n);
  assert.equal(typeof aboveR, 'string');
  assert.equal(aboveR, '45035996273704.97'); // exact decimal RUPEES, not paisa
  assert.equal(
    serializeAggregatePaisa(-(AGGREGATE_CEILING_PAISA + 1n)),
    '-45035996273704.97',
  );

  // R < v < B serializes as an exact rupee string with two decimals.
  assert.equal(serializeAggregatePaisa(5000000000000000n), '50000000000000.00');
});

test('serializeAggregatePaisa rejects non-BigInt; optional preserves null', () => {
  for (const value of [1.5, '1', 1, null, undefined]) {
    assert.throws(() => serializeAggregatePaisa(value), MoneyValidationError);
  }
  assert.equal(serializeOptionalAggregatePaisa(null), null);
  assert.equal(serializeOptionalAggregatePaisa(undefined), null);
  assert.equal(serializeOptionalAggregatePaisa(100n), 1);
});

test('serialized results are JSON-safe: no raw BigInt reaches JSON', () => {
  const payload = {
    total: serializeIndividualPaisa(29025n),
    cash: serializeOptionalIndividualPaisa(null),
    sum: serializeAggregatePaisa(AGGREGATE_CEILING_PAISA + 1n),
    count: 3,
  };
  const json = JSON.stringify(payload); // must not throw on a BigInt
  const back = JSON.parse(json);
  assert.equal(back.total, 290.25);
  assert.equal(back.cash, null);
  assert.equal(back.sum, '45035996273704.97');
  assert.equal(typeof back.total, 'number');
  assert.equal(typeof back.sum, 'string');
});

/* ------------------------------------------------------------------ */
/* Error mapping                                                       */
/* ------------------------------------------------------------------ */

test('toHttpMoneyError maps MoneyValidationError to a 400 error (code/cause kept)', () => {
  const original = new MoneyValidationError('nope', 'MY_CODE');
  const mapped = toHttpMoneyError(original);
  assert.ok(mapped instanceof Error);
  assert.equal(mapped.status, 400);
  assert.equal(mapped.expose, true);
  assert.equal(mapped.message, 'nope');
  assert.equal(mapped.code, 'MY_CODE');
  assert.equal(mapped.cause, original);
});

test('toHttpMoneyError leaves unknown errors unknown (returns null)', () => {
  assert.equal(toHttpMoneyError(new Error('boom')), null);
  assert.equal(toHttpMoneyError(new TypeError('x')), null);
  assert.equal(toHttpMoneyError(null), null);
  assert.equal(toHttpMoneyError(undefined), null);
});

/* ------------------------------------------------------------------ */
/* Runtime adapter verification (isolated temporary database only)     */
/* ------------------------------------------------------------------ */

function cleanupDbFile(file) {
  try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* best effort */ }
}

test('adapter: Int column -> Number, BigInt column/SUM -> BigInt, empty SUM -> null', async () => {
  const file = makeIsolatedDbPath('money-boundary-sum-');
  const client = createPrismaClient(`file:${file}`);
  try {
    await client.$executeRawUnsafe('CREATE TABLE "probe" ("plain" INTEGER, "big" BIGINT)');
    await client.$executeRawUnsafe('INSERT INTO "probe" ("plain","big") VALUES (3, 3)');

    const row = (await client.$queryRawUnsafe('SELECT "plain","big" FROM "probe"'))[0];
    assert.equal(typeof row.plain, 'number', 'ordinary Int must stay a JavaScript Number');
    assert.equal(row.plain, 3);
    assert.equal(typeof row.big, 'bigint', 'BigInt column must be a JavaScript BigInt');

    const sums = (await client.$queryRawUnsafe(
      'SELECT SUM("plain") AS sp, SUM("big") AS sb FROM "probe"',
    ))[0];
    assert.equal(typeof sums.sp, 'bigint');
    assert.equal(sums.sp, 3n);
    assert.equal(typeof sums.sb, 'bigint');

    // Normalization of the REAL adapter results.
    assert.equal(normalizeAggregatePaisa(sums.sp), 3n);
    assert.equal(normalizeAggregatePaisa(sums.sb), 3n);

    await client.$executeRawUnsafe('DELETE FROM "probe"');
    const empty = (await client.$queryRawUnsafe('SELECT SUM("big") AS s FROM "probe"'))[0];
    assert.equal(empty.s, null, 'empty SUM must be null');
    assert.equal(normalizeAggregatePaisa(empty.s), null);
  } finally {
    await client.$disconnect();
    cleanupDbFile(file);
  }
});

test('adapter: 64-bit integer overflow fails closed (SQL error, never an unsafe Number)', async () => {
  const file = makeIsolatedDbPath('money-boundary-overflow-');
  const client = createPrismaClient(`file:${file}`);
  try {
    await client.$executeRawUnsafe('CREATE TABLE "o" ("v" INTEGER)');
    await client.$executeRawUnsafe('INSERT INTO "o" ("v") VALUES (9223372036854775807),(1)');
    await assert.rejects(
      () => client.$queryRawUnsafe('SELECT SUM("v") AS s FROM "o"'),
      (err) => Boolean(err) && (err.code === 'P2010' || /overflow/i.test(String(err.message))),
    );
  } finally {
    await client.$disconnect();
    cleanupDbFile(file);
  }
});

/* ------------------------------------------------------------------ */
/* Regression: legacy helpers unchanged; no global BigInt patch        */
/* ------------------------------------------------------------------ */

test('legacy rupee helpers are unchanged (this task added no behavior change)', () => {
  assert.equal(legacyToPaisa(10.5), 1050);
  assert.equal(legacyFromPaisa(1050), 10.5);
  assert.equal(typeof legacyToPaisa(10.5), 'number');
});

test('no global BigInt.prototype.toJSON patch exists (raw BigInt still refuses JSON)', () => {
  assert.equal(typeof BigInt.prototype.toJSON, 'undefined');
  assert.throws(() => JSON.stringify({ x: 1n }), TypeError);
});