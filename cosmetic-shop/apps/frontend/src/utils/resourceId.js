/**
 * The id of a resource in a URL.
 *
 * The backend accepts a positive integer id ONLY: `idParamSchema` in
 * `apps/backend/src/middleware/validate.js` matches `/^[1-9]\d*$/` and
 * rejects everything else with a 400.
 *
 * That makes an id a sharp edge on the frontend: `Number(null)` is 0 and
 * `Number(undefined)` is NaN, so a missing or malformed id would silently
 * become a request to `/suppliers/0/payment` - a request the server refuses
 * with `Validation failed: id: invalid string`. The id is therefore checked
 * HERE, at the last checkpoint before the request is built.
 *
 * The error is marked as "the request was never sent" (see `notSentError`),
 * because the server did not see it and nothing was committed.
 */
import { notSentError } from './idempotency.js';

/**
 * Turn the entity of an operation into the id of the URL.
 *
 * @param {string|number|null|undefined} value - The id. It may be a number
 *   or a string: an entity is stored as a string with its operation, so a
 *   retry reads it back as one.
 * @param {string} label - The name of the resource, used in the message.
 * @returns {number} The positive integer id.
 * @throws {Error} When the id is missing, zero, negative, fractional or not
 *   a number.
 */
export function toResourceId(value, label) {
  const raw = typeof value === 'number' ? value : Number(String(value ?? '').trim());

  if (!Number.isInteger(raw) || raw < 1) {
    throw notSentError(`${label} id is required to record the payment.`);
  }

  return raw;
}

export default { toResourceId };
