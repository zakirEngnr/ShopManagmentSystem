// Task 2C.6.2 — the application entrypoint gate.
//
// startServer() is the only production HTTP-server starter. In production it
// must not open the socket unless the entrypoint already ran
// checkStartupReadiness() (database structure + monetary compatibility). This
// proves the gate exists and is production-only, so tests that start a server
// against isolated databases are unaffected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const backendDir = path.resolve(import.meta.dirname, '..');
const backendUrl = pathToFileURL(backendDir + path.sep).href;

/** Run a probe module in a child process and return its stdout. */
function runInChild(source, env) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'startup-gate-'));
  const file = path.join(dir, 'probe.mjs');
  fs.writeFileSync(file, source);
  try {
    const result = spawnSync(process.execPath, [file], {
      cwd: backendDir, encoding: 'utf8', timeout: 60000,
      env: {
        ...process.env,
        JWT_SECRET: 'startup-gate-secret-long-enough-0123456789',
        DATABASE_URL: `file:${path.join(dir, 'gate.db')}`,
        BACKUP_DIR: path.join(dir, 'backups'),
        UPLOAD_DIR: path.join(dir, 'uploads'),
        ...env,
      },
    });
    return `${result.stdout || ''}${result.stderr || ''}`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('startServer refuses a production start that skipped the readiness guard', () => {
  const out = runInChild(`
    const m = await import(${JSON.stringify(backendUrl + 'src/index.js')});
    try {
      const s = m.startServer({ port: 0, host: '127.0.0.1' });
      s.close();
      process.stdout.write('NO_THROW');
    } catch (e) {
      process.stdout.write('THREW:' + e.message);
    }
  `, { NODE_ENV: 'production' });
  assert.match(out, /readiness check was not performed/i, out);
  assert.doesNotMatch(out, /NO_THROW/, out);
});

test('startServer is not gated outside production (tests are unaffected)', () => {
  const out = runInChild(`
    const m = await import(${JSON.stringify(backendUrl + 'src/index.js')});
    try {
      const s = m.startServer({ port: 0, host: '127.0.0.1' });
      s.close();
      process.stdout.write('STARTED');
    } catch (e) {
      process.stdout.write('THREW:' + e.message);
    }
  `, { NODE_ENV: 'test' });
  assert.match(out, /STARTED/, out);
});