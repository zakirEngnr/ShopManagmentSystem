// Explicit BigInt-paisa boundary codecs (Task 2C.7.1).
//
// The database stores the 25 monetary columns as BigInt paisa. This module is
// the recommended place to cross the request / response / aggregate boundaries.
// It does NOT redefine any limit or rule: everything is delegated to the
// central policy (./financialPolicy.js) and the money helpers (./money.js).
//
//   request   decimal rupee Number|string  --parseRequestMoney-->        BigInt paisa
//   response  BigInt paisa                 --serializeIndividualPaisa--> decimal rupee Number
//   aggregate raw SUM: bigint              --normalizeAggregatePaisa-->   BigInt paisa
//                                          --serializeAggregatePaisa-->   Number | exact string
//
// Invariants:
//   * Raw BigInt must NEVER reach res.json(). This module never patches
//     BigInt.prototype.toJSON.
//   * It never calls Number(bigint) as a shortcut: individual values go through
//     paisaToRupees (M-checked, safe-integer), aggregates through serializePaisa.
//   * It never rounds, clamps, or guesses a unit. A wrong type is rejected.
import {
  MoneyValidationError,
  assertAggregatePaisa,
  serializePaisa,
} from './financialPolicy.js';
import {
  parseRupeesToPaisa,
  parseOptionalRupeesToPaisa,
  paisaToRupees,
} from './money.js';
import { httpError } from './prismaErrors.js';

/* ------------------------------------------------------------------ */
/* Request boundary: decimal rupees -> BigInt paisa                    */
/* ------------------------------------------------------------------ */

/**
 * Parse an incoming individual monetary amount (decimal rupees) into BigInt
 * paisa. Accepts only a finite Number or a decimal String (the documented JSON
 * request types). Rejects exponent notation, more than two meaningful decimal
 * places, BigInt input (unit ambiguity), non-finite values, unsupported types
 * and out-of-range values (beyond the individual maximum `M`). It never rounds.
 *
 * @param {number|string} value - decimal rupees.
 * @returns {bigint} integer paisa, range-checked against `M`.
 * @throws {MoneyValidationError}
 */
export function parseRequestMoney(value) {
  // parseRupeesToPaisa is the single, string-based, exact parser: it rejects
  // >2 decimals, exponent form, bigint, non-finite and out-of-range values.
  return parseRupeesToPaisa(value);
}

/**
 * Optional variant of {@link parseRequestMoney}: null / undefined stay null so
 * a nullable monetary field (`Sale.cashReceived`, `SaleItem.unitCost`, ...) is
 * represented distinctly from zero.
 *
 * @param {number|string|null|undefined} value
 * @returns {bigint|null}
 * @throws {MoneyValidationError}
 */
export function parseOptionalRequestMoney(value) {
  return parseOptionalRupeesToPaisa(value);
}

/* ------------------------------------------------------------------ */
/* Aggregate boundary: raw SUM (paisa) -> BigInt paisa                 */
/* ------------------------------------------------------------------ */

/**
 * Normalize a RAW SQL aggregate that represents integer PAISA into a BigInt.
 *
 * The libSQL adapter (intMode: 'bigint') returns an integer aggregate as a
 * BigInt and an empty aggregate as null (verified by test). A Number is only
 * accepted when it is a finite, integral, SAFE integer (an unsafe integer may
 * already have lost precision in the driver), and is then widened to BigInt
 * exactly. Nothing is rounded, clamped or coerced.
 *
 * The value is validated against the central AGGREGATE policy (`B`): a value
 * with |paisa| >= B is rejected (fail closed). This is intentionally stricter
 * than the individual ceiling `M` and does NOT apply `M` to aggregates. `R`
 * (the Number-vs-string serialization ceiling) is a *separate*, PROVISIONAL
 * concern handled by {@link serializeAggregatePaisa}; values in (R, B) are
 * accepted here and serialized as exact decimal strings later.
 *
 * @param {bigint|number|null} value - raw aggregate in paisa.
 * @returns {bigint|null} the aggregate as BigInt paisa, or null.
 * @throws {MoneyValidationError}
 */
export function normalizeAggregatePaisa(value) {
  if (value === null) return null;

  let paisa;
  if (typeof value === 'bigint') {
    paisa = value;
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new MoneyValidationError(
        'Aggregate paisa must be a finite safe integer (Number) or a BigInt',
        'INVALID_AGGREGATE',
      );
    }
    paisa = BigInt(value); // exact: value is a safe integer
  } else {
    throw new MoneyValidationError(
      'Aggregate paisa must be a BigInt, a safe integer Number, or null',
      'INVALID_AGGREGATE',
    );
  }

  // Central aggregate policy: |paisa| < B (throws MoneyValidationError).
  return assertAggregatePaisa(paisa);
}

/* ------------------------------------------------------------------ */
/* Response boundary: BigInt paisa -> JSON-safe value                  */
/* ------------------------------------------------------------------ */

/**
 * Serialize ONE individual persisted money value (BigInt paisa) to the
 * established decimal rupee Number contract. Validates against `M` through
 * {@link paisaToRupees} (which also proves the result is a safe integer).
 *
 * Requires a BigInt: a Number/String input is rejected rather than guessed.
 *
 * @param {bigint} paisa
 * @returns {number} decimal rupee Number.
 * @throws {MoneyValidationError}
 */
export function serializeIndividualPaisa(paisa) {
  if (typeof paisa !== 'bigint') {
    throw new MoneyValidationError(
      'Individual money must be a BigInt paisa value to serialize',
      'INVALID_MONEY',
    );
  }
  return paisaToRupees(paisa);
}

/**
 * Optional variant of {@link serializeIndividualPaisa}: null / undefined stay
 * null (nullable monetary fields are preserved).
 *
 * @param {bigint|null|undefined} paisa
 * @returns {number|null}
 * @throws {MoneyValidationError}
 */
export function serializeOptionalIndividualPaisa(paisa) {
  if (paisa === null || paisa === undefined) return null;
  return serializeIndividualPaisa(paisa);
}

/**
 * Serialize an AGGREGATE BigInt-paisa value to a JSON-safe value:
 *   |paisa| <= R -> decimal rupee Number (exact, inside the verified range)
 *   otherwise    -> EXACT decimal-rupee String (e.g. "45035996273704.97")
 *
 * Consumers MUST handle a possible Number-or-string result. `R` is PROVISIONAL
 * (see POLICY_STATUS in financialPolicy.js) and the string fallback is exact
 * decimal rupees — never an integer-paisa string.
 *
 * @param {bigint} paisa
 * @returns {number|string}
 * @throws {MoneyValidationError}
 */
export function serializeAggregatePaisa(paisa) {
  if (typeof paisa !== 'bigint') {
    throw new MoneyValidationError(
      'Aggregate money must be a BigInt paisa value to serialize',
      'INVALID_MONEY',
    );
  }
  return serializePaisa(paisa);
}

/**
 * Optional variant of {@link serializeAggregatePaisa}.
 *
 * @param {bigint|null|undefined} paisa
 * @returns {number|string|null}
 * @throws {MoneyValidationError}
 */
export function serializeOptionalAggregatePaisa(paisa) {
  if (paisa === null || paisa === undefined) return null;
  return serializeAggregatePaisa(paisa);
}

/* ------------------------------------------------------------------ */
/* Error mapping                                                       */
/* ------------------------------------------------------------------ */

/**
 * Map a {@link MoneyValidationError} to a 400 HTTP-compatible application
 * error that follows the repo-wide convention (`err.status`, `err.expose`).
 * The original error `code` and the original error itself (`cause`) are
 * preserved for diagnostics.
 *
 * Unknown errors are NOT converted: the function returns null, so a caller can
 *   const mapped = toHttpMoneyError(err);
 *   throw mapped ?? err;
 * and every non-money error stays exactly what it was.
 *
 * @param {unknown} err
 * @returns {Error|null} the HTTP error, or null when `err` is not a money error.
 */
export function toHttpMoneyError(err) {
  if (!(err instanceof MoneyValidationError)) return null;
  const mapped = httpError(400, err.message);
  mapped.code = err.code;
  mapped.cause = err;
  return mapped;
}

export default {
  parseRequestMoney,
  parseOptionalRequestMoney,
  normalizeAggregatePaisa,
  serializeIndividualPaisa,
  serializeOptionalIndividualPaisa,
  serializeAggregatePaisa,
  serializeOptionalAggregatePaisa,
  toHttpMoneyError,
};