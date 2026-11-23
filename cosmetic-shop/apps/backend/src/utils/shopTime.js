// Shared shop-timezone helpers.
//
// A "report day" is a day in the shop's timezone (default Asia/Karachi).
// These helpers convert between UTC instants and local calendar dates using
// only Intl/Date (no new dependency). DST is handled by Intl.DateTimeFormat.
//
// All boundaries are returned as UTC instants (Date objects) so they can be
// used directly in Prisma/SQL queries.

const DEFAULT_TIMEZONE = 'Asia/Karachi';

/**
 * Validate a timezone string. Returns true if it's a valid IANA timezone.
 */
export function isValidTimezone(tz) {
  if (typeof tz !== 'string' || tz.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Get the configured shop timezone from the Setting table.
 * Defaults to Asia/Karachi if not set.
 */
export async function getShopTimezone(prisma) {
  try {
    const setting = await prisma.setting.findUnique({ where: { key: 'timezone' } });
    if (setting && setting.value && isValidTimezone(setting.value)) {
      return setting.value;
    }
  } catch {
    // Setting table may not be available; fall back to default.
  }
  return DEFAULT_TIMEZONE;
}

/**
 * Format a UTC instant as a YYYY-MM-DD date string in the given timezone.
 */
export function zonedDateString(date, tz = DEFAULT_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date(date));
}

/**
 * Start of a local day in the given timezone, as a UTC instant.
 * @param {string} dateStr - YYYY-MM-DD in the shop timezone
 * @param {string} tz - IANA timezone
 */
export function startOfDayShop(dateStr, tz = DEFAULT_TIMEZONE) {
  const [year, month, day] = dateStr.split('-').map(Number);
  // Local midnight wall-clock of the given calendar date, expressed as if it
  // were UTC. The real UTC instant is this value PLUS the zone offset.
  const localMidnightMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  let utcMs = localMidnightMs;
  for (let i = 0; i < 3; i++) {
    const offset = getTimezoneOffsetMs(new Date(utcMs), tz);
    const newUtcMs = localMidnightMs + offset;
    if (newUtcMs === utcMs) break;
    utcMs = newUtcMs;
  }
  return new Date(utcMs);
}

/**
 * End of a local day in the given timezone, as a UTC instant.
 */
export function endOfDayShop(dateStr, tz = DEFAULT_TIMEZONE) {
  const [year, month, day] = dateStr.split('-').map(Number);
  const localEndMs = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  let utcMs = localEndMs;
  for (let i = 0; i < 3; i++) {
    const offset = getTimezoneOffsetMs(new Date(utcMs), tz);
    const newUtcMs = localEndMs + offset;
    if (newUtcMs === utcMs) break;
    utcMs = newUtcMs;
  }
  return new Date(utcMs);
}

/**
 * Start of a local month in the given timezone, as a UTC instant.
 */
export function startOfMonthShop(year, month, tz = DEFAULT_TIMEZONE) {
  const dateStr = `${year}-${String(month).padStart(2, '0')}-01`;
  return startOfDayShop(dateStr, tz);
}

/**
 * End of a local month in the given timezone, as a UTC instant.
 */
export function endOfMonthShop(year, month, tz = DEFAULT_TIMEZONE) {
  // Last day of the month.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return endOfDayShop(dateStr, tz);
}

/**
 * Get the timezone offset in milliseconds for a given UTC instant and timezone.
 * Returns (UTC - local) in ms, i.e. the amount to subtract from a local
 * wall-clock time to get UTC.
 */
/**
 * Normalise the hour reported by Intl to the 0-23 range.
 *
 * Some ICU versions (notably on Node 20) report local midnight as "24"
 * instead of "00" even when `hour12: false` is requested. Parsing
 * "YYYY-MM-DDT24:00:00Z" with `Date` treats it as the END of the day, which
 * shifts the computed timezone offset by 24 hours and moves a day boundary
 * one calendar day into the past. Requesting `hourCycle: 'h23'` should
 * prevent that, but the normalisation keeps the boundary correct even when
 * the ICU data still reports 24.
 *
 * @param {string|number} hour - The hour part, e.g. "24" or "00".
 * @returns {string} The hour padded to two digits in the 0-23 range.
 */
export function normalizeHour24(hour) {
  const numeric = Number(hour);
  if (!Number.isFinite(numeric)) return String(hour).padStart(2, '0');
  const normalized = numeric === 24 ? 0 : numeric;
  return String(normalized).padStart(2, '0');
}

function getTimezoneOffsetMs(utcDate, tz) {
  // Truncate to seconds to avoid millisecond loss in Intl formatting.
  const truncated = new Date(Math.floor(utcDate.getTime() / 1000) * 1000);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    // h23 guarantees midnight is "00", never "24"; normalizeHour24 guards
    // against ICU data that ignores it.
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(truncated);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const localStr = `${get('year')}-${get('month')}-${get('day')}T${normalizeHour24(get('hour'))}:${get('minute')}:${get('second')}`;
  const localAsUtc = new Date(localStr + 'Z');
  // The offset is a whole number of minutes; milliseconds are always 0.
  return truncated.getTime() - localAsUtc.getTime();
}

/**
 * Today's date string in the shop timezone.
 */
export function todayShopString(tz = DEFAULT_TIMEZONE) {
  return zonedDateString(new Date(), tz);
}

export { DEFAULT_TIMEZONE };
