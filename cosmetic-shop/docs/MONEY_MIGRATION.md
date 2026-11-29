# Money unit migration: REAL rupees -> INTEGER paisa

Migration: `prisma/migrations/20261201000000_money_integer_paisa/`
Prerequisite: `prisma/migrations/20261129120000_restrict_financial_history_deletes/`
(the RESTRICT migration MUST be applied first — it rebuilds `KhataTransaction`
with `amount REAL`; reversing the order leaves paisa values in a REAL column,
which the monetary-state classifier reports as `INVALID_OR_MIXED`).

## Scope

Converts the 25 monetary columns in `src/utils/financialPolicy.js`
`MONETARY_COLUMNS` from SQLite `REAL` rupees to SQLite `INTEGER` paisa.
It does not touch quantities, identifiers, counters or non-monetary columns.
`ExpenseHistory.snapshot` is copied byte-for-byte (historical snapshots stay in
rupees).

## Conversion

The migration uses an **exact decimal-string conversion**, not float
multiplication:

```
CAST(REPLACE(printf('%.2f', "col"), '.', '') AS INTEGER)
```

For a legacy value that is exactly two decimal places (the accepted class), the
formatted string is the exact decimal (e.g. `100.50` -> `"100.50"` -> `"10050"`
-> `10050`). NULL stays NULL (`CASE WHEN col IS NULL THEN NULL ELSE ... END`).

## Pre-flight guard (inside the transaction)

A guard table with `CHECK (ok = 1)` aborts the transaction when any of these is
true for any of the 25 columns:

- the declared column type is not `REAL`,
- a stored value is not finite / is stored as non-REAL,
- `ABS(value) > MAX_MONEY_RUPEES` (Rs 10,000,000,000,000),
- `ABS(value*100 - ROUND(value*100)) > 0.25` paisa (a genuine sub-paisa value),
- a `money.unit` marker already exists.

The authoritative pre-flight is the Task 2C.1 profiler
(`scripts/money-profiler/`), which must report `overall: CLEAN` and
`monetaryState: LEGACY_RUPEES` on a disposable copy before the migration runs.
The SQL guard is defence-in-depth for the high-risk classes.

## Transaction

```
PRAGMA foreign_keys=OFF;   -- BEFORE BEGIN (a no-op inside a transaction)
BEGIN;
  guard
  rebuild 15 tables -> INTEGER, convert 25 columns, recreate indexes
  in-transaction check: all 25 columns are INTEGER
  INSERT Setting money.unit = PAISA   -- final data operation
COMMIT;
PRAGMA foreign_keys=ON;
```

Prisma does NOT wrap SQLite migrations in a transaction; the explicit
`BEGIN/COMMIT` is what makes a failure at any point roll back completely.

## Prisma schema

All 25 `Float`/`Float?` monetary fields are now `BigInt`/`BigInt?`; ordinary
`Int` fields (stock, quantity, counters, ids) are unchanged. The client factory
(`src/db/prismaClientFactory.js`) already uses `intMode: 'bigint'`.

## Failure and recovery

- Failure before `COMMIT` (any point): the transaction rolls back; the database
  remains `LEGACY_RUPEES` (REAL, rupees, no marker) with one failed
  `_prisma_migrations` row. `prisma migrate resolve --rolled-back <name>` is
  safe only after independently confirming the full rollback.
- Failure after `COMMIT` but before Prisma bookkeeping: the database is
  `PAISA_INTEGER` with an incomplete migration history. It is **not**
  production-ready. A retry is refused by the guard (no double conversion).
  Restore the verified pre-migration backup.
- `P3018` = failed migration; `P3009` = a failed migration blocks new ones.
- Never edit `_prisma_migrations` by hand; never retry a partially converted or
  committed-but-unrecorded database.
- Marker/type contradiction (`REAL` + PAISA, or `INTEGER` without PAISA) is
  `INVALID_OR_MIXED`: restore from backup.

## Validation after conversion

Compare every row by primary key: `paisa == exact decimal rupees × 100`, NULLs
stay NULL, row counts unchanged, indexes/triggers/foreign keys unchanged,
`ExpenseHistory.snapshot` byte-identical, `PRAGMA integrity_check = ok`,
`PRAGMA foreign_key_check` empty, and every financial invariant holds in
integer paisa. `prisma migrate status` must report "Database schema is up to
date" and a re-deploy must report "No pending migrations to apply."

## Transitional note

The financial services still perform rupee `Number` arithmetic. They must be
converted to paisa (`src/utils/financialPolicy.js` serializers / BigInt) before
the application is run against a migrated database. Until then a migrated
database is not application-ready.