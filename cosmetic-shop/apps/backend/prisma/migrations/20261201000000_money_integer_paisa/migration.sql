-- Convert all 25 monetary columns from SQLite REAL rupees to INTEGER paisa.
-- Generated from src/utils/financialPolicy.js MONETARY_COLUMNS and the
-- post-RESTRICT schema. Explicit transaction; FK enforcement is disabled
-- BEFORE BEGIN (it is a no-op inside a transaction); the PAISA marker is the
-- final transactional data operation. See docs/MONEY_MIGRATION.md.
PRAGMA foreign_keys=OFF;
BEGIN;

-- PRE-FLIGHT: abort (inside the transaction) if any monetary column is not
-- REAL, any stored value is not a finite REAL rupee amount inside the
-- approved maximum, any value is a genuine sub-paisa (> 0.25 paisa from an
-- integer), or a money.unit marker already exists.
CREATE TABLE "_money_migration_guard" ("ok" INTEGER NOT NULL CHECK ("ok" = 1));
INSERT INTO "_money_migration_guard" ("ok")
SELECT CASE WHEN (SELECT COUNT(*) FROM (SELECT 1 FROM pragma_table_info('Product') WHERE name='costPrice' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Product" WHERE "costPrice" IS NOT NULL AND (typeof("costPrice") <> 'real' OR ABS("costPrice") > 10000000000000 OR ABS("costPrice" * 100 - ROUND("costPrice" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Product') WHERE name='sellPrice' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Product" WHERE "sellPrice" IS NOT NULL AND (typeof("sellPrice") <> 'real' OR ABS("sellPrice") > 10000000000000 OR ABS("sellPrice" * 100 - ROUND("sellPrice" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Supplier') WHERE name='balance' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Supplier" WHERE "balance" IS NOT NULL AND (typeof("balance") <> 'real' OR ABS("balance") > 10000000000000 OR ABS("balance" * 100 - ROUND("balance" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Purchase') WHERE name='totalAmount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Purchase" WHERE "totalAmount" IS NOT NULL AND (typeof("totalAmount") <> 'real' OR ABS("totalAmount") > 10000000000000 OR ABS("totalAmount" * 100 - ROUND("totalAmount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Purchase') WHERE name='paidAmount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Purchase" WHERE "paidAmount" IS NOT NULL AND (typeof("paidAmount") <> 'real' OR ABS("paidAmount") > 10000000000000 OR ABS("paidAmount" * 100 - ROUND("paidAmount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('PurchaseItem') WHERE name='unitCost' AND type <> 'REAL' UNION ALL SELECT 1 FROM "PurchaseItem" WHERE "unitCost" IS NOT NULL AND (typeof("unitCost") <> 'real' OR ABS("unitCost") > 10000000000000 OR ABS("unitCost" * 100 - ROUND("unitCost" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('PurchaseItem') WHERE name='total' AND type <> 'REAL' UNION ALL SELECT 1 FROM "PurchaseItem" WHERE "total" IS NOT NULL AND (typeof("total") <> 'real' OR ABS("total") > 10000000000000 OR ABS("total" * 100 - ROUND("total" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SupplierPayment') WHERE name='amount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SupplierPayment" WHERE "amount" IS NOT NULL AND (typeof("amount") <> 'real' OR ABS("amount") > 10000000000000 OR ABS("amount" * 100 - ROUND("amount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SupplierPaymentAllocation') WHERE name='amount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SupplierPaymentAllocation" WHERE "amount" IS NOT NULL AND (typeof("amount") <> 'real' OR ABS("amount") > 10000000000000 OR ABS("amount" * 100 - ROUND("amount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='subtotal' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Sale" WHERE "subtotal" IS NOT NULL AND (typeof("subtotal") <> 'real' OR ABS("subtotal") > 10000000000000 OR ABS("subtotal" * 100 - ROUND("subtotal" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='discount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Sale" WHERE "discount" IS NOT NULL AND (typeof("discount") <> 'real' OR ABS("discount") > 10000000000000 OR ABS("discount" * 100 - ROUND("discount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='total' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Sale" WHERE "total" IS NOT NULL AND (typeof("total") <> 'real' OR ABS("total") > 10000000000000 OR ABS("total" * 100 - ROUND("total" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='recognizedAmount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Sale" WHERE "recognizedAmount" IS NOT NULL AND (typeof("recognizedAmount") <> 'real' OR ABS("recognizedAmount") > 10000000000000 OR ABS("recognizedAmount" * 100 - ROUND("recognizedAmount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='cashReceived' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Sale" WHERE "cashReceived" IS NOT NULL AND (typeof("cashReceived") <> 'real' OR ABS("cashReceived") > 10000000000000 OR ABS("cashReceived" * 100 - ROUND("cashReceived" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SaleItem') WHERE name='unitPrice' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SaleItem" WHERE "unitPrice" IS NOT NULL AND (typeof("unitPrice") <> 'real' OR ABS("unitPrice") > 10000000000000 OR ABS("unitPrice" * 100 - ROUND("unitPrice" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SaleItem') WHERE name='unitCost' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SaleItem" WHERE "unitCost" IS NOT NULL AND (typeof("unitCost") <> 'real' OR ABS("unitCost") > 10000000000000 OR ABS("unitCost" * 100 - ROUND("unitCost" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SaleItem') WHERE name='total' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SaleItem" WHERE "total" IS NOT NULL AND (typeof("total") <> 'real' OR ABS("total") > 10000000000000 OR ABS("total" * 100 - ROUND("total" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SaleReturn') WHERE name='total' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SaleReturn" WHERE "total" IS NOT NULL AND (typeof("total") <> 'real' OR ABS("total") > 10000000000000 OR ABS("total" * 100 - ROUND("total" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SaleReturnItem') WHERE name='refundAmount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SaleReturnItem" WHERE "refundAmount" IS NOT NULL AND (typeof("refundAmount") <> 'real' OR ABS("refundAmount") > 10000000000000 OR ABS("refundAmount" * 100 - ROUND("refundAmount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('SaleReturnItem') WHERE name='unitCost' AND type <> 'REAL' UNION ALL SELECT 1 FROM "SaleReturnItem" WHERE "unitCost" IS NOT NULL AND (typeof("unitCost") <> 'real' OR ABS("unitCost") > 10000000000000 OR ABS("unitCost" * 100 - ROUND("unitCost" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('StockAdjust') WHERE name='unitCost' AND type <> 'REAL' UNION ALL SELECT 1 FROM "StockAdjust" WHERE "unitCost" IS NOT NULL AND (typeof("unitCost") <> 'real' OR ABS("unitCost") > 10000000000000 OR ABS("unitCost" * 100 - ROUND("unitCost" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Expense') WHERE name='amount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Expense" WHERE "amount" IS NOT NULL AND (typeof("amount") <> 'real' OR ABS("amount") > 10000000000000 OR ABS("amount" * 100 - ROUND("amount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('Customer') WHERE name='balance' AND type <> 'REAL' UNION ALL SELECT 1 FROM "Customer" WHERE "balance" IS NOT NULL AND (typeof("balance") <> 'real' OR ABS("balance") > 10000000000000 OR ABS("balance" * 100 - ROUND("balance" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('KhataTransaction') WHERE name='amount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "KhataTransaction" WHERE "amount" IS NOT NULL AND (typeof("amount") <> 'real' OR ABS("amount") > 10000000000000 OR ABS("amount" * 100 - ROUND("amount" * 100)) > 0.25) UNION ALL SELECT 1 FROM pragma_table_info('PaymentAllocation') WHERE name='amount' AND type <> 'REAL' UNION ALL SELECT 1 FROM "PaymentAllocation" WHERE "amount" IS NOT NULL AND (typeof("amount") <> 'real' OR ABS("amount") > 10000000000000 OR ABS("amount" * 100 - ROUND("amount" * 100)) > 0.25) UNION ALL SELECT 1 FROM "Setting" WHERE "key" = 'money.unit')) = 0 THEN 1 ELSE 0 END;
DROP TABLE "_money_migration_guard";

-- REBUILD + CONVERT (exact decimal-string conversion: printf %.2f, strip .)
CREATE TABLE "new_Product" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sku" TEXT NOT NULL,
    "barcode" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "costPrice" INTEGER NOT NULL,
    "sellPrice" INTEGER NOT NULL,
    "stock" INTEGER NOT NULL DEFAULT 0,
    "lowStockAt" INTEGER NOT NULL DEFAULT 5,
    "expiryDate" DATETIME,
    "imageUrl" TEXT,
    "categoryId" INTEGER NOT NULL,
    "brandId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Product_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Product" ("id", "sku", "barcode", "name", "type", "costPrice", "sellPrice", "stock", "lowStockAt", "expiryDate", "imageUrl", "categoryId", "brandId", "createdAt", "updatedAt") SELECT "id", "sku", "barcode", "name", "type", CAST(REPLACE(printf('%.2f', "costPrice"), '.', '') AS INTEGER), CAST(REPLACE(printf('%.2f', "sellPrice"), '.', '') AS INTEGER), "stock", "lowStockAt", "expiryDate", "imageUrl", "categoryId", "brandId", "createdAt", "updatedAt" FROM "Product";
DROP TABLE "Product";
ALTER TABLE "new_Product" RENAME TO "Product";
CREATE UNIQUE INDEX "Product_sku_key" ON "Product"("sku");
CREATE UNIQUE INDEX "Product_barcode_key" ON "Product"("barcode");
CREATE INDEX "Product_name_idx" ON "Product"("name");
CREATE INDEX "Product_barcode_idx" ON "Product"("barcode");
CREATE INDEX "Product_type_idx" ON "Product"("type");
CREATE TABLE "new_Supplier" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "notes" TEXT,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Supplier" ("id", "name", "phone", "email", "address", "notes", "balance", "createdAt", "updatedAt") SELECT "id", "name", "phone", "email", "address", "notes", CAST(REPLACE(printf('%.2f', "balance"), '.', '') AS INTEGER), "createdAt", "updatedAt" FROM "Supplier";
DROP TABLE "Supplier";
ALTER TABLE "new_Supplier" RENAME TO "Supplier";
CREATE INDEX "Supplier_name_idx" ON "Supplier"("name");
CREATE TABLE "new_Purchase" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "supplierId" INTEGER NOT NULL,
    "totalAmount" INTEGER NOT NULL,
    "paidAmount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'UNPAID',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "idempotencyKey" TEXT,
    CONSTRAINT "Purchase_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Purchase" ("id", "supplierId", "totalAmount", "paidAmount", "status", "createdAt", "idempotencyKey") SELECT "id", "supplierId", CAST(REPLACE(printf('%.2f', "totalAmount"), '.', '') AS INTEGER), CAST(REPLACE(printf('%.2f', "paidAmount"), '.', '') AS INTEGER), "status", "createdAt", "idempotencyKey" FROM "Purchase";
DROP TABLE "Purchase";
ALTER TABLE "new_Purchase" RENAME TO "Purchase";
CREATE INDEX "Purchase_supplierId_idx" ON "Purchase"("supplierId");
CREATE INDEX "Purchase_createdAt_idx" ON "Purchase"("createdAt");
CREATE UNIQUE INDEX "Purchase_idempotencyKey_key" ON "Purchase"("idempotencyKey");
CREATE TABLE "new_PurchaseItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "purchaseId" INTEGER NOT NULL,
    "productId" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCost" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    CONSTRAINT "PurchaseItem_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PurchaseItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_PurchaseItem" ("id", "purchaseId", "productId", "quantity", "unitCost", "total") SELECT "id", "purchaseId", "productId", "quantity", CAST(REPLACE(printf('%.2f', "unitCost"), '.', '') AS INTEGER), CAST(REPLACE(printf('%.2f', "total"), '.', '') AS INTEGER) FROM "PurchaseItem";
DROP TABLE "PurchaseItem";
ALTER TABLE "new_PurchaseItem" RENAME TO "PurchaseItem";
CREATE INDEX "PurchaseItem_purchaseId_idx" ON "PurchaseItem"("purchaseId");
CREATE INDEX "PurchaseItem_productId_idx" ON "PurchaseItem"("productId");
CREATE TABLE "new_SupplierPayment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "supplierId" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "idempotencyKey" TEXT,
    CONSTRAINT "SupplierPayment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_SupplierPayment" ("id", "supplierId", "amount", "description", "createdAt", "idempotencyKey") SELECT "id", "supplierId", CAST(REPLACE(printf('%.2f', "amount"), '.', '') AS INTEGER), "description", "createdAt", "idempotencyKey" FROM "SupplierPayment";
DROP TABLE "SupplierPayment";
ALTER TABLE "new_SupplierPayment" RENAME TO "SupplierPayment";
CREATE INDEX "SupplierPayment_supplierId_idx" ON "SupplierPayment"("supplierId");
CREATE INDEX "SupplierPayment_createdAt_idx" ON "SupplierPayment"("createdAt");
CREATE UNIQUE INDEX "SupplierPayment_idempotencyKey_key" ON "SupplierPayment"("idempotencyKey");
CREATE TABLE "new_SupplierPaymentAllocation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "supplierPaymentId" INTEGER NOT NULL,
    "purchaseId" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierPaymentAllocation_supplierPaymentId_fkey" FOREIGN KEY ("supplierPaymentId") REFERENCES "SupplierPayment" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SupplierPaymentAllocation_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_SupplierPaymentAllocation" ("id", "supplierPaymentId", "purchaseId", "amount", "createdAt") SELECT "id", "supplierPaymentId", "purchaseId", CAST(REPLACE(printf('%.2f', "amount"), '.', '') AS INTEGER), "createdAt" FROM "SupplierPaymentAllocation";
DROP TABLE "SupplierPaymentAllocation";
ALTER TABLE "new_SupplierPaymentAllocation" RENAME TO "SupplierPaymentAllocation";
CREATE INDEX "SupplierPaymentAllocation_supplierPaymentId_idx" ON "SupplierPaymentAllocation"("supplierPaymentId");
CREATE INDEX "SupplierPaymentAllocation_purchaseId_idx" ON "SupplierPaymentAllocation"("purchaseId");
CREATE TABLE "new_Sale" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "invoiceNo" TEXT NOT NULL,
    "subtotal" INTEGER NOT NULL,
    "discount" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "customerId" INTEGER, "recognizedAmount" INTEGER NOT NULL DEFAULT 0, "idempotencyKey" TEXT, "cashReceived" INTEGER,
    CONSTRAINT "Sale_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Sale" ("id", "invoiceNo", "subtotal", "discount", "total", "paymentMethod", "createdAt", "customerId", "recognizedAmount", "idempotencyKey", "cashReceived") SELECT "id", "invoiceNo", CAST(REPLACE(printf('%.2f', "subtotal"), '.', '') AS INTEGER), CAST(REPLACE(printf('%.2f', "discount"), '.', '') AS INTEGER), CAST(REPLACE(printf('%.2f', "total"), '.', '') AS INTEGER), "paymentMethod", "createdAt", "customerId", CAST(REPLACE(printf('%.2f', "recognizedAmount"), '.', '') AS INTEGER), "idempotencyKey", CASE WHEN "cashReceived" IS NULL THEN NULL ELSE CAST(REPLACE(printf('%.2f', "cashReceived"), '.', '') AS INTEGER) END FROM "Sale";
DROP TABLE "Sale";
ALTER TABLE "new_Sale" RENAME TO "Sale";
CREATE UNIQUE INDEX "Sale_invoiceNo_key" ON "Sale"("invoiceNo");
CREATE INDEX "Sale_customerId_idx" ON "Sale"("customerId");
CREATE UNIQUE INDEX "Sale_idempotencyKey_key" ON "Sale"("idempotencyKey");
CREATE TABLE "new_SaleItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "saleId" INTEGER NOT NULL,
    "productId" INTEGER,
    "manualName" TEXT,
    "quantity" INTEGER NOT NULL,
    "unitPrice" INTEGER NOT NULL,
    "unitCost" INTEGER,
    "total" INTEGER NOT NULL,
    "returnedQuantity" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "SaleItem_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SaleItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_SaleItem" ("id", "saleId", "productId", "manualName", "quantity", "unitPrice", "unitCost", "total", "returnedQuantity") SELECT "id", "saleId", "productId", "manualName", "quantity", CAST(REPLACE(printf('%.2f', "unitPrice"), '.', '') AS INTEGER), CASE WHEN "unitCost" IS NULL THEN NULL ELSE CAST(REPLACE(printf('%.2f', "unitCost"), '.', '') AS INTEGER) END, CAST(REPLACE(printf('%.2f', "total"), '.', '') AS INTEGER), "returnedQuantity" FROM "SaleItem";
DROP TABLE "SaleItem";
ALTER TABLE "new_SaleItem" RENAME TO "SaleItem";
CREATE INDEX "SaleItem_saleId_idx" ON "SaleItem"("saleId");
CREATE INDEX "SaleItem_productId_idx" ON "SaleItem"("productId");
CREATE TABLE "new_SaleReturn" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "saleId" INTEGER NOT NULL,
    "customerId" INTEGER,
    "refundMethod" TEXT NOT NULL CHECK ("refundMethod" IN ('CASH', 'KHATA')),
    "total" INTEGER NOT NULL,
    "reason" TEXT,
    "note" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SaleReturn_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SaleReturn_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_SaleReturn" ("id", "saleId", "customerId", "refundMethod", "total", "reason", "note", "idempotencyKey", "createdAt") SELECT "id", "saleId", "customerId", "refundMethod", CAST(REPLACE(printf('%.2f', "total"), '.', '') AS INTEGER), "reason", "note", "idempotencyKey", "createdAt" FROM "SaleReturn";
DROP TABLE "SaleReturn";
ALTER TABLE "new_SaleReturn" RENAME TO "SaleReturn";
CREATE UNIQUE INDEX "SaleReturn_idempotencyKey_key" ON "SaleReturn"("idempotencyKey");
CREATE INDEX "SaleReturn_saleId_idx" ON "SaleReturn"("saleId");
CREATE INDEX "SaleReturn_createdAt_idx" ON "SaleReturn"("createdAt");
CREATE TABLE "new_SaleReturnItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "saleReturnId" INTEGER NOT NULL,
    "saleItemId" INTEGER NOT NULL,
    "productId" INTEGER,
    "quantity" INTEGER NOT NULL,
    "refundAmount" INTEGER NOT NULL,
    "unitCost" INTEGER,
    "restock" BOOLEAN NOT NULL,
    CONSTRAINT "SaleReturnItem_saleReturnId_fkey" FOREIGN KEY ("saleReturnId") REFERENCES "SaleReturn" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SaleReturnItem_saleItemId_fkey" FOREIGN KEY ("saleItemId") REFERENCES "SaleItem" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SaleReturnItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_SaleReturnItem" ("id", "saleReturnId", "saleItemId", "productId", "quantity", "refundAmount", "unitCost", "restock") SELECT "id", "saleReturnId", "saleItemId", "productId", "quantity", CAST(REPLACE(printf('%.2f', "refundAmount"), '.', '') AS INTEGER), CASE WHEN "unitCost" IS NULL THEN NULL ELSE CAST(REPLACE(printf('%.2f', "unitCost"), '.', '') AS INTEGER) END, "restock" FROM "SaleReturnItem";
DROP TABLE "SaleReturnItem";
ALTER TABLE "new_SaleReturnItem" RENAME TO "SaleReturnItem";
CREATE INDEX "SaleReturnItem_saleItemId_idx" ON "SaleReturnItem"("saleItemId");
CREATE TABLE "new_StockAdjust" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "productId" INTEGER NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "unitCost" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StockAdjust_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_StockAdjust" ("id", "productId", "delta", "reason", "unitCost", "createdAt") SELECT "id", "productId", "delta", "reason", CASE WHEN "unitCost" IS NULL THEN NULL ELSE CAST(REPLACE(printf('%.2f', "unitCost"), '.', '') AS INTEGER) END, "createdAt" FROM "StockAdjust";
DROP TABLE "StockAdjust";
ALTER TABLE "new_StockAdjust" RENAME TO "StockAdjust";
CREATE INDEX "StockAdjust_productId_idx" ON "StockAdjust"("productId");
CREATE TABLE "new_Expense" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "date" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
, "expenseName" TEXT, "deletedAt" DATETIME, "updatedAt" DATETIME);
INSERT INTO "new_Expense" ("id", "date", "category", "description", "amount", "createdAt", "expenseName", "deletedAt", "updatedAt") SELECT "id", "date", "category", "description", CAST(REPLACE(printf('%.2f', "amount"), '.', '') AS INTEGER), "createdAt", "expenseName", "deletedAt", "updatedAt" FROM "Expense";
DROP TABLE "Expense";
ALTER TABLE "new_Expense" RENAME TO "Expense";
CREATE INDEX "Expense_date_idx" ON "Expense"("date");
CREATE INDEX "Expense_expenseName_idx" ON "Expense"("expenseName");
CREATE INDEX "Expense_deletedAt_idx" ON "Expense"("deletedAt");
CREATE TABLE "new_Customer" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "notes" TEXT,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
, "type" TEXT NOT NULL DEFAULT 'RETAIL');
INSERT INTO "new_Customer" ("id", "name", "phone", "email", "address", "notes", "balance", "createdAt", "updatedAt", "type") SELECT "id", "name", "phone", "email", "address", "notes", CAST(REPLACE(printf('%.2f', "balance"), '.', '') AS INTEGER), "createdAt", "updatedAt", "type" FROM "Customer";
DROP TABLE "Customer";
ALTER TABLE "new_Customer" RENAME TO "Customer";
CREATE UNIQUE INDEX "Customer_phone_key" ON "Customer"("phone");
CREATE INDEX "Customer_name_idx" ON "Customer"("name");
CREATE INDEX "Customer_type_idx" ON "Customer"("type");
CREATE TABLE "new_KhataTransaction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "customerId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "description" TEXT,
    "idempotencyKey" TEXT,
    "saleId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KhataTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "KhataTransaction_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_KhataTransaction" ("id", "customerId", "type", "amount", "description", "idempotencyKey", "saleId", "createdAt") SELECT "id", "customerId", "type", CAST(REPLACE(printf('%.2f', "amount"), '.', '') AS INTEGER), "description", "idempotencyKey", "saleId", "createdAt" FROM "KhataTransaction";
DROP TABLE "KhataTransaction";
ALTER TABLE "new_KhataTransaction" RENAME TO "KhataTransaction";
CREATE UNIQUE INDEX "KhataTransaction_idempotencyKey_key" ON "KhataTransaction"("idempotencyKey");
CREATE INDEX "KhataTransaction_customerId_createdAt_idx" ON "KhataTransaction"("customerId", "createdAt");
CREATE INDEX "KhataTransaction_saleId_idx" ON "KhataTransaction"("saleId");
CREATE TABLE "new_PaymentAllocation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "paymentId" INTEGER NOT NULL,
    "saleId" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "KhataTransaction" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PaymentAllocation_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_PaymentAllocation" ("id", "paymentId", "saleId", "amount", "createdAt") SELECT "id", "paymentId", "saleId", CAST(REPLACE(printf('%.2f', "amount"), '.', '') AS INTEGER), "createdAt" FROM "PaymentAllocation";
DROP TABLE "PaymentAllocation";
ALTER TABLE "new_PaymentAllocation" RENAME TO "PaymentAllocation";
CREATE INDEX "PaymentAllocation_paymentId_idx" ON "PaymentAllocation"("paymentId");
CREATE INDEX "PaymentAllocation_saleId_idx" ON "PaymentAllocation"("saleId");
CREATE UNIQUE INDEX "PaymentAllocation_paymentId_saleId_key" ON "PaymentAllocation"("paymentId", "saleId");

-- IN-TRANSACTION STRUCTURE CHECK: all 25 columns must now be INTEGER.
CREATE TABLE "_money_postcheck" ("ok" INTEGER NOT NULL CHECK ("ok" = 1));
INSERT INTO "_money_postcheck" ("ok")
SELECT CASE WHEN (SELECT COUNT(*) FROM (SELECT 1 FROM pragma_table_info('Product') WHERE name='costPrice' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Product') WHERE name='sellPrice' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Supplier') WHERE name='balance' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Purchase') WHERE name='totalAmount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Purchase') WHERE name='paidAmount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('PurchaseItem') WHERE name='unitCost' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('PurchaseItem') WHERE name='total' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SupplierPayment') WHERE name='amount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SupplierPaymentAllocation') WHERE name='amount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='subtotal' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='discount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='total' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='recognizedAmount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Sale') WHERE name='cashReceived' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SaleItem') WHERE name='unitPrice' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SaleItem') WHERE name='unitCost' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SaleItem') WHERE name='total' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SaleReturn') WHERE name='total' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SaleReturnItem') WHERE name='refundAmount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('SaleReturnItem') WHERE name='unitCost' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('StockAdjust') WHERE name='unitCost' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Expense') WHERE name='amount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('Customer') WHERE name='balance' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('KhataTransaction') WHERE name='amount' AND type='INTEGER' UNION ALL SELECT 1 FROM pragma_table_info('PaymentAllocation') WHERE name='amount' AND type='INTEGER')) = 25 THEN 1 ELSE 0 END;
DROP TABLE "_money_postcheck";

-- UNIT MARKER: the final transactional data operation.
INSERT INTO "Setting" ("key","value") VALUES ('money.unit','PAISA') ON CONFLICT("key") DO UPDATE SET "value" = 'PAISA';
COMMIT;
PRAGMA foreign_keys=ON;
