// The printable receipt and return slip are rendered as static markup and the
// assertions are made on that markup. The print stylesheet is checked as a
// file, because a stylesheet is not part of the rendered HTML.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');
const receiptCssPath = path.join(frontendDir, 'src', 'receipt.css');

let vite;

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });
});

after(async () => {
  if (vite) await vite.close();
});

const PROFILE_80 = {
  name: 'Eshal Cosmetics',
  address: 'Main Road, Karachi',
  phone: '0300-1234567',
  footer: 'Thank you for shopping with us',
  receiptWidth: '80mm',
};

const PROFILE_A4 = { ...PROFILE_80, receiptWidth: 'a4' };

// 20:30 UTC is 01:30 on the NEXT day in Asia/Karachi (UTC+5).
const CASH_SALE = {
  id: 1,
  invoiceNo: 'INV-2026-0007',
  subtotal: 60,
  discount: 5,
  total: 55,
  paymentMethod: 'CASH',
  cashReceived: 55.01,
  customerId: null,
  customer: null,
  createdAt: '2026-01-02T20:30:00.000Z',
  items: [
    {
      id: 11,
      productId: 1,
      manualName: null,
      quantity: 2,
      unitPrice: 25,
      total: 50,
      product: { id: 1, name: 'Lipstick' },
    },
    {
      id: 12,
      productId: null,
      manualName: 'Gift Bag',
      quantity: 1,
      unitPrice: 10,
      total: 10,
      product: null,
    },
  ],
};

const KHATA_SALE = {
  id: 2,
  invoiceNo: 'INV-2026-0008',
  subtotal: 40,
  discount: 0,
  total: 40,
  paymentMethod: 'KHATA',
  cashReceived: null,
  customerId: 7,
  customer: { id: 7, name: 'Ali Khan', phone: '0300', balance: 125.5 },
  createdAt: '2026-01-02T20:30:00.000Z',
  items: [
    {
      id: 21,
      productId: 3,
      manualName: null,
      quantity: 4,
      unitPrice: 10,
      total: 40,
      product: { id: 3, name: 'Face Powder' },
    },
  ],
};

async function renderComponent(modulePath, props) {
  const mod = await vite.ssrLoadModule(modulePath);
  return renderToStaticMarkup(React.createElement(mod.default, props));
}

function textOf(html, testId) {
  const re = new RegExp('<[^>]*data-testid="' + testId + '"[^>]*>(.*?)</[^>]*>', 's');
  const match = re.exec(html);
  return match ? match[1].trim() : null;
}

function amountOf(html, testId) {
  const value = textOf(html, testId);
  assert.ok(value !== null, `no amount with data-testid="${testId}"`);
  return Number(value.replace(/[^0-9.-]/g, ''));
}

test('the receipt prints the shop profile fields and the footer', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-shop-name'), 'Eshal Cosmetics');
  assert.equal(textOf(html, 'receipt-shop-address'), 'Main Road, Karachi');
  assert.ok(textOf(html, 'receipt-shop-phone').includes('0300-1234567'));
  assert.equal(textOf(html, 'receipt-footer'), 'Thank you for shopping with us');
});

test('the receipt prints the invoice and the date in the SHOP timezone', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-invoice'), 'INV-2026-0007');
  const dateText = textOf(html, 'receipt-datetime');
  assert.ok(dateText.includes('03 Jan 2026'), `expected the Karachi date, got "${dateText}"`);
  assert.ok(dateText.includes('01:30'), `expected the Karachi time, got "${dateText}"`);
  assert.ok(!dateText.includes('02 Jan 2026'), 'UTC would print the wrong day');
});

test('the receipt prints each line with quantity, unit price and line total', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-item-11-name'), 'Lipstick');
  assert.equal(textOf(html, 'receipt-item-11-qty'), '2');
  assert.equal(textOf(html, 'receipt-item-11-price'), 'Rs. 25.00');
  assert.equal(textOf(html, 'receipt-item-11-total'), 'Rs. 50.00');
  assert.equal(textOf(html, 'receipt-item-12-name'), 'Gift Bag');
  assert.equal(textOf(html, 'receipt-item-12-total'), 'Rs. 10.00');
});

test('the receipt prints subtotal, discount and total exactly as stored', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-subtotal'), 'Rs. 60.00');
  assert.equal(textOf(html, 'receipt-discount'), 'Rs. 5.00');
  assert.equal(textOf(html, 'receipt-total'), 'Rs. 55.00');
});

test('a cash receipt prints the amount received and the exact change', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-cash-received'), 'Rs. 55.01');
  assert.equal(textOf(html, 'receipt-change'), 'Rs. 0.01');
});

test('a non-cash receipt shows no change at all', async () => {
  const cardSale = { ...CASH_SALE, paymentMethod: 'CARD', cashReceived: null };
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: cardSale,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-cash-received'), null);
  assert.equal(textOf(html, 'receipt-change'), null);
  assert.ok(!html.includes('Cash received'), 'a card sale has no cash tender');
});

test('a KHATA receipt prints the customer name and the current balance', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: KHATA_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  assert.equal(textOf(html, 'receipt-customer'), 'Ali Khan');
  assert.equal(textOf(html, 'receipt-customer-balance'), 'Rs. 125.50');
  assert.equal(textOf(html, 'receipt-payment'), 'Khata (credit)');
});

test('a reprint carries the duplicate marker and a first print does not', async () => {
  const first = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });
  assert.equal(textOf(first, 'receipt-duplicate'), null);
  assert.ok(!first.includes('DUPLICATE COPY'));

  const reprint = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
    reprint: true,
  });
  assert.equal(textOf(reprint, 'receipt-duplicate'), 'DUPLICATE COPY');
});

test('the 80mm and A4 layouts set the matching receipt width attribute', async () => {
  const eighty = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });
  assert.ok(eighty.includes('data-receipt-width="80mm"'));

  const a4 = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_A4,
    timezone: 'Asia/Karachi',
  });
  assert.ok(a4.includes('data-receipt-width="a4"'));
});

test('the printed line totals add up to the total on a discounted sale', async () => {
  const html = await renderComponent('/src/components/Receipt.jsx', {
    sale: CASH_SALE,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
  });

  const line1 = amountOf(html, 'receipt-item-11-total');
  const line2 = amountOf(html, 'receipt-item-12-total');
  const subtotal = amountOf(html, 'receipt-subtotal');
  const discount = amountOf(html, 'receipt-discount');
  const total = amountOf(html, 'receipt-total');

  assert.equal(line1 + line2, subtotal, 'the lines must add up to the subtotal');
  assert.equal(subtotal - discount, total, 'subtotal minus discount must equal the total');
});

test('the print stylesheet prints only the receipt, sizes 80mm/A4 and hides the Print button', () => {
  const css = fs.readFileSync(receiptCssPath, 'utf8');

  assert.ok(css.includes('@media print'), 'the @media print rules must exist');
  assert.ok(css.includes('@page'), 'the page size rules must exist');
  assert.ok(css.includes('size: 80mm auto'), 'the 80 mm roll size must be 80mm auto');
  assert.ok(css.includes('size: A4'), 'an A4 page size must exist');
  assert.ok(css.includes('.receipt-print-area'), 'the receipt area must be the printed area');
  assert.ok(css.includes('.receipt-print-button'), 'the Print button must be named');
  assert.ok(
    /\.receipt-print-button[\s\S]*?display:\s*none/.test(css),
    'the Print button must be hidden when printing',
  );
  assert.ok(css.includes('monospace'), 'the font must be a system monospace stack');

  assert.ok(!/https?:\/\//.test(css), 'the stylesheet must not contain an external URL');
  assert.ok(!css.includes('url('), 'the stylesheet must not load an external resource');
});

const KHATA_RETURN = {
  id: 77,
  saleId: 2,
  customerId: 7,
  refundMethod: 'KHATA',
  total: 20,
  reason: 'Damaged',
  note: null,
  // 20:00 UTC is 01:00 on the NEXT day in Asia/Karachi.
  createdAt: '2026-01-04T20:00:00.000Z',
  items: [
    { id: 1, saleItemId: 21, productId: 3, quantity: 2, refundAmount: 20, restock: true },
  ],
};

test('the return slip prints the invoice, the items, the refund and the method', async () => {
  const html = await renderComponent('/src/components/ReturnSlip.jsx', {
    sale: KHATA_SALE,
    saleReturn: KHATA_RETURN,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
    balance: 100,
  });

  assert.equal(textOf(html, 'return-slip-title'), 'RETURN SLIP');
  assert.equal(textOf(html, 'return-slip-invoice'), 'INV-2026-0008');
  assert.equal(textOf(html, 'return-slip-item-1-name'), 'Face Powder');
  assert.equal(textOf(html, 'return-slip-item-1-qty'), '2');
  assert.equal(textOf(html, 'return-slip-item-1-refund'), 'Rs. 20.00');
  assert.equal(textOf(html, 'return-slip-total'), 'Rs. 20.00');
  assert.equal(textOf(html, 'return-slip-method'), 'Khata credit');
  assert.ok(textOf(html, 'return-slip-datetime').includes('05 Jan 2026'));
});

test('a KHATA return slip prints the new customer balance', async () => {
  const html = await renderComponent('/src/components/ReturnSlip.jsx', {
    sale: KHATA_SALE,
    saleReturn: KHATA_RETURN,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
    balance: 100,
  });

  assert.equal(textOf(html, 'return-slip-balance'), 'Rs. 100.00');
});

test('a cash return slip says "Cash refund" and prints no balance', async () => {
  const cashReturn = { ...KHATA_RETURN, refundMethod: 'CASH', customerId: null };
  const html = await renderComponent('/src/components/ReturnSlip.jsx', {
    sale: { ...KHATA_SALE, paymentMethod: 'CASH', customerId: null, customer: null },
    saleReturn: cashReturn,
    profile: PROFILE_80,
    timezone: 'Asia/Karachi',
    balance: null,
  });

  assert.equal(textOf(html, 'return-slip-method'), 'Cash refund');
  assert.equal(textOf(html, 'return-slip-balance'), null);
});

test('the /sales/:id/receipt route fetches the sale by id and marks a reprint', async () => {
  const router = await import('react-router-dom');
  const { createHarness } = await import('../support/reactHarness.js');
  const client = (await vite.ssrLoadModule('/src/api/client.js')).default;
  const ReceiptPage = (await vite.ssrLoadModule('/src/pages/ReceiptPage.jsx')).default;

  const reply = (config, data) => ({
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
    request: {},
  });
  const requests = [];
  client.defaults.adapter = async (config) => {
    const method = String(config.method ?? 'get').toUpperCase();
    const url = String(config.url ?? '');
    requests.push({ method, url });
    if (url === '/sales/2') return reply(config, { ok: true, sale: KHATA_SALE });
    if (url === '/settings/shopProfile') return reply(config, { ok: true, value: PROFILE_80 });
    if (url === '/settings/timezone') return reply(config, { ok: true, timezone: 'Asia/Karachi' });
    return reply(config, { ok: true });
  };

  const route = {
    isDataRoute: false,
    matches: [
      {
        params: { id: '2' },
        pathname: '/sales/2/receipt',
        pathnameBase: '/sales/2/receipt',
        route: {},
      },
    ],
  };
  const navigation = {
    basename: '/',
    navigator: { go() {}, push() {}, replace() {}, createHref() { return '/'; } },
    static: false,
  };
  const location = {
    location: { pathname: '/sales/2/receipt', search: '', hash: '', state: null, key: 'default' },
    navigationType: 'POP',
  };

  const harness = createHarness(ReceiptPage, {}, {
    contexts: new Map([
      [router.UNSAFE_RouteContext, route],
      [router.UNSAFE_NavigationContext, navigation],
      [router.UNSAFE_LocationContext, location],
      [router.UNSAFE_DataRouterContext, null],
    ]),
  });
  await harness.settle();

  assert.ok(
    requests.some((request) => request.url === '/sales/2'),
    'the route must fetch the sale by its id',
  );

  // `harness.text()` only reads host elements, so the receipt (a child
  // component) is inspected through the collected host elements instead.
  const nodes = harness.collect();
  assert.ok(
    nodes.some(
      (element) =>
        element.props?.['data-testid'] === 'receipt-invoice' &&
        element.props?.children === 'INV-2026-0008',
    ),
    'the fetched sale must be printed',
  );
  assert.ok(
    nodes.some(
      (element) =>
        element.props?.['data-testid'] === 'receipt-duplicate' &&
        element.props?.children === 'DUPLICATE COPY',
    ),
    'the receipt route must be a reprint',
  );
  assert.ok(
    nodes.some((element) => element.props?.['data-testid'] === 'receipt-print'),
    'the route must offer a Print receipt button',
  );

  client.defaults.adapter = undefined;
  harness.unmount();
});