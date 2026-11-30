# dev-tools

Developer-only scripts. They are **not** part of the shipped product and are not
loaded by the backend at runtime.

> **Never run these against a real shop database.**
> Use a disposable SQLite database only (for example the temp DBs created by
> `test-support/tempDb.js`).

The **write-capable** tools require an explicit target (`--db`, or an explicitly
set `DATABASE_URL`; there is no hard-coded `file:./shop.db` fallback), refuse
`NODE_ENV=production` and the protected `shop.db` / `backups` unless explicitly
authorised (`--allow-production` / `--allow-real-shop`), require confirmation
(`--confirm <TOKEN>` or `--yes`), and print the RESOLVED database file before
writing. They go through `scripts/lib/maintenance-safety.mjs` and the unified
Prisma client factory.

Run them from `apps/backend` (their relative modules are resolved against the
current working directory).

| Script | Purpose | Writes? | Target safety |
|---|---|---|---|
| `insert-test-products.mjs` | Seeds a test category and test products | **Yes** — Category/Product rows | Explicit `--db` + confirmation; refuses production/protected `shop.db` |
| `delete_product.mjs` | Deletes product id 1 and prints the remainder | **Yes** — deletes a Product | Explicit `--db` + confirmation; refuses production/protected `shop.db` |
| `check-admin.mjs` | Lists users | No | Read-only diagnostic (opens `./shop.db`) |
| `check-expenses.mjs` | Lists expenses and the total | No | Read-only diagnostic |
| `check-tables.mjs` | Lists SQLite tables | No | Read-only diagnostic |
| `inspect-db.mjs` | Prints row counts | No | Read-only diagnostic |
| `check_products.mjs` | Lists products | No | Read-only diagnostic |
| `list_products.js` | Lists products (CommonJS) | No | Read-only diagnostic |
| `race-test.mjs` | Customer-payment race harness | Yes — disposable temp DB | `../test-support/tempDb.js` (test guard) |
| `race2.mjs` | Second payment race harness | Yes — disposable temp DB | `../test-support/tempDb.js` (test guard) |

The read-only diagnostics still hard-code `file:./shop.db`. They perform no
writes; they are not target-hardened because the operation is a pure read.
