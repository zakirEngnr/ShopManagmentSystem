// The shop profile is stored in the database (setting "shopProfile") and the
// Settings page reads and writes it through the API. The REAL page component
// is rendered with the small React harness; only the transport is replaced.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHarness } from '../support/reactHarness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');

const PROFILE_STORAGE_KEY = 'shop.profile';

let vite;
let SettingsPage;
let client;

const DEFAULT_PROFILE = {
  name: '',
  address: '',
  phone: '',
  footer: 'Thank you for shopping with us',
  receiptWidth: '80mm',
};

before(async () => {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: frontendDir,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  // Load the modules BEFORE the DOM mocks exist, so axios initialises its
  // Node adapter instead of probing a browser `location`.
  SettingsPage = (await vite.ssrLoadModule('/src/pages/Settings.jsx')).default;
  client = (await vite.ssrLoadModule('/src/api/client.js')).default;

  if (typeof globalThis.document === 'undefined') {
    globalThis.document = { documentElement: { dataset: {}, style: {} } };
  }
  if (typeof globalThis.window === 'undefined') {
    globalThis.window = {
      matchMedia: () => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }
});

after(async () => {
  if (client) client.defaults.adapter = undefined;
  if (vite) await vite.close();
});

beforeEach(() => {
  client.defaults.adapter = undefined;
  installStorage();
});

function installStorage() {
  const map = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => { map.set(key, String(value)); },
      removeItem: (key) => { map.delete(key); },
      clear: () => map.clear(),
    },
    configurable: true,
    writable: true,
  });
}

function ok(config, data) {
  return { data, status: 200, statusText: 'OK', headers: {}, config, request: {} };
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
  return error;
}

/**
 * Mount the Settings page with a stubbed transport.
 *
 * @param {object} options
 * @param {object} [options.profile] - the profile the API returns.
 * @param {Function} [options.onGetProfile] - handler for GET /settings/shopProfile.
 * @param {Function} [options.onPutProfile] - handler for PUT /settings/shopProfile.
 */
function mount({ profile = DEFAULT_PROFILE, onGetProfile, onPutProfile } = {}) {
  const requests = [];
  client.defaults.adapter = async (config) => {
    const method = String(config.method ?? 'get').toLowerCase();
    const url = String(config.url ?? '');
    requests.push({ method, url, data: config.data });

    if (url === '/settings/shopProfile' && method === 'get') {
      if (onGetProfile) return onGetProfile(config);
      return ok(config, { ok: true, key: 'shopProfile', value: profile });
    }
    if (url === '/settings/shopProfile' && method === 'put') {
      if (onPutProfile) return onPutProfile(config);
      return ok(config, { ok: true, key: 'shopProfile', value: JSON.parse(config.data).value });
    }
    if (url === '/settings/timezone') {
      return ok(config, { ok: true, timezone: 'Asia/Karachi' });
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

function findByTestId(harness, testId) {
  return harness.collect().find((element) => element.props?.['data-testid'] === testId);
}

function inputValue(harness, testId) {
  const element = findByTestId(harness, testId);
  assert.ok(element, `no element with data-testid="${testId}"`);
  return element.props.value;
}

function change(harness, testId, value) {
  const element = findByTestId(harness, testId);
  assert.ok(element, `no element with data-testid="${testId}"`);
  element.props.onChange({ target: { value } });
  harness.flush();
}

test('Settings loads the shop profile from the API and shows it', async () => {
  const profile = {
    name: 'Eshal Cosmetics',
    address: 'Main Road, Karachi',
    phone: '0300-1234567',
    footer: 'Thank you for shopping with us',
    receiptWidth: 'a4',
  };
  const { harness, requests } = mount({ profile });
  await harness.settle();

  assert.ok(
    requests.some((request) => request.method === 'get' && request.url === '/settings/shopProfile'),
    'the page must load the profile from the API',
  );
  assert.equal(inputValue(harness, 'shop-profile-name'), 'Eshal Cosmetics');
  assert.equal(inputValue(harness, 'shop-profile-address'), 'Main Road, Karachi');
  assert.equal(inputValue(harness, 'shop-profile-phone'), '0300-1234567');
  assert.equal(inputValue(harness, 'shop-profile-footer'), 'Thank you for shopping with us');
  assert.equal(inputValue(harness, 'shop-profile-receipt-width'), 'a4');
  harness.unmount();
});

test('saving the shop profile sends PUT with the right body and removes the legacy copy', async () => {
  const puts = [];
  const { harness } = mount({
    onPutProfile: (config) => {
      puts.push(JSON.parse(config.data));
      return ok(config, { ok: true, key: 'shopProfile', value: JSON.parse(config.data).value });
    },
  });
  await harness.settle();

  // A stale browser copy must be gone once the database has accepted the profile.
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ shopName: 'Old Browser Shop' }));

  change(harness, 'shop-profile-name', 'Eshal Cosmetics');
  change(harness, 'shop-profile-phone', '0300');
  change(harness, 'shop-profile-address', 'Main Road');
  change(harness, 'shop-profile-footer', 'Please come again');
  change(harness, 'shop-profile-receipt-width', 'a4');

  const save = findByTestId(harness, 'shop-profile-save');
  assert.ok(save, 'the save button must exist');
  save.props.onClick();
  harness.flush();
  await harness.settle();

  assert.equal(puts.length, 1, 'exactly one save request must be sent');
  assert.deepEqual(puts[0], {
    value: {
      name: 'Eshal Cosmetics',
      address: 'Main Road',
      phone: '0300',
      footer: 'Please come again',
      receiptWidth: 'a4',
    },
  });
  assert.ok(harness.text().includes('Shop profile saved.'), 'the success message must be shown');
  assert.equal(localStorage.getItem(PROFILE_STORAGE_KEY), null, 'the legacy copy must be removed');
  harness.unmount();
});

test('the import button appears when a legacy profile exists and the database profile is empty', async () => {
  localStorage.setItem(
    PROFILE_STORAGE_KEY,
    JSON.stringify({ shopName: 'Old Browser Shop', phone: '0311', address: 'Old Road' }),
  );

  const { harness } = mount({ profile: DEFAULT_PROFILE });
  await harness.settle();

  assert.ok(
    findByTestId(harness, 'shop-profile-import'),
    'the import button must be offered when the database profile is empty',
  );
  assert.ok(harness.text().includes('Import from this browser'));
  harness.unmount();
});

test('the import button is not shown when the database already has a profile', async () => {
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ shopName: 'Old Browser Shop' }));

  const { harness } = mount({ profile: { ...DEFAULT_PROFILE, name: 'Database Shop' } });
  await harness.settle();

  assert.equal(
    findByTestId(harness, 'shop-profile-import'),
    undefined,
    'a profile already in the database must not offer an import',
  );
  harness.unmount();
});

test('importing copies the legacy values into the form and never saves silently', async () => {
  localStorage.setItem(
    PROFILE_STORAGE_KEY,
    JSON.stringify({ shopName: 'Old Browser Shop', phone: '0311', address: 'Old Road' }),
  );
  const { harness, requests } = mount({ profile: DEFAULT_PROFILE });
  await harness.settle();

  const importButton = findByTestId(harness, 'shop-profile-import');
  assert.ok(importButton, 'the import button must be offered');
  importButton.props.onClick();
  harness.flush();
  await harness.settle();

  assert.equal(inputValue(harness, 'shop-profile-name'), 'Old Browser Shop');
  assert.equal(inputValue(harness, 'shop-profile-phone'), '0311');
  assert.equal(inputValue(harness, 'shop-profile-address'), 'Old Road');
  assert.equal(
    requests.filter((request) => request.method === 'put').length,
    0,
    'importing must not save anything',
  );
  assert.equal(findByTestId(harness, 'shop-profile-import'), undefined, 'the button is used once');
  harness.unmount();
});

test('an API error while saving the shop profile is shown to the owner', async () => {
  const { harness } = mount({
    onPutProfile: (config) => { throw fail(config, 400, 'Validation failed: name: value too short'); },
  });
  await harness.settle();

  change(harness, 'shop-profile-name', '');
  const save = findByTestId(harness, 'shop-profile-save');
  assert.ok(save, 'the save button must exist');
  save.props.onClick();
  harness.flush();
  await harness.settle();

  assert.ok(
    harness.text().includes('Validation failed: name: value too short'),
    'the API error must be shown',
  );
  assert.ok(!harness.text().includes('Shop profile saved.'), 'no success may follow a failure');
  harness.unmount();
});