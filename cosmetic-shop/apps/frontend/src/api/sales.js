import client from './client.js';
import { requireIdempotencyKey, notSentError } from '../utils/idempotency.js';

/**
 * Create a sale.
 *
 * The body is put on the wire UNCHANGED. The caller stores the body with the
 * idempotency key before sending it, so a replay of an ambiguous request
 * sends byte for byte the request that may already have been committed.
 *
 * @param {object} saleData - The sale payload. It is sent unchanged.
 * @param {string} idempotencyKey - Key of this logical submission. A retry of
 *   the same submission must reuse the same key so the backend returns the
 *   original sale instead of creating a second one.
 */
export async function createSale(saleData, idempotencyKey) {
  const key = requireIdempotencyKey(idempotencyKey, 'POST /sales');
  const res = await client.post('/sales', saleData, { headers: { 'Idempotency-Key': key } });
  const body = res.data;

  if (!body || body.ok !== true || !body.sale || typeof body.sale !== 'object') {
    // The server answered 2xx, so the sale was committed. The frontend must
    // treat this as an unknown outcome, not as a failure.
    throw new Error('Invalid sale response from server.');
  }

  return body.sale;
}

/**
 * Fetch a page of the sales history.
 *
 * @param {object} [params]
 * @param {number} [params.page=1]
 * @param {number} [params.limit=50]
 * @param {string} [params.from] - YYYY-MM-DD in the shop timezone.
 * @param {string} [params.to] - YYYY-MM-DD in the shop timezone.
 * @param {string} [params.invoiceNo] - Partial invoice-number search.
 * @returns {Promise<{sales: object[], total: number, page: number, limit: number}>}
 */
export async function fetchSales({ page = 1, limit = 50, from, to, invoiceNo } = {}) {
  const params = new URLSearchParams();
  params.append('page', String(page));
  params.append('limit', String(limit));
  if (from) params.append('from', String(from));
  if (to) params.append('to', String(to));
  if (invoiceNo != null && String(invoiceNo).trim() !== '') {
    params.append('invoiceNo', String(invoiceNo).trim());
  }

  const res = await client.get(`/sales?${params.toString()}`);
  const body = res.data;

  if (
    !body ||
    body.ok !== true ||
    !Array.isArray(body.sales) ||
    !Number.isInteger(body.total) ||
    !Number.isInteger(body.page) ||
    !Number.isInteger(body.limit)
  ) {
    throw new Error('Invalid sales response from server.');
  }

  return { sales: body.sales, total: body.total, page: body.page, limit: body.limit };
}

/** Fetch one sale with its items and customer. */
export async function fetchSale(id) {
  const saleId = Number(id);
  if (!Number.isInteger(saleId) || saleId < 1) throw new Error('Sale id is required to fetch a sale.');

  const res = await client.get(`/sales/${saleId}`);
  const body = res.data;

  if (!body || body.ok !== true || !body.sale || typeof body.sale !== 'object') {
    throw new Error('Invalid sale detail response from server.');
  }

  return body.sale;
}

/** Fetch the returns already made against a sale, newest first. */
export async function fetchSaleReturns(id) {
  const saleId = Number(id);
  if (!Number.isInteger(saleId) || saleId < 1) throw new Error('Sale id is required to fetch returns.');

  const res = await client.get(`/sales/${saleId}/returns`);
  const body = res.data;

  if (!body || body.ok !== true || !Array.isArray(body.returns)) {
    throw new Error('Invalid sale returns response from server.');
  }

  return body.returns;
}

/**
 * Build the request body of a sale return from the form state.
 *
 * The result is the EXACT body that is sent. The caller stores it with the
 * idempotency key, so a replay sends the same body instead of rebuilding it
 * from a form that may have been edited.
 */
export function buildSaleReturnPayload({ items, reason, note } = {}) {
  const cleanedItems = (Array.isArray(items) ? items : [])
    .filter((item) => Number(item?.quantity) > 0)
    .map((item) => ({
      saleItemId: Number(item.saleItemId),
      quantity: Number(item.quantity),
      restock: Boolean(item.restock),
    }));

  return {
    items: cleanedItems,
    reason: reason != null && String(reason).trim() !== '' ? String(reason).trim() : null,
    note: note != null && String(note).trim() !== '' ? String(note).trim() : null,
  };
}

/**
 * Record a return against a sale.
 *
 * The body is put on the wire UNCHANGED, so a replay of an ambiguous request
 * sends byte for byte the request that may already have been committed.
 */
export async function createSaleReturn(id, payload, idempotencyKey) {
  const saleId = Number(id);
  if (!Number.isInteger(saleId) || saleId < 1) {
    throw notSentError('Sale id is required to record the return.');
  }
  const key = requireIdempotencyKey(idempotencyKey, 'POST /sales/:id/returns');

  const res = await client.post(`/sales/${saleId}/returns`, payload, {
    headers: { 'Idempotency-Key': key },
  });
  const body = res.data;

  if (
    !body ||
    body.ok !== true ||
    !body.saleReturn ||
    typeof body.saleReturn !== 'object' ||
    !Array.isArray(body.items) ||
    (body.balance !== null && typeof body.balance !== 'number')
  ) {
    throw new Error('Invalid sale return response from server.');
  }

  return body;
}
