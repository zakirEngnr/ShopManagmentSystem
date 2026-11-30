import { createPrismaClient } from './src/db/prismaClientFactory.js';

import {
  loadEnv,
  parseCommonArgs,
  resolveTargetPath,
  assertSafeTarget,
  hasConfirmation,
} from './scripts/lib/maintenance-safety.mjs';

loadEnv();

const ACCEPTED = ['CLEAN', 'CLEAN-SHOP-DATA', 'CLEAN_SHOP_DATA', 'YES', 'I-UNDERSTAND', 'I_UNDERSTAND'];

function usage() {
  return `
Usage: node clean-shop-data.mjs [--db <path>] [--confirm <token>] [--dry-run] [...]

Options:
  --db <path>            target SQLite database (defaults to DATABASE_URL)
  --confirm <token>      required: one of ${ACCEPTED.join(', ')}
  --yes / --force        confirm cleanup
  --dry-run              show what would be deleted without changing anything
  --allow-production     allow running with NODE_ENV=production
  --allow-real-shop      allow operating on the protected shop.db
  --help                 show this help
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

  const confirmed = opts.dryRun ? true : hasConfirmation(opts, ACCEPTED);

  const prisma = createPrismaClient(`file:${targetPath}`);

  try {
    console.log(`Target database: ${targetPath}`);
    console.log('Cleaning shop data (preserving admin user)...');

    if (opts.dryRun) {
      const counts = {
        saleItem: await prisma.saleItem.count(),
        sale: await prisma.sale.count(),
        stockAdjust: await prisma.stockAdjust.count(),
        expense: await prisma.expense.count(),
        product: await prisma.product.count(),
        brand: await prisma.brand.count(),
        category: await prisma.category.count(),
        setting: await prisma.setting.count(),
      };
      console.log('Dry run - no changes made. Would delete:');
      for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);
      await prisma.$disconnect();
      process.exit(0);
    }

    if (!confirmed) {
      console.error('error: destructive operation requires explicit confirmation.\n' +
        `Pass --confirm ${ACCEPTED[0]} (or --yes / --force).`);
      await prisma.$disconnect();
      process.exit(1);
    }

    const result = await prisma.$transaction(async (tx) => {
      const deletedSaleItems = await tx.saleItem.deleteMany();
      const deletedSales = await tx.sale.deleteMany();
      const deletedStockAdjusts = await tx.stockAdjust.deleteMany();
      const deletedExpenses = await tx.expense.deleteMany();
      const deletedProducts = await tx.product.deleteMany();
      const deletedBrands = await tx.brand.deleteMany();
      const deletedCategories = await tx.category.deleteMany();
      // Preserve the monetary unit marker. It lives in Setting but it is
      // schema-level state, not shop data: deleting it would leave the
      // integer-paisa columns without the PAISA marker, i.e. an INVALID_OR_MIXED
      // database that the startup guard refuses (see Task 2C.6.1).
      const deletedSettings = await tx.setting.deleteMany({
        where: { key: { not: 'money.unit' } },
      });
      return { deletedSaleItems, deletedSales, deletedStockAdjusts, deletedExpenses, deletedProducts, deletedBrands, deletedCategories, deletedSettings };
    });

    console.log('');
    console.log('✓ Cleanup complete:');
    console.log('  SaleItems deleted:', result.deletedSaleItems.count);
    console.log('  Sales deleted:', result.deletedSales.count);
    console.log('  StockAdjusts deleted:', result.deletedStockAdjusts.count);
    console.log('  Expenses deleted:', result.deletedExpenses.count);
    console.log('  Products deleted:', result.deletedProducts.count);
    console.log('  Brands deleted:', result.deletedBrands.count);
    console.log('  Categories deleted:', result.deletedCategories.count);
    console.log('  Settings deleted:', result.deletedSettings.count);
    console.log('');

    const userCount = await prisma.user.count();
    console.log('Users preserved:', userCount);
    console.log('');
    console.log('✓ Shop is clean and ready for the shopkeeper.');
    console.log('  Admin login still works.');

    await prisma.$disconnect();
    process.exit(0);
  } catch (e) {
    console.error(e);
    try { await prisma.$disconnect(); } catch {}
    process.exit(1);
  }
}

main();
