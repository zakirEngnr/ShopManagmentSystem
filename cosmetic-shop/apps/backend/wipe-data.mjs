import { PrismaClient } from '@prisma/client';
import { PrismaLibSql } from '@prisma/adapter-libsql';

import {
  loadEnv,
  parseCommonArgs,
  resolveTargetPath,
  assertSafeTarget,
  hasConfirmation,
} from './scripts/lib/maintenance-safety.mjs';

loadEnv();

const ACCEPTED = ['WIPE', 'WIPE-DATA', 'WIPE_DATA', 'YES', 'I-UNDERSTAND', 'I_UNDERSTAND'];

// Children before parents: deleting a row that other rows still reference would
// raise a foreign-key error. Every table below is wiped inside a single
// transaction, so a failure rolls the whole wipe back instead of leaving a
// partially deleted shop.
const TABLES = [
  ['PaymentAllocations', 'paymentAllocation'],
  ['KhataTransactions', 'khataTransaction'],
  ['ExpenseHistory', 'expenseHistory'],
  ['SaleItems', 'saleItem'],
  ['Sales', 'sale'],
  ['StockAdjusts', 'stockAdjust'],
  ['PurchaseItems', 'purchaseItem'],
  ['SupplierPaymentAllocations', 'supplierPaymentAllocation'],
  ['SupplierPayments', 'supplierPayment'],
  ['Purchases', 'purchase'],
  ['Suppliers', 'supplier'],
  ['Products', 'product'],
  ['Brands', 'brand'],
  ['Categories', 'category'],
  ['Customers', 'customer'],
  ['Expenses', 'expense'],
  ['Settings', 'setting'],
  ['Counters', 'counter'],
];

function usage() {
  return `
Usage: node wipe-data.mjs [--db <path>] [--confirm <token>] [--dry-run] [...]

Options:
  --db <path>            target SQLite database (defaults to DATABASE_URL)
  --confirm <token>      required: one of ${ACCEPTED.join(', ')}
  --yes / --force        confirm the wipe
  --dry-run              show row counts without changing anything
  --allow-production     allow running with NODE_ENV=production
  --allow-real-shop      allow operating on the protected shop.db
  --help                 show this help

The admin/user table is never touched.
`;
}

async function main() {
  const opts = parseCommonArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); process.exit(0); }

  let targetPath;
  try {
    targetPath = resolveTargetPath(opts.db);
    assertSafeTarget(targetPath, {
      allowProduction: opts.allowProduction,
      allowRealShop: opts.allowRealShop,
      nodeEnv: process.env.NODE_ENV,
    });
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }

  if (!opts.dryRun && !hasConfirmation(opts, ACCEPTED)) {
    console.error('error: destructive operation requires explicit confirmation.\n' +
      `Pass --confirm ${ACCEPTED[0]} (or --yes / --force).`);
    process.exit(1);
  }

  const adapter = new PrismaLibSql({ url: `file:${targetPath}` });
  const prisma = new PrismaClient({ adapter });

  try {
    console.log(`Target database: ${targetPath}`);
    console.log('Wiping all data except admin user...\n');

    if (opts.dryRun) {
      console.log('Dry run - no changes made. Current row counts:');
      for (const [label, model] of TABLES) {
        console.log(`  ${label}:`, await prisma[model].count());
      }
      console.log('  Users preserved:', await prisma.user.count());
      await prisma.$disconnect();
      process.exit(0);
    }

    const deleted = await prisma.$transaction(async (tx) => {
      const counts = {};
      for (const [label, model] of TABLES) {
        counts[label] = (await tx[model].deleteMany()).count;
      }
      return counts;
    });

    console.log('');
    console.log('✓ Wipe complete:');
    for (const [label] of TABLES) console.log(`  ${label} deleted:`, deleted[label]);
    console.log('');

    const users = await prisma.user.count();
    console.log('✅ Everything wiped. Admin users preserved:', users);

    await prisma.$disconnect();
    process.exit(0);
  } catch (e) {
    console.error(e);
    try { await prisma.$disconnect(); } catch {}
    process.exit(1);
  }
}

main();
