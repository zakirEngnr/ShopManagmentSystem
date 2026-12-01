// F-08: the expense edit path must persist expenseName, write its audit row in
// the same transaction as the update, refuse archived rows, and keep the
// existing audit behaviour.
//
// Every test runs against a throw-away SQLite file in os.tmpdir(); the real
// development database is never opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

let prisma;
let expenseService;
let ctx;

before(async () => {
  ctx = await createTempDb({ prefix: 'expense-update-', backendDir });
  assertTmpDbUrl(ctx.dbUrl, ctx.realTmp);
  prisma = (await import(backendUrl + 'src/db/prisma.js')).prisma;
  expenseService = (await import(backendUrl + 'src/services/expense.service.js')).default;
});

after(async () => {
  if (prisma) {
    try { await prisma.$disconnect(); } catch {}
  }
  if (ctx) ctx.cleanup();
});

let seq = 0;
async function seed(overrides = {}) {
  seq += 1;
  const { amount = 100, ...rest } = overrides;
  return prisma.expense.create({
    data: {
      date: new Date('2026-02-10T09:30:00.000Z'),
      category: 'RENT',
      expenseName: 'Original Head',
      description: `Seed expense ${seq}`,
      // amount is persisted as integer paisa; seed amounts are expressed in rupees.
      amount: BigInt(amount) * 100n,
      ...rest,
    },
  });
}

async function historyRows(expenseId) {
  return prisma.expenseHistory.findMany({
    where: { expenseId },
    orderBy: { id: 'asc' },
  });
}

// 1. The regression itself: expenseName used to be silently dropped.
test('updateExpense persists a changed expenseName', async () => {
  const expense = await seed({ expenseName: 'Old Head' });

  const updated = await expenseService.updateExpense(expense.id, { expenseName: 'New Head' });

  assert.equal(updated.expenseName, 'New Head');
  const stored = await prisma.expense.findUnique({ where: { id: expense.id } });
  assert.equal(stored.expenseName, 'New Head');
});

test('updateExpense trims expenseName and stores an empty name as null', async () => {
  const trimmed = await seed({ expenseName: 'Before' });
  const afterTrim = await expenseService.updateExpense(trimmed.id, { expenseName: '   Padded Head   ' });
  assert.equal(afterTrim.expenseName, 'Padded Head');

  const cleared = await seed({ expenseName: 'Will be cleared' });
  const afterClear = await expenseService.updateExpense(cleared.id, { expenseName: '   ' });
  assert.equal(afterClear.expenseName, null);
});

// 2. The snapshot keeps the pre-update state; the row keeps the new state.
test('the UPDATE history row records the old values and the row holds the new ones', async () => {
  const expense = await seed({ expenseName: 'Old Snapshot', amount: 100, description: 'Before edit' });

  const updated = await expenseService.updateExpense(expense.id, {
    expenseName: 'New Snapshot',
    amount: 175,
  });

  const history = await historyRows(expense.id);
  assert.equal(history.length, 1);
  assert.equal(history[0].action, 'UPDATE');

  const snapshot = JSON.parse(history[0].snapshot);
  assert.equal(snapshot.id, expense.id);
  assert.equal(snapshot.expenseName, 'Old Snapshot');
  assert.equal(snapshot.amount, 100);
  assert.equal(snapshot.description, 'Before edit');
  assert.equal(snapshot.category, 'RENT');
  assert.equal(new Date(snapshot.date).getTime(), expense.date.getTime());
  assert.equal(snapshot.deletedAt, null);

  assert.equal(updated.expenseName, 'New Snapshot');
  assert.equal(updated.amount, 175);
  assert.equal(updated.description, 'Before edit');
});

// 3. A real database failure on the history insert must undo the update too.
//    The trigger lives in the disposable SQLite file, not in a mock.
test('a forced history failure rolls back both the update and the audit row', async () => {
  const expense = await seed({ expenseName: 'Rollback Head', amount: 111, description: 'Rollback body' });
  const before = await prisma.expense.findUnique({ where: { id: expense.id } });
  const historyBefore = (await historyRows(expense.id)).length;
  assert.equal(historyBefore, 0);

  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_expense_history_failure"');
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "force_expense_history_failure"
    BEFORE INSERT ON "ExpenseHistory"
    BEGIN
      SELECT RAISE(ABORT, 'forced ExpenseHistory failure');
    END;
  `);

  try {
    // Prisma/libsql surfaces the trigger abort as a constraint error (P2003);
    // the message is adapter-specific, so assert the failure and the state.
    const failure = await expenseService
      .updateExpense(expense.id, {
        expenseName: 'Should Not Persist',
        amount: 999,
        description: 'Should not persist either',
      })
      .then(() => null, (err) => err);
    assert.ok(failure, 'the forced history trigger must make the update fail');

    const afterFailure = await prisma.expense.findUnique({ where: { id: expense.id } });
    assert.equal(afterFailure.expenseName, before.expenseName);
    assert.equal(afterFailure.amount, before.amount);
    assert.equal(afterFailure.description, before.description);
    assert.equal(afterFailure.category, before.category);
    assert.equal(afterFailure.date.getTime(), before.date.getTime());
    assert.equal(afterFailure.deletedAt, before.deletedAt);
    assert.equal(afterFailure.createdAt.getTime(), before.createdAt.getTime());
    const historyAfter = (await historyRows(expense.id)).length;
    assert.equal(historyAfter, historyBefore, 'the rolled back history insert must leave no row');
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_expense_history_failure"');
  }

  // The database is usable again after the trigger is gone.
  const recovered = await expenseService.updateExpense(expense.id, { expenseName: 'Recovered' });
  assert.equal(recovered.expenseName, 'Recovered');
});

test('a forced update failure leaves no phantom history row', async () => {
  const expense = await seed({ expenseName: 'Phantom Head', amount: 50, description: 'Phantom body' });
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_expense_update_failure"');
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER "force_expense_update_failure"
    BEFORE UPDATE ON "Expense"
    BEGIN
      SELECT RAISE(ABORT, 'forced Expense update failure');
    END;
  `);
  try {
    const failure = await expenseService
      .updateExpense(expense.id, { amount: 999 })
      .then(() => null, (err) => err);
    assert.ok(failure, 'the forced update trigger must make the update fail');
    assert.equal((await historyRows(expense.id)).length, 0,
      'a failed update must not leave a phantom history row');
    const after = await prisma.expense.findUnique({ where: { id: expense.id } });
    assert.equal(after.amount, 5000n);
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "force_expense_update_failure"');
  }
});

// 4. Archived expenses are read-only until they are restored.
test('an archived expense cannot be edited', async () => {
  const expense = await seed({ expenseName: 'Archived Head' });
  await prisma.expense.update({ where: { id: expense.id }, data: { deletedAt: new Date() } });

  await assert.rejects(
    () => expenseService.updateExpense(expense.id, { expenseName: 'Archived Edit' }),
    (err) => err.status === 404,
  );

  const stored = await prisma.expense.findUnique({ where: { id: expense.id } });
  assert.equal(stored.expenseName, 'Archived Head');
  assert.ok(stored.deletedAt);
  assert.equal((await historyRows(expense.id)).length, 0);
});

// 5. Current behaviour, deliberately unchanged: there is no no-op detection, so
//    an unchanged payload still writes one audit row whose snapshot equals the
//    current values.
test('an unchanged payload still records one audit row (no no-op detection)', async () => {
  const expense = await seed({ expenseName: 'Same Head', amount: 42, description: 'Same body' });

  await expenseService.updateExpense(expense.id, {
    expenseName: 'Same Head',
    amount: 42,
    description: 'Same body',
    category: 'RENT',
    date: expense.date.toISOString(),
  });

  const history = await historyRows(expense.id);
  assert.equal(history.length, 1, 'the pre-existing behaviour records the update attempt');
  assert.equal(history[0].action, 'UPDATE');
  const snapshot = JSON.parse(history[0].snapshot);
  assert.equal(snapshot.expenseName, 'Same Head');
  assert.equal(snapshot.amount, 42);

  const stored = await prisma.expense.findUnique({ where: { id: expense.id } });
  assert.equal(stored.expenseName, 'Same Head');
  assert.equal(stored.amount, 4200n);
});
