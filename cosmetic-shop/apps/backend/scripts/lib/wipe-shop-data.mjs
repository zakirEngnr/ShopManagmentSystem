// Core of the shop-data wipe used by `wipe-data.mjs`.
//
// Clearing shop data must never destroy monetary compatibility: the
// schema-level `money.unit` marker lives in `Setting` and is preserved. It is
// not shop data; deleting it would leave integer-paisa columns without the
// PAISA marker (INVALID_OR_MIXED), which the startup guard refuses.
//
// Kept in its own module so the behaviour can be tested without executing any
// maintenance CLI wrapper.

/** Setting keys that must survive a data wipe (schema-level state). */
export const PRESERVED_SETTING_KEYS = Object.freeze(['money.unit']);

// Children before parents: deleting a row that other rows still reference would
// raise a foreign-key error. Every table is emptied inside ONE transaction, so
// a failure rolls the whole wipe back instead of leaving a half-deleted shop.
export const WIPE_TABLES = Object.freeze([
  ['PaymentAllocations', 'paymentAllocation'],
  ['KhataTransactions', 'khataTransaction'],
  ['ExpenseHistory', 'expenseHistory'],
  ['SaleItems', 'saleItem'],
  ['Sales', 'sale'],
  ['StockAdjusts', 'stockAdjust'],
  ['PurchaseItems', 'purchaseItem'],
  ['SupplierPaymentAllocations', 'supplierPaymentAllocation'],
  ['SupplierPayments', 'supplierPayment'],
  ['Purchases', 'purchase'],
  ['Suppliers', 'supplier'],
  ['Products', 'product'],
  ['Brands', 'brand'],
  ['Categories', 'category'],
  ['Customers', 'customer'],
  ['Expenses', 'expense'],
  ['Settings', 'setting'],
  ['Counters', 'counter'],
]);

/**
 * Empty every shop table, preserving the schema-level setting keys.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {{preserveSettingKeys?: string[]}} [options]
 * @returns {Promise<Record<string, number>>} deleted row count per table label.
 */
export async function wipeShopData(prisma, options = {}) {
  const preserved = [...(options.preserveSettingKeys ?? PRESERVED_SETTING_KEYS)];
  return prisma.$transaction(async (tx) => {
    const counts = {};
    for (const [label, model] of WIPE_TABLES) {
      if (model === 'setting' && preserved.length > 0) {
        // `notIn: []` would match nothing; the guard above keeps this branch
        // only when there is something to preserve.
        counts[label] = (await tx.setting.deleteMany({ where: { key: { notIn: preserved } } })).count;
      } else {
        counts[label] = (await tx[model].deleteMany()).count;
      }
    }
    return counts;
  });
}

export default { PRESERVED_SETTING_KEYS, WIPE_TABLES, wipeShopData };