import { all, tableExists } from './sqlite.mjs';

const INCREASE_TYPES = ['SALE', 'DEBT'];
const DECREASE_TYPES = ['PAYMENT', 'RETURN'];
const KNOWN_TYPES = [...INCREASE_TYPES, ...DECREASE_TYPES];

function toPaisa(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : 0;
}

function fromPaisa(value) {
  return value / 100;
}

export function checkCustomerLedgerBalances(db) {
  if (!tableExists(db, 'Customer') || !tableExists(db, 'KhataTransaction')) {
    return {
      ok: true,
      skipped: true,
      reason: 'Customer or KhataTransaction table is missing',
      findings: [],
    };
  }

  let rows;
  try {
    rows = all(
      db,
      `SELECT c."id" AS customerId,
              c."name" AS name,
              c."balance" AS storedBalance,
              COALESCE(SUM(
                CASE
                  WHEN kt."type" IN ('SALE', 'DEBT') THEN kt."amount"
                  WHEN kt."type" IN ('PAYMENT', 'RETURN') THEN -kt."amount"
                  ELSE 0
                END
              ), 0) AS ledgerBalance,
              COALESCE(SUM(
                CASE
                  WHEN kt."type" IS NOT NULL AND kt."type" NOT IN ('SALE', 'DEBT', 'PAYMENT', 'RETURN')
                    THEN 1
                  ELSE 0
                END
              ), 0) AS unknownTypeCount
         FROM "Customer" c
         LEFT JOIN "KhataTransaction" kt ON kt."customerId" = c."id"
        GROUP BY c."id", c."name", c."balance"
        ORDER BY c."id"`,
    );
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      reason: err.message,
      findings: [{ reason: 'error', detail: err.message }],
    };
  }

  const findings = [];
  for (const row of rows) {
    const storedPaisa = toPaisa(row.storedBalance);
    const ledgerPaisa = toPaisa(row.ledgerBalance);
    const unknownTypeCount = Number(row.unknownTypeCount ?? 0);

    if (storedPaisa !== ledgerPaisa) {
      findings.push({
        reason: 'balance',
        customerId: Number(row.customerId),
        name: row.name,
        storedBalance: fromPaisa(storedPaisa),
        ledgerBalance: fromPaisa(ledgerPaisa),
        difference: fromPaisa(storedPaisa - ledgerPaisa),
      });
    }

    if (unknownTypeCount > 0) {
      findings.push({
        reason: 'unknown-type',
        customerId: Number(row.customerId),
        name: row.name,
        unknownTypeCount,
        knownTypes: KNOWN_TYPES,
      });
    }
  }

  return { ok: findings.length === 0, skipped: false, reason: null, findings };
}

export default { checkCustomerLedgerBalances };
