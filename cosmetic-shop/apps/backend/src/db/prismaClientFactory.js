// Single Prisma client/adapter factory for the whole backend. Every
// PrismaClient in the application, the backup/restore/compatibility services,
// the maintenance scripts and the dev-tools is created through this module so
// the libSQL `intMode` is configured in exactly ONE place.
//
// intMode 'bigint' is required for the future integer-paisa (Prisma BigInt)
// money model: the libSQL default is 'number', which throws a RangeError when
// it reads an INTEGER beyond Number.MAX_SAFE_INTEGER. Ordinary Int/Float fields
// are unaffected (the adapter knows the declared column type; INTEGER stays a
// JS number, BIGINT becomes a JS bigint).
import { PrismaClient } from '@prisma/client';
import { PrismaLibSql } from '@prisma/adapter-libsql';

/** The single intMode used by every client. */
export const PRISMA_INT_MODE = 'bigint';

/**
 * Create a libSQL adapter for a `file:` (or libsql) URL.
 * @param {string} url
 * @returns {PrismaLibSql}
 */
export function createLibSqlAdapter(url) {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new Error('createLibSqlAdapter: a non-empty database url is required');
  }
  return new PrismaLibSql({ url, intMode: PRISMA_INT_MODE });
}

/**
 * Create a PrismaClient bound to `url` with the shared adapter configuration.
 * `options.log` is passed through only when provided, so a caller that wants
 * Prisma's default logging behaviour keeps it.
 *
 * @param {string} url
 * @param {{log?: import('@prisma/client').Prisma.LogLevel[]}} [options]
 * @returns {PrismaClient}
 */
export function createPrismaClient(url, options = {}) {
  const config = { adapter: createLibSqlAdapter(url) };
  if (options.log !== undefined) config.log = options.log;
  return new PrismaClient(config);
}

export default { PRISMA_INT_MODE, createLibSqlAdapter, createPrismaClient };