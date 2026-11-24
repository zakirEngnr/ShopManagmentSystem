// Behaviour tests for the Settings page backup section.
//
// The REAL page component is rendered and driven through the small React test
// renderer in test/support/reactHarness.js. The REAL API helpers build the
// REAL requests; only the transport is replaced.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { createHarness } from '../support/reactHarness.js';
import client from '../../src/api/client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');

let vite;
let SettingsPage;
let stubClient;

before(async () => {
  // Provide minimal DOM/storage mocks for the Settings page effects.
  if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
      documentElement: {
        dataset: {},
        style: {},
      },
    };
  }
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      matchMedia: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }
  if (typeof globalThis.localStorage === 'undefined') {
    const store = new Map();
    globalThis.localStorage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
      removeItem: (key) => { store.delete(key); },
      clear: () => { store.clear(); },
    };
  }

  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  const mod = await vite.ssrLoadModule('/src/pages/Settings.jsx');
  SettingsPage = mod.default;
  const clientMod = await vite.ssrLoadModule('/src/api/client.js');
  stubClient = clientMod.default;
});

after(async () => {
  if (vite) await vite.close();
});

beforeEach(() => {
  // Reset the adapter to the default (no-op).
  stubClient.defaults.adapter = undefined;
});

function mountSettings(externalCopyConfigured) {
  stubClient.defaults.adapter = async (config) => ({
    data: { ok: true, backups: [], externalCopyConfigured },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
    request: {},
  });
  const harness = createHarness(SettingsPage);
  return harness;
}

test('Settings shows the external-backup warning when no copy dir is configured', async () => {
  const harness = mountSettings(false);
  await harness.settle();
  const text = harness.text();
  assert.ok(
    text.includes('Backups are stored on the same disk as your data'),
    'warning must be visible when externalCopyConfigured is false',
  );
});

test('Settings hides the external-backup warning when a copy dir is configured', async () => {
  const harness = mountSettings(true);
  await harness.settle();
  const text = harness.text();
  assert.ok(
    !text.includes('Backups are stored on the same disk as your data'),
    'warning must NOT be visible when externalCopyConfigured is true',
  );
});

/* ------------------------------------------------------------------ */
/* Shop timezone                                                       */
/* ------------------------------------------------------------------ */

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

function fail(config, status, message) {
  const error = new Error(`Request failed with status code ${status}`);
  error.response = {
    status,
    data: { ok: false, error: { message } },
    statusText: 'Error',
    headers: {},
    config,
  };
  error.config = config;
  throw error;
}

function mountSettingsWithTimezone({ timezone, onPut }) {
  const requests = [];
  stubClient.defaults.adapter = async (config) => {
    const method = String(config.method ?? 'get').toLowerCase();
    const url = String(config.url ?? '');
    requests.push({ method, url, data: config.data });

    if (url === '/settings/timezone' && method === 'get') {
      return ok(config, { ok: true, timezone });
    }
    if (url === '/settings/timezone' && method === 'put') {
      if (onPut) return onPut(config);
      return ok(config, { ok: true, timezone });
    }
    if (url === '/backups') {
      return ok(config, { ok: true, backups: [], externalCopyConfigured: true });
    }
    if (url === '/auth/me') {
      return ok(config, { ok: true, user: { email: 'admin@shop.local' } });
    }
    return ok(config, { ok: true });
  };

  return { harness: createHarness(SettingsPage), requests };
}

function timezoneSelect(harness, value) {
  const select = harness.collect().find(
    (element) => element.type === 'select' && element.props.value === value,
  );
  assert.ok(select, `the timezone select must show "${value}"`);
  return select;
}

test('Settings loads and displays the current shop timezone', async () => {
  const { harness, requests } = mountSettingsWithTimezone({ timezone: 'Europe/London' });
  await harness.settle();

  assert.ok(
    requests.some((request) => request.method === 'get' && request.url === '/settings/timezone'),
    'the page must load the timezone',
  );
  timezoneSelect(harness, 'Europe/London');
  assert.ok(
    harness.text().includes('Reports and daily totals use this timezone.'),
    'the explanatory note must be shown',
  );
  harness.unmount();
});

test('changing the shop timezone calls PUT /settings/timezone with the new value', async () => {
  const { harness, requests } = mountSettingsWithTimezone({
    timezone: 'Asia/Karachi',
    onPut: (config) => ok(config, { ok: true, timezone: 'Asia/Dubai' }),
  });
  await harness.settle();

  const select = timezoneSelect(harness, 'Asia/Karachi');
  assert.equal(typeof select.props.onChange, 'function', 'the select must be changeable');
  select.props.onChange({ target: { value: 'Asia/Dubai' } });
  harness.flush();
  await harness.settle();

  const puts = requests.filter(
    (request) => request.method === 'put' && request.url === '/settings/timezone',
  );
  assert.equal(puts.length, 1, 'exactly one save request must be sent');
  assert.deepEqual(JSON.parse(puts[0].data), { value: 'Asia/Dubai' });
  timezoneSelect(harness, 'Asia/Dubai');
  assert.ok(harness.text().includes('Shop timezone saved.'), 'success message must be shown');
  harness.unmount();
});

test('an API error while saving the timezone is shown to the owner', async () => {
  const { harness } = mountSettingsWithTimezone({
    timezone: 'Asia/Karachi',
    onPut: (config) => fail(config, 400, 'Invalid timezone'),
  });
  await harness.settle();

  const select = timezoneSelect(harness, 'Asia/Karachi');
  select.props.onChange({ target: { value: 'Not/A/Zone' } });
  harness.flush();
  await harness.settle();

  assert.ok(harness.text().includes('Invalid timezone'), 'the API error must be shown');
  timezoneSelect(harness, 'Asia/Karachi');
  assert.ok(
    !harness.text().includes('Shop timezone saved.'),
    'no success message must be shown after a failure',
  );
  harness.unmount();
});
