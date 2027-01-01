import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { buildApp } from '../dist/app.js';
import { loadEnv } from '../dist/lib/env.js';
import { inspectFileBytes } from '../dist/modules/content/magicBytes.js';
import { buildMigrationPlan } from '../dist/modules/content/migration.js';

function createMemoryIdentityStore() {
  const users = new Map([
    ['u-admin', { id: 'u-admin', authProviderSub: 'sub-admin', email: 'admin@de.test', displayName: 'Admin', status: 'ACTIVE', mfaEnabled: true, sessionVersion: 1, roles: ['admin'], orgIds: [], assignedProjectIds: [] }],
    ['u-editor1', { id: 'u-editor1', authProviderSub: 'sub-editor1', email: 'ed1@de.test', displayName: 'Editor 1', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['editor'], orgIds: [], assignedProjectIds: [] }],
    ['u-editor2', { id: 'u-editor2', authProviderSub: 'sub-editor2', email: 'ed2@de.test', displayName: 'Editor 2', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['editor'], orgIds: [], assignedProjectIds: [] }],
    ['u-client', { id: 'u-client', authProviderSub: 'sub-client', email: 'client@de.test', displayName: 'Client', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['client'], orgIds: ['org-a'], assignedProjectIds: [] }],
  ]);
  const sessions = new Map();
  const auditEvents = [];

  return {
    auditEvents,
    async findUserBySub(sub) {
      for (const u of users.values()) if (u.authProviderSub === sub) return { ...u };
      return null;
    },
    async findUserById(id) { return users.get(id) ?? null; },
    async listUsers() { return Array.from(users.values()); },
    async activateInvitedUser(id) { return users.get(id); },
    async createSession(input) {
      const s = { id: crypto.randomUUID(), revokedAt: null, ...input };
      sessions.set(s.tokenHash, s);
      return s;
    },
    async findSessionByTokenHash(hash) {
      const session = sessions.get(hash);
      if (!session) return null;
      return { session, user: users.get(session.userId) };
    },
    async revokeSession(id) { for (const s of sessions.values()) if (s.id === id) s.revokedAt = new Date(); },
    async revokeAllUserSessions(uid) {
      users.get(uid).sessionVersion += 1;
      for (const s of sessions.values()) if (s.userId === uid) s.revokedAt = new Date();
    },
    async createInvitation() { throw new Error('unused'); },
    async updateUser() { return null; },
    async recordAuditEvent(ev) { auditEvents.push(ev); },
    async listAuditEvents() { return auditEvents; },
  };
}

function sampleContent(serviceTitle = 'MARKETING SYSTEMS') {
  return {
    services: [
      {
        id: 'marketing',
        number: '01',
        title: serviceTitle,
        badge: 'REVENUE ENGINE',
        tagline: 'Data-driven acquisition engines',
        description: 'Algorithmic marketing systems.',
        metrics: '3.4x ROAS',
        telemetry: 'ROAS OPTIMIZER',
        capabilities: ['SEO'],
      },
    ],
    projects: [
      {
        id: 'de-erp',
        number: '01',
        title: 'DE ERP Cloud',
        url: 'https://de-erp.domainexpanders.cloud',
        external: false,
        client: 'School Network',
        category: 'ERP',
        statShort: '15L+',
        statLabel: 'Records',
        metrics: '15L+ Records',
        description: 'Cloud ERP.',
        tags: ['ERP'],
        linkText: 'Explore',
        features: ['Fees'],
      },
    ],
    pipeline: [],
    team: [
      {
        id: 'team-harsh',
        name: 'Harsh Vardhan Mishra',
        initials: 'HM',
        role: 'Director & CEO',
        email: 'harsh@example.com',
      },
    ],
    testimonials: [],
    faqs: [],
    advisorKb: [],
  };
}

function createMemoryContentStore(initialContent) {
  const revisions = new Map();
  let seq = 0;
  let activeId = null;
  let draftId = null;
  const media = new Map();
  const jobs = [];

  if (initialContent) {
    seq = 1;
    const id = 'rev-1';
    revisions.set(id, {
      id,
      siteKey: 'default',
      revisionNumber: 1,
      parentRevisionId: null,
      status: 'PUBLISHED',
      content: structuredClone(initialContent),
      changeSummary: 'Initial seed',
      authorId: 'u-admin',
      approvedById: 'u-admin',
      approvedAt: new Date(),
      createdAt: new Date(),
    });
    activeId = id;
    draftId = id;
  }

  return {
    jobs,
    async getPointer() {
      return { siteKey: 'default', activeRevisionId: activeId, draftRevisionId: draftId, updatedAt: new Date() };
    },
    async getRevisionById(id) { return revisions.get(id) ?? null; },
    async listRevisions(_key, limit) {
      return Array.from(revisions.values()).sort((a, b) => b.revisionNumber - a.revisionNumber).slice(0, limit);
    },
    async getActivePublished() { return activeId ? revisions.get(activeId) : null; },
    async getWorkingDraft() {
      const id = draftId ?? activeId;
      return {
        pointer: { siteKey: 'default', activeRevisionId: activeId, draftRevisionId: draftId, updatedAt: new Date() },
        revision: id ? revisions.get(id) : null,
      };
    },
    async seedInitialRevision(input) {
      seq += 1;
      const id = `rev-${seq}`;
      const rev = { id, siteKey: input.siteKey, revisionNumber: seq, parentRevisionId: null, status: input.publishImmediately ? 'PUBLISHED' : 'DRAFT', content: structuredClone(input.content), changeSummary: input.changeSummary, authorId: input.authorId, approvedById: input.publishImmediately ? input.authorId : null, approvedAt: input.publishImmediately ? new Date() : null, createdAt: new Date() };
      revisions.set(id, rev);
      draftId = id;
      if (input.publishImmediately) activeId = id;
      return rev;
    },
    async saveDraftItem(input) {
      const currentId = draftId ?? activeId;
      const base = currentId ? revisions.get(currentId) : null;
      if (currentId !== input.baseRevisionId) {
        const list = base ? base.content[input.collection] : [];
        return { conflict: true, currentRevisionId: currentId, currentItem: list.find((it) => it.id === input.itemId) ?? null };
      }
      const nextContent = structuredClone(base.content);
      const list = nextContent[input.collection];
      const idx = list.findIndex((it) => it.id === input.itemId);
      if (idx >= 0) list[idx] = { ...list[idx], ...input.item, id: input.itemId };
      else list.push({ ...input.item, id: input.itemId });
      seq += 1;
      const id = `rev-${seq}`;
      const rev = { id, siteKey: input.siteKey, revisionNumber: seq, parentRevisionId: currentId, status: 'DRAFT', content: nextContent, changeSummary: input.changeSummary ?? null, authorId: input.authorId, approvedById: null, approvedAt: null, createdAt: new Date() };
      revisions.set(id, rev);
      draftId = id;
      return { conflict: false, revision: rev };
    },
    async replaceDraftCollection(input) {
      const currentId = draftId ?? activeId;
      const base = currentId ? revisions.get(currentId) : null;
      if (currentId !== input.baseRevisionId) {
        return { conflict: true, currentRevisionId: currentId, currentItem: base?.content[input.collection] ?? null };
      }
      const nextContent = structuredClone(base.content);
      nextContent[input.collection] = structuredClone(input.items);
      seq += 1;
      const id = `rev-${seq}`;
      const rev = { id, siteKey: input.siteKey, revisionNumber: seq, parentRevisionId: currentId, status: 'DRAFT', content: nextContent, changeSummary: input.changeSummary ?? null, authorId: input.authorId, approvedById: null, approvedAt: null, createdAt: new Date() };
      revisions.set(id, rev);
      draftId = id;
      return { conflict: false, revision: rev };
    },
    async importDraftRevision(input) {
      const currentId = draftId ?? activeId;
      if (currentId !== input.baseRevisionId) {
        return { conflict: true, currentRevisionId: currentId, currentItem: null };
      }
      seq += 1;
      const id = `rev-${seq}`;
      const rev = { id, siteKey: input.siteKey, revisionNumber: seq, parentRevisionId: currentId, status: 'DRAFT', content: structuredClone(input.content), changeSummary: input.changeSummary ?? null, authorId: input.authorId, approvedById: null, approvedAt: null, createdAt: new Date() };
      revisions.set(id, rev);
      draftId = id;
      return { conflict: false, revision: rev };
    },
    async publishRevision(input) {
      const target = revisions.get(input.revisionId);
      if (!target) return null;
      if (activeId && activeId !== target.id) revisions.get(activeId).status = 'ARCHIVED';
      target.status = 'PUBLISHED';
      target.approvedById = input.approverId;
      target.approvedAt = new Date();
      activeId = target.id;
      draftId = target.id;
      if (input.enqueueCacheRefresh) {
        jobs.push({ type: 'content.cache_refresh', revisionId: target.id });
      }
      return target;
    },
    async restoreRevision(input) {
      const source = revisions.get(input.revisionId);
      if (!source) return null;
      if (activeId) revisions.get(activeId).status = 'ARCHIVED';
      seq += 1;
      const id = `rev-${seq}`;
      const rev = { id, siteKey: input.siteKey, revisionNumber: seq, parentRevisionId: activeId, status: 'PUBLISHED', content: structuredClone(source.content), changeSummary: `Restored from revision #${source.revisionNumber}`, authorId: input.approverId, approvedById: input.approverId, approvedAt: new Date(), createdAt: new Date() };
      revisions.set(id, rev);
      activeId = id;
      draftId = id;
      if (input.enqueueCacheRefresh) {
        jobs.push({ type: 'content.cache_refresh', revisionId: id });
      }
      return rev;
    },
    async createPendingMedia(input) {
      const id = `med-${media.size + 1}`;
      const asset = { id, status: 'PENDING', actualSizeBytes: null, width: null, height: null, sha256: null, ownerType: null, ownerId: null, createdAt: new Date(), updatedAt: new Date(), ...input };
      media.set(id, asset);
      return asset;
    },
    async findMediaById(id) { return media.get(id) ?? null; },
    async updateMediaStatus(input) {
      const existing = media.get(input.id);
      if (!existing) return null;
      Object.assign(existing, input, { updatedAt: new Date() });
      return existing;
    },
    async listAllMedia() { return Array.from(media.values()); },
    async listAllReferencedMediaIds() {
      const ids = new Set();
      for (const r of revisions.values()) {
        for (const p of r.content.projects ?? []) if (p.mediaId) ids.add(p.mediaId);
        for (const m of r.content.team ?? []) if (m.mediaId) ids.add(m.mediaId);
      }
      return ids;
    },
  };
}

function createMemoryStorage() {
  const objects = new Map();
  return {
    objects,
    async createPresignedUpload({ storageKey, mimeType }) {
      return {
        uploadUrl: `https://storage.test/upload/${storageKey}`,
        method: 'PUT',
        headers: { 'Content-Type': mimeType },
        expiresAt: new Date(Date.now() + 300_000),
      };
    },
    async readObjectForInspection({ storageKey }) {
      const buf = objects.get(storageKey);
      return buf ? { bytes: buf, sizeBytes: buf.length } : null;
    },
    getPublicUrl(storageKey) {
      return `https://cdn.test/${storageKey}`;
    },
    async createSignedReadUrl({ storageKey, ttlSeconds }) {
      return {
        url: `https://private.test/${storageKey}?sig=ok`,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      };
    },
  };
}

// Valid 1x1 PNG header + IHDR chunk (width=16, height=9)
function makeFakePng(width = 16, height = 9) {
  const buf = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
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

function cookieHeader(c) {
  return Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; ');
}

function makeVerifier() {
  const map = new Map([
    ['tok-admin-valid', { sub: 'sub-admin', email: 'admin@de.test', mfaVerified: true }],
    ['tok-editor1-valid', { sub: 'sub-editor1', email: 'ed1@de.test', mfaVerified: false }],
    ['tok-editor2-valid', { sub: 'sub-editor2', email: 'ed2@de.test', mfaVerified: false }],
    ['tok-client-valid', { sub: 'sub-client', email: 'client@de.test', mfaVerified: false }],
  ]);
  return { async verifyToken(t) { return map.get(t) ?? null; } };
}

test('2B–2D: conflicting drafts return 409; publish requires admin+MFA; restore preserves history', async () => {
  const idStore = createMemoryIdentityStore();
  const contentStore = createMemoryContentStore(sampleContent('INITIAL TITLE'));
  const app = await buildApp({
    env: makeEnv(),
    readinessCheck: async () => {},
    identityStore: idStore,
    authVerifier: makeVerifier(),
    contentStore,
    storageAdapter: createMemoryStorage(),
  });

  try {
    const ed1 = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor1-valid' } }));
    const ed2 = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor2-valid' } }));
    const admin = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-admin-valid' } }));

    // Public read returns published revision + ETag / 304 support
    const pub1 = await app.inject({ method: 'GET', url: '/api/v1/site?sections=services' });
    assert.equal(pub1.statusCode, 200);
    assert.equal(pub1.json().services[0].title, 'INITIAL TITLE');
    assert.equal(pub1.json().projects, undefined);
    const notMod = await app.inject({ method: 'GET', url: '/api/v1/site', headers: { 'if-none-match': pub1.headers.etag } });
    assert.equal(notMod.statusCode, 304);

    // Editor 1 saves draft against rev-1
    const baseItem = sampleContent('EDITOR 1 TITLE').services[0];
    const save1 = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/services/marketing',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { baseRevision: 'rev-1', data: baseItem },
    });
    assert.equal(save1.statusCode, 200);
    const rev2 = save1.json().revisionId;

    // Public view is STILL rev-1 until published
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/site' })).json().services[0].title, 'INITIAL TITLE');

    // Editor 2 tries stale save against rev-1 -> 409 Conflict with latest item comparison
    const save2 = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/services/marketing',
      headers: { cookie: cookieHeader(ed2), 'x-csrf-token': ed2.de_csrf },
      payload: { baseRevision: 'rev-1', data: { ...baseItem, title: 'EDITOR 2 TITLE' } },
    });
    assert.equal(save2.statusCode, 409);
    assert.equal(save2.json().conflict.currentRevisionId, rev2);
    assert.equal(save2.json().conflict.currentItem.title, 'EDITOR 1 TITLE');

    // Editor CANNOT publish via API
    const edPub = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/revisions/${rev2}/publish`,
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
    });
    assert.equal(edPub.statusCode, 403);

    // Admin publishes rev-2 -> public updates & cache_refresh job queued
    const admPub = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/revisions/${rev2}/publish`,
      headers: { cookie: cookieHeader(admin), 'x-csrf-token': admin.de_csrf },
    });
    assert.equal(admPub.statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/site' })).json().services[0].title, 'EDITOR 1 TITLE');
    // BUG-08 / A4.4: no dummy cache_refresh job queued when CACHE_PURGE_WEBHOOK_URL is unset
    assert.equal(contentStore.jobs.length, 0);

    // Restore rev-1 -> creates NEW rev-3 with INITIAL TITLE (immutable history)
    const restore = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/revisions/rev-1/restore',
      headers: { cookie: cookieHeader(admin), 'x-csrf-token': admin.de_csrf },
    });
    assert.equal(restore.statusCode, 200);
    assert.equal(restore.json().revisionNumber, 3);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/site' })).json().services[0].title, 'INITIAL TITLE');

    // NEW-01: Atomic draft import creates DRAFT rev-4 and leaves published site untouched
    const importedContent = sampleContent('IMPORTED EDIT TWO');
    const badImport = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/revisions/import',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { baseRevision: 'rev-1', content: importedContent },
    });
    assert.equal(badImport.statusCode, 409);

    const okImport = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/revisions/import',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { baseRevision: restore.json().revisionId, content: importedContent },
    });
    assert.equal(okImport.statusCode, 201);
    assert.equal(okImport.json().status, 'DRAFT');
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/site' })).json().services[0].title, 'INITIAL TITLE');
  } finally {
    await app.close();
  }
});

test('2C: blocks javascript: URLs and invalid ratings with 422', async () => {
  const idStore = createMemoryIdentityStore();
  const contentStore = createMemoryContentStore(sampleContent());
  const app = await buildApp({
    env: makeEnv(),
    readinessCheck: async () => {},
    identityStore: idStore,
    authVerifier: makeVerifier(),
    contentStore,
    storageAdapter: createMemoryStorage(),
  });
  try {
    const ed1 = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor1-valid' } }));
    const badUrl = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/projects/de-erp',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { baseRevision: 'rev-1', data: { ...sampleContent().projects[0], url: 'javascript:alert(1)' } },
    });
    assert.equal(badUrl.statusCode, 422);

    const badRating = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/testimonials/rev-x',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: {
        baseRevision: 'rev-1',
        data: { id: 'rev-x', author: 'A', initials: 'A', company: 'C', rating: 9, note: 'Too high' },
      },
    });
    assert.equal(badRating.statusCode, 422);
  } finally {
    await app.close();
  }
});

test('2I: magic-byte inspection rejects spoofed files, accepts valid PNG, and gates private URLs', async () => {
  assert.equal(inspectFileBytes(Buffer.from('not really a png'), 'image/png'), null);
  const validPng = inspectFileBytes(makeFakePng(320, 180), 'image/png');
  assert.equal(validPng.width, 320);
  assert.equal(validPng.height, 180);

  const idStore = createMemoryIdentityStore();
  const contentStore = createMemoryContentStore(sampleContent());
  const storage = createMemoryStorage();
  const app = await buildApp({
    env: makeEnv(),
    readinessCheck: async () => {},
    identityStore: idStore,
    authVerifier: makeVerifier(),
    contentStore,
    storageAdapter: storage,
  });

  try {
    const ed1 = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor1-valid' } }));
    const client = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-client-valid' } }));

    // Upload spoofed PNG -> rejected on finalize (422)
    const req1 = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { visibility: 'PUBLIC', mimeType: 'image/png', sizeBytes: 32, filename: 'fake.png' },
    });
    const fakeKey = req1.json().uploadTarget.url.replace('https://storage.test/upload/', '');
    storage.objects.set(fakeKey, Buffer.from('<?php echo 1; ?>'));
    const finFake = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/media/${req1.json().mediaId}/finalize`,
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
    });
    assert.equal(finFake.statusCode, 422);

    // Upload valid private PNG -> client denied (403), editor allowed signed URL (200)
    const req2 = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/media',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { visibility: 'PRIVATE', mimeType: 'image/png', sizeBytes: 32, filename: 'secret.png' },
    });
    const privKey = req2.json().uploadTarget.url.replace('https://storage.test/upload/', '');
    storage.objects.set(privKey, makeFakePng(64, 64));
    const finOk = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/media/${req2.json().mediaId}/finalize`,
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
    });
    assert.equal(finOk.statusCode, 200);
    assert.equal(finOk.json().width, 64);

    assert.equal((await app.inject({ method: 'GET', url: `/api/v1/media/${req2.json().mediaId}/url` })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: `/api/v1/media/${req2.json().mediaId}/url`, headers: { cookie: cookieHeader(client) } })).statusCode, 403);
    const staffUrl = await app.inject({ method: 'GET', url: `/api/v1/media/${req2.json().mediaId}/url`, headers: { cookie: cookieHeader(ed1) } });
    assert.equal(staffUrl.statusCode, 200);
    assert.match(staffUrl.json().url, /^https:\/\/private\.test\//);

    // NEW-07: Cloud media manifest verifies present object, flags missing/deleted object as incomplete
    const teamWithCloud = { ...sampleContent().team[0], mediaId: req2.json().mediaId };
    const saved = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/team/team-harsh',
      headers: { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf },
      payload: { baseRevision: 'rev-1', data: teamWithCloud },
    });
    assert.equal(saved.statusCode, 200);
    const revId = saved.json().revisionId;

    const manClient = await app.inject({ method: 'GET', url: `/api/v1/admin/revisions/${revId}/media-manifest`, headers: { cookie: cookieHeader(client) } });
    assert.equal(manClient.statusCode, 403);

    const manOk = await app.inject({ method: 'GET', url: `/api/v1/admin/revisions/${revId}/media-manifest?verifyStorage=true`, headers: { cookie: cookieHeader(ed1) } });
    assert.equal(manOk.statusCode, 200);
    assert.equal(manOk.json().status, 'complete');
    assert.equal(manOk.json().cloudAssets.length, 1);
    assert.equal(manOk.json().cloudAssets[0].storageKey, privKey);
    assert.equal(manOk.json().verificationFailures.length, 0);

    // Simulate deleted object in bucket -> status becomes incomplete!
    storage.objects.delete(privKey);
    const manMissing = await app.inject({ method: 'GET', url: `/api/v1/admin/revisions/${revId}/media-manifest?verifyStorage=true`, headers: { cookie: cookieHeader(ed1) } });
    assert.equal(manMissing.json().status, 'incomplete');
    assert.equal(manMissing.json().verificationFailures[0].reason, 'object_missing_in_storage');
  } finally {
    await app.close();
  }
});

test('2F–2G: migration planner is idempotent and flags positional idx matches for manual review', () => {
  const defaults = sampleContent();
  const photos = [
    { key: 'email:harsh@example.com', mimeType: 'image/png', bytes: makeFakePng(10, 10) },
    { key: 'idx:0', mimeType: 'image/png', bytes: makeFakePng(12, 12) },
    { key: 'project:de-erp', mimeType: 'image/png', bytes: makeFakePng(14, 14) },
    { key: 'unknown:99', mimeType: 'image/png', bytes: makeFakePng(16, 16) },
  ];

  const run1 = buildMigrationPlan({ rawExport: {}, defaults, photos });
  const run2 = buildMigrationPlan({
    rawExport: {},
    defaults,
    photos,
    existingManifest: run1.manifest,
  });

  assert.equal(run1.counts.photosMatched, 3);
  assert.equal(run1.counts.photosManualReview, 1);
  assert.equal(run1.counts.photosUnresolved, 1);
  assert.deepEqual(run2.manifest, run1.manifest);
  assert.deepEqual(run2.counts, run1.counts);
});

test('R3-03 / 2D: POST /admin/revisions/import rejects duplicate IDs and missing/unready mediaIds with 422', async () => {
  const app = await buildApp({
    env: makeEnv(),
    readinessCheck: async () => {},
    identityStore: createMemoryIdentityStore(),
    authVerifier: makeVerifier(),
    contentStore: createMemoryContentStore(sampleContent('BASE')),
    storageAdapter: createMemoryStorage(),
  });
  try {
    const ed1 = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor1-valid' } }));
    const headers = { cookie: cookieHeader(ed1), 'x-csrf-token': ed1.de_csrf };

    // Missing mediaId -> 422 before draft write
    const badMediaContent = sampleContent('IMPORTED');
    badMediaContent.team[0].mediaId = 'med-does-not-exist';
    const badMediaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/revisions/import',
      headers,
      payload: { baseRevision: 'rev-1', content: badMediaContent },
    });
    assert.equal(badMediaRes.statusCode, 422);
    assert.match(badMediaRes.json().error.message, /med-does-not-exist/);

    // Duplicate ID -> 422 before draft write
    const dupContent = sampleContent('IMPORTED');
    dupContent.services.push({ ...dupContent.services[0] });
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/revisions/import',
      headers,
      payload: { baseRevision: 'rev-1', content: dupContent },
    });
    assert.equal(dupRes.statusCode, 422);
    assert.match(JSON.stringify(dupRes.json()), /duplicate/i);
  } finally {
    await app.close();
  }
});
