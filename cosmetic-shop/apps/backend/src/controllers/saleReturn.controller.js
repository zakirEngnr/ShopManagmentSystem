import { prisma } from '../db/prisma.js';
import { parse, parseId } from '../middleware/validate.js';
import {
  createSaleReturn,
  getReturnsForSale,
  listReturns as listReturnsService,
} from '../services/saleReturn.service.js';
import { extractIdempotencyKey } from '../utils/idempotency.js';
import { httpError } from '../utils/prismaErrors.js';
import { returnCreateSchema, returnsListSchema } from '../schemas/saleReturn.schema.js';

export async function create(req, res, next) {
  try {
    const saleId = parseId(req.params);
    const data = parse(returnCreateSchema, req.body);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    if (idempotencyKey instanceof Error) throw idempotencyKey;
    if (!idempotencyKey) throw httpError(400, 'Idempotency-Key header is required');

    const saleReturn = await createSaleReturn(saleId, data, idempotencyKey, req.user?.userId);

    let balance = null;
    if (saleReturn.customerId !== null && saleReturn.customerId !== undefined) {
      const customer = await prisma.customer.findUnique({
        where: { id: saleReturn.customerId },
        select: { balance: true },
      });
      balance = customer ? Number(customer.balance || 0) : null;
    }

    res.status(201).json({ ok: true, saleReturn, items: saleReturn.items, balance });
  } catch (err) {
    next(err);
  }
}

export async function getForSale(req, res, next) {
  try {
    const saleId = parseId(req.params);
    const returns = await getReturnsForSale(saleId);
    res.json({ ok: true, returns });
  } catch (err) {
    next(err);
  }
}

export async function listReturns(req, res, next) {
  try {
    const data = parse(returnsListSchema, req.query);
    const returns = await listReturnsService(data);
    res.json({ ok: true, returns });
  } catch (err) {
    next(err);
  }
}

export default { create, getForSale, listReturns };
