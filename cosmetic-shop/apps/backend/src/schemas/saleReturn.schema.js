import { z } from 'zod';

/** Strict ISO calendar date (YYYY-MM-DD); rejects non-calendar dates. */
const strictDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Invalid date' })
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const check = new Date(Date.UTC(year, month - 1, day));
    return (
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === day
    );
  }, { message: 'Invalid date' });

const returnItemSchema = z.object({
  saleItemId: z.number().int().positive(),
  quantity: z.number().int().positive(),
  restock: z.boolean(),
});

const returnItemsSchema = z
  .array(returnItemSchema)
  .min(1, 'items are required')
  .refine(
    (items) => new Set(items.map((item) => item.saleItemId)).size === items.length,
    { message: 'duplicate saleItemId' },
  );

export const returnCreateSchema = z.object({
  items: returnItemsSchema,
  reason: z.string().trim().max(200).nullish(),
  note: z.string().trim().max(500).nullish(),
});

/** Query parameters for GET /api/returns?from=&to= (inclusive, shop timezone). */
export const returnsListSchema = z
  .object({
    from: strictDate,
    to: strictDate,
  })
  .refine((data) => data.from <= data.to, {
    message: 'from must be before or equal to to',
    path: ['from'],
  });

export default { returnCreateSchema, returnsListSchema };
