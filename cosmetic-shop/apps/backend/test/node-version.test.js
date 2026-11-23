// The supported Node.js range is declared in package.json and checked at
// startup. These tests cover the pure comparison helper, so the range is
// verified without starting the application or reading the real environment.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MINIMUM_NODE_VERSION,
  parseNodeVersion,
  compareNodeVersions,
  isNodeVersionSupported,
  nodeVersionErrorMessage,
} from '../src/utils/nodeVersion.js';

test('node version: the minimum matches the Prisma/Vite floor of 20.19', () => {
  // Prisma 7 and Vite 8 both declare ^20.19.0, so 20.19.0 is the floor.
  assert.equal(MINIMUM_NODE_VERSION, '20.19.0');
});

test('node version: parsing accepts a leading v and rejects garbage', () => {
  assert.deepEqual(parseNodeVersion('v22.23.5'), { major: 22, minor: 23, patch: 5 });
  assert.deepEqual(parseNodeVersion('20.19.0'), { major: 20, minor: 19, patch: 0 });
  assert.equal(parseNodeVersion('not-a-version'), null);
  assert.equal(parseNodeVersion(undefined), null);
});

test('node version: comparison orders by major, then minor, then patch', () => {
  const v = (major, minor, patch) => ({ major, minor, patch });
  assert.ok(compareNodeVersions(v(20, 19, 0), v(20, 18, 9)) > 0);
  assert.ok(compareNodeVersions(v(20, 19, 0), v(20, 19, 1)) < 0);
  assert.equal(compareNodeVersions(v(22, 23, 5), v(22, 23, 5)), 0);
  assert.ok(compareNodeVersions(v(25, 0, 0), v(22, 23, 5)) > 0);
});

test('node version: 20.19.0 and newer are supported', () => {
  assert.equal(isNodeVersionSupported('v20.19.0'), true);
  assert.equal(isNodeVersionSupported('v20.20.2'), true);
  assert.equal(isNodeVersionSupported('v22.23.5'), true);
  assert.equal(isNodeVersionSupported('v25.9.0'), true);
});

test('node version: versions before 20.19.0 are refused', () => {
  assert.equal(isNodeVersionSupported('v20.18.9'), false);
  assert.equal(isNodeVersionSupported('v20.0.0'), false);
  assert.equal(isNodeVersionSupported('v18.20.0'), false);
  assert.equal(isNodeVersionSupported('garbage'), false);
});

test('node version: the startup message names the minimum and the installed version', () => {
  assert.equal(
    nodeVersionErrorMessage('v18.20.0'),
    'This application needs Node.js 20.19.0 or newer. Installed: v18.20.0',
  );
});
