// Canonical conversion classifier tests + SQLite agreement.
// Run with Node >= 22.5:  node --test scripts/money-profiler/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { CLASS, classify, parseExactDecimalToPaisa, canonicalDecimal, expandExponent, RESIDUE_TOLERANCE_PAISA } from '../lib/classify.mjs';
import { PROVISIONAL_MAX_MONEY_PAISA } from '../lib/policy.mjs';

const require = createRequire(import.meta.url);
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* Node < 22.5 */ }

const MAX = PROVISIONAL_MAX_MONEY_PAISA; // 1e15 paisa = Rs 1e13

// [input, expected class, expected paisa as string|null]
const FIXTURES = [
  [0, CLASS.EXACT_2DP, '0'],
  [0.01, CLASS.EXACT_2DP, '1'],
  [1, CLASS.EXACT_2DP, '100'],
  [1.2, CLASS.EXACT_2DP, '120'],
  [100.5, CLASS.EXACT_2DP, '10050'],
  [9999999999999.99, CLASS.EXACT_2DP, '999999999999999'],
  [-0.01, CLASS.EXACT_2DP, '-1'],
  [-1.5, CLASS.EXACT_2DP, '-150'],
  [-100.5, CLASS.EXACT_2DP, '-10050'],
  [0.1 + 0.2, CLASS.RESIDUE, '30'],
  [0.07, CLASS.EXACT_2DP, '7'],
  [0.29, CLASS.EXACT_2DP, '29'],
  [33.33, CLASS.EXACT_2DP, '3333'],
  [1.005, CLASS.GENUINE_SUB_PAISA, null],
  [2.675, CLASS.GENUINE_SUB_PAISA, null],
  [-1.005, CLASS.GENUINE_SUB_PAISA, null],
  [0.005, CLASS.GENUINE_SUB_PAISA, null],
  [-0.005, CLASS.GENUINE_SUB_PAISA, null],
  [10.001, CLASS.GENUINE_SUB_PAISA, null],
  [10000000000000, CLASS.EXACT_2DP, MAX.toString()],
  [-10000000000000, CLASS.EXACT_2DP, (-MAX).toString()],
  [10000000000000.01, CLASS.OUT_OF_RANGE, null],
  [-10000000000000.01, CLASS.OUT_OF_RANGE, null],
  [null, CLASS.NULL, null],
  [undefined, CLASS.NULL, null],
  [NaN, CLASS.NON_FINITE, null],
  [Infinity, CLASS.NON_FINITE, null],
  [-Infinity, CLASS.NON_FINITE, null],
  ['abc', CLASS.INVALID, null],
  [{}, CLASS.INVALID, null],
];

test('classifier: every fixture has the expected class and paisa', () => {
  for (const [input, klass, paisa] of FIXTURES) {
    const r = classify(input);
    const label = typeof input === 'number' ? String(input) : JSON.stringify(input);
    assert.equal(r.class, klass, `${label}: class`);
    assert.equal(r.paisa === null ? null : r.paisa.toString(), paisa, `${label}: paisa`);
  }
});

test('exact parser accepts at most two meaningful decimals and rejects the rest', () => {
  assert.equal(parseExactDecimalToPaisa('100'), 10000n);
  assert.equal(parseExactDecimalToPaisa('100.5'), 10050n);
  assert.equal(parseExactDecimalToPaisa('100.50'), 10050n);
  assert.equal(parseExactDecimalToPaisa('100.500'), 10050n);
  assert.equal(parseExactDecimalToPaisa('-0.01'), -1n);
  assert.equal(parseExactDecimalToPaisa('007.50'), 750n);
  assert.equal(parseExactDecimalToPaisa('1.005'), null);
  assert.equal(parseExactDecimalToPaisa('1.'), null);
  assert.equal(parseExactDecimalToPaisa('.5'), null);
  assert.equal(parseExactDecimalToPaisa('1e3'), null);
});

test('canonical decimal + exponent expansion', () => {
  assert.equal(canonicalDecimal(0.1 + 0.2), '0.30000000000000004');
  assert.equal(canonicalDecimal(600), '600');
  assert.equal(expandExponent('1.5e-7'), '0.00000015');
  assert.equal(expandExponent('1e+3'), '1000');
  assert.equal(expandExponent('1.25e2'), '125');
});

test('quarantined (genuine sub-paisa) values never produce a paisa value', () => {
  for (const v of [1.005, 2.675, -1.005, 0.005, -0.005, 10.001]) {
    const r = classify(v);
    assert.equal(r.class, CLASS.GENUINE_SUB_PAISA);
    assert.equal(r.paisa, null);
  }
});

test('SQLite CAST(ROUND(v*100) AS INTEGER) agrees with the classifier', { skip: !DatabaseSync }, () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v REAL)');
  const ins = db.prepare('INSERT INTO t(v) VALUES (?)');
  const numeric = FIXTURES.filter(([x]) => typeof x === 'number' && Number.isFinite(x));
  for (const [x] of numeric) ins.run(x);
  const rows = db.prepare('SELECT v, CAST(ROUND(v*100) AS INTEGER) AS p FROM t ORDER BY id').all();
  assert.equal(rows.length, numeric.length);
  for (let i = 0; i < numeric.length; i += 1) {
    const [x] = numeric[i];
    const c = classify(x);
    const sqlPaisa = rows[i].p;
    if (c.class === CLASS.EXACT_2DP || c.class === CLASS.RESIDUE) {
      assert.equal(BigInt(sqlPaisa), c.paisa, `SQL disagree with classifier for ${x}`);
    } else {
      // The SQL expression ALWAYS rounds. For quarantined values that rounding is
      // exactly the silent loss the policy forbids, so the classifier refuses.
      assert.notEqual(sqlPaisa, null, `expected SQL to produce a value for ${x}`);
    }
  }
  db.close();
});

test('residue from 2-decimal values never exceeds the tolerance across the policy range', () => {
  let maxResidue = 0;
  let worst = null;
  const scales = [0.01, 1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13];
  for (const rupees of scales) {
    const baseCents = Math.round(rupees * 100);
    for (let k = 0; k < 400; k += 1) {
      const cents = baseCents + k * 7919;
      if (cents > 1e15) break;
      const v = cents / 100;
      const r = classify(v);
      assert.ok(r.class === CLASS.EXACT_2DP || r.class === CLASS.RESIDUE, `2dp value ${v} misclassified as ${r.class}`);
      const residue = Number(r.residue);
      if (residue > maxResidue) { maxResidue = residue; worst = v; }
    }
  }
  assert.ok(maxResidue <= RESIDUE_TOLERANCE_PAISA, `residue ${maxResidue} paisa at ${worst} exceeds tolerance ${RESIDUE_TOLERANCE_PAISA}`);
});

test('genuine half-paisa boundaries stay above the tolerance (never absorbed as residue)', () => {
  let minDiff = Infinity;
  let worst = null;
  for (let cents = 1; cents <= 5000; cents += 1) {
    const v = cents / 100 + 0.005; // a genuine half-paisa (x.xx5)
    const r = classify(v);
    if (r.class !== CLASS.GENUINE_SUB_PAISA) {
      // At large magnitudes a half-paisa may not survive as a distinct double;
      // for this small-magnitude loop it must.
      assert.fail(`half-paisa ${v} classified as ${r.class}`);
    }
    const diff = Number(r.residue);
    if (diff < minDiff) { minDiff = diff; worst = v; }
  }
  assert.ok(minDiff > RESIDUE_TOLERANCE_PAISA, `genuine half-paisa ${worst} has diff ${minDiff} <= tolerance`);
});

test('tool classifier agrees with the approved src/utils/money.js parser on exact values', async () => {
  const money = await import(new URL('../../../src/utils/money.js', import.meta.url));
  for (const [value, klass, paisa] of FIXTURES) {
    if (klass !== CLASS.EXACT_2DP) continue;
    assert.equal(money.parseRupeesToPaisa(value).toString(), paisa, `money.js disagrees for ${String(value)}`);
  }
});