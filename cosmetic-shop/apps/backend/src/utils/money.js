import { z } from 'zod';

/**
 * Money utilities.
 *
 * TWO LAYERS:
 *
 * 1. LEGACY rupee-float helpers (`toPaisa`, `fromPaisa`, `add`, `subtract`,
 *    `multiply`). The current database stores rupees as Float, so every
 *    current service keeps using them and they are intentionally unchanged.
 *    They are NOT safe for the future integer-paisa (Prisma BigInt) schema:
 *    they convert through JavaScript floating point (`Math.round(x * 100)`).
 *
 * 2. BIGINT paisa foundation (`parseRupeesToPaisa`, `paisaToRupees`,
 *    `addPaisa`, `subtractPaisa`, `multiplyPaisa`, ...). These are exact:
 *    decimal parsing is string-based, all arithmetic is BigInt, and every
 *    value is checked against MAX_MONEY_PAISA. New code must use these.
 *
 * The approved maximum for one money value (and for a calculated result) is
 * Rs 10,000,000,000,000 = 1,000,000,000,000,000 paisa, which is below
 * Number.MAX_SAFE_INTEGER, so a paisa value within the limit always converts
 * to a JSON-compatible rupee Number without losing integer precision.
 */

/**
 * Convert rupees to integer paisa.
 *
 * LEGACY rupee-float helper. It also accepts a BigInt because the adapter now
 * runs with intMode: 'bigint': raw SQL integer results (an empty
 * COALESCE(SUM(...), 0), a COUNT(*), ...) arrive as BigInt even though the
 * columns still hold RUPEES. This is a TEMPORARY compatibility shim for the
 * rupee-era services. It MUST NOT be used on a future BigInt *paisa* value —
 * that would multiply paisa by 100. New code uses parseRupeesToPaisa / the
 * *Paisa helpers.
 */
export function toPaisa(rupees) {
  let numeric = rupees;
  if (typeof rupees === 'bigint') {
    const asNumber = Number(rupees);
    if (!Number.isSafeInteger(asNumber)) {
      throw new Error('toPaisa: BigInt value is too large for the legacy rupee helper');
    }
    numeric = asNumber;
  }
  if (!Number.isFinite(numeric)) {
    throw new Error('toPaisa: value must be a finite number');
  }
  return Math.round(numeric * 100);
}

/** Convert integer paisa to rupees. */
export function fromPaisa(paisa) {
  if (!Number.isInteger(paisa)) {
    throw new Error('fromPaisa: paisa must be an integer');
  }
  return paisa / 100;
}

/**
 * Add two rupee amounts using integer paisa arithmetic.
 * Returns rupees rounded to 2 decimal places.
 */
export function add(a, b) {
  return fromPaisa(toPaisa(a) + toPaisa(b));
}

/**
 * Subtract two rupee amounts using integer paisa arithmetic.
 * Returns rupees rounded to 2 decimal places.
 */
export function subtract(a, b) {
  return fromPaisa(toPaisa(a) - toPaisa(b));
}

/**
 * Multiply a unit price by a quantity using integer paisa arithmetic.
 * Returns rupees rounded to 2 decimal places.
 */
export function multiply(unitPrice, qty) {
  if (!Number.isInteger(qty) || qty < 1) {
    throw new Error('multiply: qty must be a positive integer');
  }
  return fromPaisa(toPaisa(unitPrice) * qty);
}

/**
 * Zod helper: returns a base ZodNumber that requires a finite value.
 * Chain with `.min()`, `.max()`, `.default()`, etc. before applying
 * `withTwoDecimals()` (which adds the <=2 decimal places check via refine).
 *
 * Rejection message for invalid decimals: "Amount can have at most 2 decimal places".
 * Do NOT use string splitting or regex on String(value).
 */
export function moneyAmount() {
  return z
    .number()
    .finite({ message: 'Amount can have at most 2 decimal places' });
}

const MAX_DECIMALS_MESSAGE = 'Amount can have at most 2 decimal places';

function checkTwoDecimals(value) {
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  return (
    Number.isInteger(rounded) &&
    Math.abs(scaled - rounded) < 1e-9
  );
}

/**
 * Zod schema transformer: adds an "at most 2 decimal places" refinement to a
 * ZodNumber schema. Returns a refined schema (call this LAST in the chain).
 */
export function withTwoDecimals(schema) {
  return schema.refine(checkTwoDecimals, { message: MAX_DECIMALS_MESSAGE });
}

/** Round a rupee value to 2 decimal places (safe display/output helper). */
export function round2(value) {
  return Number(value.toFixed(2));
}

/* ------------------------------------------------------------------ */
/* BIGINT paisa foundation (the future authoritative representation)   */
/* ------------------------------------------------------------------ */

/**
 * Rs 10,000,000,000,000 — the approved maximum for ONE money value, a
 * calculated transaction total and a running balance.
 *
 * It is a Number because it is also used in validation messages and because
 * 10^13 is exactly representable. It is below Number.MAX_SAFE_INTEGER.
 */
export const MAX_MONEY_RUPEES = 10_000_000_000_000;

/** 1,000,000,000,000,000 paisa — the approved maximum in paisa. */
export const MAX_MONEY_PAISA = 1_000_000_000_000_000n;

/** 1 rupee = 100 paisa. */
export const PAISA_PER_RUPEE = 100n;

/**
 * A clear, typed validation error for money parsing/arithmetic.
 * `code` is 'INVALID_MONEY' for malformed input and 'MONEY_OUT_OF_RANGE' for
 * a value (input or result) outside the approved maximum.
 */
export class MoneyValidationError extends Error {
  constructor(message, code = 'INVALID_MONEY') {
    super(message);
    this.name = 'MoneyValidationError';
    this.code = code;
  }
}

const DECIMAL_MONEY_RE = /^(-?)(\d+)(?:\.(\d+))?$/;

function moneyText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new MoneyValidationError('Money amount must be a finite number');
    }
    // String(number) keeps the decimal the caller wrote for ordinary values
    // (0.01 -> "0.01", 100.5 -> "100.5") and exposes float residue
    // (0.1 + 0.2 -> "0.30000000000000004"), which is rejected below.
    return String(value);
  }
  if (typeof value === 'bigint') {
    throw new MoneyValidationError('Money amount must be decimal rupees, not integer paisa');
  }
  throw new MoneyValidationError('Money amount must be a number or a decimal string');
}

/**
 * Assert that a value is a BigInt paisa amount inside the approved range.
 * Returns the value unchanged.
 */
export function assertMoneyPaisa(value) {
  if (typeof value !== 'bigint') {
    throw new MoneyValidationError('Money paisa must be a BigInt');
  }
  const absolute = value < 0n ? -value : value;
  if (absolute > MAX_MONEY_PAISA) {
    throw new MoneyValidationError(
      `Money amount exceeds the approved maximum of Rs ${MAX_MONEY_RUPEES}`,
      'MONEY_OUT_OF_RANGE',
    );
  }
  return value;
}

/** True when `value` is a BigInt paisa amount inside the approved range. */
export function isMoneyPaisa(value) {
  if (typeof value !== 'bigint') return false;
  const absolute = value < 0n ? -value : value;
  return absolute <= MAX_MONEY_PAISA;
}

/**
 * Strictly parse a decimal rupee value into BigInt paisa.
 *
 * Accepted: a finite number or a decimal string, at most 2 meaningful decimal
 * places (trailing zeros are not meaningful: "1.050" is 1.05). A value with a
 * third meaningful decimal (1.005) is rejected — it is NOT rounded.
 *
 * The conversion is string-based: `integerPart * 100 + fraction`, so no
 * floating-point multiplication is involved. Negative values are supported
 * because the ledger permits an advance (negative balance).
 *
 * @param {number|string} value - decimal rupees.
 * @returns {bigint} integer paisa, range-checked.
 * @throws {MoneyValidationError}
 */
export function parseRupeesToPaisa(value) {
  const text = moneyText(value);
  if (text === '' || /[eE]/.test(text)) {
    throw new MoneyValidationError(`Invalid money amount: ${text || '(empty)'}`);
  }

  const match = DECIMAL_MONEY_RE.exec(text);
  if (!match) {
    throw new MoneyValidationError(`Invalid money amount: ${text}`);
  }

  const [, sign, integerPart, fractionPart = ''] = match;
  const meaningfulFraction = fractionPart.replace(/0+$/, '');
  if (meaningfulFraction.length > 2) {
    throw new MoneyValidationError(`Money amount has more than 2 decimal places: ${text}`);
  }

  const paisa =
    BigInt(integerPart) * PAISA_PER_RUPEE + BigInt((meaningfulFraction + '00').slice(0, 2));
  return assertMoneyPaisa(sign === '-' ? -paisa : paisa);
}

/**
 * Like `parseRupeesToPaisa`, but preserves NULL separately from zero:
 * null and undefined become null, everything else must be a valid amount.
 */
export function parseOptionalRupeesToPaisa(value) {
  if (value === null || value === undefined) return null;
  return parseRupeesToPaisa(value);
}

/**
 * Convert BigInt paisa to a JSON-compatible rupee Number.
 *
 * The range check guarantees the integer is below Number.MAX_SAFE_INTEGER and
 * that Number(paisa) is a safe integer; `paisa / 100` is then the rupee Number
 * that the existing HTTP contract expects. Never call this on an untrusted
 * BigInt without the range check — it throws instead of losing precision.
 */
export function paisaToRupees(paisa) {
  assertMoneyPaisa(paisa);
  const asNumber = Number(paisa);
  if (!Number.isSafeInteger(asNumber)) {
    throw new MoneyValidationError(
      'Money paisa cannot be represented safely as a JavaScript number',
      'MONEY_OUT_OF_RANGE',
    );
  }
  return asNumber / 100;
}

/** Exact BigInt addition; the result is range-checked. */
export function addPaisa(a, b) {
  return assertMoneyPaisa(assertMoneyPaisa(a) + assertMoneyPaisa(b));
}

/** Exact BigInt subtraction; the result is range-checked. */
export function subtractPaisa(a, b) {
  return assertMoneyPaisa(assertMoneyPaisa(a) - assertMoneyPaisa(b));
}

/** Exact BigInt sum of a list; every intermediate result is range-checked. */
export function sumPaisa(values) {
  let total = 0n;
  for (const value of values) total = addPaisa(total, value);
  return total;
}

/** Absolute value of a paisa amount (e.g. for stock-loss valuation). */
export function absPaisa(value) {
  const paisa = assertMoneyPaisa(value);
  return paisa < 0n ? -paisa : paisa;
}

function toIntegerQuantity(integerQuantity) {
  if (typeof integerQuantity === 'bigint') return integerQuantity;
  if (typeof integerQuantity === 'number' && Number.isSafeInteger(integerQuantity)) {
    return BigInt(integerQuantity);
  }
  throw new MoneyValidationError('Quantity must be a safe integer');
}

/**
 * Multiply an integer-paisa unit price by an integer quantity.
 *
 * Quantities in this system are always integers (Sale/Purchase/Return lines
 * are Prisma Int + Zod .int()), so the product is an exact integer paisa
 * amount. A negative quantity is rejected; a negative unit price is allowed
 * for the domains that use it (e.g. corrections). The result is range-checked.
 */
export function multiplyPaisa(unitPricePaisa, integerQuantity) {
  const price = assertMoneyPaisa(unitPricePaisa);
  const quantity = toIntegerQuantity(integerQuantity);
  if (quantity < 0n) {
    throw new MoneyValidationError('Quantity must not be negative');
  }
  return assertMoneyPaisa(price * quantity);
}

export default {
  // legacy rupee-float helpers (current services; not safe for BigInt storage)
  toPaisa,
  fromPaisa,
  add,
  subtract,
  multiply,
  moneyAmount,
  round2,
  // BigInt paisa foundation
  MAX_MONEY_RUPEES,
  MAX_MONEY_PAISA,
  PAISA_PER_RUPEE,
  MoneyValidationError,
  parseRupeesToPaisa,
  parseOptionalRupeesToPaisa,
  paisaToRupees,
  assertMoneyPaisa,
  isMoneyPaisa,
  addPaisa,
  subtractPaisa,
  sumPaisa,
  absPaisa,
  multiplyPaisa,
};
