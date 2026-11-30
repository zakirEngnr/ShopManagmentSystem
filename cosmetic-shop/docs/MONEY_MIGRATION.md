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
true for any of the 25 columns. It reproduces the profiler classifier
(`scripts/money-profiler/lib/classify.mjs`) **exactly**, in pure SQLite SQL:

- the declared column type is not `REAL`,
- a value is stored as a non-REAL type, or `ABS(value) > MAX_MONEY_RUPEES`
  (Rs 10,000,000,000,000),
- a value is a **genuine sub-paisa** value,
- a `money.unit` marker already exists.

The genuine-sub-paisa test no longer uses a fixed 0.25-paisa tolerance (which
wrongly accepted e.g. `10.001`). Every value is projected into one scan table
and its **shortest round-trip decimal** is recovered with `printf('%.15g')`
(falling back to `%.16g`). A value that needs 17 significant digits (neither
rendering round-trips) is classified by its fraction length
`17 - integerDigits`; an exponent rendering by
`(-exponent - 1) + mantissaDigits`. Then:

| fraction digits of the shortest decimal | class | action |
|---|---|---|
| 0, 1, 2 | exact 2dp | convert |
| 3, 4, 5 | genuine sub-paisa | **abort** |
| 6+ | binary-noise band | convert only if within 0.25 paisa of an integer paisa |

So `10.001`, `1.005`, `2.675`, `0.005`, `-1.005` (3 fraction digits) abort the
migration, while `0.30000000000000004`, `1.2000000000000002`, every exact
2-decimal value and every value near Rs 10^13 still convert exactly. The SQL
guard was validated against the profiler classifier on 188,748 values with zero
decision mismatches and zero conversion mismatches (`test/money-guard.test.js`).

The Task 2C.1 profiler (`scripts/money-profiler/`) remains the recommended
independent pre-flight (`overall: CLEAN`, `monetaryState: LEGACY_RUPEES`), but
the migration no longer depends on it: the SQL guard enforces the classifier by
itself.

## Startup guard (read-only)

The backend entrypoint (`src/index.js` -> `checkStartupReadiness` ->
`checkDatabaseHealth`) refuses to serve a database whose monetary unit and
migration history disagree. The decision is pure
(`decideMonetaryStartup` in `src/utils/databaseCompatibility.js`) and never
migrates anything:

| state | monetary migration history | result |
|---|---|---|
| LEGACY_RUPEES (REAL, no PAISA marker) | not recorded (pending) | **allow** (warning: rupees) |
| LEGACY_RUPEES | recorded as applied | refuse (contradiction) |
| LEGACY_RUPEES | recorded as failed | refuse (incomplete history) |
| PAISA_INTEGER | recorded and finished | **allow** |
| PAISA_INTEGER | missing / failed | refuse (conversion may be unrecorded) |
| INVALID_OR_MIXED / contradictory marker | any | refuse |

A refusal names the reason and the migration. The guard never enables a
migration at startup and never edits `_prisma_migrations`.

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

## Maintenance and recovery

- `clean-shop-data.mjs` clears shop data but **preserves** the `money.unit`
  marker in `Setting` (it is schema-level state, not shop data). Deleting it
  would turn a valid PAISA database into `INVALID_OR_MIXED`, which the startup
  guard refuses. `clean-shop-data` therefore leaves a startable database.
- `wipe-data.mjs` also preserves `Setting.money.unit`: its core
  (`scripts/lib/wipe-shop-data.mjs`) empties what is safe to empty and keeps the
  marker. A PAISA database therefore stays `PAISA_INTEGER` after a wipe; a
  legacy database stays `LEGACY_RUPEES` and no marker is invented.
- `prisma/seed.js` only upserts reference data (it never deletes rows and never
  touches `money.unit`). It writes sample money as **exact integer paisa
  (BigInt)** via the shared money utility and seeds **only** a `PAISA_INTEGER`
  database. It refuses `NODE_ENV=production` **unconditionally** (there is no
  override), a database that does not exist, `LEGACY_RUPEES` (fail closed, so it
  never stores paisa in rupee columns) and `INVALID_OR_MIXED`; it prints the
  resolved database file before writing.
- The write-capable `dev-tools/*` scripts now require an explicit target and
  refuse `NODE_ENV=production` / the protected `shop.db` unless explicitly
  authorised; they never touch `money.unit`.
- `clean-shop-data.mjs` and `reset-admin.mjs` require explicit confirmation
  (and `--allow-real-shop` for the real `shop.db`, and refuse
  `NODE_ENV=production` by default). They never run automatically.
- `scripts/db-reconcile/` and `scripts/money-profiler/` refuse the live
  `shop.db` and its backups in every mode (`reconcile --apply` additionally
  requires `--yes-disposable` and a disposable root), so they cannot write the
  active database.
- Recovery is an explicit, bounded exception to the startup guard: the startup
  guard only runs in `src/index.js` → `checkStartupReadiness`; `restore-backup.mjs`
  / `performRestore` do not call it. Restoring a **verified** backup over an
  `INVALID_OR_MIXED` database therefore remains possible; the previous database
  is kept as a verified recovery copy, the restore refuses while the app is
  running, and the startup guard still refuses the result if the restored
  database is not startable.