// R1.1 - the startup integrity of the application.
//
// The application must not report itself as operational when it cannot serve
// the shop's business data or its frontend.
//
// EVERY database of this file is a throw-away file inside the designated test
// database directory. The development database (apps/backend/shop.db), its
// backups and its WAL/SHM side files are never opened. The backups of the
// tests are written to an isolated directory, never to the backup directory of
// the shop.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { createMigratedTempDb } from '../test-support/migratedDb.js';
import { TEST_DB_ROOT, ensureTestDbRoot } from '../test-support/dbGuard.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

// The backups of these tests must never land in the backup directory of the
// shop. The variable is read when the backup service is imported, so it is
// set BEFORE the first import of a module of the application.
ensureTestDbRoot();
const isolatedBackupDir = path.join(TEST_DB_ROOT, 'startup-integrity-backups');
process.env.BACKUP_DIR = isolatedBackupDir;

let ctx;
let health;
let appModule;
let indexModule;

/**
 * Run a script in a child process and return what it wrote to stdout.
 *
 * A child is used whenever the state of the environment matters (a missing
 * DATABASE_URL, NODE_ENV=production): the environment of a module is fixed
 * when it is imported, so it cannot be changed afterwards in this process.
 *
 * @param {string} source - The source of the script.
 * @param {object} [env] - The environment of the child.
 * @returns {string} The standard output of the child.
 */
function runInChild(source, env = {}) {
  const scriptPath = path.join(ctx.tmpDir, `probe-${crypto.randomUUID()}.mjs`);
  fs.writeFileSync(scriptPath, source);
  try {
    return execFileSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      cwd: backendDir,
      env: { ...process.env, ...env },
      timeout: 60000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    try { fs.rmSync(scriptPath, { force: true }); } catch { /* best effort */ }
  }
}

before(async () => {
  process.env.JWT_SECRET = 'startup-integrity-secret-that-is-long-enough-0123456789';
  ctx = await createMigratedTempDb({ prefix: 'startup-integrity-', backendDir });
  process.env.DATABASE_URL = ctx.dbUrl;
  process.env.UPLOAD_DIR = ctx.uploadDir;

  health = await import(backendUrl + 'src/services/databaseHealth.service.js');
  appModule = await import(backendUrl + 'src/app.js');
  indexModule = await import(backendUrl + 'src/index.js');
});

after(async () => {
  if (ctx) ctx.cleanup();
  try { fs.rmSync(isolatedBackupDir, { recursive: true, force: true }); } catch { /* best effort */ }
});

/* ------------------------------------------------------------------ */
/* 1. the database                                                     */
/* ------------------------------------------------------------------ */

test('an existing compatible database permits startup', async () => {
  const check = await health.checkDatabaseHealth({ databasePath: ctx.dbFile });

  assert.equal(check.ok, true, `the database must be accepted: ${check.errors.join(' ')}`);
  assert.equal(check.missing, false);

  const readiness = await indexModule.checkStartupReadiness({
    health: check,
    build: { ok: true, path: 'dist/index.html', reason: null },
  });

  assert.equal(readiness.ok, true, 'the startup must be allowed');
  assert.deepEqual(readiness.errors, []);
});

test('a missing database refuses startup', async () => {
  const missingPath = path.join(ctx.tmpDir, 'missing-shop.db');
  const check = await health.checkDatabaseHealth({ databasePath: missingPath });

  assert.equal(check.ok, false, 'a missing database must never be accepted');
  assert.equal(check.missing, true);

  const readiness = await indexModule.checkStartupReadiness({
    health: check,
    build: { ok: true, path: 'dist/index.html', reason: null },
  });

  assert.equal(readiness.ok, false, 'the startup must be refused');
  assert.match(readiness.errors.join(' '), /database of the shop is missing/i);
});

test('a missing database is never reported as compatible', async () => {
  const missingPath = path.join(ctx.tmpDir, 'never-compatible.db');
  const check = await health.checkDatabaseHealth({ databasePath: missingPath });

  assert.equal(check.ok, false);
  assert.equal(check.structure.compatible, false, 'a missing database is not compatible');
  assert.equal(check.missing, true);

  // The summary of a process whose own database does not exist.
  const summary = JSON.parse(runInChild(`
    const m = await import(${JSON.stringify(backendUrl + 'src/services/databaseHealth.service.js')});
    await m.checkDatabaseHealth();
    process.stdout.write(JSON.stringify(m.getDatabaseHealthSummary()));
  `, { DATABASE_URL: `file:${missingPath}` }));

  assert.equal(summary.compatible, false, 'a missing database must never be reported as compatible');
  assert.equal(summary.missing, true);
});

test('a missing database is neither created nor migrated', async () => {
  const missingPath = path.join(ctx.tmpDir, 'never-created.db');

  const check = await health.checkDatabaseHealth({ databasePath: missingPath });

  assert.equal(check.missing, true);
  assert.equal(
    fs.existsSync(missingPath),
    false,
    'the check must never create the database',
  );

  // The entrypoint must refuse to start and must not create anything either.
  const result = spawnSync(process.execPath, [path.join(backendDir, 'src', 'index.js')], {
    cwd: backendDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: `file:${missingPath}`,
      PORT: '45981',
      NODE_ENV: 'production',
    },
    timeout: 60000,
    stdio: 'pipe',
  });

  assert.notEqual(result.status, 0, 'the server must not start');
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.match(output, /database of the shop is missing/i);
  assert.match(output, /server was NOT started/i);
  assert.equal(
    fs.existsSync(missingPath),
    false,
    'the start must not create the database',
  );
});

test('the instructions of a missing database never recommend a new database when a backup exists', async () => {
  // A shop database that vanished: the backups are still there, so the data
  // may be recoverable and a new database would throw it away.
  const missingPath = path.join(ctx.tmpDir, 'vanished-shop.db');
  const backupDir = path.join(ctx.tmpDir, 'shop-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'shop-20260101-000000.db'), 'not a real backup');

  const summary = JSON.parse(runInChild(`
    const m = await import(${JSON.stringify(backendUrl + 'src/services/databaseHealth.service.js')});
    const check = await m.checkDatabaseHealth();
    process.stdout.write(JSON.stringify({ ok: check.ok, missing: check.missing, recovery: check.recovery }));
  `, { DATABASE_URL: `file:${missingPath}`, BACKUP_DIR: backupDir }));

  assert.equal(summary.ok, false);
  assert.equal(summary.missing, true);
  assert.equal(summary.recovery.kind, 'lost-shop-database');
  assert.match(summary.recovery.message, /Do NOT create a new database/i);
  assert.match(summary.recovery.message, /restore-backup\.mjs/);
});

test('an existing incompatible database is still rejected', async () => {
  const brokenPath = path.join(ctx.tmpDir, 'broken-shop.db');
  {
    const db = new DatabaseSync(brokenPath);
    db.exec('CREATE TABLE "User" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "name" TEXT NOT NULL)');
    db.close();
  }

  const check = await health.checkDatabaseHealth({ databasePath: brokenPath });

  assert.equal(check.ok, false, 'an incompatible database must not be accepted');
  assert.equal(check.missing, false, 'the database exists, it is only incompatible');
  assert.match(check.errors.join(' '), /table "Setting" is missing/);

  const readiness = await indexModule.checkStartupReadiness({
    health: check,
    build: { ok: true, path: 'dist/index.html', reason: null },
  });

  assert.equal(readiness.ok, false);
  assert.match(readiness.errors.join(' '), /not compatible with this version of the application/i);
});

test('the compatibility behaviour of an existing database is unchanged', async () => {
  const check = await health.checkDatabaseHealth({ databasePath: ctx.dbFile });

  assert.equal(check.ok, true);
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.warnings, []);
  assert.deepEqual(check.history.unrecorded, []);
  assert.equal(check.structure.compatible, true);
  assert.equal(health.getDatabaseHealthSummary().compatible, true);
});

/* ------------------------------------------------------------------ */
/* 2. the health endpoint                                              */
/* ------------------------------------------------------------------ */

test('the health endpoint is truthful when the database is missing', async () => {
  const missingPath = path.join(ctx.tmpDir, 'missing-for-health.db');

  const body = JSON.parse(runInChild(`
    const { createApp } = await import(${JSON.stringify(backendUrl + 'src/app.js')});
    const m = await import(${JSON.stringify(backendUrl + 'src/services/databaseHealth.service.js')});
    await m.checkDatabaseHealth();
    const app = createApp();
    const server = app.listen(0, '127.0.0.1', async () => {
      const port = server.address().port;
      const res = await fetch('http://127.0.0.1:' + port + '/api/health');
      process.stdout.write(JSON.stringify(await res.json()));
      server.close(() => process.exit(0));
    });
  `, { DATABASE_URL: `file:${missingPath}` }));

  assert.equal(body.ok, false, 'the health endpoint must not report ok:true');
  assert.equal(body.database.compatible, false);
  assert.equal(body.database.missing, true);
  assert.equal(
    JSON.stringify(body).includes(missingPath),
    false,
    'the health answer must not leak a path of the file system',
  );
});

test('the health endpoint is truthful when the database is healthy', async () => {
  const body = JSON.parse(runInChild(`
    const { createApp } = await import(${JSON.stringify(backendUrl + 'src/app.js')});
    const m = await import(${JSON.stringify(backendUrl + 'src/services/databaseHealth.service.js')});
    await m.checkDatabaseHealth();
    const app = createApp();
    const server = app.listen(0, '127.0.0.1', async () => {
      const port = server.address().port;
      const res = await fetch('http://127.0.0.1:' + port + '/api/health');
      process.stdout.write(JSON.stringify(await res.json()));
      server.close(() => process.exit(0));
    });
  `, { DATABASE_URL: ctx.dbUrl }));

  assert.equal(body.ok, true);
  assert.equal(body.database.compatible, true);
  assert.equal(body.database.missing, false);
});

/* ------------------------------------------------------------------ */
/* 3. the frontend build                                               */
/* ------------------------------------------------------------------ */

test('an existing readable build entrypoint is accepted', () => {
  const dir = fs.mkdtempSync(path.join(ctx.tmpDir, 'dist-ok-'));
  const indexPath = path.join(dir, 'index.html');
  fs.writeFileSync(indexPath, '<!doctype html><title>shop</title>');

  const result = appModule.inspectFrontendBuild({ indexPath });

  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.exists, true);
  assert.equal(result.isFile, true);
  assert.equal(result.readable, true);
});

test('a missing build entrypoint is reported clearly', () => {
  const result = appModule.inspectFrontendBuild({
    indexPath: path.join(ctx.tmpDir, 'no-build', 'index.html'),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing');
  assert.equal(result.exists, false);
});

test('a build entrypoint that is not a regular file is reported clearly', () => {
  const dir = fs.mkdtempSync(path.join(ctx.tmpDir, 'dist-bad-'));
  const indexPath = path.join(dir, 'index.html');
  fs.mkdirSync(indexPath); // a directory where the entrypoint should be

  const result = appModule.inspectFrontendBuild({ indexPath });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not-a-file');
  assert.equal(result.isFile, false);
});

test('an unreadable build entrypoint is reported clearly', (t) => {
  const dir = fs.mkdtempSync(path.join(ctx.tmpDir, 'dist-unreadable-'));
  const indexPath = path.join(dir, 'index.html');
  fs.writeFileSync(indexPath, '<!doctype html><title>shop</title>');
  fs.chmodSync(indexPath, 0o000);

  let readable = true;
  try {
    fs.accessSync(indexPath, fs.constants.R_OK);
  } catch {
    readable = false;
  }
  if (readable) {
    // The test runs with enough privileges to read every file.
    fs.chmodSync(indexPath, 0o600);
    return t.skip('the process can read every file, so the permission cannot be removed');
  }

  const result = appModule.inspectFrontendBuild({ indexPath });
  fs.chmodSync(indexPath, 0o600);

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not-readable');
  assert.equal(result.exists, true);
  assert.equal(result.isFile, true);
});

test('a missing build prevents a production startup', () => {
  const readiness = JSON.parse(runInChild(`
    const m = await import(${JSON.stringify(backendUrl + 'src/index.js')});
    const r = await m.checkStartupReadiness({
      health: { ok: true, missing: false, errors: [], warnings: [] },
      build: { ok: false, path: '/tmp/dist/index.html', reason: 'missing' },
    });
    process.stdout.write(JSON.stringify({ ok: r.ok, errors: r.errors, warnings: r.warnings }));
  `, { NODE_ENV: 'production' }));

  assert.equal(readiness.ok, false, 'a production start without the build must be refused');
  assert.match(readiness.errors.join(' '), /frontend has not been built/i);
  assert.match(readiness.errors.join(' '), /pnpm --filter frontend build/);
});

test('a missing build only warns in development', () => {
  const readiness = JSON.parse(runInChild(`
    const m = await import(${JSON.stringify(backendUrl + 'src/index.js')});
    const r = await m.checkStartupReadiness({
      health: { ok: true, missing: false, errors: [], warnings: [] },
      build: { ok: false, path: '/tmp/dist/index.html', reason: 'missing' },
    });
    process.stdout.write(JSON.stringify({ ok: r.ok, errors: r.errors, warnings: r.warnings }));
  `, { NODE_ENV: 'development' }));

  assert.equal(readiness.ok, true, 'the development frontend is served separately');
  assert.deepEqual(readiness.errors, []);
  assert.match(readiness.warnings.join(' '), /frontend has not been built/i);
});

test('the production build of the repository lets the shop start', () => {
  const result = spawnSync(process.execPath, [path.join(backendDir, 'src', 'index.js')], {
    cwd: backendDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: ctx.dbUrl,
      PORT: '45982',
      NODE_ENV: 'production',
    },
    timeout: 5000,
    stdio: 'pipe',
  });

  // The process is killed by the timeout: it must have started and served.
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.match(output, /backend listening on http:\/\/127\.0\.0\.1:45982/);
  assert.match(output, /database: compatible=true missing=false/);
});

/* ------------------------------------------------------------------ */
/* 4. the port conflict                                                */
/* ------------------------------------------------------------------ */

test('an occupied port produces an actionable error', async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const port = blocker.address().port;

  let received = null;
  const server = indexModule.startServer({
    port,
    host: '127.0.0.1',
    onError: (err, message) => { received = { err, message }; },
  });

  await new Promise((resolve) => setTimeout(resolve, 500));

  assert.ok(received, 'the error must be delivered to the caller');
  assert.equal(received.err.code, 'EADDRINUSE');
  assert.match(received.message, new RegExp(String(port)), 'the message must name the port');
  assert.match(received.message, /already in use/i);
  assert.match(received.message, /already running/i);
  assert.doesNotMatch(
    received.message,
    /^\s+at /m,
    'a port conflict must not be reported as a raw stack trace',
  );

  try { server.close(); } catch { /* it never started listening */ }
  blocker.close();
});

test('the process that occupies the port is not killed', async () => {
  const blocker = net.createServer(() => {});
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const port = blocker.address().port;

  const server = indexModule.startServer({
    port,
    host: '127.0.0.1',
    onError: () => {},
  });

  await new Promise((resolve) => setTimeout(resolve, 500));

  assert.equal(blocker.listening, true, 'the occupying server must still be listening');

  // It still accepts connections.
  const accepted = await new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });
  assert.equal(accepted, true, 'the occupying process must still serve its port');

  try { server.close(); } catch { /* it never started listening */ }
  await new Promise((resolve) => blocker.close(resolve));
});

test('another server error is not reported as a port conflict', () => {
  const message = indexModule.describeServerError(
    Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    { port: 4000, host: '127.0.0.1' },
  );

  assert.doesNotMatch(message, /already in use/i);
  assert.doesNotMatch(message, /already running/i);
  assert.match(message, /EACCES/);
  assert.match(message, /permission denied/);
});
