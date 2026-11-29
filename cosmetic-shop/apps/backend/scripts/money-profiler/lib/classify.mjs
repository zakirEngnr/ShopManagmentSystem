// CANONICAL rupee-REAL -> integer-paisa classification/conversion.
//
// This file is the single source of truth for the conversion specification.
// The profiler, the self-tests and the SQL-agreement tests all use it.
//
// Residue vs genuine sub-paisa (measured, see investigations/):
//   For values derived from a 2-decimal rupee amount (paisa/100) the canonical
//   ECMAScript shortest decimal has 0, 1 or 2 fraction digits and NEVER 3+
//   (0 of ~117,000 sampled values across magnitudes up to Rs 1e13). Binary
//   floating-point residue produced by float arithmetic has 16-17 fraction
//   digits (e.g. 0.1+0.2 -> "0.30000000000000004").
//   Therefore: 3..5 fraction digits = a deliberate (genuine) sub-paisa value;
//   6+ fraction digits = the binary-noise band, accepted as residue ONLY when
//   it is within 0.25 paisa of an integer. Anything else is quarantined.
import { PROVISIONAL_MAX_MONEY_PAISA } from './policy.mjs';

export const CLASS = Object.freeze({
  NULL: 'NULL',
  EXACT_2DP: 'EXACT_2DP',
  RESIDUE: 'RESIDUE',
  GENUINE_SUB_PAISA: 'GENUINE_SUB_PAISA',
  OUT_OF_RANGE: 'OUT_OF_RANGE',
  NON_FINITE: 'NON_FINITE',
  INVALID: 'INVALID',
});

export const RESIDUE_TOLERANCE_PAISA = 0.25;
/** 3..5 fraction digits are treated as a deliberate sub-paisa value. */
export const MAX_GENUINE_FRACTION_DIGITS = 5;
/** 6+ fraction digits are the binary-noise band (checked against the tolerance). */
export const MIN_NOISE_FRACTION_DIGITS = 6;

const DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/;

/** ECMAScript shortest round-trip decimal of a finite number. */
export function canonicalDecimal(value) {
  if (typeof value !== 'number') throw new TypeError('canonicalDecimal expects a number');
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'Infinity';
  if (value === -Infinity) return '-Infinity';
  return String(value);
}

/** Expand an exponent form ("1.5e-7") to a plain decimal string. */
export function expandExponent(text) {
  const m = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!m) return text;
  const sign = m[1];
  const intPart = m[2];
  const fracPart = m[3] ?? '';
  const exp = Number(m[4]);
  let digits = intPart + fracPart;
  let point = intPart.length + exp;
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits;
    point = 1;
  }
  if (point >= digits.length) digits = digits + '0'.repeat(point - digits.length);
  const whole = digits.slice(0, point) || '0';
  const frac = digits.slice(point);
  return `${sign}${whole}${frac ? '.' + frac : ''}`;
}

/** Number of significant fraction digits in a plain decimal string. */
export function fractionLength(decimal) {
  if (typeof decimal !== 'string' || !decimal.includes('.')) return 0;
  return decimal.slice(decimal.indexOf('.') + 1).replace(/0+$/, '').length;
}

/**
 * Parse a plain decimal string that has AT MOST two meaningful fraction
 * digits into BigInt paisa. Returns null when it is not 2dp-exact.
 * String-based and exact: no floating-point multiplication.
 */
export function parseExactDecimalToPaisa(decimal) {
  const m = DECIMAL_RE.exec(decimal);
  if (m === null) return null;
  const sign = m[1];
  const integerPart = m[2];
  const fraction = (m[3] ?? '').replace(/0+$/, '');
  if (fraction.length > 2) return null;
  const centi = (fraction + '00').slice(0, 2);
  const paisa = BigInt(integerPart) * 100n + BigInt(centi);
  return sign === '-' ? -paisa : paisa;
}

function absBig(v) {
  return v < 0n ? -v : v;
}

/**
 * Classify one stored value.
 * @returns {{class:string, decimal:string|null, paisa:bigint|null, residue:string|null, reason:string|null}}
 */
export function classify(value, options = {}) {
  const maxPaisa = options.maxPaisa ?? PROVISIONAL_MAX_MONEY_PAISA;
  const tolerance = options.residueTolerancePaisa ?? RESIDUE_TOLERANCE_PAISA;
  const maxRupees = Number(maxPaisa) / 100;

  if (value === null || value === undefined) {
    return { class: CLASS.NULL, decimal: null, paisa: null, residue: null, reason: 'null' };
  }
  if (typeof value !== 'number') {
    return { class: CLASS.INVALID, decimal: String(value), paisa: null, residue: null, reason: `typeof=${typeof value}` };
  }
  if (!Number.isFinite(value)) {
    return { class: CLASS.NON_FINITE, decimal: String(value), paisa: null, residue: null, reason: 'non-finite' };
  }

  const raw = canonicalDecimal(value);
  const decimal = /[eE]/.test(raw) ? expandExponent(raw) : raw;

  if (Math.abs(value) > maxRupees) {
    return { class: CLASS.OUT_OF_RANGE, decimal, paisa: null, residue: null, reason: `abs > max (${maxPaisa} paisa)` };
  }

  const exact = parseExactDecimalToPaisa(decimal);
  if (exact !== null) {
    if (absBig(exact) > maxPaisa) {
      return { class: CLASS.OUT_OF_RANGE, decimal, paisa: null, residue: '0', reason: 'exact but > max' };
    }
    return { class: CLASS.EXACT_2DP, decimal, paisa: exact, residue: '0', reason: null };
  }

  // Three or more meaningful fraction digits: residue or genuine sub-paisa.
  const k = fractionLength(decimal);
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  const diff = Math.abs(scaled - rounded);

  if (k >= MIN_NOISE_FRACTION_DIGITS && diff <= tolerance) {
    const paisa = BigInt(rounded);
    if (absBig(paisa) > maxPaisa) {
      return { class: CLASS.OUT_OF_RANGE, decimal, paisa: null, residue: String(diff), reason: 'residue but > max' };
    }
    return { class: CLASS.RESIDUE, decimal, paisa, residue: String(diff), reason: null };
  }

  const reason = k <= MAX_GENUINE_FRACTION_DIGITS
    ? `genuine sub-paisa (${k} fraction digits): quarantined, never rounded`
    : `long decimal (${k} fraction digits) ${diff} paisa from an integer: treated as genuine`;
  return { class: CLASS.GENUINE_SUB_PAISA, decimal, paisa: null, residue: String(diff), reason };
}

/** True when the class is convertible to paisa without loss or invention. */
export function isConvertible(klass) {
  return klass === CLASS.EXACT_2DP || klass === CLASS.RESIDUE;
}

/** The SQL expression the migration will use for a column (post-validation). */
export function sqlPaisaExpression(column) {
  return `CAST(ROUND("${column}" * 100) AS INTEGER)`;
}

export default {
  CLASS,
  RESIDUE_TOLERANCE_PAISA,
  canonicalDecimal,
  expandExponent,
  parseExactDecimalToPaisa,
  classify,
  isConvertible,
  sqlPaisaExpression,
};