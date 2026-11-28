import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Loader2, Printer } from 'lucide-react';
import { fetchSale } from '../api/sales.js';
import Receipt from '../components/Receipt.jsx';
import { useShopReceiptSettings } from '../hooks/useShopReceiptSettings.js';

/**
 * The printable receipt of one sale, opened by its id.
 *
 * The page fetches the sale itself, so a receipt can be reopened after a
 * reload (the data is in the database, not only in the POS screen). It is
 * always a reprint: the first print happens at the POS from the sale the
 * server returned.
 */
export default function ReceiptPage() {
  const { id } = useParams();
  const saleId = Number(id);
  const navigate = useNavigate();
  const { profile, timezone, loading: settingsLoading, error: settingsError } = useShopReceiptSettings();

  const [sale, setSale] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      if (!Number.isInteger(saleId) || saleId < 1) {
        setError('Sale id is required.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const nextSale = await fetchSale(saleId);
        if (!cancelled) setSale(nextSale);
      } catch (err) {
        if (!cancelled) {
          setError(
            err?.response?.data?.error?.message || err?.message || 'Unable to load the sale.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [saleId]);

  const handlePrint = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
  }, []);

  if (loading || settingsLoading) {
    return (
      <div className="mx-auto flex max-w-3xl items-center justify-center gap-2 py-20 text-[var(--app-muted)]">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span className="text-sm font-medium">Loading receipt...</span>
      </div>
    );
  }

  if (error || settingsError) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 py-10">
        <button
          type="button"
          onClick={() => navigate(`/sales/${saleId}`)}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--app-muted)] hover:text-indigo-600"
        >
          <ArrowLeft className="h-4 w-4" /> Back to sale
        </button>
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
          {error || settingsError}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="receipt-no-print flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate(`/sales/${saleId}`)}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--app-muted)] hover:text-indigo-600"
        >
          <ArrowLeft className="h-4 w-4" /> Back to sale
        </button>
        <button
          type="button"
          onClick={handlePrint}
          data-testid="receipt-print"
          className="receipt-print-button inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700"
        >
          <Printer className="h-4 w-4" /> Print receipt
        </button>
      </div>

      <div className="rounded-2xl border border-[var(--app-border)] bg-white p-4 shadow-sm">
        <Receipt sale={sale} profile={profile} timezone={timezone} reprint />
      </div>
    </div>
  );
}