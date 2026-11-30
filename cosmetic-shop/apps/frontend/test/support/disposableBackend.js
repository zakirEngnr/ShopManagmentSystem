// A DISPOSABLE backend for the frontend integration tests.
//
// Everything here is throw-away:
//   * the database is built by replaying the migration SQL into a temporary
//     SQLite file with node:sqlite - the development database (shop.db) is
//     never opened, read, written or queried;
//   * the real backend is started as a child process against that database;
//   * the temporary directory is removed when the test file ends.
//
// The real frontend API helpers and the real money-operation controller are
// used, with a real HTTP round trip.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import axios from 'axios';

const here = path.dirname(fileURLToPath(import.meta.url));
export const frontendDir = path.resolve(here, '..', '..');
export const backendDir = path.resolve(frontendDir, '..', 'backend');

// bcrypt hash of "AuditIntegration!2026", for the throwaway admin of the
// disposable database only.
export const ADMIN_EMAIL = 'audit-integration@shop.local';
export const ADMIN_PASSWORD = 'AuditIntegration!2026';
const ADMIN_HASH = '$2a$10$EtA4OCx0MFTIqLC9F3pH3O4Y7G3qDZtcIm5Gg2daZzOuTI4QT3GAK';

// The monetary-unit migration. The backend services still use rupee Number
// arithmetic, so the disposable database of these integration tests is a
// LEGITIMATE LEGACY (REAL rupees) database with the monetary migration still
// pending - exactly what the startup guard allows while the shop runs on
// rupees. Replaying the monetary migration here would produce integer-paisa
// columns WITHOUT the matching _prisma_migrations bookkeeping, i.e. the unsafe
// "conversion committed but not recorded" state that the startup guard (Task
// 2C.6.1) deliberately refuses. When the services are converted to paisa
// (Task 2C.7) this harness must apply the monetary migration AND record it.
const MONEY_MIGRATION = '20261201000000_money_integer_paisa';

/** Build the disposable database by replaying the migration SQL. */
function buildDisposableDatabase(target) {
  const migrationsDir = path.join(backendDir, 'prisma', 'migrations');
  const names = fs
    .readdirSync(migrationsDir)
    .filter((n) => fs.existsSync(path.join(migrationsDir, n, 'migration.sql')))
    .sort();

  const db = new DatabaseSync(target);
  for (const name of names) {
    if (name === MONEY_MIGRATION) continue; // keep the legacy (rupee) schema
    db.exec(fs.readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8'));
  }
  return db;
}

/** The reference data every scenario needs. */
function seedReferenceData(db) {
  const now = new Date().toISOString();
  db.exec(
    `INSERT INTO "User" ("name","email","password","role","isActive","failedAttempts","tokenVersion","createdAt","updatedAt")
     VALUES ('Audit Admin','${ADMIN_EMAIL}','${ADMIN_HASH}','ADMIN',1,0,0,'${now}','${now}')`,
  );
  db.exec(`INSERT INTO "Category" ("name","type","createdAt") VALUES ('Cosmetics','COSMETIC','${now}')`);
  db.exec(`INSERT INTO "Brand" ("name","createdAt") VALUES ('Generic','${now}')`);
  db.exec(
    `INSERT INTO "Product" ("sku","barcode","name","type","costPrice","sellPrice","stock","lowStockAt","categoryId","brandId","createdAt","updatedAt")
     VALUES ('AUD-001','1111000000001','Audit Product','COSMETIC',5,10,100,5,1,1,'${now}','${now}')`,
  );
  db.exec(
    `INSERT INTO "Customer" ("name","phone","balance","type","createdAt","updatedAt")
     VALUES ('Audit Customer','03001239999',0,'RETAIL','${now}','${now}')`,
  );
  db.exec(
    `INSERT INTO "Customer" ("name","phone","balance","type","createdAt","updatedAt")
     VALUES ('Audit Business','03001238888',0,'BUSINESS','${now}','${now}')`,
  );
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port: p } = srv.address();
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitForBackend(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/**
 * Start the disposable backend.
 *
 * @returns {Promise<object>} The handle the tests use.
 */
function isUnderPath(child, root) {
  const relative = path.relative(root, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export async function startDisposableBackend() {
  const tmpDir = fs.realpathSync(os.tmpdir());
  const workDir = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, 'cosmetic-shop-idem-integration-')));
  if (!isUnderPath(workDir, tmpDir)) {
    throw new Error(`workDir must be under the OS temp directory: ${workDir}`);
  }

  const dbPath = path.join(workDir, 'audit.db');
  const backupDir = path.join(workDir, 'backups');
  const uploadDir = path.join(workDir, 'uploads');
  const backupCopyDir = path.join(workDir, 'backup-copy');
  const dotenvConfigPath = path.join(workDir, 'no-such.env');
  // Every path the backend may write to must live inside the disposable workDir.
  const configuredPaths = [dbPath, backupDir, uploadDir, backupCopyDir, dotenvConfigPath];
  for (const configured of configuredPaths) {
    if (!isUnderPath(configured, workDir)) {
      throw new Error(`configured path escapes the disposable workDir: ${configured}`);
    }
  }
  // Create the writable directories before the backend is spawned.
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.mkdirSync(backupCopyDir, { recursive: true });

  const db = buildDisposableDatabase(dbPath);
  seedReferenceData(db);
  db.close();

  // A cryptographically random secret is generated per run and never printed.
  const jwtSecret = crypto.randomBytes(32).toString('hex');

  const port = await freePort();
  const backend = spawn('node', [path.join(backendDir, 'src', 'index.js')], {
    cwd: workDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      DATABASE_URL: `file:${dbPath}`,
      BACKUP_DIR: backupDir,
      BACKUP_COPY_DIR: backupCopyDir,
      UPLOAD_DIR: uploadDir,
      DOTENV_CONFIG_PATH: dotenvConfigPath,
      JWT_SECRET: jwtSecret,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backend.stdout.resume();
  backend.stderr.resume();

  const base = `http://127.0.0.1:${port}`;
  const healthy = await waitForBackend(base);
  if (!healthy) {
    backend.kill();
    fs.rmSync(workDir, { recursive: true, force: true });
    throw new Error('the disposable backend did not start');
  }

  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (login.status !== 200) {
    backend.kill();
    fs.rmSync(workDir, { recursive: true, force: true });
    throw new Error(`the disposable admin could not log in (${login.status})`);
  }
  const token = (await login.json()).token;

  const row = (sql, ...params) => {
    const reader = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return reader.prepare(sql).get(...params);
    } finally {
      reader.close();
    }
  };

  const rows = (sql, ...params) => {
    const reader = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return reader.prepare(sql).all(...params);
    } finally {
      reader.close();
    }
  };

  /** A plain API call with the Bearer token of the disposable admin. */
  const api = async (method, url, body) => {
    const res = await fetch(`${base}/api${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  const stop = () => {
    backend.kill();
    fs.rmSync(workDir, { recursive: true, force: true });
  };

  return { base, dbPath, token, row, rows, api, stop };
}

/**
 * Replace the Axios adapter with one that performs the REAL request and then
 * throws a timeout error. The server commits the transaction, the browser
 * never receives the answer - exactly the ambiguous outcome under test.
 */
export function installLosingAdapter(client) {
  const realAdapter = axios.getAdapter(client.defaults.adapter);
  const state = { lose: false };

  client.defaults.adapter = async (config) => {
    const response = await realAdapter(config);
    if (state.lose) {
      const err = new Error('timeout of 15000ms exceeded');
      err.code = 'ECONNABORTED';
      err.config = config;
      throw err;
    }
    return response;
  };

  return state;
}

export default { startDisposableBackend, installLosingAdapter };
