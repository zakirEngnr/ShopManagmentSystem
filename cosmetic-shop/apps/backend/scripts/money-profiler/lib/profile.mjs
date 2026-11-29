// Profiling engine: inventories and validates the 25 monetary columns,
// computes deterministic conversion predictions + fingerprints, checks the
// financial invariants that hold today, and reports CLEAN / QUARANTINED.
import crypto from 'node:crypto';
import { classify, CLASS, isConvertible, sqlPaisaExpression } from './classify.mjs';
import { MONETARY_COLUMNS, POLICY, PROVISIONAL_MAX_MONEY_PAISA } from './policy.mjs';

const MAX_SAMPLE_OFFENDERS = 50;

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function tableExists(db, name) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

function tableColumns(db, name) {
  return db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all();
}

function decimalRupeesFromPaisa(paisa) {
  const neg = paisa < 0n;
  const abs = neg ? -paisa : paisa;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** Profile one monetary column. Returns a result record. */
export function profileColumn(db, spec, options = {}) {
  const maxPaisa = options.maxPaisa ?? PROVISIONAL_MAX_MONEY_PAISA;
  const { table, column, nullable } = spec;
  const result = {
    model: spec.model, table, column, nullableExpected: nullable,
    declaredType: null, present: false,
    rows: 0, nulls: 0, zeros: 0, negatives: 0,
    minPaisa: null, maxPaisa: null, minRupees: null, maxRupees: null,
    classes: {}, nonRealStorage: 0, nullInNotNull: 0,
    convertibleRows: 0, quarantinedRows: 0,
    distinctOffenders: [], offenderSample: [],
    prediction: { paisaSum: null, fingerprint: null, fingerprintBasis: null },
    status: 'CLEAN', quarantineReasons: [],
  };
  if (!tableExists(db, table)) {
    result.status = 'QUARANTINED';
    result.quarantineReasons.push(`table "${table}" is missing`);
    return result;
  }
  const cols = tableColumns(db, table);
  const info = cols.find((c) => c.name === column);
  if (!info) {
    result.status = 'QUARANTINED';
    result.quarantineReasons.push(`column "${table}.${column}" is missing`);
    return result;
  }
  result.present = true;
  result.declaredType = info.type;

  const rows = db
    .prepare(`SELECT "id" AS id, "${column.replace(/"/g, '""')}" AS v, typeof("${column.replace(/"/g, '""')}") AS t FROM "${table}"`)
    .all();

  const offenderMap = new Map();
  const hashParts = [];
  let paisaSum = 0n;

  for (const row of rows) {
    result.rows += 1;
    const storage = row.t;
    const value = row.v;
    if (storage === 'null') {
      result.nulls += 1;
      if (!nullable) {
        result.nullInNotNull += 1;
        result.offenderSample.push({ id: row.id, value: 'NULL', class: CLASS.NULL, storage });
      }
      // A NULL participates in the fingerprint as NULL so a NULL count change is detected.
      hashParts.push(`${row.id}\tNULL`);
      continue;
    }
    if (storage !== 'real') {
      // INTEGER or TEXT in a monetary column: unit is ambiguous -> quarantine.
      result.nonRealStorage += 1;
    }
    const c = classify(value, { maxPaisa });
    result.classes[c.class] = (result.classes[c.class] ?? 0) + 1;

    if (c.class === CLASS.EXACT_2DP || c.class === CLASS.RESIDUE) {
      const p = c.paisa;
      result.convertibleRows += 1;
      paisaSum += p;
      if (p === 0n) result.zeros += 1;
      if (p < 0n) result.negatives += 1;
      if (result.minPaisa === null || p < result.minPaisa) result.minPaisa = p;
      if (result.maxPaisa === null || p > result.maxPaisa) result.maxPaisa = p;
      hashParts.push(`${row.id}\t${p}`);
    } else {
      result.quarantinedRows += 1;
      const key = `${c.class}|${c.decimal}`;
      offenderMap.set(key, (offenderMap.get(key) ?? 0) + 1);
      if (result.offenderSample.length < MAX_SAMPLE_OFFENDERS) {
        result.offenderSample.push({ id: row.id, value: c.decimal, class: c.class, storage, residue: c.residue });
      }
      hashParts.push(`${row.id}\t?${c.class}`);
    }
  }

  result.prediction.paisaSum = paisaSum.toString();
  result.prediction.fingerprint = sha256(hashParts.join('\n'));
  result.prediction.fingerprintBasis = `sha256 of "<id>\\t<paisa|NULL|?class>" sorted by query order (id ASC); rows=${result.rows}`;
  if (result.minPaisa !== null) {
    result.minRupees = decimalRupeesFromPaisa(result.minPaisa);
    result.maxRupees = decimalRupeesFromPaisa(result.maxPaisa);
  }
  result.minPaisa = result.minPaisa === null ? null : result.minPaisa.toString();
  result.maxPaisa = result.maxPaisa === null ? null : result.maxPaisa.toString();

  result.distinctOffenders = [...offenderMap.entries()]
    .map(([key, count]) => {
      const [cls, decimal] = key.split('|');
      return { class: cls, value: decimal, count };
    })
    .sort((a, b) => b.count - a.count);

  if (result.nullInNotNull > 0) result.quarantineReasons.push(`${result.nullInNotNull} NULL value(s) in a NOT NULL column`);
  if (result.nonRealStorage > 0) result.quarantineReasons.push(`${result.nonRealStorage} non-REAL storage value(s) (possible mixed/partial migration)`);
  for (const cls of [CLASS.GENUINE_SUB_PAISA, CLASS.OUT_OF_RANGE, CLASS.NON_FINITE, CLASS.INVALID]) {
    if ((result.classes[cls] ?? 0) > 0) result.quarantineReasons.push(`${result.classes[cls]} ${cls} value(s)`);
  }
  result.status = result.quarantineReasons.length === 0 ? 'CLEAN' : 'QUARANTINED';
  return result;
}

const P = (col) => {
  const ident = col.split('.').map((p) => `"${p}"`).join('.');
  return `CAST(ROUND(${ident} * 100) AS INTEGER)`;
};

function tableRowCount(db, table) {
  try { return db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c; } catch { return null; }
}

function scalar(db, sql) {
  return db.prepare(sql).get();
}

/**
 * Invariants that hold in the rupee schema today and must still hold after the
 * paisa migration. Each is SKIPPED when a required table is empty or a
 * required column is not CLEAN. The paisa arithmetic mirrors the migration
 * expression, which the classifier tests prove agrees with the classifier.
 */
function invariantSpecs() {
  return [
    {
      name: 'sale_total_equals_subtotal_minus_discount',
      tables: ['Sale'], columns: ['Sale.subtotal', 'Sale.discount', 'Sale.total'],
      sql: `SELECT COUNT(*) AS c FROM "Sale" WHERE ${P('total')} <> ${P('subtotal')} - ${P('discount')}`,
    },
    {
      name: 'sale_subtotal_equals_sum_items',
      tables: ['Sale', 'SaleItem'], columns: ['Sale.subtotal', 'SaleItem.total'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT s."id" AS id, ${P('s.subtotal')} AS a,
                COALESCE((SELECT SUM(${P('si.total')}) FROM "SaleItem" si WHERE si."saleId" = s."id"), 0) AS b
              FROM "Sale" s) WHERE a <> b`,
    },
    {
      name: 'sale_recognized_not_greater_than_total',
      tables: ['Sale'], columns: ['Sale.recognizedAmount', 'Sale.total'],
      sql: `SELECT COUNT(*) AS c FROM "Sale" WHERE ${P('recognizedAmount')} > ${P('total')}`,
    },
    {
      name: 'purchase_total_equals_sum_items',
      tables: ['Purchase', 'PurchaseItem'], columns: ['Purchase.totalAmount', 'PurchaseItem.total'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT p."id" AS id, ${P('p.totalAmount')} AS a,
                COALESCE((SELECT SUM(${P('pi.total')}) FROM "PurchaseItem" pi WHERE pi."purchaseId" = p."id"), 0) AS b
              FROM "Purchase" p) WHERE a <> b`,
    },
    {
      name: 'purchase_paid_not_greater_than_total',
      tables: ['Purchase'], columns: ['Purchase.paidAmount', 'Purchase.totalAmount'],
      sql: `SELECT COUNT(*) AS c FROM "Purchase" WHERE ${P('paidAmount')} > ${P('totalAmount')}`,
    },
    {
      name: 'customer_balance_equals_signed_ledger',
      tables: ['Customer', 'KhataTransaction'], columns: ['Customer.balance', 'KhataTransaction.amount'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT cu."id" AS id, ${P('cu.balance')} AS b,
                COALESCE(SUM(CASE
                  WHEN kt."type" IN ('SALE','DEBT') THEN ${P('kt.amount')}
                  WHEN kt."type" IN ('PAYMENT','RETURN') THEN -${P('kt.amount')}
                  ELSE 0 END), 0) AS l
              FROM "Customer" cu LEFT JOIN "KhataTransaction" kt ON kt."customerId" = cu."id"
              GROUP BY cu."id") WHERE b <> l`,
    },
    {
      name: 'supplier_balance_equals_purchases_minus_payments',
      tables: ['Supplier', 'Purchase', 'SupplierPayment'],
      columns: ['Supplier.balance', 'Purchase.totalAmount', 'SupplierPayment.amount'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT s."id" AS id, ${P('s.balance')} AS b,
                COALESCE((SELECT SUM(${P('p.totalAmount')}) FROM "Purchase" p WHERE p."supplierId" = s."id"), 0)
                - COALESCE((SELECT SUM(${P('sp.amount')}) FROM "SupplierPayment" sp WHERE sp."supplierId" = s."id"), 0) AS n
              FROM "Supplier" s) WHERE b <> n`,
    },
    {
      name: 'payment_allocation_not_greater_than_payment',
      tables: ['KhataTransaction', 'PaymentAllocation'],
      columns: ['KhataTransaction.amount', 'PaymentAllocation.amount'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT kt."id" AS id, ${P('kt.amount')} AS a,
                COALESCE((SELECT SUM(${P('pa.amount')}) FROM "PaymentAllocation" pa WHERE pa."paymentId" = kt."id"), 0) AS s
              FROM "KhataTransaction" kt WHERE kt."type" = 'PAYMENT') WHERE s > a`,
    },
    {
      name: 'supplier_payment_allocation_not_greater_than_payment',
      tables: ['SupplierPayment', 'SupplierPaymentAllocation'],
      columns: ['SupplierPayment.amount', 'SupplierPaymentAllocation.amount'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT sp."id" AS id, ${P('sp.amount')} AS a,
                COALESCE((SELECT SUM(${P('spa.amount')}) FROM "SupplierPaymentAllocation" spa WHERE spa."supplierPaymentId" = sp."id"), 0) AS s
              FROM "SupplierPayment" sp) WHERE s > a`,
    },
    {
      name: 'sale_return_total_equals_sum_refund_items',
      tables: ['SaleReturn', 'SaleReturnItem'], columns: ['SaleReturn.total', 'SaleReturnItem.refundAmount'],
      sql: `SELECT COUNT(*) AS c FROM (
              SELECT r."id" AS id, ${P('r.total')} AS a,
                COALESCE((SELECT SUM(${P('ri.refundAmount')}) FROM "SaleReturnItem" ri WHERE ri."saleReturnId" = r."id"), 0) AS b
              FROM "SaleReturn" r) WHERE a <> b`,
    },
  ];
}

export function checkInvariants(db, columnStatus) {
  const results = [];
  for (const spec of invariantSpecs()) {
    const record = { name: spec.name, status: 'OK', mismatchedRows: 0, detail: null };
    const missing = spec.tables.filter((t) => !tableExists(db, t));
    if (missing.length > 0) {
      results.push({ ...record, status: 'SKIPPED', detail: `missing table(s): ${missing.join(', ')}` });
      continue;
    }
    const empty = spec.tables.filter((t) => tableRowCount(db, t) === 0);
    if (empty.length > 0) {
      results.push({ ...record, status: 'SKIPPED', detail: `empty table(s): ${empty.join(', ')}` });
      continue;
    }
    const dirty = spec.columns.filter((c) => columnStatus.get(c) !== 'CLEAN');
    if (dirty.length > 0) {
      results.push({ ...record, status: 'SKIPPED', detail: `quarantined column(s): ${dirty.join(', ')}` });
      continue;
    }
    try {
      const row = scalar(db, spec.sql);
      record.mismatchedRows = row.c;
      record.status = row.c === 0 ? 'OK' : 'MISMATCH';
    } catch (err) {
      record.status = 'ERROR';
      record.detail = err.message;
    }
    results.push(record);
  }
  return results;
}

function schemaNotes(db) {
  const notes = { appliedMigrations: null, migrationNames: [], foreignKeys: {}, flags: {} };
  if (tableExists(db, '_prisma_migrations')) {
    try {
      const rows = db.prepare('SELECT migration_name FROM _prisma_migrations ORDER BY started_at').all();
      notes.appliedMigrations = rows.length;
      notes.migrationNames = rows.map((r) => r.migration_name);
    } catch { /* ignore */ }
  }
  for (const table of ['KhataTransaction', 'ExpenseHistory', 'Sale', 'SaleItem', 'Purchase']) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (!row?.sql) continue;
    notes.foreignKeys[table] = row.sql.split('\n').map((l) => l.trim()).filter((l) => l.includes('FOREIGN KEY'));
  }
  const khata = (notes.foreignKeys.KhataTransaction ?? []).join(' ');
  const hist = (notes.foreignKeys.ExpenseHistory ?? []).join(' ');
  notes.flags.khataCustomerCascade = /customerId.*ON DELETE CASCADE/i.test(khata);
  notes.flags.expenseHistoryCascade = /expenseId.*ON DELETE CASCADE/i.test(hist);
  notes.flags.protectedHistoryMigrationLooksApplied = !notes.flags.khataCustomerCascade && !notes.flags.expenseHistoryCascade;
  return notes;
}

export function profileDatabase(db, options = {}) {
  const maxPaisa = options.maxPaisa ?? PROVISIONAL_MAX_MONEY_PAISA;
  const policy = options.policy ?? POLICY;
  const sqliteVersion = db.prepare('SELECT sqlite_version() AS v').get().v;
  const journalMode = (() => { try { return db.prepare('PRAGMA journal_mode').get().journal_mode; } catch { return 'unknown'; } })();
  const integrityCheck = (() => {
    try { return db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]); }
    catch (err) { return [`ERROR: ${err.message}`]; }
  })();
  const foreignKeyViolations = (() => {
    try { return db.prepare('PRAGMA foreign_key_check').all(); } catch (err) { return [{ error: err.message }]; }
  })();

  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const rowCounts = {};
  for (const t of tables) rowCounts[t] = tableRowCount(db, t);

  const columns = MONETARY_COLUMNS.map((spec) => profileColumn(db, spec, { maxPaisa }));
  const statusMap = new Map(columns.map((c) => [`${c.table}.${c.column}`, c.status]));
  const invariants = checkInvariants(db, statusMap);
  const notes = schemaNotes(db);

  const quarantinedColumns = columns.filter((c) => c.status === 'QUARANTINED').map((c) => `${c.table}.${c.column}`);
  const mismatchedInvariants = invariants.filter((i) => i.status === 'MISMATCH' || i.status === 'ERROR').map((i) => i.name);
  const overall = quarantinedColumns.length === 0 && mismatchedInvariants.length === 0 ? 'CLEAN' : 'QUARANTINED';

  return {
    tool: 'money-profiler',
    toolVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    sqliteVersion,
    policy,
    database: {
      path: options.target?.realpath ?? null,
      givenPath: options.target?.given ?? null,
      size: options.target?.size ?? null,
      mtime: options.target?.mtime ?? null,
      sha256: options.target?.sha256 ?? null,
      inode: options.target?.ino ?? null,
      device: options.target?.dev ?? null,
      journalMode,
      readOnly: true,
      integrityCheck,
      foreignKeyViolationCount: foreignKeyViolations.length,
      warnings: options.target?.warnings ?? [],
    },
    schemaNotes: notes,
    rowCounts,
    monetaryColumnCount: columns.length,
    columns,
    invariants,
    summary: {
      overall,
      quarantinedColumns,
      mismatchedInvariants,
      cleanColumns: columns.filter((c) => c.status === 'CLEAN').length,
      quarantinedColumnCount: quarantinedColumns.length,
    },
  };
}

export default { profileColumn, checkInvariants, profileDatabase };