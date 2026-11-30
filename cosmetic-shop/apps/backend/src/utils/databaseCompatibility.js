// Structural compatibility between the database and the application schema.
//
// The migration history of a database can be out of sync (the D24 audit found
// a shop database whose schema already carried two migrations that
// _prisma_migrations did not record). The migration bookkeeping therefore
// cannot be the only source of truth: what matters is whether the database
// actually HAS everything the application needs.
//
// Two independent answers are produced:
//   * the structural answer  - are all the tables and columns of
//     prisma/schema.prisma present in the database?
//   * the bookkeeping answer - which migrations of the repository are not
//     recorded in _prisma_migrations?
import fs from 'node:fs';
import path from 'node:path';
import { createPrismaClient } from '../db/prismaClientFactory.js';
import { MONETARY_COLUMNS } from './financialPolicy.js';

import { BACKEND_ROOT } from './databasePath.js';

export const SCHEMA_PATH = path.join(BACKEND_ROOT, 'prisma', 'schema.prisma');
export const MIGRATIONS_DIR = path.join(BACKEND_ROOT, 'prisma', 'migrations');

const SCALAR_TYPES = new Set([
  'String', 'Int', 'Float', 'Boolean', 'DateTime', 'Json', 'Bytes', 'Decimal', 'BigInt',
]);

/** The migration directories of the repository, in order. */
export function listRepositoryMigrations(migrationsDir = MIGRATIONS_DIR) {
  if (!fs.existsSync(migrationsDir)) return [];
  return fs
    .readdirSync(migrationsDir)
    .filter((name) => fs.existsSync(path.join(migrationsDir, name, 'migration.sql')))
    .sort();
}

/**
 * Parse prisma/schema.prisma into the tables and columns it requires.
 *
 * Only the facts that a SQLite file can be checked against are used: the
 * table name of a model and the names of its scalar fields. Relation fields
 * have no column of their own.
 */
export function parsePrismaSchema(schemaText) {
  const models = [];
  const modelRe = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
  let match = modelRe.exec(schemaText);
  while (match !== null) {
    const name = match[1];
    const body = match[2];
    const columns = [];
    for (const rawLine of body.split('\n')) {
      const line = rawLine.replace(/\/\/.*$/, '').trim();
      if (!line || line.startsWith('@@')) continue;
      const field = /^(\w+)\s+(\w+)(\[\])?/.exec(line);
      if (!field) continue;
      if (!SCALAR_TYPES.has(field[2])) continue; // a relation, not a column
      columns.push(field[1]);
    }
    models.push({ model: name, table: name, columns });
    match = modelRe.exec(schemaText);
  }
  return models;
}

/** The requirements of the application, read from prisma/schema.prisma. */
export function readSchemaRequirements(schemaPath = SCHEMA_PATH) {
  return parsePrismaSchema(fs.readFileSync(schemaPath, 'utf8'));
}

/** A Prisma client bound to one database file (shared factory, intMode bigint). */
export function clientForFile(filePath) {
  return createPrismaClient(`file:${filePath}`);
}

/* ------------------------------------------------------------------ */
/* Monetary unit / schema state (design only; no writes, no startup    */
/* guard in this task)                                                 */
/* ------------------------------------------------------------------ */

/** Setting key that a FUTURE migration will use to mark the money unit. */
export const UNIT_MARKER_KEY = 'money.unit';
export const UNIT_MARKER_PAISA = 'PAISA';
export const UNIT_MARKER_RUPEES = 'RUPEES';

export const MONETARY_STATE = Object.freeze({
  LEGACY_RUPEES: 'LEGACY_RUPEES',
  PAISA_INTEGER: 'PAISA_INTEGER',
  INVALID_OR_MIXED: 'INVALID_OR_MIXED',
});

/** Documented startup behaviour for each state (enforced by decideMonetaryStartup). */
export const STARTUP_BEHAVIOR = Object.freeze({
  LEGACY_RUPEES: 'start normally with rupee arithmetic when no monetary migration is recorded',
  PAISA_INTEGER: 'start with integer-paisa arithmetic only when the monetary migration is recorded',
  INVALID_OR_MIXED: 'refuse to start; require operator repair/restore; never auto-convert',
});

/**
 * The migration that converts every monetary column from REAL rupees to
 * INTEGER paisa. It is the ONLY migration that changes the monetary unit, so
 * the startup guard keys its decision on exactly this name.
 */
export const MONEY_MIGRATION_NAME = '20261201000000_money_integer_paisa';

/** The startup decision for a database's monetary state. */
export const STARTUP_DECISION = Object.freeze({ ALLOW: 'ALLOW', REFUSE: 'REFUSE' });

/**
 * Decide whether the application may start against a database whose monetary
 * state and migration history have already been read. PURE: it performs no
 * I/O and never migrates or mutates anything.
 *
 * Rules (see Task 2C.6.1):
 *   * LEGACY_RUPEES with no monetary migration recorded          -> ALLOW
 *   * LEGACY_RUPEES but the monetary migration is recorded/failed-> REFUSE (contradiction)
 *   * PAISA_INTEGER with the monetary migration finished          -> ALLOW
 *   * PAISA_INTEGER with the monetary migration missing/failed    -> REFUSE
 *   * INVALID_OR_MIXED / unknown                                  -> REFUSE
 *
 * @param {object} input
 * @param {{state?: string, reasons?: string[], unitMarker?: string|null}} [input.monetary]
 * @param {{applied?: string[], failed?: Array<{name:string,finished?:boolean,rolledBack?:boolean}>}} [input.history]
 * @returns {{decision: string, code: string, reasons: string[], moneyUnit: string|null,
 *   moneyMigrationRecorded: boolean, moneyMigrationFailed: boolean, moneyMigrationPending: boolean}}
 */
export function decideMonetaryStartup({ monetary, history } = {}) {
  const state = monetary?.state ?? null;
  const stateReasons = Array.isArray(monetary?.reasons) ? monetary.reasons : [];
  const applied = new Set(Array.isArray(history?.applied) ? history.applied : []);
  const failed = Array.isArray(history?.failed) ? history.failed : [];
  const moneyRecorded = applied.has(MONEY_MIGRATION_NAME);
  const moneyFailed = failed.some((migration) => migration && migration.name === MONEY_MIGRATION_NAME);
  const moneyPending = !moneyRecorded && !moneyFailed;

  const result = (decision, code, reasons, moneyUnit) => ({
    decision,
    code,
    reasons,
    moneyUnit,
    moneyMigrationRecorded: moneyRecorded,
    moneyMigrationFailed: moneyFailed,
    moneyMigrationPending: moneyPending,
  });

  if (state === MONETARY_STATE.LEGACY_RUPEES) {
    if (moneyRecorded) {
      return result(STARTUP_DECISION.REFUSE, 'MONEY_MIGRATION_RECORDED_BUT_NOT_APPLIED', [
        ...stateReasons,
        `The migration "${MONEY_MIGRATION_NAME}" is recorded as applied, but the monetary ` +
        'columns are still REAL rupees. The migration history and the schema contradict each ' +
        'other; refusing to start.',
      ], UNIT_MARKER_RUPEES);
    }
    if (moneyFailed) {
      return result(STARTUP_DECISION.REFUSE, 'MONEY_MIGRATION_FAILED', [
        ...stateReasons,
        `A previous attempt to apply the monetary migration "${MONEY_MIGRATION_NAME}" is ` +
        'recorded as FAILED. The database is still in rupees, but the migration history is ' +
        'incomplete and must be resolved before the shop may start.',
      ], UNIT_MARKER_RUPEES);
    }
    return result(STARTUP_DECISION.ALLOW, 'LEGACY_RUPEES', [], UNIT_MARKER_RUPEES);
  }

  if (state === MONETARY_STATE.PAISA_INTEGER) {
    if (moneyFailed) {
      return result(STARTUP_DECISION.REFUSE, 'MONEY_MIGRATION_FAILED', [
        ...stateReasons,
        `The monetary columns are integer paisa, but the migration "${MONEY_MIGRATION_NAME}" ` +
        'is recorded as FAILED. This is the unsafe "conversion committed but bookkeeping did ' +
        'not" state; refusing to start. Restore the verified pre-migration backup.',
      ], UNIT_MARKER_PAISA);
    }
    if (!moneyRecorded) {
      return result(STARTUP_DECISION.REFUSE, 'MONEY_MIGRATION_NOT_RECORDED', [
        ...stateReasons,
        `The monetary columns are integer paisa, but the migration "${MONEY_MIGRATION_NAME}" ` +
        'is not recorded in _prisma_migrations. The conversion may have committed without its ' +
        'bookkeeping; refusing to start. Restore the verified pre-migration backup.',
      ], UNIT_MARKER_PAISA);
    }
    return result(STARTUP_DECISION.ALLOW, 'PAISA_INTEGER', [], UNIT_MARKER_PAISA);
  }

  return result(STARTUP_DECISION.REFUSE, 'MONETARY_STATE_INVALID', [
    ...stateReasons,
    'The monetary schema/unit state is invalid or mixed. Refusing to start: the shop would ' +
    'read or write rupees and paisa as if they were the same unit.',
  ], null);
}

function normalizeDeclaredType(type) {
  const value = String(type ?? '').trim().toUpperCase();
  if (value === 'REAL') return 'REAL';
  if (value === 'BIGINT' || value === 'INTEGER' || value === 'INT') return 'INTEGER';
  return value; // anything else is unexpected for a monetary column
}

function normalizeMarker(marker) {
  if (marker === null || marker === undefined) return null;
  const value = String(marker).trim().toUpperCase();
  return value === '' ? null : value;
}

/**
 * Classify the monetary schema/unit state from already-read facts.
 * Pure function: no I/O.
 *
 * @param {{columns: Array<{table:string,column:string,present?:boolean,declaredType:string|null}>, unitMarker?: string|null}} input
 * @returns {{state: string, reasons: string[], unitMarker: string|null}}
 */
export function classifyMonetaryState({ columns, unitMarker } = {}) {
  const list = Array.isArray(columns) ? columns : [];
  const marker = normalizeMarker(unitMarker);
  const reasons = [];

  if (list.length !== MONETARY_COLUMNS.length) {
    reasons.push(`expected ${MONETARY_COLUMNS.length} monetary columns, received ${list.length}`);
  }
  const missing = list.filter((c) => c.present === false || c.declaredType === null || c.declaredType === undefined);
  if (missing.length > 0) {
    reasons.push(`missing monetary column(s): ${missing.map((c) => `${c.table}.${c.column}`).join(', ')}`);
  }
  const types = list.map((c) => normalizeDeclaredType(c.declaredType));
  const realCount = types.filter((t) => t === 'REAL').length;
  const integerCount = types.filter((t) => t === 'INTEGER').length;
  const unexpected = [...new Set(types.filter((t) => t !== 'REAL' && t !== 'INTEGER'))];
  if (unexpected.length > 0) reasons.push(`unexpected monetary column type(s): ${unexpected.join(', ')}`);
  const markerInvalid = marker !== null && marker !== UNIT_MARKER_PAISA && marker !== UNIT_MARKER_RUPEES;
  if (markerInvalid) reasons.push(`unknown unit marker: ${unitMarker}`);
  if (realCount > 0 && integerCount > 0) reasons.push('mixed REAL and INTEGER monetary columns');

  const invalid = () => ({ state: MONETARY_STATE.INVALID_OR_MIXED, reasons, unitMarker: marker });

  if (reasons.length > 0) return invalid();

  if (list.length > 0 && realCount === list.length) {
    if (marker === UNIT_MARKER_PAISA) {
      reasons.push('PAISA unit marker present but monetary columns are REAL');
      return invalid();
    }
    return { state: MONETARY_STATE.LEGACY_RUPEES, reasons: [], unitMarker: marker };
  }
  if (list.length > 0 && integerCount === list.length) {
    if (marker === UNIT_MARKER_PAISA) return { state: MONETARY_STATE.PAISA_INTEGER, reasons: [], unitMarker: marker };
    reasons.push('monetary columns are INTEGER but the PAISA unit marker is missing');
    return invalid();
  }
  reasons.push('no monetary columns to classify');
  return invalid();
}

/**
 * Read the monetary state of a database file (read-only). Never writes a
 * marker and never converts data.
 *
 * @param {string} dbFile
 * @param {object} [options]
 * @param {object} [options.facts] - already-read `readDatabaseFacts()` result to reuse.
 */
export async function readMonetaryState(dbFile, options = {}) {
  const facts = options.facts ?? (await readDatabaseFacts(dbFile));
  const columns = MONETARY_COLUMNS.map((spec) => {
    const table = facts.tables.find((candidate) => candidate.name === spec.table);
    const column = table ? table.columns.find((candidate) => candidate.name === spec.column) : undefined;
    return { table: spec.table, column: spec.column, present: Boolean(column), declaredType: column ? column.type : null };
  });
  let unitMarker = null;
  const prisma = clientForFile(dbFile);
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT "value" FROM "Setting" WHERE "key" = '${UNIT_MARKER_KEY}' LIMIT 1`,
    );
    unitMarker = rows.length > 0 ? rows[0].value : null;
  } catch {
    unitMarker = null;
  } finally {
    try { await prisma.$disconnect(); } catch { /* already gone */ }
  }
  return { ...classifyMonetaryState({ columns, unitMarker }), columns, unitMarker, dbFile };
}

/**
 * Read the facts of a database file: its tables, its columns, its indexes and
 * its migration history.
 */
export async function readDatabaseFacts(dbFile) {
  const prisma = clientForFile(dbFile);
  try {
    const tableRows = await prisma.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    );
    const tables = [];
    for (const row of tableRows) {
      const tableName = String(row.name);
      const quoted = `"${tableName.replace(/"/g, '""')}"`;
      let columns = [];
      try {
        columns = await prisma.$queryRawUnsafe(`PRAGMA table_info(${quoted})`);
      } catch {
        columns = [];
      }
      tables.push({
        name: tableName,
        columns: columns.map((column) => ({
          name: String(column.name),
          type: String(column.type ?? ''),
          notNull: Number(column.notnull ?? 0) === 1,
          default: column.dflt_value ?? null,
          primaryKey: Number(column.pk ?? 0) === 1,
        })),
      });
    }

    const indexRows = await prisma.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='index' ORDER BY name",
    );

    let migrations = [];
    const hasMigrationTable = tables.some((table) => table.name === '_prisma_migrations');
    if (hasMigrationTable) {
      try {
        const rows = await prisma.$queryRawUnsafe(
          'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY started_at',
        );
        migrations = rows.map((row) => ({
          name: String(row.migration_name),
          finished: row.finished_at !== null && row.finished_at !== undefined,
          rolledBack: row.rolled_back_at !== null && row.rolled_back_at !== undefined,
        }));
      } catch {
        migrations = [];
      }
    }

    return {
      tables,
      tableNames: tables.map((table) => table.name),
      indexNames: indexRows.map((row) => String(row.name)),
      migrations,
    };
  } finally {
    try { await prisma.$disconnect(); } catch { /* the client is already gone */ }
  }
}

/**
 * Compare the requirements of the application with the facts of a database.
 *
 * @returns {object} { compatible, missingTables, missingColumns, extraTables }
 */
export function compareWithSchema(requirements, facts) {
  const missingTables = [];
  const missingColumns = [];

  for (const requirement of requirements) {
    const table = facts.tables.find((candidate) => candidate.name === requirement.table);
    if (!table) {
      missingTables.push(requirement.table);
      continue;
    }
    const present = new Set(table.columns.map((column) => column.name));
    for (const column of requirement.columns) {
      if (!present.has(column)) {
        missingColumns.push(`${requirement.table}.${column}`);
      }
    }
  }

  const required = new Set(requirements.map((requirement) => requirement.table));
  const extraTables = facts.tableNames.filter(
    (name) => !required.has(name) && !name.startsWith('sqlite_') && name !== '_prisma_migrations',
  );

  return {
    compatible: missingTables.length === 0 && missingColumns.length === 0,
    missingTables,
    missingColumns,
    extraTables,
  };
}

/**
 * The migration bookkeeping of a database: which migrations of the repository
 * are not recorded as applied.
 */
export function compareMigrationHistory(facts, repositoryMigrations = listRepositoryMigrations()) {
  const applied = new Set(
    facts.migrations.filter((migration) => migration.finished).map((migration) => migration.name),
  );
  const unrecorded = repositoryMigrations.filter((name) => !applied.has(name));
  const failed = facts.migrations.filter((migration) => !migration.finished && !migration.rolledBack);
  return {
    unrecorded,
    failed,
    applied: [...applied],
  };
}

/**
 * The full compatibility picture of a database file.
 */
export async function inspectDatabaseCompatibility(dbFile, options = {}) {
  const requirements = options.requirements ?? readSchemaRequirements();
  const repositoryMigrations = options.repositoryMigrations ?? listRepositoryMigrations();
  const facts = await readDatabaseFacts(dbFile);
  const structure = compareWithSchema(requirements, facts);
  const history = compareMigrationHistory(facts, repositoryMigrations);
  return { facts, structure, history };
}

export default {
  SCHEMA_PATH,
  MIGRATIONS_DIR,
  listRepositoryMigrations,
  parsePrismaSchema,
  readSchemaRequirements,
  clientForFile,
  readDatabaseFacts,
  compareWithSchema,
  compareMigrationHistory,
  inspectDatabaseCompatibility,
  UNIT_MARKER_KEY,
  UNIT_MARKER_PAISA,
  UNIT_MARKER_RUPEES,
  MONETARY_STATE,
  STARTUP_BEHAVIOR,
  MONEY_MIGRATION_NAME,
  STARTUP_DECISION,
  classifyMonetaryState,
  decideMonetaryStartup,
  readMonetaryState,
};
