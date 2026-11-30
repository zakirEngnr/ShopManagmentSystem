// DEV TOOL — disposable test-data writer. Creates a test category and products.
//   node dev-tools/insert-test-products.mjs --db <file> --confirm INSERT-TEST-PRODUCTS
// Explicit target required (no `file:./shop.db` fallback); refuses production and
// the protected shop.db unless allowed; requires confirmation; prints the
// resolved target; uses the unified Prisma factory.
import { createPrismaClient } from '../src/db/prismaClientFactory.js';
import {
  loadEnv,
  parseCommonArgs,
  resolveTargetPath,
  assertSafeTarget,
  hasConfirmation,
} from '../scripts/lib/maintenance-safety.mjs';

loadEnv();

const ACCEPTED = ['INSERT-TEST-PRODUCTS', 'INSERT_TEST_PRODUCTS', 'YES', 'I-UNDERSTAND', 'I_UNDERSTAND'];

const opts = parseCommonArgs(process.argv.slice(2));
if (opts.help) {
  console.log('Usage: node dev-tools/insert-test-products.mjs --db <file> --confirm INSERT-TEST-PRODUCTS [--dry-run] [--allow-real-shop] [--allow-production]');
  process.exit(0);
}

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
  console.error('error: test-data write requires explicit confirmation.\nPass --confirm INSERT-TEST-PRODUCTS (or --yes / --force).');
  process.exit(1);
}

console.log(`Target database: ${targetPath}`);
const prisma = createPrismaClient(`file:${targetPath}`);

async function main() {
  console.log('Seeding test products into the resolved target.');

  let category = await prisma.category.findFirst({ where: { name: 'Test Cosmetics' } });
  if (!category) {
    category = await prisma.category.create({
      data: { name: 'Test Cosmetics', type: 'COSMETIC' }
    });
  }

  const existing = await prisma.product.count({ where: { sku: { startsWith: 'TEST-' } } });
  if (existing > 0) {
    console.log('Test products already exist. Skipping.');
    return;
  }

  await prisma.product.createMany({
    data: [
      {
        sku: 'TEST-LIP-001',
        barcode: '1000000000001',
        name: 'Test Lipstick Red',
        type: 'COSMETIC',
        costPrice: 200,
        sellPrice: 350,
        stock: 50,
        lowStockAt: 10,
        categoryId: category.id,
      },
      {
        sku: 'TEST-CREAM-002',
        barcode: '1000000000002',
        name: 'Test Face Cream',
        type: 'COSMETIC',
        costPrice: 400,
        sellPrice: 650,
        stock: 5,
        lowStockAt: 10,
        categoryId: category.id,
      },
      {
        sku: 'TEST-EARRING-003',
        barcode: '1000000000003',
        name: 'Test Gold Earrings',
        type: 'JEWELRY',
        costPrice: 300,
        sellPrice: 550,
        stock: 20,
        lowStockAt: 5,
        categoryId: category.id,
      }
    ]
  });

  const count = await prisma.product.count();
  console.log('Success. Total products in DB:', count);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
