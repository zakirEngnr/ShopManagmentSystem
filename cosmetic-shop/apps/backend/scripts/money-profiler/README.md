# money-profiler — READ-ONLY financial data profiler

Standalone tooling for Task 2C (financial precision migration **planning**). It
inventories and validates the 25 monetary columns of the shop database, computes
deterministic conversion predictions and fingerprints, checks the financial
invariants that hold today, and classifies every column as `CLEAN` or
`QUARANTINED`.

It **never** opens a database for writing and **never** touches the live
database. It is not a migration and it does not change any application code.

## Requirements

* Node.js **>= 22.5** (uses `node:sqlite`; the repo `.nvmrc` is 22).
* No new dependencies.

## Safety model

The tool refuses a target unless ALL of these hold (see `lib/safety.mjs`):

1. the path exists, is a regular file and is non-empty;
2. its **resolved real path** basename is not `shop.db` / `shop.db.*`;
3. it is not inside `apps/backend/backups` or `apps/backend/recovery-snapshots`;
4. it is inside an explicitly supplied `--disposable-root`;
5. `--yes-disposable` is given;
6. it is not the live database path (resolved from `DATABASE_URL`, default
   `apps/backend/shop.db`) — this catches symlink aliases;
7. its **device+inode** differ from the live database — this catches hardlinks;
8. it is not inside the application directory unless `--allow-in-repo` is given.

The database is then opened with `new DatabaseSync(path, { readOnly: true })` and
`PRAGMA query_only=ON`, so a write is impossible at the file-descriptor level.

## Usage

```bash
# from apps/backend, on Node >= 22.5
node scripts/money-profiler/profile.mjs \
  --db /tmp/copy/shop-copy.db \
  --disposable-root /tmp/copy \
  --yes-disposable \
  --json /tmp/copy/profile.json \
  --summary /tmp/copy/profile.txt
```

Options: `--db`, `--disposable-root`, `--yes-disposable`, `--json`, `--summary`,
`--allow-in-repo`, `--live-path`, `--max-paisa` (default provisional 1e15).

Exit codes: `0` CLEAN · `3` QUARANTINED · `2` refused / usage / error.

## Conversion specification (canonical)

`lib/classify.mjs` is the single source of truth:

| Class | Meaning | Action |
|---|---|---|
| `NULL` | SQL NULL | preserved as NULL |
| `EXACT_2DP` | canonical decimal has 0–2 fraction digits | exact string parse to BigInt paisa |
| `RESIDUE` | 6+ fraction digits (binary noise) within 0.25 paisa of an integer | rounded to the nearest paisa |
| `GENUINE_SUB_PAISA` | 3–5 fraction digits, or a long decimal far from an integer | **quarantined, never rounded** |
| `OUT_OF_RANGE` | `|value|` beyond the provisional maximum | quarantined |
| `NON_FINITE` / `INVALID` | NaN/Infinity, or non-numeric storage | quarantined |

Measured basis for the discriminator: values derived from a 2-decimal amount
(`paisa/100`) have canonical fraction length 0–2 and **never** 3+ (0 of ~117,000
sampled values up to Rs 1e13), while float arithmetic residue has 16–17 digits.

The migration expression `CAST(ROUND("col" * 100) AS INTEGER)` is proven to agree
with the classifier for every `EXACT_2DP`/`RESIDUE` fixture (see
`test/classify.test.mjs`).

## Policy

`lib/policy.mjs` uses Task 2C **Option A as a PROVISIONAL TEST FIXTURE only**
(owner decision D2 is NOT approved). Every report is labelled
`provisional: true`.

## Output

The JSON report contains: tool/version/node/sqlite, policy, database facts
(realpath, sha256, size, mtime, inode, journal mode, integrity, FK violations),
schema notes, row counts, the 25 column records (counts, min/max in paisa and
rupees, classes, distinct offenders, predicted paisa sum, fingerprint, status),
the financial invariants, and an overall `summary`.

## Tests and investigations

```bash
node --test scripts/money-profiler/test/classify.test.mjs \
           scripts/money-profiler/test/safety.test.mjs \
           scripts/money-profiler/test/profile.test.mjs
node scripts/money-profiler/investigations/api-precision.mjs /tmp/api-precision.json
```

`investigations/api-precision.mjs` proves whether `paisa -> rupee Number ->
decimal string -> paisa` survives every one-paisa increment. Result: it does
**not** hold up to 2^53−1 paisa; failures begin around 7.0e15 paisa. 2^52 paisa
was safe in every tested window.

## Out of scope

No schema changes, no migrations, no service/controller/validation/frontend
changes, no adapter changes, no dependency additions, no writes to any real
database. Profiling the live database is explicitly refused.