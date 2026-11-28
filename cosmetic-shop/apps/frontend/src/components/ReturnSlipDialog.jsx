import { useCallback } from 'react';
import { Printer } from 'lucide-react';
import ReturnSlip from './ReturnSlip.jsx';
import { useShopReceiptSettings } from '../hooks/useShopReceiptSettings.js';

/**
 * A printable return slip for one return of a sale.
 *
 * @param {object} props
 * @param {object} props.sale - the sale the return belongs to.
 * @param {object} props.saleReturn - the return with its items.
 * @param {number|null} [props.balance] - the customer balance after the return.
 * @param {Function} props.onClose - close the dialog.
 */
export default function ReturnSlipDialog({ sale, saleReturn, balance = null, onClose }) {
  const { profile, timezone, loading, error } = useShopReceiptSettings();

  const handlePrint = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
  }, []);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/70 p-4"
      data-testid="return-slip-dialog"
    >
      <div className="w-full max-w-sm overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="receipt-no-print flex items-center justify-between gap-3 border-b border-slate-200 p-3">
          <span className="text-sm font-bold text-slate-800">Return slip</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || !!error}
              data-testid="return-slip-print"
              className="receipt-print-button inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" /> Print return slip
            </button>
            <button
              type="button"
              onClick={onClose}
              data-testid="return-slip-close"
              className="receipt-no-print rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700"
            >
              Close
            </button>
          </div>
        </div>
        <div className="max-h-[70vh] overflow-y-auto bg-white">
          {loading ? (
            <p className="p-5 text-sm text-slate-500">Loading return slip...</p>
          ) : error ? (
            <p className="p-5 text-sm text-red-600">{error}</p>
          ) : (
            <ReturnSlip
              sale={sale}
              saleReturn={saleReturn}
              profile={profile}
              timezone={timezone}
              balance={balance}
            />
          )}
        </div>
      </div>
    </div>
  );
}