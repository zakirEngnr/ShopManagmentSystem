// Settings API hardening tests.
// Uses throwaway SQLite files under os.tmpdir() via test-support/tempDb.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { createTempDb, assertTmpDbUrl } from '../test-support/tempDb.js';

const backendDir = path.resolve(import.meta.dirname, '..');
const ctx = await createTempDb({ prefix: 'setting-', backendDir });
const { dbUrl, realTmp } = ctx;
process.env.JWT_SECRET = 'test-jwt-secret-that-is-long-enough-0123456789';
process.env.NODE_ENV = 'test';

let prisma;
let app;

before(async () => {
  assertTmpDbUrl(dbUrl, realTmp);
  assert.equal(process.env.DATABASE_URL, dbUrl);
  const db = await import('../src/db/prisma.js');
  prisma = db.prisma;
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  if (prisma) { try { await prisma.$disconnect(); } catch {} }
  ctx.cleanup();
});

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
      const r = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: tryJson(data) }); });
      });
      r.on('error', (e) => { server.close(); reject(e); });
      if (payload !== null) r.write(payload);
      r.end();
    });
  });
}
function tryJson(data) { try { return data ? JSON.parse(data) : null; } catch { return { _raw: data }; } }

async function createUserAndToken() {
  const { hashPassword } = await import('../src/utils/password.js');
  const email = `set-${Date.now()}-${Math.floor(Math.random() * 1e9)}@shop.local`;
  const hash = await hashPassword('SettingPass-12345-Long');
  const user = await prisma.user.create({ data: { name: 'S', email, password: hash, role: 'ADMIN', isActive: true } });
  const token = jwt.sign({ userId: user.id, role: user.role, tokenVersion: user.tokenVersion }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  return { token, user };
}

test('GET /settings/timezone without token returns 401', async () => {
  const res = await call('GET', '/api/settings/timezone');
  assert.equal(res.status, 401);
});

test('PUT /settings/timezone without token returns 401', async () => {
  const res = await call('PUT', '/api/settings/timezone', { body: { value: 'Asia/Karachi' } });
  assert.equal(res.status, 401);
});

test('GET /settings/anything without token returns 401', async () => {
  const res = await call('GET', '/api/settings/anything');
  assert.equal(res.status, 401);
});

test('PUT /settings/anything without token returns 401', async () => {
  const res = await call('PUT', '/api/settings/anything', { body: { value: 'x' } });
  assert.equal(res.status, 401);
});

test('GET /settings/unknown-key returns 400', async () => {
  const { token } = await createUserAndToken();
  const res = await call('GET', '/api/settings/unknown-key', { token });
  assert.equal(res.status, 400);
});

test('PUT /settings/unknown-key returns 400', async () => {
  const { token } = await createUserAndToken();
  const res = await call('PUT', '/api/settings/unknown-key', { token, body: { value: 'x' } });
  assert.equal(res.status, 400);
});

test('PUT /settings/timezone with invalid value returns 400', async () => {
  const { token } = await createUserAndToken();
  const res = await call('PUT', '/api/settings/timezone', { token, body: { value: 'Not/A/Zone' } });
  assert.equal(res.status, 400);
});

test('PUT /settings/timezone stores and GET reads back a valid timezone', async () => {
  const { token } = await createUserAndToken();
  const putRes = await call('PUT', '/api/settings/timezone', { token, body: { value: 'Europe/London' } });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.body.ok, true);
  assert.equal(putRes.body.timezone, 'Europe/London');

  const getRes = await call('GET', '/api/settings/timezone', { token });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.body.timezone, 'Europe/London');
});