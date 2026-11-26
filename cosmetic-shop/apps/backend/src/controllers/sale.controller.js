import { parse, parseId } from '../middleware/validate.js';
import { createSaleSchema, saleListQuerySchema } from '../schemas/sale.schema.js';
import { createSale, listSales, getSaleById } from '../services/sale.service.js';
import { extractIdempotencyKey } from '../utils/idempotency.js';

export async function list(req, res, next) {
  try {
    const query = parse(saleListQuerySchema, req.query);
    const result = await listSales(query);
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
}

export async function detail(req, res, next) {
  try {
    const id = parseId(req.params);
    const sale = await getSaleById(id);
    res.json({ ok: true, sale });
  } catch (err) {
    next(err);
  }
}

export async function create(req, res, next) {
  try {
    const data = parse(createSaleSchema, req.body);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    if (idempotencyKey instanceof Error) throw idempotencyKey;
    const sale = await createSale(req.user.userId, data, idempotencyKey);
    res.status(201).json({ ok: true, sale, saleItems: sale.items || [] });
  } catch (err) {
    next(err);
  }
}

export default { list, detail, create };