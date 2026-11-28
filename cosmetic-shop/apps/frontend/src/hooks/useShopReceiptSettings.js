import { useEffect, useState } from 'react';
import client from '../api/client.js';
import { fetchShopProfile } from '../api/settings.js';

/** The profile used until the stored one has loaded. */
export const DEFAULT_SHOP_PROFILE = Object.freeze({
  name: '',
  address: '',
  phone: '',
  footer: 'Thank you for shopping with us',
  receiptWidth: '80mm',
});

export const DEFAULT_SHOP_TIMEZONE = 'Asia/Karachi';

/**
 * Load everything a receipt needs: the shop profile and the shop timezone.
 *
 * Both are read from the authenticated settings endpoints, so a receipt shows
 * the same shop details as the Settings page and the same local date as the
 * reports.
 *
 * @returns {{profile: object, timezone: string, loading: boolean, error: string|null}}
 */
export function useShopReceiptSettings() {
  const [profile, setProfile] = useState(() => ({ ...DEFAULT_SHOP_PROFILE }));
  const [timezone, setTimezone] = useState(DEFAULT_SHOP_TIMEZONE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const [storedProfile, timezoneResponse] = await Promise.all([
          fetchShopProfile(),
          client.get('/settings/timezone'),
        ]);
        if (cancelled) return;

        setProfile({ ...DEFAULT_SHOP_PROFILE, ...(storedProfile || {}) });
        const tz = timezoneResponse?.data?.timezone;
        if (typeof tz === 'string' && tz) setTimezone(tz);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          setError(
            err?.response?.data?.error?.message ||
              err?.message ||
              'Unable to load the shop details.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return { profile, timezone, loading, error };
}

export default useShopReceiptSettings;