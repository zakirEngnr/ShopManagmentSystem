import { createPrismaClient } from './src/db/prismaClientFactory.js';

import {
  loadEnv,
  parseCommonArgs,
  resolveTargetPath,
  assertSafeTarget,
  hasConfirmation,
} from './scripts/lib/maintenance-safety.mjs';
import {
  wipeShopData,
  WIPE_TABLES,
  PRESERVED_SETTING_KEYS,
} from './scripts/lib/wipe-shop-data.mjs';

loadEnv();

const ACCEPTED = ['WIPE', 'WIPE-DATA', 'WIPE_DATA', 'YES', 'I-UNDERSTAND', 'I_UNDERSTAND'];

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

The admin/user table is never touched. The monetary unit marker
(Setting.money.unit) is schema-level state and is preserved.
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

  const prisma = createPrismaClient(`file:${targetPath}`);

  try {
    console.log(`Target database: ${targetPath}`);
    console.log('Wiping all data except the admin user and the monetary unit marker...\n');

    if (opts.dryRun) {
      console.log('Dry run - no changes made. Current row counts:');
      for (const [label, model] of WIPE_TABLES) {
        console.log(`  ${label}:`, await prisma[model].count());
      }
      console.log('  Users preserved:', await prisma.user.count());
      console.log('  Settings preserved:', PRESERVED_SETTING_KEYS.join(', '));
      await prisma.$disconnect();
      process.exit(0);
    }

    const deleted = await wipeShopData(prisma);

    console.log('');
    console.log('✓ Wipe complete:');
    for (const [label] of WIPE_TABLES) console.log(`  ${label} deleted:`, deleted[label]);
    console.log(`  Settings preserved: ${PRESERVED_SETTING_KEYS.join(', ')}`);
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