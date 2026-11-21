// Lightweight application-wide data invalidation foundation.
//
// This module is intentionally free of business logic and financial formulas.
// It only tracks named domains and notifies subscribers when a domain changes.
//
// Mutations call `invalidate([...])`. Components subscribe to the domains they
// depend on and refetch authoritative backend data themselves.

export const INVALIDATION_DOMAINS = Object.freeze([
  'sales',
  'purchases',
  'customers',
  'suppliers',
  'products',
  'inventory',
  'expenses',
  'khata',
  'dashboard',
  'reports',
]);

const domainSet = new Set(INVALIDATION_DOMAINS);

// Monotonic version per domain. A version change means "data may be stale".
const versions = new Map(INVALIDATION_DOMAINS.map((domain) => [domain, 0]));

// Map<domain, Set<callback>>
const subscribers = new Map(INVALIDATION_DOMAINS.map((domain) => [domain, new Set()]));

function normalizeDomains(domains) {
  if (domains == null) return [];
  const list = Array.isArray(domains) ? domains : [domains];
  const result = [];
  for (const domain of list) {
    if (typeof domain !== 'string') continue;
    if (!domainSet.has(domain)) {
      // Unknown domains are ignored rather than throwing, so a typo in one
      // caller cannot break the whole notification chain.
      continue;
    }
    if (!result.includes(domain)) result.push(domain);
  }
  return result;
}

/**
 * Invalidate one or more domains.
 *
 * @param {string|string[]} domains
 * @returns {string[]} The domains that were actually invalidated.
 */
export function invalidate(domains) {
  const targets = normalizeDomains(domains);
  for (const domain of targets) {
    versions.set(domain, (versions.get(domain) ?? 0) + 1);
    const subs = subscribers.get(domain);
    if (subs) {
      // Snapshot to allow unsubscribe during notification.
      for (const callback of [...subs]) {
        try {
          callback(domain, versions.get(domain));
        } catch (err) {
          // Never let one subscriber break the others.
          // eslint-disable-next-line no-console
          console.error('dataInvalidation subscriber error:', err);
        }
      }
    }
  }
  return targets;
}

/**
 * Subscribe to one or more domains.
 *
 * @param {string|string[]} domains
 * @param {Function} callback - Called with (domain, version) when invalidated.
 * @returns {Function} unsubscribe
 */
export function subscribe(domains, callback) {
  const targets = normalizeDomains(domains);
  const wrapped = (domain, version) => callback(domain, version);

  for (const domain of targets) {
    subscribers.get(domain).add(wrapped);
  }

  let unsubscribed = false;
  return function unsubscribe() {
    if (unsubscribed) return;
    unsubscribed = true;
    for (const domain of targets) {
      subscribers.get(domain)?.delete(wrapped);
    }
  };
}

/**
 * Current version of a domain.
 *
 * @param {string} domain
 * @returns {number}
 */
export function getVersion(domain) {
  if (!domainSet.has(domain)) return 0;
  return versions.get(domain) ?? 0;
}

/**
 * Reset internal state. Intended for tests only.
 */
export function __resetForTests() {
  for (const domain of INVALIDATION_DOMAINS) {
    versions.set(domain, 0);
    subscribers.get(domain).clear();
  }
}
