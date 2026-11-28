import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  Loader2,
  Printer,
  RotateCcw,
  User,
} from 'lucide-react';
import {
  buildSaleReturnPayload,
  createSaleReturn,
  fetchSale,
  fetchSaleReturns,
} from '../api/sales';
import { buildSaleReturnPreview } from '../utils/saleReturn.js';
import { useMoneyOperation } from '../hooks/useMoneyOperation.js';
import { useInvalidate, useDataInvalidation } from '../hooks/useDataInvalidation.js';
import { MONEY_OUTCOME } from '../utils/moneyOperation.js';
import UnresolvedOperationNotice from '../components/UnresolvedOperationNotice.jsx';
import ReturnSlipDialog from '../components/ReturnSlipDialog.jsx';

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

const sendSaleReturn = (body, key, entity) => createSaleReturn(entity, body, key);

export default function SaleDetail() {
  const { id } = useParams();
  const saleId = Number(id);
  const navigate = useNavigate();
  const invalidate = useInvalidate();

  const [sale, setSale] = useState(null);
  const [returns, setReturns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [quantities, setQuantities] = useState({});
  const [restock, setRestock] = useState({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [submitError, setSubmitError] = useState(null);
  const [success, setSuccess] = useState(null);
  // The return whose slip is on screen (null when the dialog is closed).
  const [slip, setSlip] = useState(null);

  const returnOperation = useMoneyOperation({
    scope: `sale-return:${saleId}`,
    operation: 'POST /sales/:id/returns',
    label: 'return',
    send: sendSaleReturn,
  });

  const load = useCallback(async () => {
    if (!Number.isInteger(saleId) || saleId < 1) {
      setLoadError('Sale id is required.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [nextSale, nextReturns] = await Promise.all([
        fetchSale(saleId),
        fetchSaleReturns(saleId),
      ]);
      setSale(nextSale);
      setReturns(nextReturns);
    } catch (err) {
      setLoadError(err?.response?.data?.error?.message || err?.message || 'Unable to load the sale.');
    } finally {
      setLoading(false);
    }
  }, [saleId]);

  useEffect(() => {
    void load();
  }, [load]);

  useDataInvalidation(['sales', 'customers', 'khata'], () => {
    void load();
  });

  const preview = useMemo(
    () => buildSaleReturnPreview(sale, returns, quantities),
    [sale, returns, quantities],
  );

  const selectedItems = preview.lines
    .filter((line) => line.requested > 0)
    .map((line) => ({
      saleItemId: line.id,
      quantity: line.requested,
      restock: restock[line.id] ?? line.productId != null,
    }));

  const handleOutcome = useCallback(
    async (outcome) => {
      if (outcome.outcome === MONEY_OUTCOME.SENT) {
        setSuccess(outcome.result);
        setSubmitError(null);
        setQuantities({});
        setReason('');
        setNote('');
        invalidate(['sales', 'customers', 'khata', 'dashboard', 'reports', 'products', 'inventory']);
        await load();
        return;
      }
      if (outcome.outcome !== MONEY_OUTCOME.UNAVAILABLE) {
        setSubmitError(outcome.message);
      }
    },
    [invalidate, load],
  );

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitError(null);
    setSuccess(null);

    if (selectedItems.length === 0) {
      setSubmitError('Choose at least one item to return.');
      return;
    }

    for (const line of preview.lines) {
      const raw = Math.trunc(Number(quantities[line.id]) || 0);
      if (raw < 0 || raw > line.remaining) {
        setSubmitError(`Return quantity for ${line.product?.name || line.manualName || 'the item'} must be between 0 and ${line.remaining}.`);
        return;
      }
    }

    const payload = buildSaleReturnPayload({ items: selectedItems, reason, note });
    const outcome = await returnOperation.submit(payload, saleId);
    await handleOutcome(outcome);
  };

  const handleRetry = async () => {
    const outcome = await returnOperation.retry();
    await handleOutcome(outcome);
  };

  const handleAbandon = () => {
    returnOperation.abandon();
    setSubmitError(null);
  };

  if (loading && !sale) {
    return (
      <div className="mx-auto flex max-w-6xl items-center justify-center gap-2 py-24 text-[var(--app-muted)]">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span className="text-sm font-medium">Loading sale…</span>
      </div>
    );
  }

  if (loadError && !sale) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 py-12">
        <button
          type="button"
          onClick={() => navigate('/sales')}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--app-muted)] hover:text-indigo-600"
        >
          <ArrowLeft className="h-4 w-4" /> Back to sales history
        </button>
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-bold">Unable to load the sale</p>
              <p className="mt-1">{loadError}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!sale) return null;

  const returnTotal = preview.totalRefund;
  const customerId = success?.saleReturn?.customerId ?? sale.customerId;
  const labelBySaleItem = new Map(
    preview.lines.map((line) => [line.id, line.product?.name || line.manualName || `Item #${line.id}`]),
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <button
        type="button"
        onClick={() => navigate('/sales')}
        className="inline-flex items-center gap-2 text-sm font-medium text-[var(--app-muted)] hover:text-indigo-600"
      >
        <ArrowLeft className="h-4 w-4" /> Back to sales history
      </button>

      <div className="rounded-3xl border border-[var(--app-border)] bg-[var(--app-panel)] p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--app-muted)]">
              Sale detail
            </p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-[var(--app-text)] md:text-3xl">
              {sale.invoiceNo}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--app-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays className="h-4 w-4" /> {formatDate(sale.createdAt)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <User className="h-4 w-4" /> {sale.customer?.name || 'Walk-in customer'}
              </span>
              <span className="rounded-md border border-[var(--app-border)] bg-[var(--app-panel-2)] px-2 py-0.5 text-xs font-bold uppercase tracking-wider">
                {paymentLabel(sale.paymentMethod)}
              </span>
            </div>
          </div>
          <div className="text-left md:text-right">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--app-muted)]">Total</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-[var(--app-text)]">
              {formatCurrency(sale.total)}
            </p>
            <p className="mt-1 text-xs text-[var(--app-muted)]">
              Discount {formatCurrency(sale.discount)}
            </p>
            <button
              type="button"
              onClick={() => navigate(`/sales/${sale.id}/receipt`)}
              data-testid="sale-detail-reprint"
              className="receipt-no-print mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-panel)] px-3 py-1.5 text-xs font-bold text-[var(--app-text)] hover:border-indigo-400 hover:text-indigo-600"
            >
              <Printer className="h-3.5 w-3.5" /> Print receipt (reprint)
            </button>
          </div>
        </div>
      </div>

      {returnOperation.unresolved && (
        <UnresolvedOperationNotice
          label="return"
          unresolved={returnOperation.unresolved}
          busy={returnOperation.pending}
          onRetry={handleRetry}
          onAbandon={handleAbandon}
        />
      )}

      {success && (
        <div
          data-testid="sale-return-success"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-800"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold">Return recorded</p>
              <p className="mt-1 text-sm">
                Refunded {formatCurrency(success.saleReturn.total)} by{' '}
                {success.saleReturn.refundMethod === 'KHATA' ? 'Khata credit' : 'cash'}.
              </p>
              {success.balance !== null && success.balance !== undefined ? (
                <p className="mt-1 text-sm">
                  New customer balance: {formatCurrency(success.balance)}
                  {Number(success.balance) < 0 ? ' (advance paid)' : ''}
                </p>
              ) : (
                <p className="mt-1 text-sm">No customer balance change for a cash sale.</p>
              )}
              {customerId && (
                <button
                  type="button"
                  onClick={() => navigate(`/customers/${customerId}`)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  View customer ledger
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setSlip({ saleReturn: success.saleReturn, balance: success.balance ?? null })
                }
                data-testid="print-return-slip"
                className="receipt-no-print mt-3 ml-2 inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <Printer className="h-3.5 w-3.5" /> Print return slip
              </button>
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="overflow-hidden rounded-3xl border border-[var(--app-border)] bg-[var(--app-panel)]">
          <div className="flex items-center justify-between border-b border-[var(--app-border)] px-5 py-4">
            <div className="flex items-center gap-2">
              <RotateCcw className="h-4 w-4 text-[var(--app-muted)]" />
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--app-text)]">
                Return items
              </h2>
            </div>
            <span className="text-xs font-medium text-[var(--app-muted)]">
              Refund {formatCurrency(returnTotal)}
            </span>
          </div>

          <div className="divide-y divide-[var(--app-border)]/60">
            {preview.lines.map((line) => {
              const label = line.product?.name || line.manualName || 'Sale item';
              const isManual = line.productId == null;
              const restockValue = restock[line.id] ?? !isManual;
              return (
                <div key={line.id} className="px-5 py-4">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[var(--app-text)]">{label}</p>
                      <p className="mt-1 text-xs text-[var(--app-muted)]">
                        Sold {line.sold} · Returned {line.returned} · Remaining {line.remaining}
                      </p>
                      <p className="mt-1 text-xs text-[var(--app-muted)]">
                        Net price per unit {formatCurrency(line.netUnitPrice)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <label className="text-xs font-semibold text-[var(--app-muted)]">
                        Return qty
                        <input
                          type="number"
                          min="0"
                          max={line.remaining}
                          step="1"
                          value={quantities[line.id] ?? ''}
                          disabled={line.remaining === 0 || returnOperation.locked}
                          onChange={(event) => {
                            const value = event.target.value;
                            setQuantities((current) => ({ ...current, [line.id]: value }));
                          }}
                          data-testid={`return-qty-${line.id}`}
                          className="mt-1 block w-24 rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm text-[var(--app-text)] outline-none focus:border-indigo-500 disabled:opacity-50"
                        />
                      </label>

                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--app-text-soft)]">
                        <input
                          type="checkbox"
                          checked={restockValue}
                          disabled={isManual || returnOperation.locked}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setRestock((current) => ({ ...current, [line.id]: checked }));
                          }}
                          data-testid={`return-restock-${line.id}`}
                          className="h-4 w-4 rounded border-[var(--app-border)]"
                        />
                        Restock
                      </label>

                      <div className="text-right">
                        <p className="text-xs text-[var(--app-muted)]">Refund</p>
                        <p className="text-sm font-bold tabular-nums text-[var(--app-text)]">
                          {formatCurrency(line.refundAmount)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {isManual && (
                    <p className="mt-2 text-xs text-[var(--app-muted)]">
                      Manual item: it can be refunded but cannot be restocked.
                    </p>
                  )}
                  {line.remaining === 0 && (
                    <p className="mt-2 text-xs font-semibold text-emerald-600">
                      This line has already been fully returned.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid gap-4 rounded-3xl border border-[var(--app-border)] bg-[var(--app-panel)] p-5 md:grid-cols-2">
          <label className="block text-xs font-semibold text-[var(--app-muted)]">
            Reason (optional)
            <input
              type="text"
              maxLength={200}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={returnOperation.locked}
              data-testid="sale-return-reason"
              className="mt-1 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm text-[var(--app-text)] outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>
          <label className="block text-xs font-semibold text-[var(--app-muted)]">
            Note (optional)
            <input
              type="text"
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={returnOperation.locked}
              data-testid="sale-return-note"
              className="mt-1 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-2)] px-3 py-2 text-sm text-[var(--app-text)] outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>
        </div>

        {submitError && (
          <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{submitError}</span>
          </div>
        )}

        <div className="flex flex-col gap-3 rounded-2xl border border-[var(--app-border)] bg-[var(--app-panel)] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--app-muted)]">
              Refund method
            </p>
            <p className="mt-1 text-sm font-bold text-[var(--app-text)]">
              {sale.paymentMethod === 'KHATA' ? 'Khata credit (reduces balance)' : 'Cash refund'}
            </p>
            <p className="mt-1 text-xs text-[var(--app-muted)]">
              Refund total {formatCurrency(returnTotal)}
            </p>
          </div>
          <button
            type="submit"
            disabled={
              selectedItems.length === 0 ||
              returnOperation.pending ||
              returnOperation.locked
            }
            data-testid="sale-return-submit"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            {returnOperation.pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RotateCcw className="h-4 w-4" />
            )}
            Return selected items
          </button>
        </div>
      </form>

      <div className="overflow-hidden rounded-3xl border border-[var(--app-border)] bg-[var(--app-panel)]">
        <div className="border-b border-[var(--app-border)] px-5 py-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--app-text)]">
            Returns already made
          </h2>
        </div>
        {returns.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-[var(--app-muted)]">
            No returns have been made for this sale.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--app-border)]/60">
            {returns.map((saleReturn) => (
              <li key={saleReturn.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[var(--app-text)]">
                    {formatDate(saleReturn.createdAt)} ·{' '}
                    {saleReturn.refundMethod === 'KHATA' ? 'Khata credit' : 'Cash refund'}
                  </p>
                  <div className="flex items-center gap-3">
                    <p className="text-sm font-bold tabular-nums text-[var(--app-text)]">
                      {formatCurrency(saleReturn.total)}
                    </p>
                    <button
                      type="button"
                      onClick={() => setSlip({ saleReturn, balance: sale.customer?.balance ?? null })}
                      data-testid={`sale-return-slip-${saleReturn.id}`}
                      className="receipt-no-print inline-flex items-center gap-1 rounded-lg border border-[var(--app-border)] bg-white px-2 py-1 text-xs font-bold text-[var(--app-text)] hover:border-indigo-400 hover:text-indigo-600"
                    >
                      <Printer className="h-3 w-3" /> Return slip
                    </button>
                  </div>
                </div>
                <p className="mt-1 text-xs text-[var(--app-muted)]">
                  {saleReturn.items
                    .map((item) => `${item.quantity} × ${labelBySaleItem.get(item.saleItemId) || `item #${item.saleItemId}`}`)
                    .join(', ')}
                  {saleReturn.reason ? ` · ${saleReturn.reason}` : ''}
                  {saleReturn.note ? ` · ${saleReturn.note}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {slip && (
        <ReturnSlipDialog
          sale={sale}
          saleReturn={slip.saleReturn}
          balance={slip.balance}
          onClose={() => setSlip(null)}
        />
      )}
    </div>
  );
}
