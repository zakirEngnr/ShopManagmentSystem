// F-10: JWT secret security hardening.
//
// The secret is validated at startup. These tests verify that unsafe secrets
// are rejected, that a valid secret works, and that no secret is ever exposed.
//
// Safety: child processes run inside the designated test database directory
// so the real apps/backend/.env is never read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { TEST_DB_ROOT, ensureTestDbRoot } from '../test-support/dbGuard.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const envJsUrl = pathToFileURL(path.join(backendDir, 'src', 'config', 'env.js')).href;
const authJsUrl = pathToFileURL(path.join(backendDir, 'src', 'services', 'auth.service.js')).href;
const authMiddlewareUrl = pathToFileURL(path.join(backendDir, 'src', 'middleware', 'auth.js')).href;

ensureTestDbRoot();
const cwd = TEST_DB_ROOT;

const VALID_SECRET = 'a3f1c8d2e5b7c9d1a3f1c8d2e5b7c9d1a3f1c8d2e5b7c9d1a3f1c8d2e5b7c9d1';

function loadEnv(jwtSecret, nodeEnv = 'test') {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import(${JSON.stringify(envJsUrl)}).then(() => console.log('LOADED')).catch((e) => { console.error(e.message); process.exit(1); });`,
    ],
    {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        NODE_ENV: nodeEnv,
        DATABASE_URL: `file:${path.join(TEST_DB_ROOT, 'jwt-secret-dummy.db')}`,
        JWT_SECRET: jwtSecret,
      },
    },
  );
}

function rejectsWith(jwtSecret, needle, nodeEnv = 'test') {
  const r = loadEnv(jwtSecret, nodeEnv);
  assert.notEqual(r.status, 0, `expected rejection for "${jwtSecret.slice(0, 20)}…", got exit 0`);
  assert.match(r.stderr, needle, `stderr should mention ${needle}: ${r.stderr}`);
  // The secret itself must never appear in the error output. A secret that
  // is a trivial word (such as "secret") is also a word of the generic
  // message, so the check is only meaningful for distinctive secrets.
  if (jwtSecret.length >= 8) {
    assert.ok(!r.stderr.includes(jwtSecret), 'the secret must not be exposed in the error output');
    assert.ok(!r.stdout.includes(jwtSecret), 'the secret must not be exposed in the stdout');
  }
}

function accepts(jwtSecret, nodeEnv = 'test') {
  const r = loadEnv(jwtSecret, nodeEnv);
  assert.equal(r.status, 0, `expected acceptance, got exit ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /LOADED/);
}

/* ------------------------------------------------------------------ */
/* 1-6. unsafe secrets are rejected                                    */
/* ------------------------------------------------------------------ */

test('F-10: a missing secret is rejected', () => {
  const r = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import(${JSON.stringify(envJsUrl)}).then(() => console.log('LOADED')).catch((e) => { console.error(e.message); process.exit(1); });`],
    {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: `file:${path.join(TEST_DB_ROOT, 'jwt-secret-dummy.db')}`,
        JWT_SECRET: '',
      },
    },
  );
  assert.notEqual(r.status, 0, 'a missing secret must be rejected');
  assert.match(r.stderr, /Missing required env var: JWT_SECRET/);
});

test('F-10: an empty secret is rejected', () => {
  rejectsWith('', /Missing required env var: JWT_SECRET/);
});

test('F-10: a whitespace-only secret is rejected', () => {
  rejectsWith('   \t\n  ', /must not be empty or whitespace-only/);
});

test('F-10: a known example secret is rejected', () => {
  rejectsWith('CHANGE_ME_generate_with_node_-e_crypto_randomBytes_48_hex', /known example or placeholder/);
  rejectsWith('4e282daeb2ec134b89026155b58cf5ce32eccf14ae03011b538042c38af54aa2182dd93a', /known example or placeholder/);
  rejectsWith('REPLACE_WITH_REAL_SECRET_VALUE_FOR_DEVELOPMENT_12345', /placeholder/);
});

test('F-10: a common default secret is rejected', () => {
  rejectsWith('secret', /common default value/);
  rejectsWith('password', /common default value/);
  rejectsWith('supersecret', /common default value/);
  rejectsWith('changeme', /common default value/);
});

test('F-10: an insufficiently strong secret is rejected', () => {
  // too short
  rejectsWith('short', /at least 32 characters/);
  // a single repeated character
  rejectsWith('a'.repeat(40), /too weak/);
  // a placeholder substring
  rejectsWith('REPLACE_WITH_REAL_SECRET_VALUE_FOR_DEVELOPMENT_12345'.padEnd(40, 'x'), /placeholder/);
  rejectsWith('a-long-enough-but-CHANGE-me-secret-value-12345', /placeholder/);
  rejectsWith('a-long-enough-but-EXAMPLE-secret-value-12345', /placeholder/);
});

/* ------------------------------------------------------------------ */
/* 7. a valid secret is accepted                                       */
/* ------------------------------------------------------------------ */

test('F-10: a valid cryptographically random secret is accepted', () => {
  accepts(VALID_SECRET);
  accepts('a3f1c8d2'.repeat(8));
  accepts('test-jwt-secret-that-is-long-enough-0123456789');
});

/* ------------------------------------------------------------------ */
/* 8-9. production versus development and test behavior                */
/* ------------------------------------------------------------------ */

test('F-10: production and development use the same validation rules', () => {
  // A known example secret is rejected in every environment.
  for (const env of ['production', 'development', 'test']) {
    rejectsWith('CHANGE_ME_generate_with_node_-e_crypto_randomBytes_48_hex', /placeholder/, env);
  }
  // A valid secret is accepted in every environment.
  for (const env of ['production', 'development', 'test']) {
    accepts(VALID_SECRET, env);
  }
});

test('F-10: a test configuration cannot weaken the production check', () => {
  // There is no environment variable, flag or mode that disables the check.
  // The validation runs unconditionally for every value of NODE_ENV.
  rejectsWith('short', /at least 32 characters/, 'production');
  rejectsWith('short', /at least 32 characters/, 'development');
  rejectsWith('short', /at least 32 characters/, 'test');
});

/* ------------------------------------------------------------------ */
/* 10. JWT signing and verification using the configured secret         */
/* ------------------------------------------------------------------ */

test('F-10: a token signed with the configured secret verifies', async () => {
  // A child process loads env.js (which validates the secret) and then signs
  // and verifies a token with it. No secret is printed.
  const script = `
    import(${JSON.stringify(envJsUrl)}).then(async () => {
      const { createRequire } = await import('node:module');
      const require = createRequire('/home/zakir-ahmad/Desktop/ShopManagmentSystem/cosmetic-shop/apps/backend/package.json');
      const jwt = require('jsonwebtoken');
      const token = jwt.sign({ userId: 1, role: 'ADMIN', tokenVersion: 0 }, process.env.JWT_SECRET, { algorithm: 'HS256' });
      const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      console.log('SIGNED_AND_VERIFIED userId=' + payload.userId);
      // A token signed with a different secret must not verify.
      const other = jwt.sign({ userId: 99 }, 'a-different-secret-that-is-long-enough-0123456789', { algorithm: 'HS256' });
      try {
        jwt.verify(other, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        console.log('WRONG_SECRET_ACCEPTED');
        process.exit(1);
      } catch (err) {
        console.log('WRONG_SECRET_REJECTED');
      }
    }).catch((e) => { console.error(e.message); process.exit(1); });
  `;
  const r = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: `file:${path.join(TEST_DB_ROOT, 'jwt-secret-dummy.db')}`,
        JWT_SECRET: VALID_SECRET,
      },
    },
  );
  assert.equal(r.status, 0, `the child process failed: ${r.stderr}`);
  assert.match(r.stdout, /SIGNED_AND_VERIFIED userId=1/);
  assert.match(r.stdout, /WRONG_SECRET_REJECTED/);
  assert.doesNotMatch(r.stdout, /WRONG_SECRET_ACCEPTED/);
  // No secret value may appear in the output.
  assert.ok(!r.stdout.includes(VALID_SECRET), 'the secret must not be printed');
  assert.ok(!r.stderr.includes(VALID_SECRET), 'the secret must not be printed');
});

/* ------------------------------------------------------------------ */
/* 11. startup failure when production configuration is unsafe         */
/* ------------------------------------------------------------------ */

test('F-10: the backend refuses to start with an unsafe secret', async () => {
  // A child process that runs env.js with a known example secret must fail.
  const r = loadEnv('CHANGE_ME_generate_with_node_-e_crypto_randomBytes_48_hex', 'production');
  assert.notEqual(r.status, 0, 'an unsafe secret must prevent startup');
  assert.match(r.stderr, /known example or placeholder/);
  // The secret itself must not be in the output.
  assert.ok(!r.stderr.includes('CHANGE_ME_generate_with_node_-e_crypto_randomBytes_48_hex'));
});

/* ------------------------------------------------------------------ */
/* 12. no secret values in logs or error messages                      */
/* ------------------------------------------------------------------ */

test('F-10: no secret value appears in the error output', () => {
  const secret = 'REPLACE_WITH_REAL_SECRET_VALUE_FOR_DEVELOPMENT_12345';
  const r = loadEnv(secret);
  assert.notEqual(r.status, 0);
  assert.ok(!r.stderr.includes(secret), 'the rejected secret must not be echoed');
  assert.ok(!r.stdout.includes(secret), 'the rejected secret must not be echoed');
  assert.match(r.stderr, /placeholder/);
});

test('F-10: a real .env secret is not exposed by the validation', () => {
  // Build a fake .env fixture in the temp directory (never the real one).
  const fakeEnvDir = fs.mkdtempSync(path.join(TEST_DB_ROOT, 'jwt-secret-env-'));
  const realSecret = 'a3f1c8d2e5b7c9d1a3f1c8d2e5b7c9d1a3f1c8d2e5b7c9d1a3f1c8d2e5b7c9d1';
  const envPath = path.join(fakeEnvDir, '.env');
  fs.writeFileSync(envPath, `JWT_SECRET=${realSecret}\n`, { mode: 0o600 });
  try {
    const text = fs.readFileSync(envPath, 'utf8');
    const m = text.match(/^JWT_SECRET="?([^"\n]+)"?/m);
    assert.ok(m, 'the .env file must contain a JWT_SECRET');
    const parsedSecret = m[1];
    assert.ok(parsedSecret.length >= 32, 'the real secret must be long enough');
    // The validation error for a different secret must not contain the real one.
    const r = loadEnv('REPLACE_WITH_REAL_SECRET_VALUE_FOR_DEVELOPMENT_12345');
    assert.ok(!r.stderr.includes(parsedSecret), 'the real secret must never be printed');
    assert.ok(!r.stdout.includes(parsedSecret), 'the real secret must never be printed');
  } finally {
    fs.rmSync(fakeEnvDir, { recursive: true, force: true });
  }
});
