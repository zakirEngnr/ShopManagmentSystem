import { prisma } from '../db/prisma.js';
import { httpError, mapPrismaError } from '../utils/prismaErrors.js';
import { toPaisa, fromPaisa } from '../utils/money.js';
import { getShopTimezone, startOfDayShop, endOfDayShop } from '../utils/shopTime.js';

const MAX_RETURN_ITEMS = 500;

/** Round a rupee value to integer paisa (all inputs are money values). */
function paisa(value) {
  return toPaisa(Number(value || 0));
}

/** Normalise optional free text: undefined, null and '' all mean "no text". */
function normalizeText(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

/**
 * Allocate a sale-level discount across its lines exactly like
 * report.service.js aggregateCogs: proportional to line totals, integer
 * paisa, largest-remainder rounding, allocated discounts sum exactly to the
 * sale discount.
 * @param {number[]} lineTotalsPaisa - line totals in integer paisa.
 * @param {number} discountPaisa - sale discount in integer paisa.
 * @returns {number[]} allocated discount in integer paisa, per line index.
 */
function allocateDiscounts(lineTotalsPaisa, discountPaisa) {
  const allocated = new Array(lineTotalsPaisa.length).fill(0);
  const totalLinePaisa = lineTotalsPaisa.reduce((a, b) => a + b, 0);
  if (totalLinePaisa > 0 && discountPaisa > 0) {
    const exact = lineTotalsPaisa.map((lt) => (lt * discountPaisa) / totalLinePaisa);
    const floors = exact.map((e) => Math.floor(e));
    let remainder = discountPaisa - floors.reduce((a, b) => a + b, 0);
    const order = exact
      .map((e, i) => ({ i, frac: e - floors[i] }))
      .sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < remainder; k += 1) {
      floors[order[k % order.length].i] += 1;
    }
    for (let i = 0; i < lineTotalsPaisa.length; i += 1) {
      allocated[i] = floors[i];
    }
  }
  return allocated;
}

/** A duplicate return was detected inside the transaction (unique key race). */
class DuplicateReturnError extends Error {
  constructor(idempotencyKey) {
    super('A return with this idempotency key already exists');
    this.name = 'DuplicateReturnError';
    this.idempotencyKey = idempotencyKey;
  }
}

/** True when the error is a SQLite/Prisma write conflict that should be retried. */
function isWriteConflict(err) {
  if (!err) return false;
  if (err.code === 'P2034') return true;
  const message = String(err.message || '');
  return /SQLITE_BUSY|database is locked|write conflict|deadlock/i.test(message);
}

/**
 * Validate the shape of a return request independently of the HTTP layer.
 * Empty returns, zero/negative/fractional quantities and duplicate sale lines
 * are rejected with a 400.
 */
function validatePayload(payload) {
  const items = payload?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw httpError(400, 'items are required');
  }
  if (items.length > MAX_RETURN_ITEMS) {
    throw httpError(400, 'too many return items');
  }

  const seen = new Set();
  for (const item of items) {
    if (!item || !Number.isInteger(item.saleItemId) || item.saleItemId <= 0) {
      throw httpError(400, 'each item needs a valid saleItemId');
    }
    if (seen.has(item.saleItemId)) {
      throw httpError(400, 'duplicate saleItemId in items');
    }
    seen.add(item.saleItemId);
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw httpError(400, 'each item needs a positive integer quantity');
    }
    if (typeof item.restock !== 'boolean') {
      throw httpError(400, 'each item needs a restock flag');
    }
  }

  return {
    items,
    reason: normalizeText(payload.reason),
    note: normalizeText(payload.note),
  };
}

function canonicalItems(items) {
  return [...items].sort((a, b) => a.saleItemId - b.saleItemId);
}

/**
 * The effective restock flag of an incoming item. A manual sale line has no
 * product, so it can never be restocked even when the caller asks for it.
 */
function effectiveRestock(existingItem, incomingItem) {
  if (existingItem.productId === null || existingItem.productId === undefined) return false;
  return incomingItem.restock;
}

function itemsMatch(existingItems, incomingItems) {
  if (existingItems.length !== incomingItems.length) return false;
  const byId = new Map(existingItems.map((item) => [Number(item.saleItemId), item]));
  for (const incoming of incomingItems) {
    const existing = byId.get(incoming.saleItemId);
    if (!existing) return false;
    if (Number(existing.quantity) !== incoming.quantity) return false;
    if (Boolean(existing.restock) !== effectiveRestock(existing, incoming)) return false;
  }
  return true;
}

/**
 * Return the stored return for an idempotency key, after proving that the
 * repeated request is the same request (same sale, same items, same text).
 * A key reused for a different sale or payload is a 409.
 */
async function replayExistingReturn(client, existing, saleId, payload) {
  if (Number(existing.saleId) !== Number(saleId)) {
    throw httpError(409, 'A return with this idempotency key already exists for a different sale');
  }
  const existingItems = await client.saleReturnItem.findMany({
    where: { saleReturnId: existing.id },
    orderBy: { id: 'asc' },
  });
  const sameText =
    normalizeText(existing.reason) === payload.reason &&
    normalizeText(existing.note) === payload.note;
  if (!itemsMatch(existingItems, payload.items) || !sameText) {
    throw httpError(409, 'A return with this idempotency key already exists with a different payload');
  }
  return readReturnWithItems(client, existing.id);
}

/**
 * Create a customer return of (part of) a sale inside one interactive
 * transaction (R1-R5).
 *
 * Refunds are computed in integer paisa from the line's NET price (line total
 * minus its share of the sale discount). The guarded conditional update on
 * SaleItem.returnedQuantity is the authority for the quantity limit, so two
 * concurrent returns can never over-return a line.
 *
 * @param {number} saleId - the sale being returned against.
 * @param {object} payload - { items: [{ saleItemId, quantity, restock }], reason?, note? }
 * @param {string} idempotencyKey - a stored return with the same key is
 *   replayed unchanged; a different sale or payload under the same key is a 409.
 * @param {number} [userId] - the user creating the return (audit only).
 */
export async function createSaleReturn(saleId, payload, idempotencyKey, userId) {
  const normalized = validatePayload(payload);
  const normalizedKey =
    idempotencyKey === undefined || idempotencyKey === null || idempotencyKey === ''
      ? undefined
      : String(idempotencyKey);

  try {
    return await prisma.$transaction(async (tx) => {
      // Idempotency: replay a stored return under the same key before doing
      // anything else, so a repeated request has no second side effect.
      if (normalizedKey) {
        const existing = await tx.saleReturn.findUnique({ where: { idempotencyKey: normalizedKey } });
        if (existing) {
          return replayExistingReturn(tx, existing, saleId, normalized);
        }
      }

      const sale = await tx.sale.findUnique({
        where: { id: Number(saleId) },
        include: { items: { orderBy: { id: 'asc' } } },
      });
      if (!sale) {
        throw httpError(404, 'Sale not found');
      }

      const saleItemById = new Map(sale.items.map((item) => [item.id, item]));
      const indexById = new Map(sale.items.map((item, index) => [item.id, index]));

      // Optimistic pre-check. The guarded update below is the real authority.
      for (const item of normalized.items) {
        const line = saleItemById.get(item.saleItemId);
        if (!line) {
          throw httpError(404, 'Sale item not found');
        }
        const remaining = Number(line.quantity) - Number(line.returnedQuantity);
        if (item.quantity > remaining) {
          throw httpError(409, 'return exceeds the quantity still returnable for this sale line');
        }
      }

      // Discount allocation per line (same algorithm as report.service.js).
      const discountPaisa = paisa(sale.discount);
      const lineTotalsPaisa = sale.items.map((it) => paisa(it.total));
      const allocatedDiscounts = allocateDiscounts(lineTotalsPaisa, discountPaisa);

      const refundMethod = sale.paymentMethod === 'KHATA' ? 'KHATA' : 'CASH';
      let totalRefundPaisa = 0;
      const returnItemsData = [];
      const restockLines = [];

      for (const item of canonicalItems(normalized.items)) {
        const line = saleItemById.get(item.saleItemId);
        const index = indexById.get(line.id);
        const netLinePaisa = paisa(line.total) - allocatedDiscounts[index];

        // Guarded conditional update: only claim the units if the line still
        // has exactly the quantity we read. A concurrent return therefore
        // makes exactly one request win.
        const guarded = await tx.saleItem.updateMany({
          where: { id: line.id, returnedQuantity: line.returnedQuantity },
          data: { returnedQuantity: { increment: item.quantity } },
        });
        if (guarded.count !== 1) {
          throw httpError(409, 'the sale line was concurrently returned; please retry');
        }

        // Read the already-refunded amount AFTER the units were claimed, so
        // the refund is based on a quantity this transaction owns.
        const already = await tx.saleReturnItem.aggregate({
          where: { saleItemId: line.id },
          _sum: { refundAmount: true },
        });
        const alreadyRefundedPaisa = paisa(already._sum.refundAmount);

        const newReturnedQuantity = Number(line.returnedQuantity) + item.quantity;
        let refundPaisa;
        if (newReturnedQuantity === Number(line.quantity)) {
          // The line is fully returned: take the exact remainder so all
          // refunds of the line add up exactly to its net amount.
          refundPaisa = netLinePaisa - alreadyRefundedPaisa;
        } else {
          // The cumulative entitlement after this return is the rounded
          // proportional share of the units returned so far. Subtracting what
          // was already refunded keeps the running total from ever exceeding
          // the net line amount (rounding each partial independently can).
          const entitledPaisa = Math.round(
            (netLinePaisa * newReturnedQuantity) / Number(line.quantity),
          );
          refundPaisa = entitledPaisa - alreadyRefundedPaisa;
        }
        if (refundPaisa < 0) refundPaisa = 0;

        // A manual sale line (no product) can be refunded but never restocked.
        const restock = item.restock && line.productId !== null && line.productId !== undefined;

        totalRefundPaisa += refundPaisa;
        returnItemsData.push({
          saleItemId: line.id,
          productId: line.productId,
          quantity: item.quantity,
          refundAmount: fromPaisa(refundPaisa),
          unitCost: line.unitCost,
          restock,
        });

        if (restock) {
          restockLines.push({
            productId: line.productId,
            quantity: item.quantity,
            unitCost: line.unitCost,
          });
        }
      }

      let saleReturn;
      try {
        saleReturn = await tx.saleReturn.create({
          data: {
            saleId: Number(saleId),
            customerId: sale.paymentMethod === 'KHATA' ? sale.customerId : null,
            refundMethod,
            total: fromPaisa(totalRefundPaisa),
            reason: normalized.reason,
            note: normalized.note,
            ...(normalizedKey ? { idempotencyKey: normalizedKey } : {}),
          },
        });
      } catch (err) {
        if (err?.code === 'P2002' && normalizedKey) {
          // A concurrent request with the same key won the unique-constraint
          // race. Roll this transaction back and replay the winner outside.
          throw new DuplicateReturnError(normalizedKey);
        }
        throw err;
      }

      if (returnItemsData.length > 0) {
        await tx.saleReturnItem.createMany({
          data: returnItemsData.map((data) => ({ saleReturnId: saleReturn.id, ...data })),
        });
      }

      for (const line of restockLines) {
        await tx.stockAdjust.create({
          data: {
            productId: line.productId,
            delta: line.quantity,
            reason: 'RETURN',
            unitCost: line.unitCost,
          },
        });
        await tx.product.update({
          where: { id: line.productId },
          data: { stock: { increment: line.quantity } },
        });
      }

      // KHATA returns reduce the customer's balance through a RETURN ledger
      // entry. The balance may go negative (the app treats that as advance).
      // recognizedAmount is raised only up to the sale total, so it can never
      // exceed the sale; any excess refund becomes a negative (advance)
      // balance. PaymentAllocation is left untouched: a return is not a
      // payment, and the per-sale outstanding (total - recognizedAmount)
      // stays consistent with the customer balance for the settled portion.
      if (sale.paymentMethod === 'KHATA') {
        const customerId = sale.customerId;
        if (!customerId) {
          throw httpError(500, 'KHATA sale has no customer');
        }

        await tx.khataTransaction.create({
          data: {
            customerId,
            type: 'RETURN',
            amount: fromPaisa(totalRefundPaisa),
            description: `Return for invoice ${sale.invoiceNo}`,
            saleId: Number(saleId),
          },
        });

        const customer = await tx.customer.findUnique({ where: { id: customerId } });
        if (!customer) throw httpError(404, 'Customer not found');

        // Guarded, rounded balance update. The expected balance makes a
        // concurrent balance change fail with 409 instead of being lost.
        const decremented = await tx.customer.updateMany({
          where: { id: customerId, balance: customer.balance },
          data: { balance: { decrement: fromPaisa(totalRefundPaisa) } },
        });
        if (decremented.count !== 1) {
          throw httpError(409, 'customer balance changed, please retry');
        }
        await tx.$executeRaw`
          UPDATE "Customer"
          SET "balance" = ROUND("balance", 2)
          WHERE "id" = ${customerId}
        `;

        const totalPaisa = paisa(sale.total);
        const recognizedPaisa = paisa(sale.recognizedAmount);
        const duePaisa = Math.max(0, totalPaisa - recognizedPaisa);
        const creditPaisa = Math.min(totalRefundPaisa, duePaisa);
        if (creditPaisa > 0) {
          const updatedSale = await tx.sale.updateMany({
            where: { id: Number(saleId), recognizedAmount: sale.recognizedAmount },
            data: { recognizedAmount: fromPaisa(recognizedPaisa + creditPaisa) },
          });
          if (updatedSale.count !== 1) {
            throw httpError(409, 'sale recognition changed, please retry');
          }
        }
      }

      return readReturnWithItems(tx, saleReturn.id);
    }, { timeout: 15000 });
  } catch (err) {
    if (err instanceof DuplicateReturnError) {
      // The winning request has committed the return. Replay it unchanged.
      const existing = await prisma.saleReturn.findUnique({
        where: { idempotencyKey: err.idempotencyKey },
      });
      if (existing) {
        return replayExistingReturn(prisma, existing, saleId, normalized);
      }
      throw err;
    }
    if (err?.code === 'P2002' && normalizedKey) {
      const existing = await prisma.saleReturn.findUnique({
        where: { idempotencyKey: normalizedKey },
      });
      if (existing) {
        return replayExistingReturn(prisma, existing, saleId, normalized);
      }
    }
    if (err && err.expose) {
      throw err;
    }
    if (isWriteConflict(err)) {
      throw httpError(409, 'the sale was modified concurrently; please retry');
    }
    try {
      mapPrismaError(err, { entity: 'Sale return' });
    } catch (mapped) {
      throw mapped;
    }
    throw httpError(500, 'Internal server error');
  }
}

async function readReturnWithItems(tx, saleReturnId) {
  const saleReturn = await tx.saleReturn.findUnique({
    where: { id: saleReturnId },
    include: {
      items: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          saleItemId: true,
          productId: true,
          quantity: true,
          refundAmount: true,
          unitCost: true,
          restock: true,
        },
      },
    },
  });
  if (!saleReturn) throw httpError(500, 'return could not be read back');
  return saleReturn;
}

/** Fetch one return with its items by id. */
export async function getReturnById(id) {
  return readReturnWithItems(prisma, id);
}

/** All returns of a sale, newest first. */
export async function getReturnsForSale(saleId) {
  const sale = await prisma.sale.findUnique({ where: { id: Number(saleId) } });
  if (!sale) throw httpError(404, 'Sale not found');
  return prisma.saleReturn.findMany({
    where: { saleId: Number(saleId) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      items: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          saleItemId: true,
          productId: true,
          quantity: true,
          refundAmount: true,
          unitCost: true,
          restock: true,
        },
      },
    },
  });
}

/** Returns created within [from, to] in the shop timezone. */
export async function listReturns({ from, to }) {
  const timezone = await getShopTimezone(prisma);
  const gte = startOfDayShop(from, timezone);
  const lte = endOfDayShop(to, timezone);
  return prisma.saleReturn.findMany({
    where: { createdAt: { gte, lte } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      items: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          saleItemId: true,
          productId: true,
          quantity: true,
          refundAmount: true,
          unitCost: true,
          restock: true,
        },
      },
    },
  });
}

export default {
  createSaleReturn,
  getReturnById,
  getReturnsForSale,
  listReturns,
};
