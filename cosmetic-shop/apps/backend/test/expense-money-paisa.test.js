// Expenses money: request rupees -> BigInt paisa persistence,
// BigInt paisa -> decimal rupee API responses, and Historical ExpenseHistory
// snapshots that stay in RUPEES. Isolated temporary database only
// (guard-validated); the live shop.db is never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { createUser, signToken } from '../test-support/auth.js';
import { MAX_MONEY_RUPEES } from '../src/utils/financialPolicy.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;
// Set the test env synchronously so the dynamic imports in before() see it.
process.env.JWT_SECRET = 'test-jwt-secret-that-is-long-enough-0123456789';
process.env.NODE_ENV = 'test';

let prisma;
let app;
let expenseService;
let token;
let ctx;
let seq = 0;

function tag(prefix) {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}-${Math.floor(Math.random() * 1e9)}`;
}

function doReq(method, full, tok, payload) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const headers = { Accept: 'application/json' };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (tok) headers.Authorization = 'Bearer ' + tok;
      const r = http.request({ host: '127.0.0.1', port, path: full, method, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          server.close();
          let json = null;
          try { json = data ? JSON.parse(data) : null; } catch { json = { _raw: data }; }
          resolve({ status: res.statusCode, body: json });
        });
      });
      r.on('error', (e) => { server.close(); reject(e); });
      if (payload !== null) r.write(payload);
      r.end();
    });
  });
}

function req(method, urlPath, opts = {}) {
  let full = urlPath;
  if (opts.query) {
    const qs = new URLSearchParams();
    for (const k of Object.keys(opts.query)) {
      if (opts.query[k] !== undefined) qs.set(k, String(opts.query[k]));
    }
    const s = qs.toString();
    if (s) full += '?' + s;
  }
  const payload = opts.body === undefined ? null : JSON.stringify(opts.body);
  return doReq(method, full, opts.token, payload);
}

function newExpenseBody(over = {}) {
  return { category: 'RENT', description: 'Money expense', amount: 12.34, ...over };
}

async function persisted(id) {
  return prisma.expense.findUnique({ where: { id } });
}

async function historyRows(expenseId) {
  return prisma.expenseHistory.findMany({ where: { expenseId }, orderBy: { id: 'asc' } });
}

before(async () => {
  // createTempDb() sets DATABASE_URL to an isolated temp file BEFORE prisma/app
  // are imported, and is guarded against the live database by tempDb itself.
  ctx = await createTempDb({ prefix: 'expense-money-', backendDir });
  const { dbUrl, realTmp } = ctx;
  assertTmpDbUrl(dbUrl, realTmp);
  const db = await import(backendUrl + 'src/db/prisma.js');
  prisma = db.prisma;
  assert.equal(process.env.DATABASE_URL, dbUrl);
  app = (await import(backendUrl + 'src/app.js')).createApp();
  expenseService = (await import(backendUrl + 'src/services/expense.service.js')).default;
  const admin = await createUser(prisma, { role: 'ADMIN', tag: 'expense-money-admin' });
  token = signToken(admin);
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (ctx) ctx.cleanup();
});

/* ------------------------------------------------------------------ */
/* Create: rupee request -> BigInt paisa persistence + Number response */
/* ------------------------------------------------------------------ */

test('create: decimal rupee request persists exact BigInt paisa and returns Numbers', async () => {
  const name = tag('Head');
  const res = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 12.34, expenseName: name }) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const expense = res.body.expense;

  // Response contract: decimal rupee Number.
  assert.equal(typeof expense.amount, 'number');
  assert.equal(expense.amount, 12.34);

  // Ordinary Int/Date fields unchanged.
  assert.equal(typeof expense.id, 'number');
  assert.equal(expense.expenseName, name);
  assert.equal(expense.category, 'RENT');
  assert.ok(expense.date);
  assert.doesNotThrow(() => JSON.stringify(res.body));

  // Persistence: exact BigInt paisa via Prisma.
  const row = await persisted(expense.id);
  assert.equal(typeof row.amount, 'bigint');
  assert.equal(row.amount, 1234n);

  // Persistence: stored as SQLite INTEGER (paisa), not REAL rupees.
  const raw = await prisma.$queryRawUnsafe('SELECT typeof("amount") AS t FROM "Expense" WHERE id = ?', expense.id);
  assert.equal(raw[0].t, 'integer');
});

test('create: whole rupee and one-paisa amounts convert exactly', async () => {
  const whole = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 100 }) });
  assert.equal(whole.status, 201, JSON.stringify(whole.body));
  assert.equal(whole.body.expense.amount, 100);
  assert.equal((await persisted(whole.body.expense.id)).amount, 10000n);

  const onePaisa = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 0.01 }) });
  assert.equal(onePaisa.status, 201, JSON.stringify(onePaisa.body));
  assert.equal(onePaisa.body.expense.amount, 0.01);
  assert.equal((await persisted(onePaisa.body.expense.id)).amount, 1n);
});

/* ------------------------------------------------------------------ */
/* Invalid money is rejected (400) and persists nothing              */
/* ------------------------------------------------------------------ */

test('create: >2 decimals / exponent / negative / zero / out-of-range reject with 400 and persist nothing', async () => {
  const before = await prisma.expense.count();

  const tooPrecise = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 1.005 }) });
  assert.equal(tooPrecise.status, 400, JSON.stringify(tooPrecise.body));

  const exponent = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 1e-7 }) });
  assert.equal(exponent.status, 400, JSON.stringify(exponent.body));

  const negative = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: -5 }) });
  assert.equal(negative.status, 400);

  const zero = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 0 }) });
  assert.equal(zero.status, 400);

  const tooLarge = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 1_000_000_001 }) });
  assert.equal(tooLarge.status, 400);

  assert.equal(await prisma.expense.count(), before, 'no expense persisted for invalid money');
});

test('service maps NaN and beyond-M money to a 400 (only MoneyValidationError -> 400)', async () => {
  await assert.rejects(
    () => expenseService.createExpense({ ...newExpenseBody(), amount: NaN }),
    (err) => err && err.status === 400 && err.expose === true,
  );
  await assert.rejects(
    () => expenseService.createExpense({ ...newExpenseBody(), amount: `${MAX_MONEY_RUPEES}.01` }),
    (err) => err && err.status === 400 && err.expose === true,
  );
  // The existing positive-amount business rule is preserved at the service layer.
  await assert.rejects(
    () => expenseService.createExpense({ ...newExpenseBody(), amount: 0 }),
    (err) => err && err.status === 400,
  );
});

/* ------------------------------------------------------------------ */
/* Detail / list / aggregates                                         */
/* ------------------------------------------------------------------ */

test('get and list return decimal rupee Numbers (no BigInt leak, JSON-safe)', async () => {
  const name = tag('Detail');
  const created = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 45.67, expenseName: name }) });
  const id = created.body.expense.id;

  const detail = await req('GET', '/api/expenses/' + id, { token });
  assert.equal(detail.status, 200);
  assert.equal(typeof detail.body.expense.amount, 'number');
  assert.equal(detail.body.expense.amount, 45.67);
  assert.equal(typeof detail.body.expense.id, 'number');
  assert.doesNotThrow(() => JSON.stringify(detail.body));

  const list = await req('GET', '/api/expenses', { token, query: { expenseName: name, limit: '100' } });
  assert.equal(list.status, 200);
  const found = list.body.items.find((i) => i.id === id);
  assert.ok(found, 'expense is listed');
  assert.equal(typeof found.amount, 'number');
  assert.equal(found.amount, 45.67);

  // The service returns Numbers directly (independent of any global serializer).
  const direct = await expenseService.getExpense(id);
  assert.equal(typeof direct.amount, 'number');
  assert.equal(direct.amount, 45.67);
});

test('list cumulative totals sum exact paisa; empty view is []', async () => {
  const name = tag('Totals');
  await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 100, expenseName: name }) });
  await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 10.5, expenseName: name }) });

  const list = await req('GET', '/api/expenses', { token, query: { limit: '100' } });
  assert.equal(list.status, 200);
  const head = list.body.cumulativeTotals.find((t) => t.expenseName === name);
  assert.ok(head, 'head appears in cumulative totals');
  assert.equal(typeof head.total, 'number');
  assert.equal(head.total, 110.5, 'exact paisa sum 10000n + 1050n = 110.5 rupees');

  const empty = await req('GET', '/api/expenses', {
    token,
    query: { includeDeleted: 'only', from: '2099-01-01', to: '2099-01-31', limit: '100' },
  });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.cumulativeTotals, []);
});

/* ------------------------------------------------------------------ */
/* Update: paisa write + rupee audit snapshot                         */
/* ------------------------------------------------------------------ */

test('update converts rupee input to paisa and audits the OLD value in rupees', async () => {
  const name = tag('Upd');
  const created = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 100, expenseName: name, description: 'before' }) });
  const id = created.body.expense.id;

  const patched = await req('PATCH', '/api/expenses/' + id, { token, body: { amount: 175.25 } });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.expense.amount, 175.25);
  assert.equal(typeof patched.body.expense.amount, 'number');

  const row = await persisted(id);
  assert.equal(row.amount, 17525n);

  const history = await historyRows(id);
  assert.equal(history.length, 1);
  assert.equal(history[0].action, 'UPDATE');
  const snapshot = JSON.parse(history[0].snapshot);
  // Historical contract: the snapshot holds RUPEES, never paisa and never a BigInt.
  assert.equal(typeof snapshot.amount, 'number');
  assert.equal(snapshot.amount, 100, 'snapshot keeps the pre-update rupee amount');
  assert.equal(snapshot.expenseName, name);
  assert.equal(snapshot.description, 'before');
  assert.equal(snapshot.category, 'RENT');
});

test('snapshots are stable point-in-time copies (later updates do not mutate earlier ones)', async () => {
  const name = tag('Stable');
  const created = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 100, expenseName: name }) });
  const id = created.body.expense.id;

  await req('PATCH', '/api/expenses/' + id, { token, body: { amount: 200 } });
  await req('PATCH', '/api/expenses/' + id, { token, body: { amount: 300 } });

  const history = await historyRows(id);
  assert.equal(history.length, 2);
  assert.deepEqual(history.map((h) => h.action), ['UPDATE', 'UPDATE']);
  assert.equal(JSON.parse(history[0].snapshot).amount, 100);
  assert.equal(JSON.parse(history[1].snapshot).amount, 200);
  assert.equal((await persisted(id)).amount, 30000n);
});

/* ------------------------------------------------------------------ */
/* Delete / restore: soft delete + rupee snapshots                     */
/* ------------------------------------------------------------------ */

test('delete is a soft delete auditing rupees; restore audits the archived state', async () => {
  const name = tag('Del');
  const created = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 100, expenseName: name }) });
  const id = created.body.expense.id;

  const del = await req('DELETE', '/api/expenses/' + id, { token });
  assert.equal(del.status, 200);

  const stored = await persisted(id);
  assert.ok(stored);
  assert.ok(stored.deletedAt, 'soft delete keeps the row');
  assert.equal(stored.amount, 10000n);

  const afterDelete = await historyRows(id);
  assert.equal(afterDelete.length, 1);
  assert.equal(afterDelete[0].action, 'DELETE');
  const delSnap = JSON.parse(afterDelete[0].snapshot);
  assert.equal(typeof delSnap.amount, 'number');
  assert.equal(delSnap.amount, 100);

  const again = await req('DELETE', '/api/expenses/' + id, { token });
  assert.equal(again.status, 404);
  assert.equal((await historyRows(id)).length, 1, 'a second delete adds no audit row');

  const restored = await req('POST', `/api/expenses/${id}/restore`, { token });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.expense.deletedAt, null);
  assert.equal(restored.body.expense.amount, 100);
  assert.equal(typeof restored.body.expense.amount, 'number');

  const afterRestore = await historyRows(id);
  assert.equal(afterRestore.length, 2);
  assert.equal(afterRestore[1].action, 'RESTORE');
  assert.equal(JSON.parse(afterRestore[1].snapshot).amount, 100);
});

test('missing expense stays 404 for get / update / delete (not a money 400)', async () => {
  for (const run of [
    () => expenseService.getExpense(999999),
    () => expenseService.updateExpense(999999, { amount: 10 }),
    () => expenseService.deleteExpense(999999),
  ]) {
    await assert.rejects(run, (err) => err && err.status === 404);
  }
});

/* ------------------------------------------------------------------ */
/* Transaction atomicity + unrelated rows untouched                    */
/* ------------------------------------------------------------------ */

test('a forced history failure rolls back both the update and the audit row', async () => {
  const name = tag('Rollback');
  const created = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 111, expenseName: name }) });
  const id = created.body.expense.id;
  const before = await persisted(id);
  assert.equal((await historyRows(id)).length, 0);

  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_expense_history_failure"');
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "force_expense_history_failure"
    BEFORE INSERT ON "ExpenseHistory"
    BEGIN
      SELECT RAISE(ABORT, 'forced ExpenseHistory failure');
    END;
  `);

  try {
    const failure = await expenseService
      .updateExpense(id, { amount: 999 })
      .then(() => null, (err) => err);
    assert.ok(failure, 'the forced history trigger must make the update fail');

    const after = await persisted(id);
    assert.equal(after.amount, before.amount, 'the amount update was rolled back');
    assert.equal((await historyRows(id)).length, 0, 'no phantom audit row survived the rollback');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_expense_history_failure"');
  }
});

test('updating one expense does not touch another row or its history', async () => {
  const nameA = tag('A');
  const nameB = tag('B');
  const a = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 100, expenseName: nameA }) });
  const b = await req('POST', '/api/expenses', { token, body: newExpenseBody({ amount: 250, expenseName: nameB }) });

  await req('PATCH', '/api/expenses/' + a.body.expense.id, { token, body: { amount: 130 } });

  const bRow = await persisted(b.body.expense.id);
  assert.equal(bRow.amount, 25000n, 'the other expense is unchanged');
  assert.equal((await historyRows(b.body.expense.id)).length, 0, 'the other expense has no audit row');
});