// The compatibility of the database the application is about to use.
//
// The application must not silently serve a database it cannot work with.
// Three independent questions are answered:
//
//   * PRESENCE - does the database file exist at all? A database that does
//     not exist is NOT healthy: every business query would fail with
//     "no such table". The application refuses to start.
//   * STRUCTURE - are all the tables and columns of prisma/schema.prisma
//     present? If not, the application cannot work and it must not start.
//   * BOOKKEEPING - is the migration history of the database in sync with the
//     migrations of the repository? The D24 audit found a shop database whose
//     schema already carried two migrations that _prisma_migrations did not
//     record; the data is fine, but the history is wrong and every future
//     "prisma migrate deploy" fails.
//
// Migrations are NEVER applied from here. This module only reports.
import fs from 'node:fs';
import path from 'node:path';

import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { resolveDatabaseFilePath } from '../utils/databasePath.js';
import { BACKUP_DIR } from './backup.service.js';
import { LISTED_BACKUP_REGEX } from '../utils/backupFiles.js';
import {
  inspectDatabaseCompatibility,
  listRepositoryMigrations,
  readSchemaRequirements,
  readMonetaryState,
  decideMonetaryStartup,
  STARTUP_DECISION,
} from '../utils/databaseCompatibility.js';

let lastCheck = null;

/**
 * How many backups of the shop are in the backup directory.
 *
 * The directory is only READ here: a health check must not create anything.
 */
function countBackupFiles(directory) {
  try {
    if (!fs.existsSync(directory)) return 0;
    return fs.readdirSync(directory).filter((name) => LISTED_BACKUP_REGEX.test(name)).length;
  } catch {
    return 0;
  }
}

/**
 * Look for the traces of a shop database that has disappeared.
 *
 * A missing database is either a NEW installation (there was never a shop
 * database) or a shop database that unexpectedly vanished (there are backups
 * or recovery copies). The two need completely different instructions: the
 * first may be initialised, the second must be RESTORED. Creating a new
 * database in the second case would throw away the shop data that is still
 * in the backups.
 *
 * @param {string} databasePath - The path the database should have.
 * @returns {string[]} The evidence, empty for a new installation.
 */
export function findShopDatabaseEvidence(databasePath) {
  const evidence = [];

  const backups = countBackupFiles(BACKUP_DIR);
  if (backups > 0) {
    evidence.push(`${backups} backup(s) in ${BACKUP_DIR}`);
  }

  try {
    const directory = path.dirname(databasePath);
    const base = path.basename(databasePath);
    const copies = fs
      .readdirSync(directory)
      .filter((name) => name.startsWith(`${base}.pre-`));
    if (copies.length > 0) {
      evidence.push(`${copies.length} recovery copy/copies next to the database`);
    }
  } catch {
    /* the directory may not exist */
  }

  return evidence;
}

/**
 * The instructions for a database file that does not exist.
 *
 * @param {string} databasePath - The path the database should have.
 * @returns {{kind: string, evidence: string[], message: string}}
 */
export function describeMissingDatabase(databasePath) {
  const evidence = findShopDatabaseEvidence(databasePath);

  if (evidence.length > 0) {
    return {
      kind: 'lost-shop-database',
      evidence,
      message:
        `The database of the shop is missing (${databasePath}), but ${evidence.join(' and ')} `
        + 'were found. Do NOT create a new database: the shop data may still be in those backups. '
        + 'Stop the application and restore the most recent backup with: '
        + 'cd apps/backend && node scripts/restore-backup.mjs <backup-file>',
    };
  }

  return {
    kind: 'new-installation',
    evidence,
    message:
      `The database of the shop does not exist yet (${databasePath}). `
      + 'This looks like a new installation. Create the database and the admin account with: '
      + 'cd apps/backend && pnpm prisma:deploy && pnpm prisma:seed',
  };
}

/**
 * Check the database the application is configured to use.
 *
 * @returns {Promise<object>} { ok, errors, warnings, structure, history, missing }
 */
export async function checkDatabaseHealth(options = {}) {
  const databaseUrl = options.databaseUrl ?? env.DATABASE_URL;

  let databasePath = null;
  try {
    databasePath = options.databasePath ?? resolveDatabaseFilePath(databaseUrl);
  } catch (err) {
    return {
      ok: false,
      databasePath: null,
      errors: [`The DATABASE_URL cannot be resolved: ${err.message}`],
      warnings: [],
      structure: null,
      history: null,
      missing: false,
    };
  }

  if (!fs.existsSync(databasePath)) {
    // A database that does not exist is NEVER healthy: the application would
    // start and every business query would fail with "no such table". The
    // database is NOT created here - the operator decides whether to create a
    // new one or to restore a backup.
    const recovery = describeMissingDatabase(databasePath);
    const result = {
      ok: false,
      databasePath,
      errors: [recovery.message],
      warnings: [],
      structure: { compatible: false, missingTables: [], missingColumns: [], extraTables: [] },
      history: { unrecorded: [], failed: [], applied: [] },
      missing: true,
      recovery,
    };
    lastCheck = result;
    return result;
  }

  try {
    const compatibility = await inspectDatabaseCompatibility(databasePath, {
      requirements: options.requirements ?? readSchemaRequirements(),
      repositoryMigrations: options.repositoryMigrations ?? listRepositoryMigrations(),
    });

    const errors = [];
    const warnings = [];

    if (!compatibility.structure.compatible) {
      for (const table of compatibility.structure.missingTables) {
        errors.push(`The table "${table}" is missing from the database.`);
      }
      for (const column of compatibility.structure.missingColumns) {
        errors.push(`The column "${column}" is missing from the database.`);
      }
    }

    if (compatibility.history.unrecorded.length > 0) {
      warnings.push(
        `The migration history of the database is out of sync: `
        + `${compatibility.history.unrecorded.join(', ')} ${compatibility.history.unrecorded.length === 1 ? 'is' : 'are'} `
        + 'not recorded in _prisma_migrations. The schema of the database already contains '
        + 'these changes, but a later "prisma migrate deploy" will fail until the history is '
        + 'repaired with: prisma migrate resolve --applied <migration-name>',
      );
    }

    if (compatibility.history.failed.length > 0) {
      warnings.push(
        `The database has ${compatibility.history.failed.length} failed migration(s): `
        + `${compatibility.history.failed.map((migration) => migration.name).join(', ')}. `
        + 'A migration cannot be applied until the failed one is resolved.',
      );
    }

    // Monetary unit / migration-history safety (read-only, never migrates).
    // A LEGACY (rupee) database may start while the monetary migration is still
    // pending; an INTEGER-paisa database may only start when that migration is
    // recorded as finished. Mixed states are always refused.
    const monetaryState = await readMonetaryState(databasePath, { facts: compatibility.facts });
    const monetary = decideMonetaryStartup({
      monetary: monetaryState,
      history: compatibility.history,
    });
    if (monetary.decision === STARTUP_DECISION.REFUSE) {
      errors.push(
        'The database cannot be used safely for money right now. '
        + monetary.reasons.filter(Boolean).join(' '),
      );
    } else if (monetary.moneyMigrationPending) {
      warnings.push(
        'The database still stores money in rupees; the integer-paisa migration '
        + 'has not been applied yet.',
      );
    }

    const result = {
      ok: errors.length === 0,
      databasePath,
      errors,
      warnings,
      structure: compatibility.structure,
      history: compatibility.history,
      monetary,
      missing: false,
    };
    lastCheck = result;
    return result;
  } catch (err) {
    const result = {
      ok: false,
      databasePath,
      errors: [`The database could not be checked: ${err.message}`],
      warnings: [],
      structure: null,
      history: null,
      missing: false,
    };
    lastCheck = result;
    return result;
  }
}

/**
 * True when the given database file does not exist.
 *
 * The answer is always live: the file can disappear while the application is
 * running, and a health answer that is based on a cached check would then be
 * a lie.
 *
 * @param {string} [databasePath] - The file to check. Defaults to the
 *   database of the application.
 * @returns {boolean} True when the file does not exist.
 */
export function isDatabaseFileMissing(databasePath = null) {
  try {
    const target = databasePath ?? resolveDatabaseFilePath(env.DATABASE_URL);
    return !fs.existsSync(target);
  } catch {
    // The URL cannot be resolved: the startup check reports that.
    return false;
  }
}

/**
 * The state of the database for the health endpoint. It never contains a
 * path, a file name or any other detail of the file system.
 */
export function getDatabaseHealthSummary() {
  // The summary describes the database the application last checked. In the
  // application that is always the database of the shop itself; the fallback
  // is the configured DATABASE_URL.
  const checkedPath = lastCheck?.databasePath ?? null;
  const missing = isDatabaseFileMissing(checkedPath ?? undefined);
  const compatible = lastCheck ? lastCheck.ok : null;

  return {
    // A database that does not exist is never compatible, whatever the last
    // check said.
    compatible: missing ? false : compatible,
    missing,
    pendingMigrations: lastCheck?.history?.unrecorded?.length ?? 0,
  };
}

/**
 * Log the result of a check. A database that cannot be used is reported as an
 * error, a history that is out of sync as a warning.
 */
export function reportDatabaseHealth(health) {
  for (const warning of health.warnings) logger.warn(warning);
  for (const error of health.errors) logger.error(error);
  return health;
}

export default {
  checkDatabaseHealth,
  getDatabaseHealthSummary,
  reportDatabaseHealth,
  isDatabaseFileMissing,
  describeMissingDatabase,
  findShopDatabaseEvidence,
};
