import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { buildApp } from '../dist/app.js';
import { loadEnv } from '../dist/lib/env.js';
import { evaluateAccess } from '../dist/modules/identity/permissions.js';
import { createAuthGuards } from '../dist/modules/identity/routes.js';
import { createSupabaseAuthVerifier } from '../dist/modules/identity/supabaseVerifier.js';

function createMemoryStore(initialUsers) {
  const users = new Map(initialUsers.map((u) => [u.id, { ...u, roles: [...u.roles], orgIds: [...(u.orgIds ?? [])], assignedProjectIds: [...(u.assignedProjectIds ?? [])] }]));
  const sessions = new Map();
  const auditEvents = [];
  const invitations = new Map();

  return {
    auditEvents,
    async findUserBySub(sub) {
      for (const u of users.values()) if (u.authProviderSub === sub) return { ...u };
      return null;
    },
    async findUserById(id) {
      const u = users.get(id);
      return u ? { ...u } : null;
    },
    async listUsers() {
      return Array.from(users.values()).map((u) => ({ ...u }));
    },
    async activateInvitedUser(userId, sub, displayName, mfaVerified) {
      const u = users.get(userId);
      u.authProviderSub = sub;
      u.status = 'ACTIVE';
      if (displayName) u.displayName = displayName;
      if (mfaVerified) u.mfaEnabled = true;
      return { ...u };
    },
    async createSession(input) {
      const session = { id: crypto.randomUUID(), revokedAt: null, ...input };
      sessions.set(session.tokenHash, session);
      return { ...session };
    },
    async findSessionByTokenHash(tokenHash) {
      const session = sessions.get(tokenHash);
      if (!session) return null;
      const user = users.get(session.userId);
      if (!user) return null;
      return { session: { ...session }, user: { ...user } };
    },
    async revokeSession(sessionId) {
      for (const s of sessions.values()) if (s.id === sessionId) s.revokedAt = new Date();
    },
    async revokeAllUserSessions(userId) {
      const u = users.get(userId);
      if (u) u.sessionVersion += 1;
      for (const s of sessions.values()) if (s.userId === userId && !s.revokedAt) s.revokedAt = new Date();
    },
    async createInvitation(input) {
      const user = {
        id: crypto.randomUUID(),
        authProviderSub: `invited:${input.email}`,
        email: input.email,
        displayName: input.displayName,
        status: 'INVITED',
        mfaEnabled: false,
        sessionVersion: 1,
        roles: [input.roleKey],
        orgIds: [],
        assignedProjectIds: [],
      };
      users.set(user.id, user);
      const invitation = { id: crypto.randomUUID(), email: input.email, roleKey: input.roleKey, expiresAt: input.expiresAt, invitedById: input.invitedById };
      invitations.set(invitation.id, invitation);
      return { invitation, user: { ...user } };
    },
    async updateUser(input) {
      const u = users.get(input.userId);
      if (!u) return null;
      if (input.roles) u.roles = [...input.roles];
      if (input.status) u.status = input.status;
      if (input.mfaEnabled !== undefined) u.mfaEnabled = input.mfaEnabled;
      if (input.revokeSessions) {
        u.sessionVersion += 1;
        for (const s of sessions.values()) if (s.userId === u.id && !s.revokedAt) s.revokedAt = new Date();
      }
      return { ...u };
    },
    async recordAuditEvent(event) {
      auditEvents.push({ id: crypto.randomUUID(), createdAt: new Date(), ...event });
    },
    async listAuditEvents(limit) {
      return auditEvents.slice(-limit).reverse();
    },
  };
}

function makeEnv() {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://de_test:secret@localhost:5432/de_test?schema=public',
    LOG_LEVEL: 'silent',
    ALLOWED_ORIGINS: 'http://localhost:5173',
    ENABLE_DOCS: 'false',
  });
}

function parseCookies(res) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const map = {};
  for (const item of list) {
    const [pair] = item.split(';');
    const [k, v] = pair.split('=');
    map[k.trim()] = v?.trim() ?? '';
  }
  return map;
}

function cookieHeader(cookies) {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function sampleUsers() {
  return [
    { id: 'u-owner', authProviderSub: 'sub-owner', email: 'owner@de.test', displayName: 'Owner', status: 'ACTIVE', mfaEnabled: true, sessionVersion: 1, roles: ['owner'] },
    { id: 'u-admin-nomfa', authProviderSub: 'sub-admin-nomfa', email: 'admin@de.test', displayName: 'Admin NoMFA', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['admin'] },
    { id: 'u-editor', authProviderSub: 'sub-editor', email: 'editor@de.test', displayName: 'Editor', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['editor'] },
    { id: 'u-sales', authProviderSub: 'sub-sales', email: 'sales@de.test', displayName: 'Sales', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['sales'] },
    { id: 'u-dev', authProviderSub: 'sub-dev', email: 'dev@de.test', displayName: 'Dev', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['developer'], assignedProjectIds: ['proj-a'] },
    { id: 'u-client-a', authProviderSub: 'sub-client-a', email: 'clienta@de.test', displayName: 'Client A', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['client'], orgIds: ['org-a'] },
    { id: 'u-client-b', authProviderSub: 'sub-client-b', email: 'clientb@de.test', displayName: 'Client B', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['client'], orgIds: ['org-b'] },
    { id: 'u-hr', authProviderSub: 'sub-hr', email: 'hr@de.test', displayName: 'HR', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['hr'] },
    { id: 'u-finance', authProviderSub: 'sub-finance', email: 'fin@de.test', displayName: 'Finance', status: 'ACTIVE', mfaEnabled: true, sessionVersion: 1, roles: ['finance'] },
  ];
}

function makeVerifier() {
  const tokenMap = new Map([
    ['tok-owner-valid', { sub: 'sub-owner', email: 'owner@de.test', mfaVerified: true }],
    ['tok-editor-valid', { sub: 'sub-editor', email: 'editor@de.test', mfaVerified: false }],
    ['tok-admin-nomfa', { sub: 'sub-admin-nomfa', email: 'admin@de.test', mfaVerified: false }],
  ]);
  return {
    async verifyToken(token) {
      return tokenMap.get(token) ?? null;
    },
  };
}

test('1F: role-by-role permission & record-scope matrix enforces least privilege', () => {
  const byId = new Map(sampleUsers().map((u) => [u.id, u]));
  assert.equal(evaluateAccess(byId.get('u-editor'), 'cms:draft').allowed, true);
  assert.equal(evaluateAccess(byId.get('u-editor'), 'cms:publish').allowed, false);
  assert.equal(evaluateAccess(byId.get('u-admin-nomfa'), 'cms:publish').allowed, false);
  assert.equal(evaluateAccess(byId.get('u-admin-nomfa'), 'cms:publish').reason, 'MFA_REQUIRED');
  assert.equal(evaluateAccess(byId.get('u-sales'), 'leads:convert').allowed, true);
  assert.equal(evaluateAccess(byId.get('u-sales'), 'billing:approve').allowed, false);
  assert.equal(evaluateAccess(byId.get('u-hr'), 'hr:applications:read').allowed, true);
  assert.equal(evaluateAccess(byId.get('u-editor'), 'hr:applications:read').allowed, false);
  assert.equal(evaluateAccess(byId.get('u-finance'), 'billing:approve').allowed, true);
  assert.equal(evaluateAccess(byId.get('u-dev'), 'projects:write', { projectId: 'proj-a' }).allowed, true);
  assert.equal(evaluateAccess(byId.get('u-dev'), 'projects:write', { projectId: 'proj-b' }).allowed, false);
  assert.equal(evaluateAccess(byId.get('u-client-a'), 'projects:client:read', { ownerOrgId: 'org-a' }).allowed, true);
  assert.equal(evaluateAccess(byId.get('u-client-a'), 'projects:client:read', { ownerOrgId: 'org-b' }).allowed, false);
  assert.equal(evaluateAccess(byId.get('u-client-b'), 'cms:draft').allowed, false);
});

test('1E–1H: unauthenticated, invalid token, and editor publish guard fail safely', async () => {
  const store = createMemoryStore(sampleUsers());
  const env = makeEnv();
  const app = await buildApp({ env, readinessCheck: async () => {}, identityStore: store, authVerifier: makeVerifier() });
  const { requirePermission } = createAuthGuards({ env, store });
  app.post('/api/v1/test/publish', { preHandler: requirePermission('cms:publish') }, async () => ({ ok: true }));

  try {
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/me' })).statusCode, 401);
    assert.equal(
      (await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'bad-token-value-123' } })).statusCode,
      401
    );

    // Editor logs in with HTTP-only session cookie
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor-valid' } });
    assert.equal(login.statusCode, 201);
    const setCookieHeader = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'].join(';') : login.headers['set-cookie'];
    assert.match(setCookieHeader, /HttpOnly/i);
    const cookies = parseCookies(login);

    // GET /me works
    const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: cookieHeader(cookies) } });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.email, 'editor@de.test');

    // Missing CSRF header -> 403
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/test/publish',
      headers: { cookie: cookieHeader(cookies) },
    });
    assert.equal(noCsrf.statusCode, 403);

    // Valid CSRF header, wrong role (editor cannot publish) -> 403 + DENY audit event
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/test/publish',
      headers: { cookie: cookieHeader(cookies), 'x-csrf-token': cookies.de_csrf },
    });
    assert.equal(denied.statusCode, 403);
    assert.ok(store.auditEvents.some((e) => e.action === 'cms:publish' && e.outcome === 'DENY'));
  } finally {
    await app.close();
  }
});

test('1H: suspending an account immediately invalidates its existing session', async () => {
  const store = createMemoryStore(sampleUsers());
  const env = makeEnv();
  const app = await buildApp({ env, readinessCheck: async () => {}, identityStore: store, authVerifier: makeVerifier() });
  try {
    const ownerLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-owner-valid' } });
    const ownerCookies = parseCookies(ownerLogin);

    const editorLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor-valid' } });
    const editorCookies = parseCookies(editorLogin);

    // Owner cannot self-suspend
    const selfSuspend = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/users/u-owner',
      headers: { cookie: cookieHeader(ownerCookies), 'x-csrf-token': ownerCookies.de_csrf },
      payload: { status: 'SUSPENDED' },
    });
    assert.equal(selfSuspend.statusCode, 409);

    // Owner invites a new staff user
    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/invitations',
      headers: { cookie: cookieHeader(ownerCookies), 'x-csrf-token': ownerCookies.de_csrf },
      payload: { email: 'new.editor@de.test', displayName: 'New Editor', roleKey: 'editor' },
    });
    assert.equal(invite.statusCode, 201);
    assert.equal(invite.json().user.status, 'INVITED');

    // Owner suspends editor
    const suspend = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/users/u-editor',
      headers: { cookie: cookieHeader(ownerCookies), 'x-csrf-token': ownerCookies.de_csrf },
      payload: { status: 'SUSPENDED' },
    });
    assert.equal(suspend.statusCode, 200);

    // Editor's existing valid cookie is rejected immediately
    const afterSuspend = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: cookieHeader(editorCookies) } });
    assert.equal(afterSuspend.statusCode, 401);
  } finally {
    await app.close();
  }
});

test('1E: logout-all revokes all active sessions for the user', async () => {
  const store = createMemoryStore(sampleUsers());
  const env = makeEnv();
  const app = await buildApp({ env, readinessCheck: async () => {}, identityStore: store, authVerifier: makeVerifier() });
  try {
    const devA = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-owner-valid' } }));
    const devB = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-owner-valid' } }));

    const out = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout-all',
      headers: { cookie: cookieHeader(devA), 'x-csrf-token': devA.de_csrf },
    });
    assert.equal(out.statusCode, 200);

    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: cookieHeader(devA) } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: cookieHeader(devB) } })).statusCode, 401);
  } finally {
    await app.close();
  }
});

test('1E: cross-origin state-changing request is denied even with valid CSRF token', async () => {
  const store = createMemoryStore(sampleUsers());
  const env = makeEnv();
  const app = await buildApp({ env, readinessCheck: async () => {}, identityStore: store, authVerifier: makeVerifier() });
  try {
    const cookies = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-owner-valid' } }));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        cookie: cookieHeader(cookies),
        origin: 'https://evil.example',
        'x-csrf-token': cookies.de_csrf,
      },
    });
    assert.equal(res.statusCode, 403);
    assert.ok(store.auditEvents.some((e) => e.action === 'csrf.origin_denied' && e.outcome === 'DENY'));
  } finally {
    await app.close();
  }
});

test('1E / ADR-006: Supabase verifier validates active token, extracts aal2 MFA, and fails closed', async () => {
  const jwtPayload = Buffer.from(JSON.stringify({ aal: 'aal2' })).toString('base64url');
  const fakeJwt = `hdr.${jwtPayload}.sig`;

  const okVerifier = createSupabaseAuthVerifier({
    supabaseUrl: 'https://demo.supabase.co',
    supabaseAnonKey: 'anon-key-123456',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'supa-user-1',
          email: 'Owner@DE.Test',
          user_metadata: { full_name: 'Harsh' },
          factors: [{ status: 'verified' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ),
  });

  const verified = await okVerifier.verifyToken(fakeJwt);
  assert.equal(verified.sub, 'supa-user-1');
  assert.equal(verified.email, 'owner@de.test');
  assert.equal(verified.displayName, 'Harsh');
  assert.equal(verified.mfaVerified, true);

  // R4-04 / MFA hardening: an aal1 session MUST NOT pass MFA even if the user has a verified factor enrolled.
  const aal1Payload = Buffer.from(JSON.stringify({ aal: 'aal1' })).toString('base64url');
  const aal1Jwt = `hdr.${aal1Payload}.sig`;
  const aal1Verified = await okVerifier.verifyToken(aal1Jwt);
  assert.equal(aal1Verified.sub, 'supa-user-1');
  assert.equal(aal1Verified.mfaVerified, false);

  const failVerifier = createSupabaseAuthVerifier({
    supabaseUrl: 'https://demo.supabase.co',
    supabaseAnonKey: 'anon-key-123456',
    fetchImpl: async () => new Response('unauthorized', { status: 401 }),
  });
  assert.equal(await failVerifier.verifyToken('bad.token.here'), null);

  const errVerifier = createSupabaseAuthVerifier({
    supabaseUrl: 'https://demo.supabase.co',
    supabaseAnonKey: 'anon-key-123456',
    fetchImpl: async () => { throw new Error('timeout'); },
  });
  assert.equal(await errVerifier.verifyToken('any.token.here'), null);
});

test('POST /api/v1/auth/login: password auth, sales login without MFA, owner AAL1 -> mfaRequired -> TOTP AAL2 upgrade', async () => {
  const users = [
    {
      id: 'u-sales',
      authProviderSub: null,
      email: 'sales@de.test',
      displayName: 'Sales User',
      status: 'ACTIVE',
      mfaEnabled: false,
      sessionVersion: 1,
      roles: ['sales'],
      orgIds: [],
      assignedProjectIds: [],
    },
    {
      id: 'u-owner',
      authProviderSub: 'sub-owner',
      email: 'owner@de.test',
      displayName: 'Owner User',
      status: 'ACTIVE',
      mfaEnabled: true,
      sessionVersion: 1,
      roles: ['owner'],
      orgIds: [],
      assignedProjectIds: [],
    },
  ];
  const store = createMemoryStore(users);
  store.findUserByEmail = async (email) => users.find((u) => u.email === email) ?? null;

  const env = {
    ...makeEnv(),
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key-123456',
  };

  const verifier = {
    async verifyToken(tok) {
      if (tok === 'tok-sales-aal1') {
        return { sub: 'sub-sales', email: 'sales@de.test', mfaVerified: false };
      }
      if (tok === 'tok-owner-aal1') {
        return { sub: 'sub-owner', email: 'owner@de.test', mfaVerified: false };
      }
      if (tok === 'tok-owner-aal2') {
        return { sub: 'sub-owner', email: 'owner@de.test', mfaVerified: true };
      }
      return null;
    },
  };

  const authFetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes('/token?grant_type=password')) {
      const body = JSON.parse(String(init.body));
      if (body.password !== 'correct-pass') return new Response('{}', { status: 400 });
      if (body.email === 'sales@de.test') return new Response(JSON.stringify({ access_token: 'tok-sales-aal1' }), { status: 200 });
      if (body.email === 'owner@de.test') return new Response(JSON.stringify({ access_token: 'tok-owner-aal1' }), { status: 200 });
      return new Response('{}', { status: 400 });
    }
    if (u.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({ factors: [{ id: 'fac-1', factor_type: 'totp', status: 'verified' }] }), { status: 200 });
    }
    if (u.includes('/factors/fac-1/challenge')) {
      return new Response(JSON.stringify({ id: 'chal-1' }), { status: 200 });
    }
    if (u.includes('/factors/fac-1/verify')) {
      const body = JSON.parse(String(init.body));
      if (body.code === '123456') {
        return new Response(JSON.stringify({ access_token: 'tok-owner-aal2' }), { status: 200 });
      }
      return new Response('{}', { status: 400 });
    }
    return new Response('{}', { status: 404 });
  };

  const app = await buildApp({ env, readinessCheck: async () => {}, identityStore: store, authVerifier: verifier, authFetchImpl });
  try {
    // 1. Wrong password -> 401
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'sales@de.test', password: 'wrong' },
    });
    assert.equal(bad.statusCode, 401);

    // 2. Valid sales login links unlinked email user & sets HTTP-only cookie
    const salesOk = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'sales@de.test', password: 'correct-pass' },
    });
    assert.equal(salesOk.statusCode, 201);
    assert.equal(salesOk.json().user.id, 'u-sales');
    assert.ok(parseCookies(salesOk).de_session);

    // 3. Privileged owner at AAL1 without TOTP code -> 200 mfaRequired with NO cookie
    const mfaPrompt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@de.test', password: 'correct-pass' },
    });
    assert.equal(mfaPrompt.statusCode, 200);
    assert.equal(mfaPrompt.json().mfaRequired, true);
    assert.equal(parseCookies(mfaPrompt).de_session, undefined);

    // 4. Owner with valid TOTP upgrades to AAL2 and receives HTTP-only cookie
    const ownerOk = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'owner@de.test', password: 'correct-pass', totpCode: '123456' },
    });
    assert.equal(ownerOk.statusCode, 201);
    assert.equal(ownerOk.json().user.id, 'u-owner');
    assert.ok(parseCookies(ownerOk).de_session);
  } finally {
    await app.close();
  }
});

test('POST /api/v1/auth/mfa/enroll and /verify: blocks overwrite of verified factor, completes real AAL2 enrollment, sets mfaEnabled', async () => {
  const users = [
    {
      id: 'u-enroll',
      authProviderSub: 'sub-enroll',
      email: 'enroll@de.test',
      displayName: 'Enroll User',
      status: 'ACTIVE',
      mfaEnabled: false,
      sessionVersion: 1,
      roles: ['editor', 'sales'],
      orgIds: [],
      assignedProjectIds: [],
    },
  ];
  let factorVerified = false;
  const store = createMemoryStore(users);
  const env = {
    ...makeEnv(),
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key-123456',
  };
  const verifier = {
    async verifyToken(tok) {
      if (tok === 'tok-aal1') return { sub: 'sub-enroll', email: 'enroll@de.test', mfaVerified: false };
      if (tok === 'tok-aal2') return { sub: 'sub-enroll', email: 'enroll@de.test', mfaVerified: true };
      return null;
    },
  };
  const authFetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes('/token?grant_type=password')) {
      return new Response(JSON.stringify({ access_token: 'tok-aal1' }), { status: 200 });
    }
    if (u.endsWith('/auth/v1/user')) {
      return new Response(
        JSON.stringify({
          factors: factorVerified ? [{ id: 'fac-new', factor_type: 'totp', status: 'verified' }] : [],
        }),
        { status: 200 }
      );
    }
    if (u.endsWith('/auth/v1/factors') && init?.method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'fac-new',
          totp: {
            qr_code: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
            secret: 'JBSWY3DPEHPK3PXP',
            uri: 'otpauth://totp/DomainExpanders:enroll@de.test?secret=JBSWY3DPEHPK3PXP',
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes('/factors/fac-new/challenge')) {
      return new Response(JSON.stringify({ id: 'chal-new' }), { status: 200 });
    }
    if (u.includes('/factors/fac-new/verify')) {
      const body = JSON.parse(String(init.body));
      if (body.code === '654321') {
        factorVerified = true;
        return new Response(JSON.stringify({ access_token: 'tok-aal2' }), { status: 200 });
      }
      return new Response('{}', { status: 400 });
    }
    return new Response('{}', { status: 404 });
  };

  const app = await buildApp({ env, readinessCheck: async () => {}, identityStore: store, authVerifier: verifier, authFetchImpl });
  try {
    const enrolled = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/enroll',
      payload: { email: 'enroll@de.test', password: 'correct-pass' },
    });
    assert.equal(enrolled.statusCode, 200);
    assert.equal(enrolled.json().factorId, 'fac-new');
    assert.equal(enrolled.json().secret, 'JBSWY3DPEHPK3PXP');

    const verified = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      payload: { email: 'enroll@de.test', password: 'correct-pass', factorId: 'fac-new', totpCode: '654321' },
    });
    assert.equal(verified.statusCode, 201);
    assert.equal(verified.json().user.mfaEnabled, true);
    assert.ok(parseCookies(verified).de_session);

    // Once verified, /enroll MUST fail closed with 409 so password alone cannot overwrite MFA
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/enroll',
      payload: { email: 'enroll@de.test', password: 'correct-pass' },
    });
    assert.equal(blocked.statusCode, 409);
  } finally {
    await app.close();
  }
});
