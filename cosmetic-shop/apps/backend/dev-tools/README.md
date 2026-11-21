# dev-tools

Developer-only scripts. They are **not** part of the shipped product and are not
loaded by the backend at runtime.

> **Never run these against a real shop database.**
> Use a disposable SQLite database only (for example the temp DBs created by
> `test-support/tempDb.js`). Several of these scripts are **UNGUARDED**: they
> hard-code `file:./shop.db`, do not read `DATABASE_URL`, and do not consult
> `scripts/lib/maintenance-safety.mjs`. They are kept here for reference and
> will be hardened or retired in a later phase.

Run them from `apps/backend` (their relative modules and the hard-coded
`./shop.db` are resolved against the current working directory).

| Script | Purpose | Writes? |
|---|---|---|
| `insert-test-products.mjs` | Seeds a test category and test products. Hard-codes `file:./shop.db` (UNGUARDED). | **Yes** — creates Category/Product rows |
| `delete_product.mjs` | Deletes product id 1 and prints the remaining products. Uses the default Prisma client (UNGUARDED). | **Yes** — deletes a Product |
| `check-admin.mjs` | Lists users (email, role, active flag). Hard-codes `file:./shop.db` (UNGUARDED). | No |
| `check-expenses.mjs` | Lists every expense and the total amount. Hard-codes `file:./shop.db` (UNGUARDED). | No |
| `check-tables.mjs` | Lists the SQLite tables. Hard-codes `file:./shop.db` (UNGUARDED). | No |
| `inspect-db.mjs` | Prints row counts for the main tables. Hard-codes `file:./shop.db` (UNGUARDED). | No |
| `check_products.mjs` | Lists products. Uses the default Prisma client (UNGUARDED). | No |
| `list_products.js` | Lists products (CommonJS). Uses the default Prisma client (UNGUARDED). | No |
| `race-test.mjs` | Customer-payment race harness. Uses a disposable temp DB via `../test-support/tempDb.js`. | Yes — temp DB only |
| `race2.mjs` | Second customer-payment race harness. Uses a disposable temp DB via `../test-support/tempDb.js`. | Yes — temp DB only |
