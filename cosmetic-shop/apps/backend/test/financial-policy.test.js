// Task 2C.4 — central financial policy + JSON Number boundary proof.
//
// Boundary proof (reviewed in Task 2C.4):
//   x = RN(p/100). For 0 <= p < B = 100*2^46, x < 2^46 so ULP(x) <= 2^-7 =
//   0.0078125 < 0.01. The reals that round to x form an interval of width
//   ULP < 0.01, so it contains at most one 2-decimal value; s = p/100 is that
//   value. Any other decimal t in the interval that is not s has at least 3
//   fraction digits (it is not on the 0.01 grid) and the same integer part,
//   hence its decimal string is strictly longer than the canonical 2-decimal
//   string of s. ECMAScript Number::toString uses fixed notation for
//   1e-6 <= |x| < 1e21 and returns the SHORTEST string that round-trips, so it
//   must return the canonical 2-decimal form of s. Therefore
//   parseExact2dp(String(Number(p)/100)) === p. At x >= 2^46 the ULP is
//   0.015625 > 0.01 and the property fails (first failure is B+1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MONEY_RUPEES,
  MAX_MONEY_PAISA,
  PAISA_PER_RUPEE,
  NUMBER_EXACT_BOUND_PAISA,
  AGGREGATE_CEILING_PAISA,
  POLICY_STATUS,
  MONETARY_COLUMNS,
  EXPECTED_MONETARY_COUNT,
  assertIndividualPaisa,
  isIndividualPaisa,
  assertAggregatePaisa,
  paisaToDecimalString,
  serializePaisa,
  serializeOptionalPaisa,
  MoneyValidationError,
} from '../src/utils/financialPolicy.js';
import { MAX_MONEY_PAISA as MONEY_MAX, paisaToRupees, multiplyPaisa } from '../src/utils/money.js';

function parseExact2dp(text) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (m === null) return null;
  const fraction = (m[3] ?? '').replace(/0+$/, '');
  if (fraction.length > 2) return null;
  const paisa = BigInt(m[2]) * 100n + BigInt((fraction + '00').slice(0, 2));
  return m[1] === '-' ? -paisa : paisa;
}

function roundTripOk(p) {
  const text = String(Number(p) / 100);
  const back = parseExact2dp(text);
  return back !== null && back === BigInt(p);
}

function scan(from, to) {
  for (let p = from; p <= to; p += 1) {
    const text = String(Number(p) / 100);
    const back = parseExact2dp(text);
    if (back === null || back !== BigInt(p)) {
      return { p, text, back: back === null ? null : back.toString() };
    }
  }
  return null;
}

const B = NUMBER_EXACT_BOUND_PAISA;
const Bnum = Number(B);
const R = AGGREGATE_CEILING_PAISA;
const Rnum = Number(R);

test('central constants are single-sourced and consistent', () => {
  assert.equal(MAX_MONEY_RUPEES, 10_000_000_000_000);
  assert.equal(MAX_MONEY_PAISA, 1_000_000_000_000_000n);
  assert.equal(PAISA_PER_RUPEE, 100n);
  assert.equal(MONEY_MAX, MAX_MONEY_PAISA, 'money.js re-exports the same constant');
  assert.equal(B, 7_036_874_417_766_400n);
  assert.equal(R, 4_503_599_627_370_496n);
  assert.equal(Number.isSafeInteger(Bnum), true);
  assert.equal(Number.isSafeInteger(Rnum), true);
  assert.ok(R < B, 'aggregate ceiling must be below the exact bound');
  assert.ok(B <= BigInt(Number.MAX_SAFE_INTEGER), 'B is inside the safe-integer range');
  assert.equal(POLICY_STATUS.aggregateCeilingPaisa, 'PROVISIONAL_PENDING_INDEPENDENT_REVIEW');
  assert.equal(MONETARY_COLUMNS.length, EXPECTED_MONETARY_COUNT);
});

test('individual range validation accepts the maximum and rejects beyond it', () => {
  assert.equal(assertIndividualPaisa(0n), 0n);
  assert.equal(assertIndividualPaisa(MAX_MONEY_PAISA), MAX_MONEY_PAISA);
  assert.equal(assertIndividualPaisa(-MAX_MONEY_PAISA), -MAX_MONEY_PAISA);
  assert.equal(isIndividualPaisa(MAX_MONEY_PAISA), true);
  assert.equal(isIndividualPaisa(MAX_MONEY_PAISA + 1n), false);
  assert.equal(isIndividualPaisa(1), false);
  assert.throws(() => assertIndividualPaisa(MAX_MONEY_PAISA + 1n), /approved maximum/);
  assert.throws(() => assertIndividualPaisa(-MAX_MONEY_PAISA - 1n), /approved maximum/);
  assert.throws(() => assertIndividualPaisa(1), MoneyValidationError);
  assert.throws(() => assertIndividualPaisa('1'), MoneyValidationError);
});

test('aggregate range validation is bounded by the exact JSON-Number bound', () => {
  assert.equal(assertAggregatePaisa(B - 1n), B - 1n);
  assert.equal(assertAggregatePaisa(-(B - 1n)), -(B - 1n));
  assert.throws(() => assertAggregatePaisa(B), /exact JSON-Number range/);
  assert.throws(() => assertAggregatePaisa(-B), /exact JSON-Number range/);
  assert.throws(() => assertAggregatePaisa(1), MoneyValidationError);
});

test('serializePaisa: Number inside the ceiling, exact decimal string above it', () => {
  assert.equal(serializePaisa(0n), 0);
  assert.equal(serializePaisa(10050n), 100.5);
  assert.equal(serializePaisa(-150n), -1.5);
  assert.equal(serializePaisa(MAX_MONEY_PAISA), MAX_MONEY_RUPEES);
  assert.equal(typeof serializePaisa(R), 'number');
  assert.equal(serializePaisa(R), Rnum / 100);
  assert.equal(typeof serializePaisa(R + 1n), 'string');
  assert.equal(serializePaisa(R + 1n), paisaToDecimalString(R + 1n));
  assert.equal(serializePaisa(-(R + 1n)), paisaToDecimalString(-(R + 1n)));
  assert.equal(paisaToDecimalString(B), '70368744177664.00');
  assert.equal(paisaToDecimalString(-1n), '-0.01');
  assert.throws(() => serializePaisa(1), MoneyValidationError);
});

test('nullable money is preserved', () => {
  assert.equal(serializeOptionalPaisa(null), null);
  assert.equal(serializeOptionalPaisa(undefined), null);
  assert.equal(serializeOptionalPaisa(10050n), 100.5);
});

test('line-item multiplication is BigInt before range validation', () => {
  assert.equal(multiplyPaisa(100_000_000_000n, 10_000), MAX_MONEY_PAISA);
  assert.equal(typeof multiplyPaisa(100_000_000_000n, 9_999), 'bigint');
  assert.equal(multiplyPaisa(100_000_000_000n, 9_999), 999_900_000_000_000n);
  assert.throws(() => multiplyPaisa(100_000_000_000n, 1_000_000), /approved maximum/);
  assert.throws(() => multiplyPaisa(100n, 1.5), MoneyValidationError);
  assert.throws(() => multiplyPaisa(100n, -1), /negative/);
});

test('JSON Number boundary: exhaustive samples below, at and above B', () => {
  assert.equal(Bnum, 7_036_874_417_766_400);
  assert.equal(scan(1, 200_000), null, 'dense low range must round-trip');
  assert.equal(scan(Bnum - 200_000, Bnum), null, 'window below B must round-trip');
  assert.equal(scan(Rnum - 200_000, Rnum + 200_000), null, 'window around R must round-trip');
  assert.equal(roundTripOk(Bnum), true, 'p == B (integer) round-trips');
  const first = scan(Bnum + 1, Bnum + 200_000);
  assert.ok(first, 'a failure must exist above B');
  assert.equal(first.p, Bnum + 1, 'the first failure is exactly B+1');
  assert.equal(first.text, '70368744177664.02');
});

test('JSON Number boundary: every final-paisa digit at several magnitudes', () => {
  const bases = [1_000n, 1_000_000n, 100_000_000n, 10_000_000_000n, 1_000_000_000_000n, 1_000_000_000_000_000n, R - 10_000n];
  for (const base of bases) {
    const start = Number(base - (base % 100n));
    for (let d = 0; d < 100; d += 1) {
      const p = start + d;
      if (p < 0) continue;
      assert.equal(roundTripOk(p), true, `p=${p} (base ${base}, digit ${d}) must round-trip`);
    }
  }
});

test('JSON Number boundary: negative values and JSON.stringify round-trip', () => {
  assert.equal(scan(-200_000, -1), null);
  assert.equal(roundTripOk(-(Bnum - 1)), true);
  const probes = [1n, 50n, 99n, 100n, 10_050n, 123_456_789n, MAX_MONEY_PAISA, R, R + 1n, B - 1n];
  for (const p of probes) {
    const n = Number(p) / 100;
    const text = JSON.stringify({ v: n });
    const parsed = JSON.parse(text).v;
    const back = parseExact2dp(String(parsed));
    assert.notEqual(back, null, `JSON text ${text} must be a 2-decimal value`);
    assert.equal(back, p, `JSON round-trip failed for ${p}`);
  }
  // 2^53-1 paisa is NOT safe.
  assert.equal(roundTripOk(9_007_199_254_740_991), false);
});

test('JSON Number boundary: seeded random sample below B', () => {
  let seed = 0x2545f491;
  for (let i = 0; i < 500_000; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const p = Math.floor((seed / 0x7fffffff) * (Bnum - 1));
    assert.equal(roundTripOk(p), true, `random p=${p} must round-trip`);
  }
});

test('paisaToRupees remains a safe Number conversion for individual values', () => {
  assert.equal(paisaToRupees(10050n), 100.5);
  assert.equal(paisaToRupees(MAX_MONEY_PAISA), MAX_MONEY_RUPEES);
});