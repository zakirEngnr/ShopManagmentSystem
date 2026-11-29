// F-11: the application sets the SQLite pragmas it relies on explicitly.
//
// Safety: throw-away SQLite file in os.tmpdir() only via test-support/tempDb.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const ctx = await createTempDb({ prefix: 'sqlite-pragmas-', backendDir });
const { dbUrl, realTmp } = ctx;
process.env.JWT_SECRET = 'test-jwt-secret-that-is-long-enough-0123456789';
process.env.NODE_ENV = 'test';

let prisma;
let ensureSqlitePragmas;

before(async () => {
  assertTmpDbUrl(dbUrl, realTmp);
  assert.equal(process.env.DATABASE_URL, dbUrl);
  const db = await import('../src/db/prisma.js');
  prisma = db.prisma;
  ensureSqlitePragmas = db.ensureSqlitePragmas;
  await ensureSqlitePragmas();
});

after(async () => {
  if (prisma) {
    try { await prisma.$disconnect(); } catch {}
  }
  ctx.cleanup();
});

test('foreign_keys is explicitly set to ON', async () => {
  const result = await prisma.$queryRaw`PRAGMA foreign_keys`;
  // The adapter runs with intMode: 'bigint', so a PRAGMA integer arrives as a
  // BigInt. Compare its numeric value (the pragma must still be ON).
  assert.equal(Number(result[0].foreign_keys), 1, 'foreign_keys must be ON');
});

test('busy_timeout is explicitly set to 5000 ms', async () => {
  const result = await prisma.$queryRaw`PRAGMA busy_timeout`;
  // See the intMode: 'bigint' note above.
  assert.equal(Number(result[0].timeout), 5000, 'busy_timeout must be 5000 ms');
});

test('foreign keys are actually enforced', async () => {
  // Insert a category, then a product that references it.
  const category = await prisma.category.create({
    data: { name: 'Pragma FK Category', type: 'COSMETIC' },
  });

  const product = await prisma.product.create({
    data: {
      sku: 'PRAGMA-FK-TEST',
      name: 'Pragma FK Test Product',
      type: 'COSMETIC',
      costPrice: 5,
      sellPrice: 10,
      stock: 100,
      categoryId: category.id,
    },
  });

  // Deleting the referenced category must be refused by the database (FK).
  let thrown = null;
  try {
    await prisma.category.delete({ where: { id: category.id } });
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown, 'deleting a referenced category must throw');

  // Cleanup.
  await prisma.product.delete({ where: { id: product.id } });
  await prisma.category.delete({ where: { id: category.id } });
});