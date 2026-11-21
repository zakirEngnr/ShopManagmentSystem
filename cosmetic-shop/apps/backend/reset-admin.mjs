import { PrismaClient } from '@prisma/client';
import { PrismaLibSql } from '@prisma/adapter-libsql';
import bcrypt from 'bcryptjs';

import {
  loadEnv,
  parseCommonArgs,
  resolveTargetPath,
  assertSafeTarget,
  hasConfirmation,
} from './scripts/lib/maintenance-safety.mjs';

loadEnv();

const ACCEPTED = ['RESET-ADMIN', 'RESET_ADMIN', 'RESETADMIN', 'YES', 'I-UNDERSTAND', 'I_UNDERSTAND'];

function usage() {
  return `
Usage: node reset-admin.mjs [--db <path>] [--confirm <token>] [--dry-run] [...]

Options:
  --db <path>            target SQLite database (defaults to DATABASE_URL)
  --confirm <token>      required: one of ${ACCEPTED.join(', ')}
  --yes / --force        confirm reset
  --dry-run              validate and show target without changing anything
  --allow-production     allow running with NODE_ENV=production
  --allow-real-shop      allow operating on the protected shop.db
  --help                 show this help
`;
}

function validatePassword(password) {
  if (!password) throw new Error('ADMIN_PASSWORD is not set.');
  if (password.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
  if (password.toUpperCase().includes('CHANGE')) throw new Error('ADMIN_PASSWORD appears to be a placeholder value.');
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

  const email = process.env.ADMIN_EMAIL || 'admin@shop.local';

  let password;
  try {
    password = process.env.ADMIN_PASSWORD;
    validatePassword(password);
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }

  const adapter = new PrismaLibSql({ url: `file:${targetPath}` });
  const prisma = new PrismaClient({ adapter });

  try {
    console.log(`Target database: ${targetPath}`);

    if (opts.dryRun) {
      console.log(`Dry run - no changes made. Would reset admin user: ${email}`);
      await prisma.$disconnect();
      process.exit(0);
    }

    if (!hasConfirmation(opts, ACCEPTED)) {
      console.error('error: administrative operation requires explicit confirmation.\n' +
        `Pass --confirm ${ACCEPTED[0]} (or --yes / --force).`);
      await prisma.$disconnect();
      process.exit(1);
    }

    const hash = await bcrypt.hash(password, 10);

    const existing = await prisma.user.findUnique({ where: { email } });

    if (existing) {
      await prisma.user.update({
        where: { email },
        data: {
          password: hash,
          isActive: true,
          failedAttempts: 0,
          lockedUntil: null,
          tokenVersion: { increment: 1 },
        },
      });
      console.log('✓ Password reset for existing user:', email);
    } else {
      await prisma.user.create({
        data: {
          name: 'Shop Owner',
          email,
          password: hash,
          role: 'ADMIN',
          isActive: true,
        },
      });
      console.log('✓ Admin user created:', email);
    }

    const verify = await prisma.user.findUnique({ where: { email } });
    const match = await bcrypt.compare(password, verify.password);
    console.log('✓ Verification (configured admin password works):', match);

    await prisma.$disconnect();
    process.exit(match ? 0 : 1);
  } catch (e) {
    console.error(e);
    try { await prisma.$disconnect(); } catch {}
    process.exit(1);
  }
}

main();
