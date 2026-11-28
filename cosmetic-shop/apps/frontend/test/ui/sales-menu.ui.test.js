// The side menu names the sales page "Sales & returns", and the page itself
// tells the owner how to reach a return. Both are rendered as static markup.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..', '..');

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

test('the side menu labels the sales page "Sales & returns"', async () => {
  const mod = await vite.ssrLoadModule('/src/layouts/AppLayout.jsx');
  const router = await import('react-router-dom');

  const html = renderToStaticMarkup(
    React.createElement(
      router.MemoryRouter,
      { initialEntries: ['/'] },
      React.createElement(mod.default, {
        user: { name: 'Admin', email: 'admin@shop.local' },
        onLogout: () => {},
        theme: 'light',
        onToggleTheme: () => {},
      }),
    ),
  );

  // renderToStaticMarkup escapes the ampersand.
  assert.ok(
    html.includes('Sales &amp; returns') || html.includes('Sales & returns'),
    'the menu entry must be "Sales & returns"',
  );
  assert.ok(!html.includes('Sales history'), 'the old menu label must be gone');
});

test('the sales page shows the hint "Open a sale to return items."', async () => {
  const mod = await vite.ssrLoadModule('/src/pages/SalesHistory.jsx');
  const router = await import('react-router-dom');

  const html = renderToStaticMarkup(
    React.createElement(
      router.MemoryRouter,
      { initialEntries: ['/sales'] },
      React.createElement(
        router.Routes,
        null,
        React.createElement(router.Route, {
          path: '/sales',
          element: React.createElement(mod.default),
        }),
      ),
    ),
  );

  assert.ok(html.includes('Open a sale to return items.'), 'the hint must be rendered');
});