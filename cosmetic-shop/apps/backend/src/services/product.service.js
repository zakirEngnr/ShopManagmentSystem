import { prisma } from '../db/prisma.js';
import { mapPrismaError, httpError } from '../utils/prismaErrors.js';
import {
  parseRequestMoney,
  serializeIndividualPaisa,
  toHttpMoneyError,
} from '../utils/moneyBoundary.js';
import { saveImage, deleteImageFileSilent, imageUrlToFilename } from './upload.service.js';

/**
 * Product service — Prisma wrapper following category/brand conventions.
 * - Unique sku/barcode -> 409, missing record -> 404, FK conflict -> 409.
 * - Never echoes submitted values; fixed entity messages only.
 * - Stock is create-only here: creation accepts an optional initial stock;
 *   no update path modifies stock (stock module owns adjustments).
 * - Delete is guarded + atomic: referenced products (sale items or stock
 *   history) cannot be removed; concurrent references surface as 409.
 */

function toExpiry(value) {
  if (value === undefined || value === null) return value;
  return new Date(value);
}

function toCreateData(data) {
  const out = { ...data };
  if (out.brandId === undefined) delete out.brandId;
  if (out.expiryDate !== undefined) out.expiryDate = toExpiry(out.expiryDate);
  return out;
}

function toUpdateData(data) {
  const out = { ...data };
  if (out.expiryDate !== undefined) out.expiryDate = toExpiry(out.expiryDate);
  return out;
}

/* ------------------------------------------------------------------ */
/* Money boundary (Task 2C.7.2)                                        */
/* ------------------------------------------------------------------ */
// The database stores costPrice/sellPrice as BigInt paisa. Requests carry
// decimal rupee Numbers (preserved API contract). MoneyValidationError is the
// only error mapped to 400; anything else passes through unchanged.

/** Decimal rupees (request) -> BigInt paisa, mapping a money error to 400. */
function toPaisaBoundary(value) {
  try {
    return parseRequestMoney(value);
  } catch (err) {
    const mapped = toHttpMoneyError(err);
    throw mapped ?? err;
  }
}

/** Convert the monetary request fields (present keys only) to BigInt paisa. */
function convertProductMoney(data) {
  const out = { ...data };
  if (out.costPrice !== undefined) out.costPrice = toPaisaBoundary(out.costPrice);
  if (out.sellPrice !== undefined) out.sellPrice = toPaisaBoundary(out.sellPrice);
  return out;
}

/** BigInt paisa (Prisma) -> decimal rupee Number for the API response. */
function serializeProductMoney(value) {
  return value === null || value === undefined ? null : serializeIndividualPaisa(value);
}

/** Copy a product row, serializing its monetary fields to decimal rupees. */
function serializeProduct(row) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  if ('costPrice' in out) out.costPrice = serializeProductMoney(out.costPrice);
  if ('sellPrice' in out) out.sellPrice = serializeProductMoney(out.sellPrice);
  return out;
}

async function assertCategoryExists(categoryId, db = prisma) {
  const row = await db.category.findUnique({ where: { id: categoryId } });
  if (!row) throw httpError(404, 'Category not found');
}

async function assertBrandExists(brandId, db = prisma) {
  if (brandId === null || brandId === undefined) return;
  const row = await db.brand.findUnique({ where: { id: brandId } });
  if (!row) throw httpError(404, 'Brand not found');
}
export async function listProducts(query) {
  const { page, limit, sortBy, sortOrder, search, categoryId, brandId, type } = query;
  const where = {};
  if (search) {
    where.OR = [{ name: { contains: search } }, { sku: { contains: search } }];
    if (search.length <= 40) where.OR.push({ barcode: { contains: search } });
  }
  if (categoryId !== undefined) where.categoryId = categoryId;
  if (brandId !== undefined) where.brandId = brandId;
  if (type !== undefined) where.type = type;
  // Deterministic ordering: requested field + id as stable secondary sort.
  const orderBy = [{ [sortBy]: sortOrder }, { id: sortOrder }];
  const skip = (page - 1) * limit;
  const [total, items] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({ where, orderBy, take: limit, skip }),
  ]);
  return { items: items.map(serializeProduct), total, page, limit };
}

export async function getProductById(id) {
  const row = await prisma.product.findUnique({ where: { id } });
  if (!row) throw httpError(404, 'Product not found');
  return serializeProduct(row);
}

/**
 * The fields of the barcode lookup.
 *
 * `costPrice` is deliberately NOT part of them: the barcode lookup exists
 * for the POS, which needs the selling price, the stock and the identity of
 * the product, never the purchase cost. The purchase cost is not needed to
 * ring up a sale and must not leak through a scanning endpoint.
 */
const BARCODE_LOOKUP_SELECT = Object.freeze({
  id: true,
  sku: true,
  barcode: true,
  name: true,
  type: true,
  sellPrice: true,
  stock: true,
  lowStockAt: true,
  expiryDate: true,
  imageUrl: true,
  categoryId: true,
  brandId: true,
  createdAt: true,
  updatedAt: true,
});

/**
 * Find a product by its EXACT barcode.
 *
 * `Product.barcode` carries a UNIQUE index, so this is a single indexed
 * lookup - no scan, no ambiguity. The comparison is exact (SQLite compares
 * TEXT with `=`, which is case sensitive and whitespace sensitive), so
 * "123" never matches "123 " and "ABC" never matches "abc".
 *
 * @param {string} barcode - The scanned barcode (already trimmed).
 * @returns {Promise<object>} The product, without its cost price.
 * @throws 404 when no product carries that barcode.
 */
export async function getProductByBarcode(barcode) {
  const normalized = String(barcode ?? '').trim();
  if (!normalized) throw httpError(400, 'Barcode is required');

  const row = await prisma.product.findUnique({
    where: { barcode: normalized },
    select: { ...BARCODE_LOOKUP_SELECT },
  });
  if (!row) throw httpError(404, 'Product not found');
  return serializeProduct(row);
}

export async function createProduct(data, tx = prisma) {
  // Convert rupee request money to BigInt paisa BEFORE any persistence.
  const paid = convertProductMoney(data);
  await assertCategoryExists(paid.categoryId, tx);
  await assertBrandExists(paid.brandId, tx);
  try {
    const created = await tx.product.create({ data: toCreateData(paid) });
    return serializeProduct(created);
  } catch (err) {
    // A category/brand deleted between check and write surfaces as P2003.
    if (err && err.code === 'P2003') throw httpError(409, 'Product references missing records');
    mapPrismaError(err, { entity: 'Product' });
  }
}

export async function updateProduct(id, data) {
  // Convert only the monetary fields that are present (partial update).
  const paid = convertProductMoney(data);
  if (paid.categoryId !== undefined) await assertCategoryExists(paid.categoryId);
  if (paid.brandId !== undefined) await assertBrandExists(paid.brandId);
  try {
    const updated = await prisma.product.update({ where: { id }, data: toUpdateData(paid) });
    return serializeProduct(updated);
  } catch (err) {
    if (err && err.code === 'P2003') throw httpError(409, 'Product references missing records');
    mapPrismaError(err, { entity: 'Product' });
  }
}

export async function deleteProduct(id) {
  // Guarded delete: pre-checks give clean 404/409, and any reference created
  // concurrently (sale item or stock adjust, both RESTRICT) fails the delete
  // with P2003 -> 409. Nothing is cascaded — sales/stock history stay.
  // A 404 or 409 leaves the image file alone.
  const existing = await prisma.product.findUnique({ where: { id } });
  if (!existing) throw httpError(404, 'Product not found');
  const refs = await Promise.all([
    prisma.saleItem.count({ where: { productId: id } }),
    prisma.stockAdjust.count({ where: { productId: id } }),
  ]);
  if (refs[0] > 0 || refs[1] > 0) throw httpError(409, 'Product is referenced by other records');
  const imageUrl = existing.imageUrl;
  try {
    await prisma.product.delete({ where: { id } });
  } catch (err) {
    mapPrismaError(err, { entity: 'Product' });
  }
  // The DB delete succeeded: remove the image file only now.
  if (imageUrl) {
    const name = imageUrlToFilename(imageUrl);
    if (name) await deleteImageFileSilent(name);
  }
  return { deleted: true };
}

// Serialize image replacement per product inside this process. Interactive
// $transaction support is not relied upon: each product id gets a promise
// chain so concurrent replacements for the same product never interleave.
const replaceLocks = new Map();

async function withReplaceLock(id, task) {
  let previous = replaceLocks.get(id);
  if (!previous) previous = Promise.resolve();
  const next = previous.then(task).catch((err) => {
    throw err;
  });
  replaceLocks.set(id, next);
  try {
    return await next;
  } finally {
    if (replaceLocks.get(id) === next) replaceLocks.delete(id);
  }
}

/**
 * Replace the product image. Writes the new file first, then atomically
 * swaps imageUrl with updateMany CAS (compare-and-swap) retries; the old
 * file is removed only after a successful swap. Any failure after the new
 * file is written removes the new file and rethrows; the OLD image is
 * untouched. Interactive $transaction is not used.
 */
export async function replaceProductImage(id, { buffer, ext }) {
  return withReplaceLock(id, async () => {
    // (1) the product must exist BEFORE any disk write.
    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) throw httpError(404, 'Product not found');

    // (2) save the new image to disk under a server-generated name.
    const filename = saveImage(buffer, ext);
    const newImageUrl = '/uploads/' + filename;

    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      // Re-read the current imageUrl every attempt (CAS expected value).
      const row = await prisma.product.findUnique({ where: { id } });
      if (!row) {
        await deleteImageFileSilent(filename);
        throw httpError(404, 'Product not found');
      }
      try {
        const result = await prisma.product.updateMany({
          where: { id, imageUrl: row.imageUrl ?? null },
          data: { imageUrl: newImageUrl },
        });
        if (result.count === 1) {
          // (6) only after a successful swap, remove the old image file.
          const oldName = row.imageUrl ? imageUrlToFilename(row.imageUrl) : null;
          if (oldName) await deleteImageFileSilent(oldName);
          return serializeProduct(await prisma.product.findUnique({ where: { id } }));
        }
        // count 0: concurrent modification, retry with fresh current value.
      } catch (err) {
        lastErr = err;
      }
    }
    // (5) any failure after step 3: remove the new file, rethrow. OLD image
    // untouched. Three CAS misses -> 409.
    await deleteImageFileSilent(filename);
    if (lastErr) throw lastErr;
    throw httpError(409, 'Concurrent modification');
  });
}

export default {
  listProducts,
  getProductById,
  getProductByBarcode,
  createProduct,
  updateProduct,
  deleteProduct,
  replaceProductImage,
};


