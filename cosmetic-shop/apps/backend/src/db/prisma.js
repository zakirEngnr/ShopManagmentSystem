import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaLibSql } from '@prisma/adapter-libsql';

const isProd = process.env.NODE_ENV === 'production';
const globalForPrisma = globalThis;

function buildClient(url) {
  // intMode: 'bigint' is required for the integer-paisa (Prisma BigInt) money
  // model: the libSQL default is 'number', which throws a RangeError when it
  // reads an INTEGER beyond Number.MAX_SAFE_INTEGER. Ordinary Int/Float fields
  // are unaffected (the adapter knows the declared column type; INTEGER stays
  // a JS number, BIGINT becomes a JS bigint).
  const adapter = new PrismaLibSql({ url, intMode: 'bigint' });
  return new PrismaClient({
    adapter,
    log: isProd ? ['error'] : ['error', 'warn'],
  });
}

/**
 * Apply the SQLite pragmas the application relies on.
 *
 *   * `foreign_keys = ON`  - without it, the foreign-key constraints declared
 *     in the schema are silently ignored by SQLite. Prisma's own adapter
 *     already enables this, but the application sets it explicitly so the
 *     behaviour does not depend on the adapter version.
 *   * `busy_timeout = 5000` - SQLite returns SQLITE_BUSY immediately by
 *     default; a short wait lets concurrent writers (e.g. two backups or a
 *     backup racing with a sale) retry instead of failing.
 *
 * `journal_mode` is deliberately left alone: the backup/restore code and the
 * tests assume the default `DELETE` mode, and switching to WAL would change
 * how backups are taken and how restore copies behave. The owner decides.
 *
 * The pragmas are applied once per client and the resulting promise is stored
 * so callers (and tests) can await it before querying.
 */
let currentPragmaPromise = null;

function applySqlitePragmas(client) {
  currentPragmaPromise = (async () => {
    try {
      await client.$executeRawUnsafe('PRAGMA foreign_keys = ON');
      await client.$executeRawUnsafe('PRAGMA busy_timeout = 5000');
    } catch (err) {
      // Setting a pragma must never abort the request path. The database health
      // check reports the real state afterwards.
      if (!isProd) console.warn(`[db] could not apply sqlite pragmas: ${err.message}`);
    }
  })();
  return currentPragmaPromise;
}

/**
 * Wait for the SQLite pragmas to be applied on the current client.
 *
 * Tests call this before asserting PRAGMA values; production code never needs
 * to, because the first query forces the connection (and thus the pragma
 * application) to complete.
 */
export async function ensureSqlitePragmas() {
  if (currentPragmaPromise) {
    await currentPragmaPromise;
  }
}

let currentUrl = null;
let currentClient = null;

/**
 * Resolve the PrismaClient bound to the current `DATABASE_URL`.
 *
 * The client is rebuilt whenever `DATABASE_URL` changes. This is what makes
 * throwaway per-test databases work: each test suite points `DATABASE_URL` at
 * its own temp SQLite file (via test-support/tempDb.js) before any query runs,
 * and the client follows it. It also prevents cross-test contamination when
 * many test files run in a single `node --test` process, because a stale client
 * bound to a previous suite's (already deleted) temp DB can never be reused.
 *
 * In production `DATABASE_URL` is stable, so this resolves to a single cached
 * client -- identical to the previous behaviour.
 */
function resolveClient() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Check apps/backend/.env');
  }
  if (currentClient === null || currentUrl !== url) {
    currentClient = buildClient(url);
    currentUrl = url;
    if (!isProd) {
      globalForPrisma.prisma = currentClient;
    }
    applySqlitePragmas(currentClient);
  }
  return currentClient;
}

// Live binding: property access resolves the client for the current DATABASE_URL,
// so modules that imported `prisma` before DATABASE_URL was set still end up
// talking to the right (temp) database once it is configured.
export const prisma = new Proxy({}, {
  get(_target, prop) {
    if (prop === 'ensureSqlitePragmas') return ensureSqlitePragmas;
    return resolveClient()[prop];
  },
});

export default prisma;
