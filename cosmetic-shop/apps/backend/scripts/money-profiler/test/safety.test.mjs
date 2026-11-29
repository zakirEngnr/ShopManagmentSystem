// Path-safety and read-only opening tests.
// Creates disposable databases under the OS temp dir only; never writes to the
// live database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { assertSafeTarget, openReadOnly, SafetyError, BACKEND_ROOT, liveDatabasePath } from '../lib/safety.mjs';

const require = createRequire(import.meta.url);
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* skip */ }

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'money-profiler-safety-'));
after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* ignore */ } });

function makeDb(name) {
  const p = path.join(ROOT, name);
  const db = new DatabaseSync(p);
  db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v REAL)');
  db.prepare('INSERT INTO t(v) VALUES (?)').run(1.5);
  db.close();
  return p;
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof SafetyError, `expected SafetyError, got ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

test('requires --yes-disposable', { skip: !DatabaseSync }, () => {
  const db = makeDb('a.db');
  expectCode(() => assertSafeTarget(db, { disposableRoot: ROOT, yesDisposable: false }), 'NOT_CONFIRMED');
});

test('requires --disposable-root', { skip: !DatabaseSync }, () => {
  const db = makeDb('b.db');
  expectCode(() => assertSafeTarget(db, { yesDisposable: true }), 'NO_DISPOSABLE_ROOT');
});

test('refuses a target whose basename is shop.db', { skip: !DatabaseSync }, () => {
  const db = makeDb('shop.db');
  expectCode(() => assertSafeTarget(db, { disposableRoot: ROOT, yesDisposable: true, livePath: path.join(ROOT, 'none.db') }), 'PROTECTED_NAME');
});

test('refuses a target outside the disposable root', { skip: !DatabaseSync }, () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'money-profiler-other-'));
  try {
    const db = makeDb('c.db');
    expectCode(() => assertSafeTarget(db, { disposableRoot: other, yesDisposable: true, livePath: path.join(ROOT, 'none.db') }), 'OUTSIDE_ROOT');
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
});

test('refuses a symlink alias of the real live database', { skip: !DatabaseSync }, () => {
  const live = liveDatabasePath();
  if (!fs.existsSync(live)) return;
  const link = path.join(ROOT, 'alias-real.db');
  try { fs.symlinkSync(live, link); } catch { return; }
  // realpath resolves to shop.db, so it is refused (as the protected name or as the live path).
  assert.throws(
    () => assertSafeTarget(link, { disposableRoot: ROOT, yesDisposable: true, livePath: live }),
    (e) => e instanceof SafetyError && (e.code === 'PROTECTED_NAME' || e.code === 'IS_LIVE_PATH'),
  );
});

test('refuses a symlink that resolves to a simulated live database (IS_LIVE_PATH)', { skip: !DatabaseSync }, () => {
  const liveSim = makeDb('live-sim.db');
  const link = path.join(ROOT, 'alias.db');
  try { fs.symlinkSync(liveSim, link); } catch { return; }
  expectCode(() => assertSafeTarget(link, { disposableRoot: ROOT, yesDisposable: true, livePath: liveSim }), 'IS_LIVE_PATH');
});

test('refuses a hardlink/alias of the live database by device+inode', { skip: !DatabaseSync }, () => {
  const original = makeDb('inode-a.db');
  const hard = path.join(ROOT, 'inode-b.db');
  try { fs.linkSync(original, hard); } catch { return; } // EXDEV on some filesystems
  expectCode(() => assertSafeTarget(hard, { disposableRoot: ROOT, yesDisposable: true, livePath: original }), 'SAME_INODE');
});

test('refuses a target inside the application directory (IN_REPO)', () => {
  const target = path.join(BACKEND_ROOT, 'package.json');
  if (!fs.existsSync(target)) return;
  expectCode(() => assertSafeTarget(target, { disposableRoot: BACKEND_ROOT, yesDisposable: true, livePath: path.join(BACKEND_ROOT, 'does-not-exist.db') }), 'IN_REPO');
});

test('a valid disposable copy passes and reports facts + warnings', { skip: !DatabaseSync }, () => {
  const db = makeDb('valid.db');
  const facts = assertSafeTarget(db, { disposableRoot: ROOT, yesDisposable: true, livePath: path.join(ROOT, 'none.db') });
  assert.equal(facts.realpath, fs.realpathSync(db));
  assert.equal(facts.size > 0, true);
  assert.match(facts.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Array.isArray(facts.warnings));
});

test('openReadOnly really refuses writes', { skip: !DatabaseSync }, () => {
  const db = makeDb('ro.db');
  const con = openReadOnly(db);
  try {
    assert.throws(() => con.exec('CREATE TABLE nope(a INTEGER)'), /readonly|read-only|query_only/i);
  } finally { con.close(); }
});