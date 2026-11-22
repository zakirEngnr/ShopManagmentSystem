import { prisma } from '../db/prisma.js';
import { httpError } from '../utils/prismaErrors.js';
import { isValidTimezone } from '../utils/shopTime.js';

const DEFAULT_TIMEZONE = 'Asia/Karachi';

export async function getSetting(key) {
  const row = await prisma.setting.findUnique({ where: { key } });
  return row ? row.value : null;
}

export async function setSetting(key, value) {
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