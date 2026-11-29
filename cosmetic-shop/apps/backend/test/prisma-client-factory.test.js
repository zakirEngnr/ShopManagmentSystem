// Task 2C.4 — shared Prisma client factory tests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import {
  createPrismaClient,
  createLibSqlAdapter,
  PRISMA_INT_MODE,
} from '../src/db/prismaClientFactory.js';

const backendDir = path.resolve(import.meta.dirname, '..');
let ctx;
let factoryClient;

before(async () => {
  ctx = await createTempDb({ prefix: 'client-factory-', backendDir });
  assertTmpDbUrl(ctx.dbUrl, ctx.realTmp);
  factoryClient = createPrismaClient(ctx.dbUrl);
  await factoryClient.$executeRawUnsafe(
    'CREATE TABLE "BigIntProbe" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "amount" BIGINT NOT NULL, "note" TEXT)',
  );
});

after(async () => {
  if (factoryClient) { try { await factoryClient.$disconnect(); } catch { /* already gone */ } }
  if (ctx) ctx.cleanup();
});

test('the factory configures intMode bigint in one place', () => {
  assert.equal(PRISMA_INT_MODE, 'bigint');
  assert.throws(() => createLibSqlAdapter(''), /non-empty database url/);
});

test('BigInt values round-trip exactly, including above Number.MAX_SAFE_INTEGER', async () => {
  await factoryClient.$executeRawUnsafe('DELETE FROM "BigIntProbe"');
  const above = 9007199254740993n; // 2^53 + 1
  await factoryClient.$executeRawUnsafe('INSERT INTO "BigIntProbe" ("amount","note") VALUES (?,?)', 1n, 'one');
  await factoryClient.$executeRawUnsafe('INSERT INTO "BigIntProbe" ("amount","note") VALUES (?,?)', above, 'above');
  const rows = await factoryClient.$queryRawUnsafe('SELECT "amount" FROM "BigIntProbe" ORDER BY "id"');
  assert.ok(rows.every((row) => typeof row.amount === 'bigint'));
  assert.deepEqual(rows.map((row) => row.amount), [1n, above]);
});

test('BigInt aggregates stay exact and an empty aggregate stays null', async () => {
  const sum = await factoryClient.$queryRawUnsafe('SELECT SUM("amount") AS "total" FROM "BigIntProbe"');
  assert.equal(typeof sum[0].total, 'bigint');
  assert.equal(sum[0].total, 1n + 9007199254740993n);
  const empty = await factoryClient.$queryRawUnsafe('SELECT SUM("amount") AS "total" FROM "BigIntProbe" WHERE 0');
  assert.equal(empty[0].total, null);
});

test('nullable fields remain nullable', async () => {
  await factoryClient.$executeRawUnsafe('DELETE FROM "BigIntProbe"');
  await factoryClient.$executeRawUnsafe('INSERT INTO "BigIntProbe" ("amount","note") VALUES (?,?)', 5n, null);
  const rows = await factoryClient.$queryRawUnsafe('SELECT "note" FROM "BigIntProbe"');
  assert.equal(rows[0].note, null);
});

test('ordinary Prisma Int fields stay JavaScript numbers', async () => {
  const key = `factory-probe-${Date.now()}`;
  await factoryClient.counter.create({ data: { key, value: 7 } });
  const read = await factoryClient.counter.findUnique({ where: { key } });
  assert.equal(typeof read.value, 'number');
  assert.equal(read.value, 7);
  const agg = await factoryClient.counter.aggregate({ _sum: { value: true } });
  assert.equal(typeof agg._sum.value, 'number');
  assert.ok(agg._sum.value >= 7);
});

test('the compatibility clientForFile uses the shared factory and reads BigInt exactly', async () => {
  await factoryClient.$executeRawUnsafe('DELETE FROM "BigIntProbe"');
  await factoryClient.$executeRawUnsafe('INSERT INTO "BigIntProbe" ("amount") VALUES (?)', 9007199254740993n);
  const { clientForFile } = await import('../src/utils/databaseCompatibility.js');
  const client = clientForFile(ctx.dbFile);
  try {
    const rows = await client.$queryRawUnsafe('SELECT "amount" FROM "BigIntProbe"');
    assert.equal(typeof rows[0].amount, 'bigint');
    assert.equal(rows[0].amount, 9007199254740993n);
  } finally {
    await client.$disconnect();
  }
});

test('the main application client reads BigInt exactly', async () => {
  const { prisma } = await import('../src/db/prisma.js');
  const rows = await prisma.$queryRawUnsafe('SELECT "amount" FROM "BigIntProbe"');
  assert.equal(typeof rows[0].amount, 'bigint');
  assert.equal(rows[0].amount, 9007199254740993n);
});

test('no PrismaClient/PrismaLibSql constructor exists outside the shared factory', () => {
  const files = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'node_modules') continue;
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.js') || name.endsWith('.mjs')) files.push(full);
    }
  }
  for (const dir of ['src', 'dev-tools', 'scripts', 'prisma']) {
    const full = path.join(backendDir, dir);
    if (fs.existsSync(full)) walk(full);
  }
  for (const name of fs.readdirSync(backendDir)) {
    const full = path.join(backendDir, name);
    if ((name.endsWith('.js') || name.endsWith('.mjs')) && fs.statSync(full).isFile()) files.push(full);
  }
  const newAdapter = 'new ' + 'PrismaLibSql(';
  const newClient = 'new ' + 'PrismaClient(';
  const factory = path.resolve(backendDir, 'src/db/prismaClientFactory.js');
  const violations = [];
  for (const file of files) {
    if (path.resolve(file) === factory) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(newAdapter) || text.includes(newClient)) violations.push(path.relative(backendDir, file));
  }
  assert.deepEqual(violations, [], `clients constructed outside the factory: ${violations.join(', ')}`);
});