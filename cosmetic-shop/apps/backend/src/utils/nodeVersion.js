// Node.js version support helpers.
//
// The running application needs Node >= 20.19 because Prisma 7 and Vite 8
// declare `^20.19 || ^22.12 || >=24`. The maintenance tooling and several
// tests also use `node:sqlite`, which only exists from Node 22.5 onwards (it
// is not part of the running shop, only of the tools/tests).

/** The minimum Node.js version supported by the application. */
export const MINIMUM_NODE_VERSION = '20.19.0';

/**
 * Parse the numeric parts of a Node version string.
 *
 * @param {string} version - A version such as "v22.23.5" or "20.19.0".
 * @returns {{major: number, minor: number, patch: number}|null}
 */
export function parseNodeVersion(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? ''));
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * Compare two parsed versions.
 *
 * @param {{major: number, minor: number, patch: number}} a
 * @param {{major: number, minor: number, patch: number}} b
 * @returns {number} Negative when a < b, zero when equal, positive when a > b.
 */
export function compareNodeVersions(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  return 0;
}

/**
 * True when `version` is at least `minimum`.
 *
 * @param {string} version - The installed version, e.g. `process.version`.
 * @param {string} [minimum] - The minimum supported version.
 * @returns {boolean}
 */
export function isNodeVersionSupported(version, minimum = MINIMUM_NODE_VERSION) {
  const installed = parseNodeVersion(version);
  const required = parseNodeVersion(minimum);
  if (!installed || !required) return false;
  return compareNodeVersions(installed, required) >= 0;
}

/**
 * The message shown when the installed Node version is not supported.
 *
 * @param {string} version - The installed version.
 * @param {string} [minimum] - The minimum supported version.
 * @returns {string}
 */
export function nodeVersionErrorMessage(version, minimum = MINIMUM_NODE_VERSION) {
  return `This application needs Node.js ${minimum} or newer. Installed: ${version}`;
}

export default {
  MINIMUM_NODE_VERSION,
  parseNodeVersion,
  compareNodeVersions,
  isNodeVersionSupported,
  nodeVersionErrorMessage,
};
