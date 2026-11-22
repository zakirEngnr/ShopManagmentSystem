import { prisma } from '../db/prisma.js';
import { httpError } from '../utils/prismaErrors.js';
import { isValidTimezone } from '../utils/shopTime.js';

const DEFAULT_TIMEZONE = 'Asia/Karachi';

// Allowlist of setting keys the application reads or writes.
// Unknown keys are rejected (400) so callers cannot probe or store arbitrary
// data through the generic endpoints. Keys that hold secret material must
// never appear here; they are managed through their own dedicated endpoints.
export const ALLOWED_SETTING_KEYS = Object.freeze(['timezone']);

export function isAllowedSettingKey(key) {
  return ALLOWED_SETTING_KEYS.includes(key);
}

export async function getSetting(key) {
  if (!isAllowedSettingKey(key)) {
    throw httpError(400, `Unknown setting key: ${key}`);
  }
  const row = await prisma.setting.findUnique({ where: { key } });
  return row ? row.value : null;
}

export async function setSetting(key, value) {
  if (!isAllowedSettingKey(key)) {
    throw httpError(400, `Unknown setting key: ${key}`);
  }
  if (key === 'timezone' && !isValidTimezone(value)) {
    throw httpError(400, 'Invalid timezone');
  }
  const row = await prisma.setting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
  return row.value;
}

export async function getTimezone() {
  const value = await getSetting('timezone');
  if (value && isValidTimezone(value)) return value;
  return DEFAULT_TIMEZONE;
}

export default { getSetting, setSetting, getTimezone };