import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createTempDb } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const cleanScript = path.join(backendDir, 'clean-shop-data.mjs');
const resetScript = path.join(backendDir, 'reset-admin.mjs');

// The tracked/committed wipe-data.mjs is what ships. The working tree may carry
// an unsaved, overridden copy of this file (a local experiment) that ignores
// DATABASE_URL and hard-codes `file:./shop.db`; executing that copy in a test
// could WRITE the live database. To keep the suite safe AND to test the real
// shipped behaviour, this test runs an isolated copy of the COMMITTED blob
// (git show HEAD) placed next to the modules it imports. It is never the
// working-tree file.
let wipeScript = null;

function extractCommittedWipe() {
  const source = execFileSync(
    'git',
    ['show', 'HEAD:cosmetic-shop/apps/backend/wipe-data.mjs'],
    { cwd: backendDir, encoding: 'utf8' },
  );
  const target = path.join(backendDir, `.wipe-committed-under-test-${process.pid}.mjs`);
  fs.writeFileSync(target, source);
  return target;
}

let ctx;
let prisma;

function run(script, args, envOverrides = {}) {
  const env = { ...process.env };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = String(v);
  }
  return spawnSync('node', [script, ...args], { cwd: backendDir, env, encoding: 'utf8' });
}

before(async () => {
  wipeScript = extractCommittedWipe();
  ctx = await createTempDb({ prefix: 'maint-', backendDir });
  const db = await import(pathToFileURL(path.join(backendDir, 'src', 'db', 'prisma.js')).href);
  prisma = db.prisma;
  // seed admin user + data
  await prisma.user.create({
    data: { name: 'Owner', email: 'admin@shop.local', password: 'x', role: 'ADMIN', isActive: true },
  });
  const category = await prisma.category.create({ data: { name: 'Cosmetics', type: 'COSMETIC' } });
  const brand = await prisma.brand.create({ data: { name: 'Generic' } });
  await prisma.product.create({
    data: { sku: 'P1', name: 'Prod', type: 'COSMETIC', costPrice: 5, sellPrice: 10, stock: 1, lowStockAt: 1, categoryId: category.id, brandId: brand.id },
  });
});

after(async () => {
  if (wipeScript) { try { fs.rmSync(wipeScript, { force: true }); } catch { /* best effort */ } }
  if (prisma) await prisma.$disconnect();
  if (ctx) ctx.cleanup();
});

test('wipe: missing database configuration fails', () => {
  const r = run(wipeScript, ['--confirm=WIPE'], { DATABASE_URL: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /DATABASE_URL is not set|not set/i);
});

test('wipe: production execution rejected', () => {
  const r = run(wipeScript, ['--confirm=WIPE'], { NODE_ENV: 'production' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /production/i);
});

test('wipe: real shop database protected', () => {
  const r = run(wipeScript, ['--confirm=WIPE'], { DATABASE_URL: `file:${path.join(backendDir, 'shop.db')}` });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /protected|shop\.db/i);
});

test('wipe: confirmation required', () => {
  const r = run(wipeScript, [], { DATABASE_URL: ctx.dbUrl });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /confirmation/i);
});

test('wipe: invalid confirmation rejected', () => {
  const r = run(wipeScript, ['--confirm=NOPE'], { DATABASE_URL: ctx.dbUrl });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /confirmation/i);
});

test('wipe: dry-run does not modify data', async () => {
  const before = await prisma.product.count();
  const r = run(wipeScript, ['--dry-run'], { DATABASE_URL: ctx.dbUrl });
  assert.equal(r.status, 0, r.stderr);
  const after = await prisma.product.count();
  assert.equal(after, before);
});

test('wipe: successful operation on disposable db', async () => {
  const r = run(wipeScript, ['--confirm=WIPE'], { DATABASE_URL: ctx.dbUrl });
  assert.equal(r.status, 0, r.stderr);
  const products = await prisma.product.count();
  const users = await prisma.user.count();
  assert.equal(products, 0);
  assert.ok(users >= 1);
});

test('clean: missing database configuration fails', () => {
  const r = run(cleanScript, ['--confirm=CLEAN'], { DATABASE_URL: '' });
  assert.notEqual(r.status, 0);
});

test('clean: real shop database protected', () => {
  const r = run(cleanScript, ['--confirm=CLEAN'], { DATABASE_URL: `file:${path.join(backendDir, 'shop.db')}` });
  assert.notEqual(r.status, 0);
});

test('reset-admin: credential absence fails', () => {
  const r = run(resetScript, ['--confirm=RESET-ADMIN'], { DATABASE_URL: ctx.dbUrl, ADMIN_PASSWORD: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /ADMIN_PASSWORD/i);
});

test('reset-admin: credential leakage prevention', () => {
  const secret = 'Xy9#kLm2Qr8$vNp4';
  const r = run(resetScript, ['--confirm=RESET-ADMIN'], {
    DATABASE_URL: ctx.dbUrl,
    ADMIN_PASSWORD: secret,
    ADMIN_EMAIL: 'admin@shop.local',
  });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout + r.stderr;
  assert.ok(!out.includes(secret), 'password leaked in output');
});

test('reset-admin: successful operation on disposable db', async () => {
  const r = run(resetScript, ['--confirm=RESET-ADMIN'], {
    DATABASE_URL: ctx.dbUrl,
    ADMIN_PASSWORD: 'Xy9#kLm2Qr8$vNp4',
    ADMIN_EMAIL: 'admin@shop.local',
  });
  assert.equal(r.status, 0, r.stderr);
  const user = await prisma.user.findUnique({ where: { email: 'admin@shop.local' } });
  assert.ok(user);
  assert.equal(user.role, 'ADMIN');
});

test('reset-admin: dry-run does not modify', () => {
  const r = run(resetScript, ['--dry-run'], {
    DATABASE_URL: ctx.dbUrl,
    ADMIN_PASSWORD: 'Xy9#kLm2Qr8$vNp4',
    ADMIN_EMAIL: 'admin@shop.local',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dry run/i);
});
