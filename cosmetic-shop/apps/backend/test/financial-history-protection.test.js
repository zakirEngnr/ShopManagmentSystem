// Financial history must survive destructive deletes.
//
// Problem 1: Customer -> KhataTransaction was ON DELETE CASCADE, so deleting a
// customer could delete the whole Khata ledger (credit sales and payments).
// Problem 2: Expense -> ExpenseHistory was ON DELETE CASCADE, so a physical
// delete of an expense could destroy its audit trail.
//
// These tests prove the DATABASE policies, not only the service guards:
//   * a customer that owns Khata rows cannot be deleted and the rows stay;
//   * the database itself refuses the delete even when the service is bypassed;
//   * a customer without financial history can still be deleted;
//   * a refused delete keeps the customer's sale and payment history readable;
//   * an expense delete is a soft delete that keeps the row and the audit row;
//   * a physical delete of an expense that has audit rows is refused;
//   * the protection migration preserves every pre-existing financial row and
//     sets both foreign keys to ON DELETE RESTRICT.
//
// Every database used here is a throw-away file inside the designated test
// database directory; the development database is never opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { createUser, signToken } from '../test-support/auth.js';
import { TEST_DB_ROOT, ensureTestDbRoot } from '../test-support/dbGuard.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;
const migrationsDir = path.join(backendDir, 'prisma', 'migrations');
const PROTECTION_MIGRATION = '20261129120000_restrict_financial_history_deletes';

let prisma;
let app;
let adminToken;
let ctx;

let phoneSeq = 0;
function nextPhone() {
  phoneSeq += 1;
  return `0300${String(Date.now()).slice(-7)}${String(phoneSeq).padStart(2, '0')}`;
}

before(async () => {
  ctx = await createTempDb({ prefix: 'financial-protection-', backendDir });
  assertTmpDbUrl(ctx.dbUrl, ctx.realTmp);
  const db = await import(backendUrl + 'src/db/prisma.js');
  prisma = db.prisma;
  app = (await import(backendUrl + 'src/app.js')).createApp();
  const admin = await createUser(prisma, { role: 'ADMIN', tag: 'financial-protection' });
  adminToken = signToken(admin);
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (ctx) ctx.cleanup();
});

function req(method, urlPath, opts = {}) {
  let full = urlPath;
  if (opts.query) full += '?' + new URLSearchParams(opts.query).toString();
  const payload = opts.body ? JSON.stringify(opts.body) : null;
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const headers = {};
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
      const r = http.request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path: full,
          method,
          headers,
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            server.close();
            let body = {};
            try {
              body = data ? JSON.parse(data) : {};
            } catch {
              body = { _raw: data };
            }
            resolve({ status: res.statusCode, body });
          });
        },
      );
      r.on('error', (err) => {
        server.close();
        reject(err);
      });
      if (payload) r.write(payload);
      r.end();
    });
  });
}

/* ------------------------------------------------------------------ */
/* Customer: the Khata ledger is financial history                    */
/* ------------------------------------------------------------------ */

test('deleting a customer with Khata history is refused and the ledger stays intact', async () => {
  const customer = await prisma.customer.create({
    data: { name: 'Ledger Customer', phone: nextPhone() },
  });
  await prisma.khataTransaction.create({
    data: { customerId: customer.id, type: 'SALE', amount: 250, description: 'credit sale' },
  });

  const res = await req('DELETE', `/api/customers/${customer.id}`, { token: adminToken });

  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.ok(
    await prisma.customer.findUnique({ where: { id: customer.id } }),
    'the customer must not be deleted',
  );
  assert.equal(await prisma.khataTransaction.count({ where: { customerId: customer.id } }), 1);

  const ledger = await req('GET', `/api/customers/${customer.id}/ledger`, { token: adminToken });
  assert.equal(ledger.status, 200);
  assert.ok(
    ledger.body.transactions.some((tx) => Number(tx.amount) === 250),
    'the ledger must still be readable',
  );
});

test('the database itself refuses to delete a customer that owns Khata rows', async () => {
  const customer = await prisma.customer.create({
    data: { name: 'Database Ledger Customer', phone: nextPhone() },
  });
  await prisma.khataTransaction.create({
    data: { customerId: customer.id, type: 'SALE', amount: 10 },
  });

  // This bypasses the service guard on purpose: the foreign key must stop it.
  await assert.rejects(
    () => prisma.customer.delete({ where: { id: customer.id } }),
    (err) => {
      assert.ok(
        /foreign key|constraint|P2003/i.test(`${err.code} ${err.message}`),
        `unexpected error: ${err.code} ${err.message}`,
      );
      return true;
    },
  );

  assert.ok(await prisma.customer.findUnique({ where: { id: customer.id } }));
  assert.equal(await prisma.khataTransaction.count({ where: { customerId: customer.id } }), 1);
});

test('a customer without financial history can still be deleted', async () => {
  const customer = await prisma.customer.create({
    data: { name: 'Clean Customer', phone: nextPhone() },
  });

  const res = await req('DELETE', `/api/customers/${customer.id}`, { token: adminToken });

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(await prisma.customer.findUnique({ where: { id: customer.id } }), null);
});

test('a refused delete keeps the customer sale and payment history accessible', async () => {
  const customer = await prisma.customer.create({
    data: { name: 'History Customer', phone: nextPhone() },
  });

  const sale = await req('POST', '/api/sales', {
    token: adminToken,
    body: {
      paymentMethod: 'KHATA',
      customerId: customer.id,
      items: [{ manualName: 'Gift', quantity: 1, unitPrice: 40 }],
    },
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const saleId = sale.body.sale.id;

  const payment = await req('POST', `/api/customers/${customer.id}/payment`, {
    token: adminToken,
    body: { amount: 15, description: 'part payment' },
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.body));

  const del = await req('DELETE', `/api/customers/${customer.id}`, { token: adminToken });
  assert.equal(del.status, 409);

  const detail = await req('GET', `/api/sales/${saleId}`, { token: adminToken });
  assert.equal(detail.status, 200);
  assert.equal(
    detail.body.sale.customer.id,
    customer.id,
    'the sale must stay linked to the customer',
  );

  const ledger = await req('GET', `/api/customers/${customer.id}/ledger`, { token: adminToken });
  assert.equal(ledger.status, 200);
  const types = ledger.body.transactions.map((tx) => tx.type);
  assert.ok(types.includes('SALE'), 'the credit sale must stay in the ledger');
  assert.ok(types.includes('PAYMENT'), 'the payment must stay in the ledger');
});

/* ------------------------------------------------------------------ */
/* Expense: the audit history is financial history                    */
/* ------------------------------------------------------------------ */

test('deleting an expense soft-deletes it and keeps its audit history', async () => {
  const created = await req('POST', '/api/expenses', {
    token: adminToken,
    body: { category: 'RENT', description: 'Shop rent', amount: 100 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.expense.id;

  const del = await req('DELETE', `/api/expenses/${id}`, { token: adminToken });
  assert.equal(del.status, 200, JSON.stringify(del.body));

  const stored = await prisma.expense.findUnique({ where: { id } });
  assert.ok(stored, 'the expense row must not be physically removed');
  assert.ok(stored.deletedAt, 'the expense must be soft deleted');

  const history = await prisma.expenseHistory.findMany({ where: { expenseId: id } });
  assert.equal(history.length, 1);
  assert.equal(history[0].action, 'DELETE');

  const archived = await req('GET', '/api/expenses', {
    token: adminToken,
    query: { includeDeleted: 'only', limit: '100' },
  });
  assert.equal(archived.status, 200);
  assert.ok(
    archived.body.items.some((item) => item.id === id),
    'the archived expense must stay visible',
  );

  // A second delete is a no-op: it must not add or remove audit rows.
  const again = await req('DELETE', `/api/expenses/${id}`, { token: adminToken });
  assert.equal(again.status, 404);
  assert.equal(await prisma.expenseHistory.count({ where: { expenseId: id } }), 1);
});

test('updating an expense continues to record its audit history', async () => {
  const created = await req('POST', '/api/expenses', {
    token: adminToken,
    body: { category: 'RENT', description: 'Editable rent', amount: 100 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.expense.id;

  const patched = await req('PATCH', `/api/expenses/${id}`, {
    token: adminToken,
    body: { amount: 120 },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));

  const history = await prisma.expenseHistory.findMany({
    where: { expenseId: id, action: 'UPDATE' },
  });
  assert.equal(history.length, 1);
  assert.equal(
    JSON.parse(history[0].snapshot).amount,
    100,
    'the snapshot must hold the previous value',
  );
});

test('the database refuses a physical delete of an expense that has audit history', async () => {
  const expense = await prisma.expense.create({
    data: { category: 'RENT', description: 'Physical delete probe', amount: 30 },
  });
  await prisma.expenseHistory.create({
    data: { expenseId: expense.id, action: 'CREATE', snapshot: '{}' },
  });

  await assert.rejects(
    () => prisma.expense.delete({ where: { id: expense.id } }),
    (err) => {
      assert.ok(
        /foreign key|constraint|P2003/i.test(`${err.code} ${err.message}`),
        `unexpected error: ${err.code} ${err.message}`,
      );
      return true;
    },
  );

  assert.ok(await prisma.expense.findUnique({ where: { id: expense.id } }));
  assert.equal(await prisma.expenseHistory.count({ where: { expenseId: expense.id } }), 1);
});

/* ------------------------------------------------------------------ */
/* The migration itself must preserve every existing financial row     */
/* ------------------------------------------------------------------ */

function countRows(db, tables) {
  const counts = {};
  for (const table of tables) {
    counts[table] = db.prepare(`SELECT count(*) c FROM "${table}"`).get().c;
  }
  return counts;
}

function onDeleteOf(db, table, from) {
  const row = db
    .prepare(`PRAGMA foreign_key_list("${table}")`)
    .all()
    .find((candidate) => candidate.from === from);
  return row ? row.on_delete : null;
}

test('the protection migration preserves every financial row and sets both FKs to RESTRICT', () => {
  ensureTestDbRoot();
  const workDir = fs.mkdtempSync(path.join(TEST_DB_ROOT, 'protection-migration-'));
  const dbPath = path.join(workDir, 'chain.db');
  const tables = [
    'Customer',
    'Sale',
    'KhataTransaction',
    'PaymentAllocation',
    'Expense',
    'ExpenseHistory',
  ];
  const db = new DatabaseSync(dbPath);
  try {
    const names = fs
      .readdirSync(migrationsDir)
      .filter((name) => fs.existsSync(path.join(migrationsDir, name, 'migration.sql')))
      .sort();
    assert.ok(names.includes(PROTECTION_MIGRATION), 'the protection migration must exist');

    // Build a database at the state BEFORE the protection migration.
    for (const name of names) {
      if (name === PROTECTION_MIGRATION) break;
      db.exec(fs.readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8'));
    }

    const now = '2026-01-15 09:00:00';
    db.exec(
      `INSERT INTO "Customer" ("id","name","phone","balance","type","createdAt","updatedAt")
       VALUES (1001,'Migration Customer','0300-1001',100,'RETAIL','${now}','${now}')`,
    );
    db.exec(
      `INSERT INTO "Sale" ("id","invoiceNo","subtotal","discount","total","recognizedAmount","paymentMethod","customerId","createdAt")
       VALUES (1001,'INV-PROTECT-1',100,0,100,100,'KHATA',1001,'${now}')`,
    );
    db.exec(
      `INSERT INTO "KhataTransaction" ("id","customerId","type","amount","description","saleId","createdAt")
       VALUES (1001,1001,'SALE',100,'sale',1001,'${now}'),(1002,1001,'PAYMENT',20,'payment',NULL,'${now}')`,
    );
    db.exec(
      `INSERT INTO "PaymentAllocation" ("id","paymentId","saleId","amount","createdAt")
       VALUES (1001,1002,1001,20,'${now}')`,
    );
    db.exec(
      `INSERT INTO "Expense" ("id","date","category","description","amount","createdAt")
       VALUES (1001,'${now}','RENT','rent',50,'${now}')`,
    );
    db.exec(
      `INSERT INTO "ExpenseHistory" ("id","expenseId","action","snapshot","createdAt")
       VALUES (1001,1001,'CREATE','{}','${now}')`,
    );

    const before = countRows(db, tables);
    assert.deepEqual(before, {
      Customer: 1,
      Sale: 1,
      KhataTransaction: 2,
      PaymentAllocation: 1,
      Expense: 1,
      ExpenseHistory: 1,
    });
    assert.equal(onDeleteOf(db, 'KhataTransaction', 'customerId'), 'CASCADE');
    assert.equal(onDeleteOf(db, 'ExpenseHistory', 'expenseId'), 'CASCADE');

    // Apply only the protection migration.
    db.exec(fs.readFileSync(path.join(migrationsDir, PROTECTION_MIGRATION, 'migration.sql'), 'utf8'));

    assert.deepEqual(countRows(db, tables), before, 'no financial row may be lost');
    assert.equal(onDeleteOf(db, 'KhataTransaction', 'customerId'), 'RESTRICT');
    assert.equal(onDeleteOf(db, 'ExpenseHistory', 'expenseId'), 'RESTRICT');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});