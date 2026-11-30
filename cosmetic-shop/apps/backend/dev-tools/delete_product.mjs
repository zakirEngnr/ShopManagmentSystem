// DEV TOOL — DESTRUCTIVE. Deletes product id 1.
//   node dev-tools/delete_product.mjs --db <file> --confirm DELETE-PRODUCT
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

const ACCEPTED = ['DELETE-PRODUCT', 'DELETE_PRODUCT', 'DELETE', 'YES', 'I-UNDERSTAND', 'I_UNDERSTAND'];

const opts = parseCommonArgs(process.argv.slice(2));
if (opts.help) {
  console.log('Usage: node dev-tools/delete_product.mjs --db <file> --confirm DELETE-PRODUCT [--dry-run] [--allow-real-shop] [--allow-production]');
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
  console.error('error: destructive operation requires explicit confirmation.\nPass --confirm DELETE-PRODUCT (or --yes / --force).');
  process.exit(1);
}

console.log(`Target database: ${targetPath}`);
const p = createPrismaClient(`file:${targetPath}`);
async function main() {
  // List all products first
  const products = await p.product.findMany();
  console.log('Current products:');
  products.forEach(prod => console.log(' -', prod.id, '|', prod.sku, '|', prod.name));
  
  if (opts.dryRun) {
    console.log('Dry run - no changes made.');
    return;
  }

  const result = await p.product.delete({ where: { id: 1 } });
  console.log('Deleted product:', result.sku, result.name);
  
  // List remaining products
  const remaining = await p.product.findMany();
  console.log('Remaining products:', remaining.length);
  remaining.forEach(prod => console.log(' -', prod.id, '|', prod.sku, '|', prod.name));
}
main().then(() => p.$disconnect()).catch(e => { console.error(e); p.$disconnect(); process.exit(1); });
