import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../dist/app.js';
import { loadEnv } from '../dist/lib/env.js';
import { REDACTED_LOG_PATHS } from '../dist/lib/logger.js';
import { ROLE_DEFINITIONS } from '../dist/modules/identity/roles.js';

const baseEnv = () =>
  loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://de_test:secret@localhost:5432/de_test?schema=public',
    LOG_LEVEL: 'silent',
    ALLOWED_ORIGINS: 'http://localhost:5173',
    ENABLE_DOCS: 'false',
    READINESS_TIMEOUT_MS: '250',
  });

test('1A: loadEnv validates required fields and blocks wildcard CORS in production', () => {
  assert.throws(() => loadEnv({}), /DATABASE_URL/);
  assert.throws(
    () =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@db.internal:5432/de',
        ALLOWED_ORIGINS: '*',
      }),
    /ALLOWED_ORIGINS/
  );
  const env = baseEnv();
  assert.equal(env.PORT, 3001);
  assert.deepEqual(env.allowedOriginsList, ['http://localhost:5173']);
});

test('1B: canonical role matrix defines all 9 least-privilege roles', () => {
  const keys = ROLE_DEFINITIONS.map((r) => r.key);
  assert.deepEqual(keys, [
    'owner',
    'admin',
    'editor',
    'sales',
    'marketing',
    'developer',
    'hr',
    'finance',
    'client',
  ]);
});

test('1C: logger redacts secrets, cookies, and sensitive enquiry fields', () => {
  for (const path of [
    'req.headers.authorization',
    'req.headers.cookie',
    '*.password',
    '*.secret',
    '*.token',
    '*.brief',
    '*.resume',
  ]) {
    assert.ok(REDACTED_LOG_PATHS.includes(path), `Missing redaction path: ${path}`);
  }
});

test('1C: /health/live returns 200 with x-request-id header', async () => {
  const app = await buildApp({
    env: baseEnv(),
    readinessCheck: async () => {},
  });
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'test-req-12345678' },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-request-id'], 'test-req-12345678');
    const body = res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'domain-expanders-api');
  } finally {
    await app.close();
  }
});

test('1C: /health/ready fails safely (503) without leaking DB errors and recovers', async () => {
  let healthy = false;
  const app = await buildApp({
    env: baseEnv(),
    readinessCheck: async () => {
      if (!healthy) {
        throw new Error('connect ECONNREFUSED postgresql://secret:password@10.0.0.5:5432/de_prod');
      }
    },
  });
  try {
    const downRes = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(downRes.statusCode, 503);
    const downBody = downRes.json();
    assert.equal(downBody.error.code, 'SERVICE_UNAVAILABLE');
    assert.ok(downBody.error.requestId);
    assert.doesNotMatch(downRes.body, /password|10\.0\.0\.5|ECONNREFUSED|postgresql/i);

    healthy = true;
    const upRes = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    assert.equal(upRes.statusCode, 200);
    assert.equal(upRes.json().status, 'ok');
  } finally {
    await app.close();
  }
});

test('Shared contract: unknown route returns 404 standard error envelope', async () => {
  const app = await buildApp({ env: baseEnv(), readinessCheck: async () => {} });
  try {
    const res = await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    assert.equal(res.statusCode, 404);
    const body = res.json();
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.ok(body.error.requestId);
  } finally {
    await app.close();
  }
});

test('OpenAPI spec endpoint exposes /api/v1/health routes', async () => {
  const app = await buildApp({ env: baseEnv(), readinessCheck: async () => {} });
  try {
    const res = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    assert.equal(res.statusCode, 200);
    const spec = res.json();
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.paths['/health/live']);
    assert.ok(spec.paths['/health/ready']);
  } finally {
    await app.close();
  }
});
