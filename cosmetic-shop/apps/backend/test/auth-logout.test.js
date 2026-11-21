// Auth logout invalidation tests (F-12.4).
//
// Safety: throwaway SQLite file under os.tmpdir() only via
// test-support/tempDb.js. All tokens are real HS256 JWTs. Real server on
// 127.0.0.1:0. Env is set BEFORE any src/ module is imported.
//
// Covers: server-side token revocation on logout via the existing
// tokenVersion mechanism.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';
import { createUser, signToken } from '../test-support/auth.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const ctx = await createTempDb({ prefix: 'auth-logout-', backendDir });
const { dbUrl, realTmp } = ctx;
process.env.JWT_SECRET = 'test-jwt-secret-that-is-long-enough-0123456789';
process.env.NODE_ENV = 'test';

const SECRET = process.env.JWT_SECRET;

let prisma;
let app;

function call(method, urlPath, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const payload = body === undefined ? null : JSON.stringify(body);
      const headers = { Accept: 'application/json' };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (token) headers.Authorization = 'Bearer ' + token;
      const r = http.request(
        { host: '127.0.0.1', port, path: urlPath, method, headers },
        (res) => {
          let data = '';
          res.on('data', (c) => {
            data += c;
          });
          res.on('end', () => {
            server.close();
            let json = null;
            try {
              json = data ? JSON.parse(data) : null;
            } catch {
              json = { _raw: data };
            }
            resolve({ status: res.statusCode, body: json });
          });
        },
      );
      r.on('error', (e) => {
        server.close();
        reject(e);
      });
      if (payload !== null) r.write(payload);
      r.end();
    });
  });
}

async function makeUser(tag, password = 'SecPass-12345-Long') {
  const { hashPassword } = await import('../src/utils/password.js');
  const email = `logout-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e9)}@shop.local`;
  const hash = await hashPassword(password);
  return prisma.user.create({
    data: { name: `Logout ${tag}`, email, password: hash, role: 'ADMIN', isActive: true },
  });
}

let seq = 0;
function uniq(p) {
  seq += 1;
  return `${p}-${Date.now()}-${seq}-${Math.floor(Math.random() * 1e9)}`;
}

before(async () => {
  assertTmpDbUrl(dbUrl, realTmp);
  assert.equal(process.env.DATABASE_URL, dbUrl);
  const db = await import('../src/db/prisma.js');
  prisma = db.prisma;
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  if (prisma) {
    try {
      await prisma.$disconnect();
    } catch {}
  }
  ctx.cleanup();
});

test('authenticated logout succeeds', async () => {
  const user = await makeUser('success');
  const token = signToken(user);
  const res = await call('POST', '/api/auth/logout', { token });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test('logout increments the authenticated user tokenVersion', async () => {
  const user = await makeUser('version');
  const before = await prisma.user.findUnique({ where: { id: user.id } });
  const token = signToken(user);
  await call('POST', '/api/auth/logout', { token });
  const after = await prisma.user.findUnique({ where: { id: user.id } });
  assert.equal(after.tokenVersion, before.tokenVersion + 1);
});

test('JWT used to invoke logout becomes invalid immediately', async () => {
  const user = await makeUser('invalidate');
  const token = signToken(user);
  const before = await call('POST', '/api/auth/logout', { token });
  assert.equal(before.status, 200);
  const denied = await call('POST', '/api/categories', {
    token,
    body: { name: uniq('SecCat'), type: 'COSMETIC' },
  });
  assert.equal(denied.status, 401);
  assert.equal(denied.body.error.message, 'Invalid or expired token');
});

test('fresh login after logout issues a usable token', async () => {
  const { login } = await import('../src/services/auth.service.js');
  const { hashPassword } = await import('../src/utils/password.js');
  const email = `fresh-logout-${Date.now()}-${Math.floor(Math.random() * 1e9)}@shop.local`;
  const hash = await hashPassword('FreshPass-12345-Long');
  const user = await prisma.user.create({
    data: { name: 'Fresh Logout', email, password: hash, role: 'ADMIN', isActive: true },
  });
  const out = await login(email, 'FreshPass-12345-Long');
  const res = await call('POST', '/api/categories', {
    token: out.token,
    body: { name: uniq('SecCat'), type: 'COSMETIC' },
  });
  assert.equal(res.status, 201);
});

test('missing JWT on logout returns 401', async () => {
  const res = await call('POST', '/api/auth/logout', { body: { userId: 1 } });
  assert.equal(res.status, 401);
});

test('malformed JWT on logout returns 401', async () => {
  const res = await call('POST', '/api/auth/logout', {
    token: 'not-a-real-token',
  });
  assert.equal(res.status, 401);
});

test('wrong-signature JWT on logout returns 401', async () => {
  const user = await makeUser('wrongsig');
  const badToken = jwt.sign(
    { userId: user.id, role: user.role, tokenVersion: user.tokenVersion },
    'wrong-secret-that-is-long-enough-0123456789',
    { algorithm: 'HS256' },
  );
  const res = await call('POST', '/api/auth/logout', { token: badToken });
  assert.equal(res.status, 401);
});

test('disabled user cannot log out', async () => {
  const user = await makeUser('disabled');
  await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
  const token = signToken(user);
  const res = await call('POST', '/api/auth/logout', { token });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.message, 'Account is disabled');
});

test('deleted user cannot log out', async () => {
  const user = await makeUser('deleted');
  await prisma.user.delete({ where: { id: user.id } });
  const token = signToken(user);
  const res = await call('POST', '/api/auth/logout', { token });
  assert.equal(res.status, 401);
});

test('database failure does not produce a false success', async () => {
  const user = await makeUser('dbfail');
  const token = signToken(user);
  const orig = prisma.user.update;
  prisma.user.update = async () => {
    throw new Error('simulated db failure');
  };
  try {
    const res = await call('POST', '/api/auth/logout', { token });
    assert.equal(res.status, 500);
    assert.equal(res.body.error.message, 'Internal server error');
  } finally {
    prisma.user.update = orig;
  }
});

test('caller cannot revoke another user tokens via request body', async () => {
  const victim = await makeUser('victim');
  const attacker = await makeUser('attacker');
  const attackerToken = signToken(attacker);
  const before = await prisma.user.findUnique({ where: { id: victim.id } });
  const res = await call('POST', '/api/auth/logout', {
    token: attackerToken,
    body: { userId: victim.id },
  });
  assert.equal(res.status, 200);
  const after = await prisma.user.findUnique({ where: { id: victim.id } });
  assert.equal(after.tokenVersion, before.tokenVersion);
});

test('repeated logout requests behave consistently', async () => {
  const user = await makeUser('repeat');
  const token = signToken(user);
  const first = await call('POST', '/api/auth/logout', { token });
  assert.equal(first.status, 200);
  const second = await call('POST', '/api/auth/logout', { token });
  assert.equal(second.status, 401);
});