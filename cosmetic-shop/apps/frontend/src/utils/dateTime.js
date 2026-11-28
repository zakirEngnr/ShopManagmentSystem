/**
 * Date/time formatting in the SHOP timezone.
 *
 * The receipt must show the local time of the shop, not UTC and not the
 * computer's zone: a sale made just after midnight in Karachi is the previous
 * day in UTC, and a receipt dated a day early is wrong. The zone is the one
 * configured in Settings (GET /api/settings/timezone), with Asia/Karachi as
 * the fallback the backend itself uses.
 */

export const DEFAULT_SHOP_TIMEZONE = 'Asia/Karachi';

/**
 * Format a UTC instant as "DD Mon YYYY, hh:mm am/pm" in the given timezone.
 *
 * @param {string|number|Date|null|undefined} value - the stored UTC instant.
 * @param {string} [timeZone] - an IANA zone name.
 * @returns {string} the formatted local date and time, or '' when invalid.
 */
export function formatShopDateTime(value, timeZone = DEFAULT_SHOP_TIMEZONE) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const zone =
    typeof timeZone === 'string' && timeZone.trim() !== '' ? timeZone.trim() : DEFAULT_SHOP_TIMEZONE;
  const options = {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  };

  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: zone }).format(date);
  } catch {
    // An unknown zone must never break a receipt: fall back to the shop default.
    return new Intl.DateTimeFormat('en-GB', {
      ...options,
      timeZone: DEFAULT_SHOP_TIMEZONE,
    }).format(date);
  }
}

export default { formatShopDateTime, DEFAULT_SHOP_TIMEZONE };