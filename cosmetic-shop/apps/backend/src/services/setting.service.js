import { prisma } from '../db/prisma.js';
import { httpError } from '../utils/prismaErrors.js';
import { isValidTimezone } from '../utils/shopTime.js';
import { parse } from '../middleware/validate.js';
import { SHOP_PROFILE_DEFAULTS, shopProfileSchema } from '../schemas/setting.schema.js';

const DEFAULT_TIMEZONE = 'Asia/Karachi';

// Allowlist of setting keys the application reads or writes.
// Unknown keys are rejected (400) so callers cannot probe or store arbitrary
// data through the generic endpoints. Keys that hold secret material must
// never appear here; they are managed through their own dedicated endpoints.
export const ALLOWED_SETTING_KEYS = Object.freeze(['timezone', 'shopProfile']);

export function isAllowedSettingKey(key) {
  return ALLOWED_SETTING_KEYS.includes(key);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate the value of a key and return the string stored in the Setting
 * table. Validation is PER KEY: "timezone" is an IANA name, "shopProfile" is
 * a JSON object with a fixed shape (unknown fields, wrong types and over-long
 * strings are rejected with a 400 by `parse`).
 */
function serializeSettingValue(key, value) {
  if (key === 'timezone') {
    const timezone = String(value ?? '').trim();
    if (!isValidTimezone(timezone)) throw httpError(400, 'Invalid timezone');
    return timezone;
  }
  if (key === 'shopProfile') {
    if (!isPlainObject(value)) throw httpError(400, 'Invalid shop profile');
    return JSON.stringify(parse(shopProfileSchema, value));
  }
  throw httpError(400, `Unknown setting key: ${key}`);
}

/**
 * Turn the stored string back into the value of the key.
 *
 * The shop profile is always returned as a complete object: a value saved
 * before a field existed is merged over the defaults, and an unreadable or
 * invalid stored value falls back to the defaults instead of breaking the
 * settings page.
 */
function deserializeSettingValue(key, raw) {
  if (key === 'shopProfile') {
    if (raw === null || raw === undefined || raw === '') return { ...SHOP_PROFILE_DEFAULTS };
    let stored;
    try {
      stored = JSON.parse(raw);
    } catch {
      return { ...SHOP_PROFILE_DEFAULTS };
    }
    if (!isPlainObject(stored)) return { ...SHOP_PROFILE_DEFAULTS };
    const merged = { ...SHOP_PROFILE_DEFAULTS, ...stored };
    const parsed = shopProfileSchema.safeParse(merged);
    return parsed.success ? parsed.data : { ...SHOP_PROFILE_DEFAULTS };
  }
  return raw === undefined ? null : raw;
}

export async function getSetting(key) {
  if (!isAllowedSettingKey(key)) {
    throw httpError(400, `Unknown setting key: ${key}`);
  }
  const row = await prisma.setting.findUnique({ where: { key } });
  return deserializeSettingValue(key, row ? row.value : null);
}

export async function setSetting(key, value) {
  if (!isAllowedSettingKey(key)) {
    throw httpError(400, `Unknown setting key: ${key}`);
  }
  const serialized = serializeSettingValue(key, value);
  const row = await prisma.setting.upsert({
    where: { key },
    create: { key, value: serialized },
    update: { value: serialized },
  });
  return deserializeSettingValue(key, row.value);
}

export async function getTimezone() {
  const value = await getSetting('timezone');
  if (value && isValidTimezone(value)) return value;
  return DEFAULT_TIMEZONE;
}

export default { getSetting, setSetting, getTimezone };