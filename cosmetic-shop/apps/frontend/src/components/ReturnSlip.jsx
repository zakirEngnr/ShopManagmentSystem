import { toPaisa, formatPaisa } from '../utils/money.js';
import { formatShopDateTime } from '../utils/dateTime.js';

const DEFAULT_FOOTER = 'Thank you for shopping with us';

const money = (value) => formatPaisa(toPaisa(value));

/**
 * A printable return slip.
 *
 * The return (GET /api/sales/:id/returns) carries the refunded lines but not
 * their product names, so the sale is used to label each line. For a KHATA
 * return the customer's balance after the return is printed.
 *
 * @param {object} props
 * @param {object} props.sale - the sale the return belongs to (for labels).
 * @param {object} props.saleReturn - the return with its items.
 * @param {object} props.profile - the shop profile.
 * @param {string} props.timezone - the shop timezone (IANA name).
 * @param {number|null} [props.balance] - the customer balance after the return.
 */
export default function ReturnSlip({ sale, saleReturn, profile, timezone, balance = null }) {
  if (!saleReturn) return null;

  const receiptWidth = profile?.receiptWidth === 'a4' ? 'a4' : '80mm';
  const items = Array.isArray(saleReturn.items) ? saleReturn.items : [];
  const isKhata = saleReturn.refundMethod === 'KHATA';

  const nameFor = (saleItemId) => {
    const line = (sale?.items || []).find((item) => Number(item.id) === Number(saleItemId));
    return line?.product?.name || line?.manualName || `Item #${saleItemId}`;
  };

  return (
    <div className="receipt-print-area" data-receipt-width={receiptWidth}>
      <header className="receipt-header">
        {profile?.name && <h1 className="receipt-shop-name" data-testid="return-slip-shop-name">{profile.name}</h1>}
        {profile?.address && <p>{profile.address}</p>}
        {profile?.phone && <p>Phone: {profile.phone}</p>}
        <h2 className="receipt-title" data-testid="return-slip-title">RETURN SLIP</h2>
      </header>

      <section className="receipt-meta">
        <div>
          <span>Invoice</span>
          <span data-testid="return-slip-invoice">{sale?.invoiceNo ?? ''}</span>
        </div>
        <div>
          <span>Date</span>
          <span data-testid="return-slip-datetime">{formatShopDateTime(saleReturn.createdAt, timezone)}</span>
        </div>
        <div>
          <span>Refund method</span>
          <span data-testid="return-slip-method">{isKhata ? 'Khata credit' : 'Cash refund'}</span>
        </div>
      </section>

      <table className="receipt-items">
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            <th>Refund</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} data-testid={`return-slip-item-${item.id}`}>
              <td className="receipt-item-name" data-testid={`return-slip-item-${item.id}-name`}>
                {nameFor(item.saleItemId)}
              </td>
              <td data-testid={`return-slip-item-${item.id}-qty`}>{item.quantity}</td>
              <td data-testid={`return-slip-item-${item.id}-refund`}>{money(item.refundAmount)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="receipt-totals">
        <div className="receipt-total">
          <span>Refund total</span>
          <span data-testid="return-slip-total">{money(saleReturn.total)}</span>
        </div>
      </section>

      {isKhata && balance !== null && balance !== undefined && (
        <section className="receipt-khata">
          <div>
            <span>New balance</span>
            <span data-testid="return-slip-balance">{money(balance)}</span>
          </div>
        </section>
      )}

      {saleReturn.reason && <p className="receipt-reason">Reason: {saleReturn.reason}</p>}

      <footer className="receipt-footer" data-testid="return-slip-footer">
        {profile?.footer || DEFAULT_FOOTER}
      </footer>
    </div>
  );
}