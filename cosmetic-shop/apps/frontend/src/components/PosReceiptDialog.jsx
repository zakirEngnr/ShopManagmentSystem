import { useCallback } from 'react';
import { Printer } from 'lucide-react';
import Receipt from './Receipt.jsx';
import { useShopReceiptSettings } from '../hooks/useShopReceiptSettings.js';

/**
 * The first print of a sale, opened from the POS success dialog.
 *
 * The sale is the one the server returned for the checkout - the POS does not
 * send another request - so printing can never change the sale or its
 * idempotency state.
 */
export default function PosReceiptDialog({ sale, onClose }) {
  const { profile, timezone, loading, error } = useShopReceiptSettings();

  const handlePrint = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
  }, []);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/70 p-4"
      data-testid="pos-receipt-dialog"
    >
      <div className="w-full max-w-sm overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="receipt-no-print flex items-center justify-between gap-3 border-b border-slate-200 p-3">
          <span className="text-sm font-bold text-slate-800">Receipt</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || !!error}
              data-testid="pos-receipt-print"
              className="receipt-print-button inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" /> Print receipt
            </button>
            <button
              type="button"
              onClick={onClose}
              data-testid="pos-receipt-close"
              className="receipt-no-print rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700"
            >
              Close
            </button>
          </div>
        </div>
        <div className="max-h-[70vh] overflow-y-auto bg-white">
          {loading ? (
            <p className="p-5 text-sm text-slate-500">Loading receipt...</p>
          ) : error ? (
            <p className="p-5 text-sm text-red-600">{error}</p>
          ) : (
            <Receipt sale={sale} profile={profile} timezone={timezone} />
          )}
        </div>
      </div>
    </div>
  );
}