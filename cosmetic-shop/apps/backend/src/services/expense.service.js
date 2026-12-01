import { prisma } from '../db/prisma.js';
import { EXPENSE_CATEGORIES } from '../config/constants.js';
import { httpError, mapPrismaError } from '../utils/prismaErrors.js';
import {
  parseRequestMoney,
  serializeIndividualPaisa,
  serializeAggregatePaisa,
  toHttpMoneyError,
} from '../utils/moneyBoundary.js';

/* ------------------------------------------------------------------ */
/* Money boundary                                                      */
/* ------------------------------------------------------------------ */
// Expense.amount is persisted as BigInt integer paisa. Requests carry a
// decimal rupee Number (preserved API contract); responses expose a decimal
// rupee Number. ExpenseHistory snapshots keep their historical RUPEES
// representation (see toHistorySnapshot). Only MoneyValidationError is mapped
// to HTTP 400; any other error passes through unchanged.

/**
 * Parse an incoming rupee amount (Number or decimal String) into BigInt paisa.
 *
 * The existing business rule "amount must be positive" is preserved: a zero or
 * negative amount is rejected as a 400. A malformed / over-precise / out-of-
 * range amount is mapped to 400 only for the money validation error class.
 */
function parseExpenseAmount(value) {
  let paisa;
  try {
    paisa = parseRequestMoney(value);
  } catch (err) {
    const mapped = toHttpMoneyError(err);
    throw mapped ?? err;
  }
  if (paisa <= 0n) throw httpError(400, 'Amount must be a positive number');
  return paisa;
}

/** Copy an expense row, serializing its BigInt-paisa amount to rupee Number. */
function serializeExpense(row) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  if ('amount' in out) out.amount = serializeIndividualPaisa(out.amount);
  return out;
}

/**
 * Build the historical audit snapshot of an expense.
 *
 * ExpenseHistory.snapshot has always stored RUPEES: every previously written
 * audit row is a rupee-based JSON snapshot. A new snapshot therefore converts
 * the current BigInt-paisa amount back to its decimal rupee Number and NEVER
 * lets a BigInt reach JSON.stringify. The value is serialized to a string from
 * a freshly built object taken from the pre-mutation row, so the snapshot is a
 * stable point-in-time copy that later expense changes cannot mutate.
 */
function toHistorySnapshot(expense) {
  const snapshot = { ...expense, amount: serializeIndividualPaisa(expense.amount) };
  return JSON.stringify(snapshot);
}

function parseDateValue(rawValue, label = 'date') {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null;
  const value = String(rawValue).trim();
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw httpError(400, `Invalid ${label}`);
  }
  return date;
}

function normalizePage(value, fieldName) {
  const parsed = Number(value ?? 1);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw httpError(400, `Invalid ${fieldName}`);
  }
  return parsed;
}

function normalizeLimit(value, fieldName) {
  const parsed = Number(value ?? 20);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw httpError(400, `Invalid ${fieldName}`);
  }
  return parsed;
}

export async function createExpense(data) {
  // Rupee request -> BigInt paisa BEFORE any persistence.
  const amount = parseExpenseAmount(data.amount);

  const payload = {
    category: data.category,
    expenseName: data.expenseName?.trim() || null,
    description: data.description.trim(),
    amount,
    date: parseDateValue(data.date) ?? new Date(),
  };

  const created = await prisma.expense.create({ data: payload });
  return serializeExpense(created);
}

export async function listExpenses(query = {}) {
  const page = normalizePage(query.page, 'page');
  const limit = normalizeLimit(query.limit, 'limit');

  const where = {};

  // The archive of an expense can be asked for in three ways:
  //
  //   includeDeleted is absent (or any value other than the two below)
  //       -> only the ACTIVE expenses (deletedAt IS NULL)
  //   includeDeleted === 'true'
  //       -> the active AND the archived expenses
  //   includeDeleted === 'only'
  //       -> only the ARCHIVED expenses (deletedAt IS NOT NULL)
  //
  // The cumulative totals are always computed over the rows of the SAME
  // query, so the totals of the archived view contain the archived expenses
  // only and the totals of the active view contain the active expenses only.
  const includeDeleted = String(query.includeDeleted ?? '').trim().toLowerCase();
  if (includeDeleted === 'only') {
    where.deletedAt = { not: null };
  } else if (includeDeleted !== 'true') {
    where.deletedAt = null;
  }

  if (query.category) {
    const category = String(query.category).trim();
    if (!EXPENSE_CATEGORIES.includes(category)) {
      throw httpError(400, 'Invalid category');
    }
    where.category = category;
  }

  if (query.expenseName) {
    const expenseName = String(query.expenseName).trim();
    if (expenseName) {
      // Case-insensitive search
      where.expenseName = { contains: expenseName };
    }
  }

  const fromValue = query.from !== undefined ? parseDateValue(query.from, 'from') : null;
  const toValue = query.to !== undefined ? parseDateValue(query.to, 'to') : null;

  if (fromValue && toValue && fromValue.getTime() > toValue.getTime()) {
    throw httpError(400, 'from date must be before or equal to to date');
  }

  if (fromValue || toValue) {
    where.date = {};
    if (fromValue) {
      const fromBoundary = new Date(fromValue);
      fromBoundary.setUTCHours(0, 0, 0, 0);
      where.date.gte = fromBoundary;
    }
    if (toValue) {
      const toBoundary = new Date(toValue);
      toBoundary.setUTCHours(23, 59, 59, 999);
      where.date.lte = toBoundary;
    }
  }

  const [total, items] = await Promise.all([
    prisma.expense.count({ where }),
    prisma.expense.findMany({
      where,
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  // The cumulative totals are computed over ALL the rows of the query - the
  // pagination is ignored - so a row is counted exactly once and never once
  // per page. The name filter is not applied here, exactly like in the active
  // view: the panel shows the total of every head of the period.
  const groupWhere = { ...where };
  delete groupWhere.expenseName;
  
  const allFilteredExpenses = await prisma.expense.findMany({
    where: groupWhere,
    select: { expenseName: true, amount: true }
  });

  // Per-head totals are accumulated in exact BigInt paisa. They are an
  // aggregate (the sum can exceed a single value), so they are serialized with
  // the aggregate codec (Number inside the safe boundary, else an exact decimal
  // string) - the individual-value ceiling is NOT applied to an aggregate.
  const totalsMap = new Map();
  for (const exp of allFilteredExpenses) {
    const nameKey = exp.expenseName ? exp.expenseName.toLowerCase() : 'uncategorized';
    const current = totalsMap.get(nameKey) || {
      displayName: exp.expenseName || 'Uncategorized',
      totalPaisa: 0n,
    };
    current.totalPaisa += exp.amount;
    totalsMap.set(nameKey, current);
  }

  const cumulativeTotals = Array.from(totalsMap.values())
    .sort((a, b) => (b.totalPaisa > a.totalPaisa ? 1 : b.totalPaisa < a.totalPaisa ? -1 : 0))
    .map((row) => ({ expenseName: row.displayName, total: serializeAggregatePaisa(row.totalPaisa) }));

  return {
    items: items.map(serializeExpense),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    cumulativeTotals,
  };
}

export async function getExpense(id) {
  const expense = await prisma.expense.findUnique({ where: { id } });
  if (!expense) throw httpError(404, 'Expense not found');
  return serializeExpense(expense);
}

export async function updateExpense(id, data) {
  const existing = await prisma.expense.findUnique({ where: { id } });
  if (!existing) throw httpError(404, 'Expense not found');
  // Archived expenses are read-only: they must be restored before they can be
  // edited again. This mirrors the guard in deleteExpense.
  if (existing.deletedAt) throw httpError(404, 'Expense not found');

  const payload = {};

  if (data.date !== undefined) payload.date = parseDateValue(data.date, 'date') ?? new Date();
  if (data.category !== undefined) payload.category = data.category;
  if (data.expenseName !== undefined) payload.expenseName = data.expenseName?.trim() || null;
  if (data.description !== undefined) payload.description = data.description.trim();
  if (data.amount !== undefined) {
    // Rupee request -> BigInt paisa (present field only).
    payload.amount = parseExpenseAmount(data.amount);
  }

  try {
    // The update and its audit row belong to the same unit of work: if either
    // write fails the transaction rolls both back. The snapshot was read above,
    // before the transaction, so the update can run first.
    return await prisma.$transaction(async (tx) => {
      const updated = await tx.expense.update({ where: { id }, data: payload });
      await tx.expenseHistory.create({
        data: {
          expenseId: id,
          action: 'UPDATE',
          snapshot: toHistorySnapshot(existing),
        },
      });
      return serializeExpense(updated);
    });
  } catch (err) {
    mapPrismaError(err, { entity: 'Expense' });
  }
}

export async function deleteExpense(id) {
  const existing = await prisma.expense.findUnique({ where: { id } });
  if (!existing) throw httpError(404, 'Expense not found');
  if (existing.deletedAt) throw httpError(404, 'Expense not found');

  try {
    await prisma.$transaction(async (tx) => {
      await tx.expenseHistory.create({
        data: {
          expenseId: id,
          action: 'DELETE',
          snapshot: toHistorySnapshot(existing),
        },
      });
      await tx.expense.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    });
    return true;
  } catch (err) {
    mapPrismaError(err, { entity: 'Expense' });
  }
}

export async function restoreExpense(id) {
  const existing = await prisma.expense.findUnique({ where: { id } });
  if (!existing) throw httpError(404, 'Expense not found');
  if (!existing.deletedAt) return serializeExpense(existing);

  try {
    await prisma.$transaction(async (tx) => {
      await tx.expenseHistory.create({
        data: {
          expenseId: id,
          action: 'RESTORE',
          snapshot: toHistorySnapshot(existing),
        },
      });
      await tx.expense.update({
        where: { id },
        data: { deletedAt: null },
      });
    });
    return serializeExpense(await prisma.expense.findUnique({ where: { id } }));
  } catch (err) {
    mapPrismaError(err, { entity: 'Expense' });
  }
}

export default { createExpense, listExpenses, getExpense, updateExpense, deleteExpense, restoreExpense };