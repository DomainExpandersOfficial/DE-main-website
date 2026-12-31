import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { buildApp } from '../dist/app.js';
import { loadEnv } from '../dist/lib/env.js';
import { executeEmailJob } from '../dist/modules/leads/emailWorker.js';
import { computeLeadMetricsFromRows } from '../dist/modules/leads/prismaStore.js';

function createMemoryIdentityStore() {
  const users = new Map([
    ['u-owner', { id: 'u-owner', authProviderSub: 'sub-owner', email: 'owner@de.test', displayName: 'Owner', status: 'ACTIVE', mfaEnabled: true, sessionVersion: 1, roles: ['owner'], orgIds: [], assignedProjectIds: [] }],
    ['u-sales', { id: 'u-sales', authProviderSub: 'sub-sales', email: 'sales@de.test', displayName: 'Sales', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['sales'], orgIds: [], assignedProjectIds: [] }],
    ['u-sales2', { id: 'u-sales2', authProviderSub: 'sub-sales2', email: 'sales2@de.test', displayName: 'Sales 2', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['sales'], orgIds: [], assignedProjectIds: [] }],
    ['u-editor', { id: 'u-editor', authProviderSub: 'sub-editor', email: 'editor@de.test', displayName: 'Editor', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['editor'], orgIds: [], assignedProjectIds: [] }],
    ['u-client', { id: 'u-client', authProviderSub: 'sub-client', email: 'client@de.test', displayName: 'Client', status: 'ACTIVE', mfaEnabled: false, sessionVersion: 1, roles: ['client'], orgIds: ['org-1'], assignedProjectIds: [] }],
    ['u-suspended', { id: 'u-suspended', authProviderSub: 'sub-susp', email: 'susp@de.test', displayName: 'Suspended Sales', status: 'SUSPENDED', mfaEnabled: false, sessionVersion: 1, roles: ['sales'], orgIds: [], assignedProjectIds: [] }],
  ]);
  const sessions = new Map();
  return {
    async findUserBySub(sub) { for (const u of users.values()) if (u.authProviderSub === sub) return { ...u }; return null; },
    async findUserById(id) { return users.get(id) ?? null; },
    async listUsers() { return Array.from(users.values()); },
    async activateInvitedUser(id) { return users.get(id); },
    async createSession(input) { const s = { id: crypto.randomUUID(), revokedAt: null, ...input }; sessions.set(s.tokenHash, s); return s; },
    async findSessionByTokenHash(hash) { const s = sessions.get(hash); return s ? { session: s, user: users.get(s.userId) } : null; },
    async revokeSession(id) { for (const s of sessions.values()) if (s.id === id) s.revokedAt = new Date(); },
    async revokeAllUserSessions(uid) { for (const s of sessions.values()) if (s.userId === uid) s.revokedAt = new Date(); },
    async createInvitation() { throw new Error('unused'); },
    async updateUser() { return null; },
    async recordAuditEvent() {},
    async listAuditEvents() { return []; },
  };
}

function createMemoryLeadsStore() {
  const leads = new Map();
  const byKey = new Map();
  const jobs = [];
  const outboundEvents = [];
  const orgs = new Map();
  const briefs = new Map();
  let seq = 1041;

  return {
    leads,
    jobs,
    outboundEvents,
    orgs,
    briefs,
    async createLeadAtomic({ data, idempotencyKey, payloadFingerprint }) {
      const existing = byKey.get(idempotencyKey);
      if (existing) {
        if (existing.payloadFingerprint !== payloadFingerprint) {
          return { status: 'conflict', lead: null, reference: existing.reference };
        }
        return { status: 'replayed', lead: existing, reference: existing.reference };
      }
      seq += 1;
      const now = new Date();
      const lead = {
        id: `lead-${seq}`,
        reference: `DE-${seq}`,
        idempotencyKey,
        payloadFingerprint,
        version: 1,
        name: data.name,
        contactMethod: data.contactMethod,
        contactValue: data.contactValue,
        serviceId: data.serviceId ?? null,
        company: data.company ?? null,
        budgetRange: data.budgetRange ?? null,
        targetDate: data.targetDate ?? null,
        referenceUrl: data.referenceUrl ?? null,
        brief: data.brief,
        source: data.source,
        stage: 'NEW',
        lostReason: null,
        ownerUserId: null,
        nextAction: null,
        nextFollowUpAt: null,
        firstHumanReplyAt: null,
        meetingAt: null,
        meetingTimezone: null,
        marketingOptIn: data.marketingOptIn,
        privacyAcceptedAt: now,
        attachmentMediaId: data.attachmentMediaId ?? null,
        convertedClientOrgId: null,
        convertedProjectBriefId: null,
        createdAt: now,
        updatedAt: now,
      };
      leads.set(lead.id, lead);
      byKey.set(idempotencyKey, lead);
      jobs.push({ id: `job-${jobs.length + 1}`, type: 'leads.send_staff_alert', status: 'PENDING', attempts: 0, maxAttempts: 5, lastError: null, dedupeKey: `lead-staff-alert:${lead.id}`, availableAt: now, createdAt: now });
      if (lead.contactMethod === 'EMAIL') {
        jobs.push({ id: `job-${jobs.length + 1}`, type: 'leads.send_client_receipt', status: 'PENDING', attempts: 0, maxAttempts: 5, lastError: null, dedupeKey: `lead-client-receipt:${lead.id}`, availableAt: now, createdAt: now });
      }
      return { status: 'created', lead, reference: lead.reference };
    },
    async listLeads(filters) {
      let arr = Array.from(leads.values());
      if (filters.restrictToOwnerId) arr = arr.filter((l) => l.ownerUserId === filters.restrictToOwnerId || l.ownerUserId === null);
      if (filters.stage) arr = arr.filter((l) => l.stage === filters.stage);
      return { leads: arr.slice(0, filters.limit), nextCursor: null };
    },
    async getLeadDetail(id) {
      const lead = leads.get(id);
      if (!lead) return null;
      return { lead, notes: [{ id: 'note-1', authorUserId: 'u-sales', body: 'Called client', createdAt: new Date() }], followUps: [], events: [{ id: 'ev-1', actorUserId: null, eventType: 'lead.created', fromStage: null, toStage: 'NEW', metadata: null, createdAt: new Date() }] };
    },
    async findLeadById(id) { return leads.get(id) ?? null; },
    async updateLead(input) {
      const lead = leads.get(input.leadId);
      if (!lead) return null;
      if (lead.version !== input.expectedVersion) return { conflict: true, currentVersion: lead.version };
      lead.version += 1;
      if (input.stage) lead.stage = input.stage;
      if (input.lostReason) lead.lostReason = input.lostReason;
      if (input.ownerUserId !== undefined) lead.ownerUserId = input.ownerUserId;
      if (input.nextAction !== undefined) lead.nextAction = input.nextAction;
      if (input.nextFollowUpAt !== undefined) lead.nextFollowUpAt = input.nextFollowUpAt;
      if (input.markFirstHumanReply && !lead.firstHumanReplyAt) lead.firstHumanReplyAt = new Date();
      return { conflict: false, lead };
    },
    async addNote({ body }) { return { id: 'note-1', body, createdAt: new Date() }; },
    async addFollowUp({ dueAt, note }) { return { id: 'fu-1', dueAt, note }; },
    async scheduleMeeting({ leadId, meetingAt, timezone }) {
      const lead = leads.get(leadId);
      if (!lead) return null;
      for (const j of jobs) {
        if (j.type === 'leads.meeting_reminder' && j.dedupeKey.startsWith(`meeting-reminder:${leadId}:`) && j.status === 'PENDING') {
          j.status = 'DEAD';
          j.lastError = 'Cancelled: meeting rescheduled.';
        }
      }
      lead.meetingAt = meetingAt;
      lead.meetingTimezone = timezone;
      lead.stage = 'MEETING_SCHEDULED';
      lead.version += 1;
      jobs.push({ id: `job-${jobs.length + 1}`, type: 'leads.meeting_reminder', status: 'PENDING', attempts: 0, maxAttempts: 5, lastError: null, dedupeKey: `meeting-reminder:${leadId}:${meetingAt.getTime()}`, availableAt: meetingAt, createdAt: new Date() });
      return lead;
    },
    async convertLeadOnce({ leadId }) {
      const lead = leads.get(leadId);
      if (!lead) return null;
      if (lead.convertedClientOrgId && lead.convertedProjectBriefId) {
        return {
          alreadyConverted: true,
          clientOrg: orgs.get(lead.convertedClientOrgId),
          projectBrief: briefs.get(lead.convertedProjectBriefId),
          lead,
        };
      }
      const org = { id: `org-${orgs.size + 1}`, name: lead.company ?? lead.name, slug: `org-${orgs.size + 1}` };
      const brief = { id: `brief-${briefs.size + 1}`, title: `${org.name} — Brief` };
      orgs.set(org.id, org);
      briefs.set(brief.id, brief);
      lead.convertedClientOrgId = org.id;
      lead.convertedProjectBriefId = brief.id;
      lead.stage = 'WON';
      lead.version += 1;
      return { alreadyConverted: false, clientOrg: org, projectBrief: brief, lead };
    },
    async recordOutboundEvent(ev) { outboundEvents.push(ev); },
    async getMetrics() { return computeLeadMetricsFromRows(Array.from(leads.values())); },
    async listJobs(statusFilter) {
      return statusFilter ? jobs.filter((j) => statusFilter.includes(j.status)) : jobs;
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

function cookieHeader(c) {
  return Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; ');
}

function makeVerifier() {
  const map = new Map([
    ['tok-owner-valid', { sub: 'sub-owner', email: 'owner@de.test', mfaVerified: true }],
    ['tok-sales-valid', { sub: 'sub-sales', email: 'sales@de.test', mfaVerified: false }],
    ['tok-sales2-valid', { sub: 'sub-sales2', email: 'sales2@de.test', mfaVerified: false }],
    ['tok-editor-valid', { sub: 'sub-editor', email: 'editor@de.test', mfaVerified: false }],
  ]);
  return { async verifyToken(t) { return map.get(t) ?? null; } };
}

const validPayload = {
  name: 'Rohan Sharma',
  contactMethod: 'EMAIL',
  contactValue: 'rohan@school.example',
  serviceId: 'engineering',
  company: 'Sunrise Public School',
  brief: 'We need a multi-campus school ERP covering attendance, fees, and exams.',
  source: 'WEB_FORM',
  privacyAccepted: true,
  marketingOptIn: false,
};

test('3A–3C: idempotent lead submit, payload fingerprint conflict (409), invalid input (422), rate limit (429)', async () => {
  const leadsStore = createMemoryLeadsStore();
  const app = await buildApp({
    env: makeEnv(),
    readinessCheck: async () => {},
    identityStore: createMemoryIdentityStore(),
    authVerifier: makeVerifier(),
    leadsStore,
    leadRateLimitMax: 4,
  });

  try {
    // Invalid email -> 422, zero rows
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': 'req-bad-0001' },
      payload: { ...validPayload, contactValue: 'not-an-email' },
    });
    assert.equal(bad.statusCode, 422);
    assert.equal(leadsStore.leads.size, 0);

    // First valid submit -> 201 + 2 queued outbox jobs (staff alert + client receipt)
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': 'req-rohan-0001' },
      payload: validPayload,
    });
    assert.equal(first.statusCode, 201);
    const ref = first.json().reference;
    assert.equal(leadsStore.leads.size, 1);
    assert.equal(leadsStore.jobs.length, 2);

    // Double-click identical retry -> SAME reference, NO duplicate lead or job
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': 'req-rohan-0001' },
      payload: validPayload,
    });
    assert.equal(replay.statusCode, 201);
    assert.equal(replay.json().reference, ref);
    assert.equal(replay.json().replayed, true);
    assert.equal(leadsStore.leads.size, 1);
    assert.equal(leadsStore.jobs.length, 2);

    // Reusing key with CHANGED payload -> 409 Conflict
    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': 'req-rohan-0001' },
      payload: { ...validPayload, brief: 'Different project brief entirely!' },
    });
    assert.equal(conflict.statusCode, 409);

    // 5th request hits rate limit (429)
    const limited = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': 'req-rohan-0002' },
      payload: validPayload,
    });
    assert.equal(limited.statusCode, 429);

    // Outbound WhatsApp click records outbound event only
    const click = await app.inject({
      method: 'POST',
      url: '/api/v1/events/outbound',
      payload: { eventType: 'WHATSAPP_CLICK', pagePath: '/services.html' },
    });
    assert.equal(click.statusCode, 204);
    assert.equal(leadsStore.outboundEvents.length, 1);
    assert.equal(leadsStore.leads.size, 1);
  } finally {
    await app.close();
  }
});

test('3E–3G: CRM version check, LOST reason required, meeting reschedule cancels old reminder, convert once', async () => {
  const leadsStore = createMemoryLeadsStore();
  const app = await buildApp({
    env: makeEnv(),
    readinessCheck: async () => {},
    identityStore: createMemoryIdentityStore(),
    authVerifier: makeVerifier(),
    leadsStore,
  });

  try {
    await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': 'req-crm-0001' },
      payload: validPayload,
    });
    const lead = Array.from(leadsStore.leads.values())[0];

    const owner = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-owner-valid' } }));
    const sales = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-sales-valid' } }));
    const sales2 = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-sales2-valid' } }));
    const editor = parseCookies(await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: { idToken: 'tok-editor-valid' } }));

    // Editor cannot read CRM leads
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/admin/leads', headers: { cookie: cookieHeader(editor) } })).statusCode, 403);

    // LOST without lostReason -> 422
    const badLost = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/leads/${lead.id}`,
      headers: { cookie: cookieHeader(sales), 'x-csrf-token': sales.de_csrf },
      payload: { expectedVersion: 1, stage: 'LOST' },
    });
    assert.equal(badLost.statusCode, 422);

    // Valid update bumps version 1 -> 2
    const okUpd = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/leads/${lead.id}`,
      headers: { cookie: cookieHeader(sales), 'x-csrf-token': sales.de_csrf },
      payload: { expectedVersion: 1, stage: 'CONTACTED', ownerUserId: 'u-sales', markFirstHumanReply: true },
    });
    assert.equal(okUpd.statusCode, 200);
    assert.equal(okUpd.json().lead.version, 2);

    // Stale version 1 -> 409 Conflict
    const stale = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/leads/${lead.id}`,
      headers: { cookie: cookieHeader(sales), 'x-csrf-token': sales.de_csrf },
      payload: { expectedVersion: 1, nextAction: 'Call back' },
    });
    assert.equal(stale.statusCode, 409);

    // A3.3: GET /admin/leads/:id returns detail for owner sales, denies second salesperson (403)
    const detailOk = await app.inject({ method: 'GET', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(sales) } });
    assert.equal(detailOk.statusCode, 200);
    assert.equal(detailOk.json().notes.length, 1);
    const detailDenied = await app.inject({ method: 'GET', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(sales2) } });
    assert.equal(detailDenied.statusCode, 403);
    const patchDenied = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/leads/${lead.id}`,
      headers: { cookie: cookieHeader(sales2), 'x-csrf-token': sales2.de_csrf },
      payload: { expectedVersion: 2, nextAction: 'Hijack' },
    });
    assert.equal(patchDenied.statusCode, 403);

    // NEW-05: Eligible assignees directory excludes client, editor, suspended staff & emails
    const assigneesRes = await app.inject({ method: 'GET', url: '/api/v1/admin/leads/assignees', headers: { cookie: cookieHeader(owner) } });
    assert.equal(assigneesRes.statusCode, 200);
    const ids = assigneesRes.json().assignees.map((a) => a.id);
    assert.deepEqual(ids.sort(), ['u-owner', 'u-sales', 'u-sales2']);
    assert.equal(assigneesRes.json().assignees[0].email, undefined);

    // Assigning to client or suspended user -> 422; sales reassigning to colleague -> 403
    assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(owner), 'x-csrf-token': owner.de_csrf }, payload: { expectedVersion: 2, ownerUserId: 'u-client' } })).statusCode, 422);
    assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(owner), 'x-csrf-token': owner.de_csrf }, payload: { expectedVersion: 2, ownerUserId: 'u-suspended' } })).statusCode, 422);
    assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(sales), 'x-csrf-token': sales.de_csrf }, payload: { expectedVersion: 2, ownerUserId: 'u-sales2' } })).statusCode, 403);

    // Owner reassigns from u-sales -> u-sales2; u-sales loses access, u-sales2 gains access
    const reassigned = await app.inject({ method: 'PATCH', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(owner), 'x-csrf-token': owner.de_csrf }, payload: { expectedVersion: 2, ownerUserId: 'u-sales2' } });
    assert.equal(reassigned.statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(sales) } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: `/api/v1/admin/leads/${lead.id}`, headers: { cookie: cookieHeader(sales2) } })).statusCode, 200);

    // NEW-04: Follow-up creation rejects client owner (422), succeeds for eligible staff (201)
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/leads/${lead.id}/follow-ups`, headers: { cookie: cookieHeader(owner), 'x-csrf-token': owner.de_csrf }, payload: { dueAt: '2027-02-05T10:00:00.000Z', note: 'Call back', ownerUserId: 'u-client' } })).statusCode, 422);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/leads/${lead.id}/follow-ups`, headers: { cookie: cookieHeader(sales2), 'x-csrf-token': sales2.de_csrf }, payload: { dueAt: '2027-02-05T10:00:00.000Z', note: 'Send proposal deck', ownerUserId: 'u-sales2' } })).statusCode, 201);

    // Schedule meeting twice (by current owner sales2) -> first reminder cancelled (DEAD), second PENDING
    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/leads/${lead.id}/meeting`,
      headers: { cookie: cookieHeader(sales2), 'x-csrf-token': sales2.de_csrf },
      payload: { meetingAt: '2027-02-01T10:00:00.000Z', timezone: 'Asia/Kolkata' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/leads/${lead.id}/meeting`,
      headers: { cookie: cookieHeader(sales2), 'x-csrf-token': sales2.de_csrf },
      payload: { meetingAt: '2027-02-02T11:00:00.000Z', timezone: 'Asia/Kolkata' },
    });
    const reminders = leadsStore.jobs.filter((j) => j.type === 'leads.meeting_reminder');
    assert.equal(reminders.length, 2);
    assert.equal(reminders[0].status, 'DEAD');
    assert.equal(reminders[1].status, 'PENDING');

    // Convert twice (by current owner sales2) -> 1 org + 1 brief
    const conv1 = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/leads/${lead.id}/convert`,
      headers: { cookie: cookieHeader(sales2), 'x-csrf-token': sales2.de_csrf },
    });
    const conv2 = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/leads/${lead.id}/convert`,
      headers: { cookie: cookieHeader(sales2), 'x-csrf-token': sales2.de_csrf },
    });
    assert.equal(conv1.statusCode, 200);
    assert.equal(conv1.json().alreadyConverted, false);
    assert.equal(conv2.json().alreadyConverted, true);
    assert.equal(conv2.json().clientOrg.id, conv1.json().clientOrg.id);
    assert.equal(leadsStore.orgs.size, 1);
    assert.equal(leadsStore.briefs.size, 1);
  } finally {
    await app.close();
  }
});

test('3H: email worker retries transient failures and stops on permanent rejection', async () => {
  const transient = await executeEmailJob({
    sender: { async send() { return { ok: false, retryable: true, reason: '503 Resend outage' }; } },
    to: 'a@b.com',
    subject: 'Receipt',
    text: 'Hello',
    attempts: 1,
    maxAttempts: 5,
  });
  assert.equal(transient.nextStatus, 'FAILED');
  assert.ok(transient.retryDelaySeconds > 0);

  const permanent = await executeEmailJob({
    sender: { async send() { return { ok: false, retryable: false, reason: '422 Invalid recipient' }; } },
    to: 'bad@invalid',
    subject: 'Receipt',
    text: 'Hello',
    attempts: 1,
    maxAttempts: 5,
  });
  assert.equal(permanent.nextStatus, 'DEAD');
});

test('3F / 7G: cohort conversion computes 25% for 5/20 won and handles zero-denominator safely', () => {
  assert.equal(computeLeadMetricsFromRows([]).conversionRate, 0);
  const now = new Date();
  const rows = [
    ...Array.from({ length: 5 }, () => ({ stage: 'WON', source: 'WEB_FORM', serviceId: 'ai', createdAt: now, firstHumanReplyAt: new Date(now.getTime() + 10 * 60000) })),
    ...Array.from({ length: 10 }, () => ({ stage: 'NEW', source: 'WEB_FORM', serviceId: 'ai', createdAt: now, firstHumanReplyAt: null })),
    ...Array.from({ length: 5 }, () => ({ stage: 'LOST', source: 'DIRECT', serviceId: 'saas', createdAt: now, firstHumanReplyAt: null })),
  ];
  const m = computeLeadMetricsFromRows(rows);
  assert.equal(m.cohortTotal, 20);
  assert.equal(m.wonCount, 5);
  assert.equal(m.openCount, 10);
  assert.equal(m.lostCount, 5);
  assert.equal(m.conversionRate, 0.25);
  assert.equal(m.avgFirstResponseMinutes, 10);
});
