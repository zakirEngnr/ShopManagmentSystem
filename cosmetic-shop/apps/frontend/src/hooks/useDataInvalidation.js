import { useCallback, useEffect, useRef } from 'react';
import { invalidate, subscribe, getVersion } from '../dataInvalidation.js';

/**
 * Invalidate one or more domains from a mutation handler.
 *
 * @returns {(domains: string|string[]) => string[]}
 */
export function useInvalidate() {
  return useCallback((domains) => invalidate(domains), []);
}

/**
 * Subscribe to one or more domains and invoke `callback` when any of them
 * changes.
 *
 * The subscription is created once per domain set. Callback identity changes
 * do not recreate the subscription; the latest callback is always invoked.
 *
 * @param {string|string[]} domains
 * @param {Function} callback - (domain, version) => void
 */
export function useDataInvalidation(domains, callback) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  const domainKey = Array.isArray(domains) ? domains.join(',') : String(domains);

  useEffect(() => {
    const list = Array.isArray(domains) ? domains : [domains];
    const unsubscribe = subscribe(list, (domain, version) => {
      callbackRef.current?.(domain, version);
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domainKey]);
}

/**
 * Read the current version of a single domain.
 *
 * @param {string} domain
 * @returns {number}
 */
export function useDomainVersion(domain) {
  // Simple polling-free snapshot; components that need reactivity should use
  // useDataInvalidation instead.
  return getVersion(domain);
}

export { invalidate, subscribe, getVersion };
