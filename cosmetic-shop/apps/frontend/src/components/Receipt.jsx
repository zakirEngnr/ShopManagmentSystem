import { toPaisa, formatPaisa } from '../utils/money.js';
import { formatShopDateTime } from '../utils/dateTime.js';

const DEFAULT_FOOTER = 'Thank you for shopping with us';

const paymentLabel = (method) => {
  if (method === 'KHATA') return 'Khata (credit)';
  if (method === 'CASH') return 'Cash';
  if (method === 'CARD') return 'Card';
  if (method === 'JAZZCASH') return 'JazzCash';
  if (method === 'MOBILE') return 'Mobile';
  return method || '—';
};

/** A rupee amount printed with exactly two decimals, via integer paisa. */
const money = (value) => formatPaisa(toPaisa(value));

/**
 * A printable sale receipt.
 *
 * It is a pure component: the sale (GET /api/sales/:id), the shop profile and
 * the shop timezone are passed in, so the same markup is used by the receipt
 * route, the POS success dialog and the reprint.
 *
 * NOTE ON THE CASHIER: the Sale model records no user/cashier column, so no
 * cashier line is printed (there is no truthful name to print).
 *
 * @param {object} props
 * @param {object} props.sale - the sale with its items and customer.
 * @param {object} props.profile - the shop profile.
 * @param {string} props.timezone - the shop timezone (IANA name).
 * @param {boolean} [props.reprint] - true for a reprint ("DUPLICATE COPY").
 */
export default function Receipt({ sale, profile, timezone, reprint = false }) {
  if (!sale) return null;

  const receiptWidth = profile?.receiptWidth === 'a4' ? 'a4' : '80mm';
  const items = Array.isArray(sale.items) ? sale.items : [];

  const lines = items.map((item) => {
    const quantity = Number(item.quantity) || 0;
    const unitPricePaisa = toPaisa(item.unitPrice);
    const lineTotalPaisa = unitPricePaisa * quantity;
    return {
      id: item.id,
      name: item.product?.name || item.manualName || `Item #${item.id}`,
      quantity,
      unitPricePaisa,
      lineTotalPaisa,
    };
  });

  // The stored subtotal is printed exactly as the server saved it. The line
  // totals are integer-paisa products, so they add up to that subtotal.
  const subtotalPaisa = toPaisa(sale.subtotal);
  const discountPaisa = toPaisa(sale.discount);
  const totalPaisa = toPaisa(sale.total);

  const isCash = sale.paymentMethod === 'CASH';
  const hasTender = sale.cashReceived !== null && sale.cashReceived !== undefined;
  const cashReceivedPaisa = hasTender ? toPaisa(sale.cashReceived) : null;
  const changePaisa = cashReceivedPaisa === null ? null : Math.max(0, cashReceivedPaisa - totalPaisa);

  const isKhata = sale.paymentMethod === 'KHATA';

  return (
    <div className="receipt-print-area" data-receipt-width={receiptWidth}>
      {reprint && (
        <div className="receipt-duplicate" data-testid="receipt-duplicate">
          DUPLICATE COPY
        </div>
      )}

      <header className="receipt-header">
        {profile?.name && (
          <h1 className="receipt-shop-name" data-testid="receipt-shop-name">
            {profile.name}
          </h1>
        )}
        {profile?.address && <p data-testid="receipt-shop-address">{profile.address}</p>}
        {profile?.phone && <p data-testid="receipt-shop-phone">Phone: {profile.phone}</p>}
      </header>

      <section className="receipt-meta">
        <div>
          <span>Invoice</span>
          <span data-testid="receipt-invoice">{sale.invoiceNo}</span>
        </div>
        <div>
          <span>Date</span>
          <span data-testid="receipt-datetime">{formatShopDateTime(sale.createdAt, timezone)}</span>
        </div>
        <div>
          <span>Payment</span>
          <span data-testid="receipt-payment">{paymentLabel(sale.paymentMethod)}</span>
        </div>
      </section>

      <table className="receipt-items">
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            <th>Price</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id} data-testid={`receipt-item-${line.id}`}>
              <td className="receipt-item-name" data-testid={`receipt-item-${line.id}-name`}>
                {line.name}
              </td>
              <td data-testid={`receipt-item-${line.id}-qty`}>{line.quantity}</td>
              <td data-testid={`receipt-item-${line.id}-price`}>{formatPaisa(line.unitPricePaisa)}</td>
              <td data-testid={`receipt-item-${line.id}-total`}>{formatPaisa(line.lineTotalPaisa)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="receipt-totals">
        <div>
          <span>Subtotal</span>
          <span data-testid="receipt-subtotal">{formatPaisa(subtotalPaisa)}</span>
        </div>
        <div>
          <span>Discount</span>
          <span data-testid="receipt-discount">{formatPaisa(discountPaisa)}</span>
        </div>
        <div className="receipt-total">
          <span>Total</span>
          <span data-testid="receipt-total">{formatPaisa(totalPaisa)}</span>
        </div>
      </section>

      {isCash && cashReceivedPaisa !== null && (
        <section className="receipt-cash">
          <div>
            <span>Cash received</span>
            <span data-testid="receipt-cash-received">{formatPaisa(cashReceivedPaisa)}</span>
          </div>
          <div>
            <span>Change</span>
            <span data-testid="receipt-change">{formatPaisa(changePaisa)}</span>
          </div>
        </section>
      )}

      {isKhata && (
        <section className="receipt-khata">
          <div>
            <span>Customer</span>
            <span data-testid="receipt-customer">{sale.customer?.name || 'Walk-in customer'}</span>
          </div>
          <div>
            <span>Balance</span>
            <span data-testid="receipt-customer-balance">{money(sale.customer?.balance ?? 0)}</span>
          </div>
        </section>
      )}

      <footer className="receipt-footer" data-testid="receipt-footer">
        {profile?.footer || DEFAULT_FOOTER}
      </footer>
    </div>
  );
}