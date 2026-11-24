// Behaviour tests for the Dashboard unknown-cost warning.
//
// The REAL Dashboard component is rendered through Vite and driven by the
// small React test renderer; only the Axios transport is replaced. The
// answers follow the daily-report contract of the backend
// (apps/backend/src/services/report.service.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHarness } from '../support/reactHarness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');

let vite;
let DashboardPage;
let client;

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });
  DashboardPage = (await vite.ssrLoadModule('/src/pages/Dashboard.jsx')).default;
  client = (await vite.ssrLoadModule('/src/api/client.js')).default;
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

const BASE_DAILY_REPORT = {
  date: '2026-11-24',
  salesCount: 3,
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

function installDailyStub(report) {
  client.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    if (url === '/reports/daily') {
      return ok(config, { ok: true, report });
    }
    if (url === '/reports/low-stock' || url === '/reports/expiring-soon') {
      return ok(config, { ok: true, products: [] });
    }
    return ok(config, { ok: true });
  };
}

test('Dashboard shows the unknown-cost warning when profit is incomplete', async () => {
  installDailyStub({
    ...BASE_DAILY_REPORT,
    profitIsComplete: false,
    costUnknownRevenue: 75,
    costUnknownItemCount: 1,
    stockLossUnknownCount: 3,
  });

  const harness = createHarness(DashboardPage);
  await harness.settle();
  const text = harness.text();

  assert.ok(
    text.includes('Profit excludes Rs. 75 of sales with unknown cost.'),
    'the unknown-cost warning must show the missing revenue',
  );
  assert.ok(
    text.includes('3 stock loss entries have no cost and are not included.'),
    'the unknown stock-loss note must show the count',
  );
  harness.unmount();
});

test('Dashboard hides the unknown-cost warning when profit is complete', async () => {
  installDailyStub({ ...BASE_DAILY_REPORT, profitIsComplete: true });

  const harness = createHarness(DashboardPage);
  await harness.settle();
  const text = harness.text();

  assert.ok(!text.includes('Profit excludes'), 'the warning must be hidden');
  assert.ok(
    !text.includes('stock loss entries have no cost'),
    'the stock-loss note must be hidden',
  );
  harness.unmount();
});
