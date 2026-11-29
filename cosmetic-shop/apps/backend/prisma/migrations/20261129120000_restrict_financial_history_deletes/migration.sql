-- Protect financial history from destructive deletes.
--
-- Problem 1: Customer -> KhataTransaction used ON DELETE CASCADE, so deleting
-- a customer would silently delete their entire Khata ledger (credit sales and
-- payments). The customer service already answers 409 for a customer with
-- ledger rows or sales; this migration makes the DATABASE enforce it too:
-- ON DELETE RESTRICT.
--
-- Problem 2: Expense -> ExpenseHistory used ON DELETE CASCADE, so a physical
-- delete of an expense would destroy its audit trail. Ordinary expense
-- deletion is already a soft delete (Expense.deletedAt); this migration makes
-- a physical delete fail while audit rows exist: ON DELETE RESTRICT.
--
-- SQLite cannot ALTER a foreign-key action in place, so both tables are rebuilt
-- with the standard Prisma "RedefineTables" pattern: create a replacement,
-- copy EVERY row, drop the old table and rename the replacement. No row is
-- discarded and no unrelated table is recreated. Foreign-key enforcement is
-- switched off while the replacement is swapped in, exactly like the existing
-- migrations 20261112184500_fix_fk_actions and
-- 20261125090000_add_sale_returns.
--
-- KhataTransaction is referenced by PaymentAllocation, so the swap must not
-- cascade into the allocations: with foreign_keys=OFF the implicit DELETE that
-- DROP TABLE performs cannot fire. The migration is verified against a
-- populated copy of a real database (row counts of KhataTransaction,
-- PaymentAllocation, Expense and ExpenseHistory are compared before/after).

-- RedefineTables: ExpenseHistory (ON DELETE CASCADE -> RESTRICT)
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ExpenseHistory" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "expenseId" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "snapshot" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExpenseHistory_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_ExpenseHistory" ("action", "createdAt", "expenseId", "id", "snapshot") SELECT "action", "createdAt", "expenseId", "id", "snapshot" FROM "ExpenseHistory";
DROP TABLE "ExpenseHistory";
ALTER TABLE "new_ExpenseHistory" RENAME TO "ExpenseHistory";
CREATE INDEX "ExpenseHistory_expenseId_idx" ON "ExpenseHistory"("expenseId");
CREATE INDEX "ExpenseHistory_createdAt_idx" ON "ExpenseHistory"("createdAt");

-- RedefineTables: KhataTransaction (ON DELETE CASCADE -> RESTRICT)
CREATE TABLE "new_KhataTransaction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "customerId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "description" TEXT,
    "idempotencyKey" TEXT,
    "saleId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KhataTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "KhataTransaction_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_KhataTransaction" ("amount", "createdAt", "customerId", "description", "id", "idempotencyKey", "saleId", "type") SELECT "amount", "createdAt", "customerId", "description", "id", "idempotencyKey", "saleId", "type" FROM "KhataTransaction";
DROP TABLE "KhataTransaction";
ALTER TABLE "new_KhataTransaction" RENAME TO "KhataTransaction";
CREATE UNIQUE INDEX "KhataTransaction_idempotencyKey_key" ON "KhataTransaction"("idempotencyKey");
CREATE INDEX "KhataTransaction_customerId_createdAt_idx" ON "KhataTransaction"("customerId", "createdAt");
CREATE INDEX "KhataTransaction_saleId_idx" ON "KhataTransaction"("saleId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;