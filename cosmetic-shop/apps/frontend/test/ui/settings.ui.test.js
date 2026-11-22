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