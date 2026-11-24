// SSR render tests for the Reports page P&L statement.
//
// Renders the real page component through Vite (same transform as the production
// build) with react-dom/server and asserts on the markup.
//
// This is NOT a browser test: there is no click, layout, or event dispatch.
// Assertions are made on the rendered HTML: which labels appear in the
// P&L statement.
//
// PHASE 4D: The Discounts KPI measures bill-level discounts only
// (Sale.discount). Negotiated item prices (SaleItem.unitPrice < Product.sellPrice)
// are NOT discounts and are not counted. The P&L label must reflect this.
//
// Test E (frontend label): P&L displays "Bill Discounts", not "Discounts".

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createHarness } from '../support/reactHarness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');

let vite;
let ReportsPage;
let client;

async function load(modulePath) {
  return vite.ssrLoadModule(modulePath);
}

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });
  ReportsPage = (await load('/src/pages/Reports.jsx')).default;
  client = (await load('/src/api/client.js')).default;
});

after(async () => {
  if (client) client.defaults.adapter = undefined;
  if (vite) await vite.close();
});

function ok(config, data) {
  return {
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
    request: {},
  };
}

const BASE_PNL = {
  from: '2026-11-01',
  to: '2026-11-30',
  revenue: 1000,
  discount: 0,
  collected: 700,
  outstanding: 300,
  totalReceivables: 900,
  netSales: 1000,
  cogs: 400,
  knownRevenue: 1000,
  grossProfit: 600,
  expenses: 100,
  stockLosses: 120,
  costUnknownRevenue: 0,
  costUnknownItemCount: 0,
  stockLossUnknownCount: 0,
  profitIsComplete: true,
  netProfit: 380,
};

function installReportStub(report) {
  const requests = [];
  client.defaults.adapter = async (config) => {
    const method = String(config.method ?? 'get').toLowerCase();
    const url = String(config.url ?? '');
    requests.push({ method, url });

    if (url === '/reports/pnl' && method === 'get') {
      return ok(config, { ok: true, report });
    }
    if (url === '/reports/top-products' && method === 'get') {
      return ok(config, { ok: true, products: [] });
    }
    return ok(config, { ok: true });
  };
  return requests;
}

test('P&L statement displays "Bill Discounts" label (not "Discounts")', async () => {
  const mod = await load('/src/pages/Reports.jsx');

  const html = renderToStaticMarkup(
    React.createElement(mod.default)
  );

  // The label must say "Bill Discounts" to accurately reflect that only
  // bill-level discounts (Sale.discount) are counted.
  assert.ok(html.includes('Bill Discounts'), 'P&L must show "Bill Discounts" label');
  // The old misleading label must not appear.
  assert.ok(!html.includes('>Discounts<'), 'P&L must not show the misleading "Discounts" label');
});
/* ------------------------------------------------------------------ */
/* Unknown-cost warning                                                */
/* ------------------------------------------------------------------ */

test('Reports shows the unknown-cost warning when profit is incomplete', async () => {
  installReportStub({
    ...BASE_PNL,
    profitIsComplete: false,
    costUnknownRevenue: 45,
    costUnknownItemCount: 1,
    stockLossUnknownCount: 2,
  });

  const harness = createHarness(ReportsPage);
  await harness.settle();
  const text = harness.text();

  assert.ok(
    text.includes('Profit excludes Rs. 45 of sales with unknown cost.'),
    'the unknown-cost warning must show the missing revenue',
  );
  assert.ok(
    text.includes('2 stock loss entries have no cost and are not included.'),
    'the unknown stock-loss note must show the count',
  );
  harness.unmount();
});

test('Reports hides the unknown-cost warning when profit is complete', async () => {
  installReportStub({ ...BASE_PNL, profitIsComplete: true });

  const harness = createHarness(ReportsPage);
  await harness.settle();
  const text = harness.text();

  assert.ok(!text.includes('Profit excludes'), 'the warning must be hidden');
  assert.ok(
    !text.includes('stock loss entries have no cost'),
    'the stock-loss note must be hidden',
  );
  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* Stock losses and receivables                                        */
/* ------------------------------------------------------------------ */

test('Reports shows stock losses beside expenses and the total owed by customers', async () => {
  installReportStub({ ...BASE_PNL, profitIsComplete: true });

  const harness = createHarness(ReportsPage);
  await harness.settle();

  assert.ok(
    harness.findByText('Stock losses', 'span').length > 0,
    'the P&L must show a "Stock losses" line',
  );
  assert.ok(
    harness.findByText((value) => value.trim() === '- Rs. 120', 'span').length > 0,
    'the stock-loss amount must be shown',
  );
  assert.ok(
    harness.findByText('Total owed by customers', 'span').length > 0,
    'the P&L must show the total receivables label',
  );
  assert.ok(
    harness.findByText((value) => value.trim() === 'Rs. 900', 'span').length > 0,
    'the total receivables value must be shown',
  );
  harness.unmount();
});

/* ------------------------------------------------------------------ */
/* Clearer labels                                                      */
/* ------------------------------------------------------------------ */

test('Reports uses the clearer collected and outstanding labels', async () => {
  installReportStub({ ...BASE_PNL, profitIsComplete: true });

  const harness = createHarness(ReportsPage);
  await harness.settle();

  assert.ok(
    harness.findByText(
      'Customer payments received in this period (includes payments on manual debt)',
      'span',
    ).length > 0,
    'the collected label must explain what was received',
  );
  assert.ok(
    harness.findByText('Credit given in this period still unpaid', 'span').length > 0,
    'the outstanding label must explain what is still unpaid',
  );
  harness.unmount();
});
