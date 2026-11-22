// SSR render tests for the Settings page (backup section).
//
// Renders the real component through Vite (same transform as the production
// build) with react-dom/server and asserts on the markup.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');

let vite;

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
});

after(async () => {
  if (vite) await vite.close();
});

test('Settings renders the database backups section', async () => {
  const mod = await load('/src/pages/Settings.jsx');
  const html = renderToStaticMarkup(React.createElement(mod.default));
  assert.ok(html.includes('Database backups'), 'backup section renders');
});
