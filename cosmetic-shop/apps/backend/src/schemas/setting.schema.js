import { z } from 'zod';

/**
 * The shop profile stored under the "shopProfile" setting key.
 *
 * It is one JSON object so the whole profile is read and written in a single
 * request. Every field is required, unknown fields are rejected and the
 * strings are trimmed and length-limited. The receipt width is one of the two
 * layouts the owner chose (80 mm thermal roll by default, A4 optional).
 */
export const SHOP_PROFILE_DEFAULTS = Object.freeze({
  name: '',
  address: '',
  phone: '',
  footer: 'Thank you for shopping with us',
  receiptWidth: '80mm',
});

export const shopProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    address: z.string().trim().max(200),
    phone: z.string().trim().max(30),
    footer: z.string().trim().max(120),
    receiptWidth: z.enum(['80mm', 'a4']),
  })
  .strict();

/** True when the profile carries no shop identity (name, address or phone). */
export function isShopProfileEmpty(profile) {
  if (!profile || typeof profile !== 'object') return true;
  return (
    String(profile.name ?? '').trim() === '' &&
    String(profile.address ?? '').trim() === '' &&
    String(profile.phone ?? '').trim() === ''
  );
}

export default { SHOP_PROFILE_DEFAULTS, shopProfileSchema, isShopProfileEmpty };
