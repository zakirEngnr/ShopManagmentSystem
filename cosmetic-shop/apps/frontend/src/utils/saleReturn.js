/**
 * Sale-return preview helpers.
 *
 * The backend allocates the sale-level discount over the line totals in
 * integer paisa and refunds the rounded proportional share of the net line
 * amount. This module mirrors that calculation so the return screen can show
 * the exact net unit price and a live refund preview.
 */

export function toPaisa(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.round(numeric * 100);
}

export function fromPaisa(paisa) {
  return Number(paisa || 0) / 100;
}

/** Allocate a whole-sale discount over the line totals (same as backend). */
export function allocateDiscounts(lineTotalsPaisa, discountPaisa) {
  const allocated = new Array(lineTotalsPaisa.length).fill(0);
  const totalLinePaisa = lineTotalsPaisa.reduce((sum, value) => sum + value, 0);
  const discount = Math.max(0, Number(discountPaisa) || 0);

  if (totalLinePaisa > 0 && discount > 0) {
    const exact = lineTotalsPaisa.map((line) => (line * discount) / totalLinePaisa);
    const floors = exact.map((value) => Math.floor(value));
    const remainder = discount - floors.reduce((sum, value) => sum + value, 0);
    const order = exact
      .map((value, index) => ({ index, fraction: value - floors[index] }))
      .sort((a, b) => b.fraction - a.fraction);

    for (let i = 0; i < remainder; i += 1) {
      floors[order[i % order.length].index] += 1;
    }
    for (let i = 0; i < lineTotalsPaisa.length; i += 1) {
      allocated[i] = floors[i];
    }
  }

  return allocated;
}

function sumRefundsBySaleItem(returns) {
  const bySaleItem = new Map();
  for (const saleReturn of Array.isArray(returns) ? returns : []) {
    for (const item of Array.isArray(saleReturn?.items) ? saleReturn.items : []) {
      const id = Number(item.saleItemId);
      bySaleItem.set(id, (bySaleItem.get(id) || 0) + toPaisa(item.refundAmount));
    }
  }
  return bySaleItem;
}

/**
 * Build the return preview for a sale.
 *
 * @param {object|null} sale - The sale with its items.
 * @param {object[]} returns - Returns already made against the sale.
 * @param {object} selectedQuantities - Map of saleItemId -> requested quantity.
 * @returns {{lines: object[], totalRefundPaisa: number, totalRefund: number}}
 */
export function buildSaleReturnPreview(sale, returns, selectedQuantities = {}) {
  const items = Array.isArray(sale?.items) ? sale.items : [];
  const lineTotalsPaisa = items.map((item) => {
    const total = item.total != null
      ? item.total
      : Number(item.unitPrice || 0) * Number(item.quantity || 0);
    return toPaisa(total);
  });
  const allocatedDiscounts = allocateDiscounts(lineTotalsPaisa, toPaisa(sale?.discount));
  const alreadyRefundedBySaleItem = sumRefundsBySaleItem(returns);

  let totalRefundPaisa = 0;
  const lines = items.map((item, index) => {
    const sold = Math.max(0, Math.trunc(Number(item.quantity) || 0));
    const returned = Math.min(sold, Math.max(0, Math.trunc(Number(item.returnedQuantity) || 0)));
    const remaining = Math.max(0, sold - returned);
    const netLinePaisa = Math.max(0, lineTotalsPaisa[index] - allocatedDiscounts[index]);
    const alreadyRefundedPaisa = alreadyRefundedBySaleItem.get(Number(item.id)) || 0;

    const rawRequested = Math.trunc(Number(selectedQuantities?.[item.id]) || 0);
    const requested = Math.min(remaining, Math.max(0, rawRequested));

    let refundPaisa = 0;
    if (requested > 0 && sold > 0) {
      const newReturnedQuantity = returned + requested;
      if (newReturnedQuantity >= sold) {
        refundPaisa = Math.max(0, netLinePaisa - alreadyRefundedPaisa);
      } else {
        const entitledPaisa = Math.round((netLinePaisa * newReturnedQuantity) / sold);
        refundPaisa = Math.max(0, entitledPaisa - alreadyRefundedPaisa);
      }
    }

    totalRefundPaisa += refundPaisa;

    return {
      ...item,
      sold,
      returned,
      remaining,
      netLinePaisa,
      netLineTotal: fromPaisa(netLinePaisa),
      netUnitPrice: sold > 0 ? fromPaisa(netLinePaisa) / sold : 0,
      alreadyRefundedPaisa,
      requested,
      refundPaisa,
      refundAmount: fromPaisa(refundPaisa),
    };
  });

  return {
    lines,
    totalRefundPaisa,
    totalRefund: fromPaisa(totalRefundPaisa),
  };
}

export default { toPaisa, fromPaisa, allocateDiscounts, buildSaleReturnPreview };
