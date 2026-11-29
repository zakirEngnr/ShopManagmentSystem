// Central financial precision policy. SINGLE SOURCE OF TRUTH for the money
// limits, the JSON-Number boundary, aggregate serialization, and the monetary
// column inventory. Pure module: no I/O, no zod, no Prisma.
//
// JSON-Number boundary (proof reviewed in Task 2C.4, see financial-policy test):
//   For every integer paisa p with |p| < NUMBER_EXACT_BOUND_PAISA = 100*2^46,
//   the ECMAScript shortest round-trip decimal of Number(p)/100 is the exact
//   2-decimal rupee value, so JSON.stringify carries it losslessly. The first
//   failure is at p = B+1 (e.g. 7036874417766401 -> "70368744177664.02").
//   AGGREGATE_CEILING_PAISA = 2^52 is below B (36% margin), so it is safe; it
//   stays PROVISIONAL until an independent reviewer accepts the proof.

export class MoneyValidationError extends Error {
  constructor(message, code = 'INVALID_MONEY') {
    super(message);
    this.name = 'MoneyValidationError';
    this.code = code;
  }
}

/** Approved maximum for ONE money value: Rs 10,000,000,000,000. */
export const MAX_MONEY_RUPEES = 10_000_000_000_000;
/** 1,000,000,000,000,000 paisa. */
export const MAX_MONEY_PAISA = 1_000_000_000_000_000n;
/** 1 rupee = 100 paisa. */
export const PAISA_PER_RUPEE = 100n;

/**
 * Proven exact JSON-Number boundary: 100 * 2^46 = 7,036,874,417,766,400 paisa.
 * Values with |p| < this bound round-trip exactly through Number -> String ->
 * decimal -> paisa. The bound itself is conservative (p == B is not relied on).
 */
export const NUMBER_EXACT_BOUND_PAISA = 100n * 2n ** 46n;

/**
 * Approved aggregate ceiling for Number serialization: 2^52 paisa =
 * 4,503,599,627,370,496 paisa (Rs 45,035,996,273,704.96). It is below the proven
 * boundary B, with a 36% margin. Aggregates above it are serialized as exact
 * decimal strings instead of Numbers.
 */
export const AGGREGATE_CEILING_PAISA = 2n ** 52n;

/** Status of each policy element for the reviewer. */
export const POLICY_STATUS = Object.freeze({
  maxMoneyPaisa: 'APPROVED',
  numberExactBoundPaisa: 'PROVEN_TASK_2C4_ECMASCRIPT_ARGUMENT',
  aggregateCeilingPaisa: 'PROVISIONAL_PENDING_INDEPENDENT_REVIEW',
});

function absBig(value) {
  return value < 0n ? -value : value;
}

function requireBigInt(value, label) {
  if (typeof value !== 'bigint') {
    throw new MoneyValidationError(`${label} must be a BigInt`);
  }
}

/** Assert a BigInt individual paisa amount inside the approved per-value range. */
export function assertIndividualPaisa(value) {
  requireBigInt(value, 'Money paisa');
  if (absBig(value) > MAX_MONEY_PAISA) {
    throw new MoneyValidationError(
      `Money amount exceeds the approved maximum of Rs ${MAX_MONEY_RUPEES}`,
      'MONEY_OUT_OF_RANGE',
    );
  }
  return value;
}

/** True when `value` is a BigInt individual paisa amount inside the range. */
export function isIndividualPaisa(value) {
  if (typeof value !== 'bigint') return false;
  return absBig(value) <= MAX_MONEY_PAISA;
}

/**
 * Assert a BigInt aggregate paisa amount inside the exact JSON-Number range
 * (|v| < NUMBER_EXACT_BOUND_PAISA). Aggregates at or above the bound must be
 * serialized as decimal strings, not Numbers.
 */
export function assertAggregatePaisa(value) {
  requireBigInt(value, 'Aggregate paisa');
  if (absBig(value) >= NUMBER_EXACT_BOUND_PAISA) {
    throw new MoneyValidationError(
      `Aggregate paisa is outside the exact JSON-Number range (< ${NUMBER_EXACT_BOUND_PAISA})`,
      'MONEY_OUT_OF_RANGE',
    );
  }
  return value;
}

/** Exact 2-decimal rupee string for a BigInt paisa amount (lossless). */
export function paisaToDecimalString(paisa) {
  requireBigInt(paisa, 'Money paisa');
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const whole = abs / PAISA_PER_RUPEE;
  const fraction = (abs % PAISA_PER_RUPEE).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/**
 * Serialize a BigInt paisa amount for JSON:
 *   |paisa| <= AGGREGATE_CEILING_PAISA -> Number (exact, inside the verified range)
 *   otherwise                          -> exact decimal string (lossless)
 */
export function serializePaisa(paisa) {
  requireBigInt(paisa, 'Money paisa');
  if (absBig(paisa) <= AGGREGATE_CEILING_PAISA) {
    const asNumber = Number(paisa);
    if (!Number.isSafeInteger(asNumber)) {
      throw new MoneyValidationError(
        'Money paisa cannot be represented safely as a JavaScript number',
        'MONEY_OUT_OF_RANGE',
      );
    }
    return asNumber / 100;
  }
  return paisaToDecimalString(paisa);
}

/** Like serializePaisa, but null/undefined stay null (nullable money preserved). */
export function serializeOptionalPaisa(paisa) {
  if (paisa === null || paisa === undefined) return null;
  return serializePaisa(paisa);
}

/**
 * The 25 monetary columns of prisma/schema.prisma (legacy unit: rupees/REAL).
 * Single inventory used by the compatibility state classifier and the profiler.
 */
export const MONETARY_COLUMNS = Object.freeze([
  { model: 'Product', table: 'Product', column: 'costPrice', nullable: false },
  { model: 'Product', table: 'Product', column: 'sellPrice', nullable: false },
  { model: 'Supplier', table: 'Supplier', column: 'balance', nullable: false },
  { model: 'Purchase', table: 'Purchase', column: 'totalAmount', nullable: false },
  { model: 'Purchase', table: 'Purchase', column: 'paidAmount', nullable: false },
  { model: 'PurchaseItem', table: 'PurchaseItem', column: 'unitCost', nullable: false },
  { model: 'PurchaseItem', table: 'PurchaseItem', column: 'total', nullable: false },
  { model: 'SupplierPayment', table: 'SupplierPayment', column: 'amount', nullable: false },
  { model: 'SupplierPaymentAllocation', table: 'SupplierPaymentAllocation', column: 'amount', nullable: false },
  { model: 'Sale', table: 'Sale', column: 'subtotal', nullable: false },
  { model: 'Sale', table: 'Sale', column: 'discount', nullable: false },
  { model: 'Sale', table: 'Sale', column: 'total', nullable: false },
  { model: 'Sale', table: 'Sale', column: 'recognizedAmount', nullable: false },
  { model: 'Sale', table: 'Sale', column: 'cashReceived', nullable: true },
  { model: 'SaleItem', table: 'SaleItem', column: 'unitPrice', nullable: false },
  { model: 'SaleItem', table: 'SaleItem', column: 'unitCost', nullable: true },
  { model: 'SaleItem', table: 'SaleItem', column: 'total', nullable: false },
  { model: 'SaleReturn', table: 'SaleReturn', column: 'total', nullable: false },
  { model: 'SaleReturnItem', table: 'SaleReturnItem', column: 'refundAmount', nullable: false },
  { model: 'SaleReturnItem', table: 'SaleReturnItem', column: 'unitCost', nullable: true },
  { model: 'StockAdjust', table: 'StockAdjust', column: 'unitCost', nullable: true },
  { model: 'Expense', table: 'Expense', column: 'amount', nullable: false },
  { model: 'Customer', table: 'Customer', column: 'balance', nullable: false },
  { model: 'KhataTransaction', table: 'KhataTransaction', column: 'amount', nullable: false },
  { model: 'PaymentAllocation', table: 'PaymentAllocation', column: 'amount', nullable: false },
]);

export const EXPECTED_MONETARY_COUNT = 25;

export default {
  MoneyValidationError,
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
};