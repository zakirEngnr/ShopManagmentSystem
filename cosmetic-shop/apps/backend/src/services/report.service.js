import { prisma } from '../db/prisma.js';
import { httpError } from '../utils/prismaErrors.js';
import { add, toPaisa, fromPaisa } from '../utils/money.js';
import { getShopTimezone, startOfDayShop, endOfDayShop, todayShopString, isValidTimezone } from '../utils/shopTime.js';

/** Round monetary values to cents, avoiding float dust. */
function toMoney(value) {
  return fromPaisa(toPaisa(value || 0));
}

/**
 * Normalize a RAW SQL monetary aggregate that is known to represent RUPEES.
 *
 * The libSQL adapter runs with intMode: 'bigint', so an aggregate that SQLite
 * computes as an INTEGER (for example an empty `COALESCE(SUM(...), 0)`) arrives
 * as a BigInt, while a populated REAL sum arrives as a Number. This helper is
 * the single, explicit rupee boundary for those raw results.
 *
 * CONTRACT: pass ONLY a raw SQL aggregate of a monetary column whose unit is
 * RUPEES. Never pass a paisa value, a COUNT, an ID or a quantity here — those
 * have different units and would be misread as rupees.
 *
 * - null / undefined -> 0 (the report's historical empty aggregate is zero)
 * - finite Number -> returned unchanged
 * - BigInt -> Number, only when it is a safe integer; otherwise throws
 * - any other type -> throws
 *
 * @param {number|bigint|null|undefined} value
 * @returns {number} the aggregate as a rupee Number
 */
export function rawRupeeAggregateToNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('rawRupeeAggregateToNumber: aggregate must be a finite number');
    }
    return value;
  }
  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    if (!Number.isSafeInteger(asNumber)) {
      throw new Error(
        'rawRupeeAggregateToNumber: BigInt aggregate cannot be represented as a safe integer',
      );
    }
    return asNumber;
  }
  throw new Error('rawRupeeAggregateToNumber: unsupported aggregate value');
}

// These now use the shop timezone. The function signatures are unchanged
// (they take a date string), but the boundaries are computed in shop time.
async function getShopTz() {
  return getShopTimezone(prisma);
}

function startOfDayShopStr(dateStr, tz) {
  return startOfDayShop(dateStr, tz);
}

function endOfDayShopStr(dateStr, tz) {
  return endOfDayShop(dateStr, tz);
}

/**
 * Validate a YYYY-MM-DD date string strictly (real calendar dates only).
 * Returns the normalized string, or undefined when no value was supplied
 * (caller is responsible for the today fallback).
 */
function parseDateArgument(value, label = 'date') {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw httpError(400, `Invalid ${label}`);
  }
  const [year, month, day] = text.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw httpError(400, `Invalid ${label}`);
  }
  return text;
}

function utcDateString() {
  const now = new Date();
  return (
    now.getUTCFullYear() +
    '-' +
    String(now.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(now.getUTCDate()).padStart(2, '0')
  );
}

/**
 * Aggregate sale totals within inclusive UTC boundaries [gte, lte].
 *
 * Accounting semantics (accrual rule):
 * - Revenue, discount and COGS for EVERY sale (cash or khata) are counted on
 *   the sale date using Sale.total.
 * - Sale.subtotal is the pre-discount sales amount  -> revenue
 * - Sale.discount is the discount actually applied   -> discount
 * - Sale.total is subtotal minus discount            -> net sales
 * - Collected = money actually received in the period:
 *     * Full total for non-KHATA sales (paid at sale time) → sale date
 *     * Payment amounts for KHATA sales (paid later) → payment date
 *   recognizedAmount and payment allocations are kept untouched as a record of
 *   how much has been COLLECTED; they do NOT affect revenue or profit.
 * - Outstanding = amount still owed on KHATA sales created in the period:
 *     SUM(total - recognizedAmount) for KHATA sales where sale date in period.
 */
async function aggregateSales(gte, lte) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT
       COUNT(*) AS salesCount,
       COALESCE(SUM(s."total"), 0) AS revenue,
       COALESCE(SUM(s."discount"), 0) AS discount,
       COALESCE(SUM(
         CASE WHEN s."paymentMethod" != 'KHATA'
           THEN s."total"
           ELSE 0
         END
       ), 0) +
       COALESCE((
         SELECT SUM(kt."amount")
         FROM "KhataTransaction" kt
         WHERE kt."type" = 'PAYMENT'
           AND kt."createdAt" >= ? AND kt."createdAt" <= ?
       ), 0) AS collected,
       COALESCE(SUM(
         CASE WHEN s."paymentMethod" = 'KHATA'
           THEN s."total" - s."recognizedAmount"
           ELSE 0
         END
       ), 0) AS outstanding
     FROM "Sale" s
     WHERE s."createdAt" >= ? AND s."createdAt" <= ?`,
    gte, lte, // for the collected subquery (payment date range)
    gte, lte, // for the main query (sale date range)
  );
  const row = rows[0];
  // These four columns are raw SQL aggregates of RUPEES columns; normalize a
  // possible adapter BigInt result at this monetary boundary before the legacy
  // rupee helpers see it.
  const revenuePaisa = toPaisa(rawRupeeAggregateToNumber(row?.revenue));
  const discountPaisa = toPaisa(rawRupeeAggregateToNumber(row?.discount));
  const collectedPaisa = toPaisa(rawRupeeAggregateToNumber(row?.collected));
  const outstandingPaisa = toPaisa(rawRupeeAggregateToNumber(row?.outstanding));
  return {
    salesCount: Number(row?.salesCount ?? 0),
    revenue: fromPaisa(revenuePaisa),
    discount: fromPaisa(discountPaisa),
    collected: fromPaisa(collectedPaisa),
    outstanding: fromPaisa(outstandingPaisa),
  };
}

// Loss-type stock adjustment reasons: write-offs that reduce net profit.
export const STOCK_LOSS_REASONS = Object.freeze(['DAMAGE', 'LOSS']);

/**
 * Historical COGS and known/unknown revenue.
 *
 * For each sale in [gte, lte], the sale-level discount is allocated across
 * its lines in proportion to the line totals (largest-remainder rounding in
 * integer paisa so the allocated discounts add up exactly to the sale
 * discount). Then:
 *   knownRevenue     = sum over known-cost lines of (line total - allocated discount)
 *   costUnknownRevenue = sum over unknown-cost lines of (line total - allocated discount)
 *   cogs             = sum over known-cost lines of (unitCost * quantity)
 *   costUnknownItemCount = number of unknown-cost lines
 *
 * Revenue (sum of Sale.total) always includes all items; the discount is
 * already deducted at the sale level, so knownRevenue + costUnknownRevenue
 * must equal revenue after allocation.
 */
async function aggregateCogs(gte, lte) {
  const sales = await prisma.sale.findMany({
    where: { createdAt: { gte, lte } },
    include: { items: true },
  });

  let cogsPaisa = 0;
  let knownRevenuePaisa = 0;
  let costUnknownRevenuePaisa = 0;
  let costUnknownItemCount = 0;

  for (const sale of sales) {
    const items = sale.items || [];
    if (items.length === 0) continue;

    const discountPaisa = toPaisa(Number(sale.discount ?? 0));
    const lineTotalsPaisa = items.map((it) => toPaisa(Number(it.total ?? 0)));
    const totalLinePaisa = lineTotalsPaisa.reduce((a, b) => a + b, 0);

    // Allocate discount proportionally (largest-remainder rounding).
    const allocatedDiscounts = new Array(items.length).fill(0);
    if (totalLinePaisa > 0 && discountPaisa > 0) {
      const exact = lineTotalsPaisa.map((lt) => (lt * discountPaisa) / totalLinePaisa);
      const floors = exact.map((e) => Math.floor(e));
      let remainder = discountPaisa - floors.reduce((a, b) => a + b, 0);
      // Sort indices by fractional part descending for largest-remainder.
      const order = exact
        .map((e, i) => ({ i, frac: e - floors[i] }))
        .sort((a, b) => b.frac - a.frac);
      for (let k = 0; k < remainder; k++) {
        floors[order[k % order.length].i] += 1;
      }
      for (let i = 0; i < items.length; i++) {
        allocatedDiscounts[i] = floors[i];
      }
    }

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const lineTotalPaisa = lineTotalsPaisa[i];
      const allocatedPaisa = allocatedDiscounts[i];
      const netLinePaisa = lineTotalPaisa - allocatedPaisa;

      if (it.unitCost !== null && it.unitCost !== undefined) {
        cogsPaisa += toPaisa(Number(it.unitCost)) * Number(it.quantity);
        knownRevenuePaisa += netLinePaisa;
      } else {
        costUnknownRevenuePaisa += netLinePaisa;
        costUnknownItemCount += 1;
      }
    }
  }

  return {
    cogs: fromPaisa(cogsPaisa),
    knownRevenue: fromPaisa(knownRevenuePaisa),
    costUnknownRevenue: fromPaisa(costUnknownRevenuePaisa),
    costUnknownItemCount,
  };
}

/**
 * Returns created within [gte, lte] (the RETURN period, not the sale period).
 *
 * Per returned line:
 *   - the refund reduces revenue in the period of the RETURN;
 *   - a line with a known unitCost reduces knownRevenue, a line with an
 *     unknown (null) unitCost reduces costUnknownRevenue;
 *   - a RESTOCKED known-cost line also reverses its COGS
 *     (unitCost * quantity), because the goods are sellable again;
 *   - an unsellable return (restock = false) does not reverse COGS: its cost
 *     is already in the COGS of the sale.
 *
 * All arithmetic is integer paisa so daily reports sum exactly to the
 * monthly report.
 */
async function aggregateReturns(gte, lte) {
  const returns = await prisma.saleReturn.findMany({
    where: { createdAt: { gte, lte } },
    include: { items: true },
  });

  let salesReturnsPaisa = 0;
  let knownRevenuePaisa = 0;
  let costUnknownRevenuePaisa = 0;
  let cogsReversalPaisa = 0;

  for (const saleReturn of returns) {
    for (const item of saleReturn.items || []) {
      const refundPaisa = toPaisa(Number(item.refundAmount ?? 0));
      salesReturnsPaisa += refundPaisa;

      if (item.unitCost !== null && item.unitCost !== undefined) {
        knownRevenuePaisa += refundPaisa;
        if (item.restock) {
          cogsReversalPaisa += toPaisa(Number(item.unitCost)) * Number(item.quantity);
        }
      } else {
        costUnknownRevenuePaisa += refundPaisa;
      }
    }
  }

  return {
    salesReturns: fromPaisa(salesReturnsPaisa),
    knownRevenue: fromPaisa(knownRevenuePaisa),
    costUnknownRevenue: fromPaisa(costUnknownRevenuePaisa),
    cogs: fromPaisa(cogsReversalPaisa),
  };
}

/**
 * Stock losses: sum of abs(quantity) * unitCost for NEGATIVE stock
 * adjustments with a loss-type reason in [gte, lte]. Adjustments with a
 * null unitCost are counted but not valued (stockLossUnknownCount).
 */
async function aggregateStockLosses(gte, lte) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT
       COALESCE(SUM(CASE WHEN "unitCost" IS NOT NULL THEN ABS("delta") * "unitCost" ELSE 0 END), 0) AS stockLosses,
       COALESCE(SUM(CASE WHEN "unitCost" IS NULL THEN 1 ELSE 0 END), 0) AS stockLossUnknownCount
     FROM "StockAdjust"
     WHERE "delta" < 0
       AND "reason" IN (${STOCK_LOSS_REASONS.map((r) => `'${r}'`).join(',')})
       AND "createdAt" >= ? AND "createdAt" <= ?`,
    gte,
    lte,
  );
  const row = rows[0];
  return {
    // A raw aggregate of RUPEES (ABS(delta) * unitCost); normalize BigInt here.
    stockLosses: toMoney(rawRupeeAggregateToNumber(row?.stockLosses)),
    // A COUNT, not money: Number() only, never the monetary helper.
    stockLossUnknownCount: Number(row?.stockLossUnknownCount ?? 0),
  };
}

/**
 * Total receivables: sum of positive customer balances from the Customer table.
 */
async function aggregateTotalReceivables() {
  const agg = await prisma.customer.aggregate({
    where: { balance: { gt: 0 } },
    _sum: { balance: true },
  });
  return toMoney(agg._sum.balance ?? 0);
}

async function aggregateExpenses(fromDate, toDate) {
  // Expenses are calendar dates: filter by the date string directly, without
  // shifting by timezone.
  const gte = new Date(`${fromDate}T00:00:00.000Z`);
  const lte = new Date(`${toDate}T23:59:59.999Z`);
  const agg = await prisma.expense.aggregate({
    where: { date: { gte, lte }, deletedAt: null },
    _sum: { amount: true },
  });
  return toMoney(agg._sum.amount ?? 0);
}

/**
 * Aggregate expenses within inclusive UTC boundaries [gte, lte], grouped by
 * expenseName (expense head / payee). Returns cumulative totals per expense head.
 */
export async function aggregateExpensesByName(fromDate, toDate) {
  const gte = new Date(`${fromDate}T00:00:00.000Z`);
  const lte = new Date(`${toDate}T23:59:59.999Z`);
  const agg = await prisma.expense.groupBy({
    by: ['expenseName'],
    where: { date: { gte, lte }, deletedAt: null },
    _sum: { amount: true },
    orderBy: {
      _sum: { amount: 'desc' },
    },
  });
  const result = agg.map((row) => ({
    expenseName: row.expenseName || 'Uncategorized',
    total: toMoney(row._sum.amount ?? 0),
  }));
  return result;
}


/**
 * A. Daily report for one UTC date (defaults to today's UTC date).
 */
export async function getDailyReport(dateString, tz) {
  const timezone = tz || await getShopTimezone(prisma);
  const date = parseDateArgument(dateString, 'date') ?? todayShopString(timezone);
  const gte = startOfDayShop(date, timezone);
  const lte = endOfDayShop(date, timezone);

  const salesResult = await aggregateSales(gte, lte);
  const { salesCount, discount, collected, outstanding } = salesResult;
  const returnsResult = await aggregateReturns(gte, lte);
  // Returns reduce revenue in the period in which the RETURN is created.
  const revenue = toMoney(salesResult.revenue - returnsResult.salesReturns);
  const netSales = revenue;
  const cogsResult = await aggregateCogs(gte, lte);
  const cogs = toMoney(cogsResult.cogs - returnsResult.cogs);
  const knownRevenue = toMoney(cogsResult.knownRevenue - returnsResult.knownRevenue);
  const costUnknownRevenue = toMoney(
    cogsResult.costUnknownRevenue - returnsResult.costUnknownRevenue,
  );
  const costUnknownItemCount = cogsResult.costUnknownItemCount;
  const salesReturns = returnsResult.salesReturns;
  const expenses = await aggregateExpenses(date, date);
  const stockLossResult = await aggregateStockLosses(gte, lte);
  const stockLosses = stockLossResult.stockLosses;
  const stockLossUnknownCount = stockLossResult.stockLossUnknownCount;
  const grossProfit = toMoney(knownRevenue - cogs);
  const profitIsComplete = costUnknownItemCount === 0 && stockLossUnknownCount === 0;
  const netProfit = toMoney(grossProfit - expenses - stockLosses);
  const totalReceivables = await aggregateTotalReceivables();

  return {
    date,
    salesCount,
    revenue,
    discount,
    collected,
    outstanding,
    totalReceivables,
    netSales,
    salesReturns,
    cogs,
    knownRevenue,
    grossProfit,
    expenses,
    stockLosses,
    costUnknownRevenue,
    costUnknownItemCount,
    stockLossUnknownCount,
    profitIsComplete,
    netProfit,
  };
}

/**
 * B. P&L report across inclusive UTC date boundaries [from, to].
 */
export async function getPnlReport(fromDate, toDate, tz) {
  const timezone = tz || await getShopTimezone(prisma);
  const from = parseDateArgument(fromDate, 'from');
  const to = parseDateArgument(toDate, 'to');
  if (from === undefined || to === undefined) {
    throw httpError(400, 'Invalid date');
  }
  if (from > to) {
    throw httpError(400, 'from must be before or equal to to');
  }

  const gte = startOfDayShop(from, timezone);
  const lte = endOfDayShop(to, timezone);

  const salesResult = await aggregateSales(gte, lte);
  const { discount, collected, outstanding } = salesResult;
  const returnsResult = await aggregateReturns(gte, lte);
  // Returns reduce revenue in the period in which the RETURN is created.
  const revenue = toMoney(salesResult.revenue - returnsResult.salesReturns);
  const netSales = revenue;
  const cogsResult = await aggregateCogs(gte, lte);
  const cogs = toMoney(cogsResult.cogs - returnsResult.cogs);
  const knownRevenue = toMoney(cogsResult.knownRevenue - returnsResult.knownRevenue);
  const costUnknownRevenue = toMoney(
    cogsResult.costUnknownRevenue - returnsResult.costUnknownRevenue,
  );
  const costUnknownItemCount = cogsResult.costUnknownItemCount;
  const salesReturns = returnsResult.salesReturns;
  const expenses = await aggregateExpenses(from, to);
  const stockLossResult = await aggregateStockLosses(gte, lte);
  const stockLosses = stockLossResult.stockLosses;
  const stockLossUnknownCount = stockLossResult.stockLossUnknownCount;
  const grossProfit = toMoney(knownRevenue - cogs);
  const profitIsComplete = costUnknownItemCount === 0 && stockLossUnknownCount === 0;
  const netProfit = toMoney(grossProfit - expenses - stockLosses);
  const totalReceivables = await aggregateTotalReceivables();

  return {
    from,
    to,
    revenue,
    discount,
    collected,
    outstanding,
    totalReceivables,
    netSales,
    salesReturns,
    cogs,
    knownRevenue,
    grossProfit,
    expenses,
    stockLosses,
    costUnknownRevenue,
    costUnknownItemCount,
    stockLossUnknownCount,
    profitIsComplete,
    netProfit,
  };
}

/**
 * C. Top products by quantity sold within the sale date range.
 * Manual sale items (productId null) are excluded from rankings.
 */
export async function getTopProducts(fromDate, toDate, limit = 5, tz) {
  const timezone = tz || await getShopTimezone(prisma);
  const from = parseDateArgument(fromDate, 'from');
  const to = parseDateArgument(toDate, 'to');
  if (from === undefined || to === undefined) {
    throw httpError(400, 'Invalid date');
  }
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
    throw httpError(400, 'Invalid limit');
  }

  const gte = startOfDayShop(from, timezone);
  const lte = endOfDayShop(to, timezone);

  const groups = await prisma.saleItem.groupBy({
    by: ['productId'],
    where: {
      productId: { not: null },
      sale: { createdAt: { gte, lte } },
    },
    _sum: { quantity: true, total: true },
    orderBy: [
      { _sum: { quantity: 'desc' } },
      { productId: 'asc' },
    ],
    take: parsedLimit,
  });

  const ids = groups.map((g) => Number(g.productId));
  let nameById = new Map();
  if (ids.length > 0) {
    const products = await prisma.product.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    nameById = new Map(products.map((p) => [p.id, p.name]));
  }

  return groups.map((g) => ({
    productId: Number(g.productId),
    productName: nameById.get(Number(g.productId)) ?? 'Unknown',
    quantitySold: Number(g._sum.quantity ?? 0),
    revenue: toMoney(g._sum.total ?? 0),
  }));
}

/**
 * D. Products whose stock is at or below their low-stock threshold.
 * lowStockAt is a real schema field (Int, default 5); no fallback is invented.
 */
export async function getLowStockProducts() {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT id, sku, name, stock, lowStockAt
     FROM "Product"
     WHERE "stock" <= "lowStockAt"
     ORDER BY id`,
  );
  return rows;
}

/**
 * E. Products expiring within the next `days` days (UTC window),
 * excluding already expired products and products beyond the window.
 */
export async function getExpiringSoonProducts(days = 30, tz) {
  const timezone = tz || await getShopTimezone(prisma);
  const parsedDays = Number(days ?? 30);
  if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365) {
    throw httpError(400, 'Invalid days');
  }

  const today = startOfDayShop(todayShopString(timezone), timezone);
  const windowEnd = endOfDayShop(todayShopString(timezone), timezone);
  windowEnd.setUTCDate(today.getUTCDate() + parsedDays);

  const products = await prisma.product.findMany({
    where: {
      expiryDate: { not: null, gte: today, lte: windowEnd },
    },
    orderBy: { expiryDate: 'asc' },
    select: { id: true, sku: true, name: true, expiryDate: true, stock: true },
  });
  return products;
}

export default {
  getDailyReport,
  getPnlReport,
  getTopProducts,
  getLowStockProducts,
  getExpiringSoonProducts,
  rawRupeeAggregateToNumber,
};
