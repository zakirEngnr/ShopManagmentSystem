import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Printer,
  ReceiptText,
  Search,
  User,
} from 'lucide-react';
import { fetchSales } from '../api/sales';
import { useDataInvalidation } from '../hooks/useDataInvalidation.js';

const formatCurrency = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 'Rs. 0';
  return `Rs. ${numeric.toLocaleString('en-PK', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
};

const formatDate = (value) => {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
};

const paymentLabel = (method) => {
  if (method === 'KHATA') return 'Khata';
  if (method === 'CASH') return 'Cash';
  if (method === 'CARD') return 'Card';
  if (method === 'JAZZCASH') return 'JazzCash';
  if (method === 'MOBILE') return 'Mobile';
  return method || '—';
};

export default function SalesHistory() {
  const navigate = useNavigate();
  const [sales, setSales] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit] = useState(20);
  const [filters, setFilters] = useState({ from: '', to: '', invoiceNo: '' });
  const [appliedFilters, setAppliedFilters] = useState({ from: '', to: '', invoiceNo: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchSales({
        page,
        limit,
        from: appliedFilters.from || undefined,
        to: appliedFilters.to || undefined,
        invoiceNo: appliedFilters.invoiceNo || undefined,
      });
      setSales(result.sales);
      setTotal(result.total);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Unable to load sales.');
    } finally {
      setLoading(false);
    }
  }, [page, limit, appliedFilters]);

  useEffect(() => {
    void load();
  }, [load]);

  useDataInvalidation('sales', () => {
    void load();
  });

  const totalPages = Math.max(1, Math.ceil(total / limit));

  const applyFilters = (event) => {
    event.preventDefault();
    if (filters.from && filters.to && filters.from > filters.to) {
      setError('From date must be before or equal to To date.');
      return;
    }
    setPage(1);
    setAppliedFilters({ ...filters });
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--app-muted)]">
            Sales
          </p>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-[var(--app-text)] md:text-3xl">
            Sales history
          </h1>
          <p className="mt-1 text-sm text-[var(--app-muted)]">
            Find a sale, inspect its items, and return items to the customer.
          </p>
          <p
            className="mt-1 text-sm font-medium text-[var(--app-muted)]"
            data-testid="sales-history-hint"
          >
            Open a sale to return items.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-panel)] px-3.5 py-2.5 text-sm text-[var(--app-text-soft)]">
          <ReceiptText className="h-4 w-4" />
          {total} sale{total === 1 ? '' : 's'}
        </div>
      </div>

      <form
        onSubmit={applyFilters}
        className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-panel)] p-4"
      >
        <div className="grid gap-3 md:grid-cols-4">
          <label className="block text-xs font-semibold text-[var(--app-muted)]">
            From
            <input
              type="date"
              value={filters.from}
              onChange={(event) => setFilters((current) => ({ ...current, from: event.target.value }))}
              data-testid="sales-history-from"
              className="mt-1 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm text-[var(--app-text)] outline-none focus:border-indigo-500"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--app-muted)]">
            To
            <input
              type="date"
              value={filters.to}
              onChange={(event) => setFilters((current) => ({ ...current, to: event.target.value }))}
              data-testid="sales-history-to"
              className="mt-1 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm text-[var(--app-text)] outline-none focus:border-indigo-500"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--app-muted)] md:col-span-2">
            Invoice number
            <div className="mt-1 flex gap-2">
              <input
                type="search"
                value={filters.invoiceNo}
                onChange={(event) => setFilters((current) => ({ ...current, invoiceNo: event.target.value }))}
                placeholder="Search invoice number"
                data-testid="sales-history-invoice"
                className="w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm text-[var(--app-text)] outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                data-testid="sales-history-search"
                className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700"
              >
                <Search className="h-4 w-4" />
                Search
              </button>
            </div>
          </label>
        </div>
      </form>

      {error && (
        <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="overflow-hidden rounded-3xl border border-[var(--app-border)] bg-[var(--app-panel)]">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-20 text-[var(--app-muted)]">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span className="text-sm font-medium">Loading sales…</span>
          </div>
        ) : sales.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
            <ReceiptText className="h-8 w-8 text-[var(--app-muted)]" />
            <p className="text-sm font-semibold text-[var(--app-text)]">No sales found</p>
            <p className="text-xs text-[var(--app-muted)]">Try a different date range or invoice number.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--app-border)]/60">
            {sales.map((sale) => (
              <li
                key={sale.id}
                data-testid={`sales-history-row-${sale.id}`}
                className="flex flex-col gap-3 px-5 py-4 hover:bg-[var(--app-panel-2)]/40 md:flex-row md:items-center md:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-bold text-[var(--app-text)]">{sale.invoiceNo}</p>
                    <span className="rounded-md border border-[var(--app-border)] bg-[var(--app-panel-2)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--app-muted)]">
                      {paymentLabel(sale.paymentMethod)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--app-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <CalendarDays className="h-3 w-3" />
                      {formatDate(sale.createdAt)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <User className="h-3 w-3" />
                      {sale.customer?.name || 'Walk-in customer'}
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4 md:justify-end">
                  <p className="text-sm font-extrabold tabular-nums text-[var(--app-text)]">
                    {formatCurrency(sale.total)}
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate(`/sales/${sale.id}/receipt`)}
                    data-testid={`sales-history-reprint-${sale.id}`}
                    className="receipt-no-print inline-flex items-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-panel)] px-3 py-2 text-xs font-bold text-[var(--app-text)] hover:border-indigo-400 hover:text-indigo-600"
                  >
                    <Printer className="h-3 w-3" /> Print receipt (reprint)
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/sales/${sale.id}`)}
                    data-testid={`sales-history-open-${sale.id}`}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-panel)] px-3 py-2 text-xs font-bold text-[var(--app-text)] hover:border-indigo-400 hover:text-indigo-600"
                  >
                    View / Return
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between rounded-2xl border border-[var(--app-border)] bg-[var(--app-panel)] px-4 py-3">
          <p className="text-sm text-[var(--app-muted)]">
            Page <span className="font-semibold text-[var(--app-text)]">{page}</span> of {totalPages}
          </p>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page === 1 || loading}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm font-medium text-[var(--app-text)] disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" /> Prev
            </button>
            <button
              type="button"
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
              disabled={page === totalPages || loading}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm font-medium text-[var(--app-text)] disabled:opacity-40"
            >
              Next <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
