// Small reusable request-sequencing helper.
//
// It does not make requests or cancel network calls itself. Callers use it to
// decide whether a completed response is still the latest for a logical
// resource, so an older response cannot overwrite newer state.

/**
 * Create an independent sequencer for one logical resource.
 */
export function createRequestSequencer() {
  let current = 0;
  return {
    /** Allocate a new request id; it becomes the latest. */
    next() {
      current += 1;
      return current;
    },
    /** True when the given id is still the latest. */
    isLatest(id) {
      return id === current;
    },
    /** Reset to initial state (tests only). */
    reset() {
      current = 0;
    },
  };
}

/**
 * Convenience: run an async loader and apply its result only if still latest.
 *
 * @param {object} sequencer
 * @param {Function} loader - async () => result
 * @param {Function} apply - (result) => void
 * @returns {Promise<boolean>} true if applied
 */
export async function runLatest(sequencer, loader, apply) {
  const id = sequencer.next();
  try {
    const result = await loader();
    if (!sequencer.isLatest(id)) return false;
    apply(result);
    return true;
  } catch (err) {
    if (!sequencer.isLatest(id)) return false;
    throw err;
  }
}
