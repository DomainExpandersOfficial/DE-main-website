import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/env.js';
import { createAuthGuards } from '../identity/routes.js';
import type { IdentityStore } from '../identity/types.js';
import {
  addFollowUpSchema,
  addNoteSchema,
  computePayloadFingerprint,
  createLeadSchema,
  LEAD_STAGES,
  outboundEventSchema,
  scheduleMeetingSchema,
  updateLeadSchema,
} from './schema.js';
import type { LeadStage, LeadsStore } from './types.js';

export interface LeadsRoutesOptions {
  env: AppEnv;
  identityStore: IdentityStore;
  leadsStore: LeadsStore;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export async function registerLeadsRoutes(
  app: FastifyInstance,
  options: LeadsRoutesOptions
): Promise<void> {
  const { env, identityStore, leadsStore } = options;
  const { requirePermission } = createAuthGuards({ env, store: identityStore });

  const limitMax = options.rateLimitMax ?? 10;
  const limitWindowMs = options.rateLimitWindowMs ?? 10 * 60 * 1000;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  function enforceRateLimit(ip: string): void {
    const now = Date.now();
    const bucket = buckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      buckets.set(ip, { count: 1, resetAt: now + limitWindowMs });
      return;
    }
    if (bucket.count >= limitMax) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many submissions. Please wait a few minutes and try again.');
    }
    bucket.count += 1;
  }

  // ── Public idempotent lead intake (3A–3C) ──────────────────────────────────
  app.post(
    '/api/v1/leads',
    { schema: { tags: ['leads'], summary: 'Submit a project enquiry (idempotent with payload fingerprint)' } },
    async (request, reply) => {
      enforceRateLimit(request.ip || 'unknown');

      const rawKey = request.headers['idempotency-key'];
      const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
      if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'A valid Idempotency-Key header (8–128 chars) is required.',
          { 'idempotency-key': ['Required header for safe retries.'] }
        );
      }

      const data = createLeadSchema.parse(request.body);
      const payloadFingerprint = computePayloadFingerprint(data);

      const result = await leadsStore.createLeadAtomic({
        data,
        idempotencyKey,
        payloadFingerprint,
      });

      if (result.status === 'conflict') {
        throw new AppError(
          409,
          'CONFLICT',
          'This request key was already used with different enquiry details. Submit as a new enquiry.'
        );
      }

      // Safe public receipt only — never exposes internal notes or staff contacts (3C).
      return reply.code(201).send({
        reference: result.reference,
        status: 'received',
        replayed: result.status === 'replayed',
        notificationStatus: 'queued',
      });
    }
  );

  // ── Public outbound click tracker (WhatsApp / email / phone clicks only) ───
  app.post(
    '/api/v1/events/outbound',
    { schema: { tags: ['leads'], summary: 'Log anonymous outbound channel click' } },
    async (request, reply) => {
      const data = outboundEventSchema.parse(request.body);
      await leadsStore.recordOutboundEvent(data);
      return reply.code(204).send();
    }
  );

  // ── CRM inbox & metrics (staff only) ───────────────────────────────────────
  app.get(
    '/api/v1/admin/leads',
    {
      preHandler: requirePermission('leads:read'),
      schema: { tags: ['leads'], summary: 'List enquiries with cursor pagination and filters' },
    },
    async (request) => {
      const query = z
        .object({
          stage: z.enum(LEAD_STAGES).optional(),
          ownerUserId: z.string().optional(),
          overdue: z.enum(['true', 'false']).optional(),
          search: z.string().max(100).optional(),
          cursor: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
        })
        .parse(request.query);

      const user = request.authUser!;
      const isPrivilegedViewer = user.roles.includes('owner') || user.roles.includes('admin');
      const restrictToOwnerId = isPrivilegedViewer ? undefined : user.id;

      const result = await leadsStore.listLeads({
        stage: query.stage as LeadStage | undefined,
        ownerUserId: query.ownerUserId,
        overdueOnly: query.overdue === 'true',
        search: query.search,
        cursor: query.cursor,
        limit: query.limit,
        restrictToOwnerId,
      });

      return result;
    }
  );

  // NEW-05: Eligible active staff directory (excludes clients, inactive staff, and emails).
  app.get(
    '/api/v1/admin/leads/assignees',
    {
      preHandler: requirePermission('leads:read'),
      schema: { tags: ['leads'], summary: 'List active eligible staff assignees (NEW-05)' },
    },
    async () => {
      const assignees = await listEligibleAssignees();
      return { assignees };
    }
  );

  app.get(
    '/api/v1/admin/leads/metrics',
    {
      preHandler: requirePermission('leads:read'),
      schema: { tags: ['leads'], summary: 'Get cohort funnel conversion and first-response metrics' },
    },
    async (request) => {
      const query = z
        .object({
          from: z.string().datetime().optional(),
          to: z.string().datetime().optional(),
        })
        .parse(request.query);

      return leadsStore.getMetrics({
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
      });
    }
  );

  const ELIGIBLE_ASSIGNEE_ROLES = new Set(['owner', 'admin', 'sales']);

  async function listEligibleAssignees() {
    const users = await identityStore.listUsers();
    return users
      .filter((u) => u.status === 'ACTIVE' && u.roles.some((r) => ELIGIBLE_ASSIGNEE_ROLES.has(r)))
      .map((u) => ({ id: u.id, displayName: u.displayName, roles: u.roles }));
  }

  async function assertEligibleAssignee(userId: string): Promise<void> {
    const target = await identityStore.findUserById(userId);
    if (
      !target ||
      target.status !== 'ACTIVE' ||
      !target.roles.some((r) => ELIGIBLE_ASSIGNEE_ROLES.has(r))
    ) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'Selected owner must be an active sales, admin, or owner staff account.',
        { ownerUserId: ['Invalid or ineligible staff member.'] }
      );
    }
  }

  async function ensureLeadScope(leadId: string, user: { id: string; roles: string[] }): Promise<void> {
    const isPrivileged = user.roles.includes('owner') || user.roles.includes('admin');
    if (isPrivileged) return;
    const existing = await leadsStore.findLeadById(leadId);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');
    if (existing.ownerUserId && existing.ownerUserId !== user.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this lead.');
    }
  }

  app.get(
    '/api/v1/admin/leads/:id',
    {
      preHandler: requirePermission('leads:read'),
      schema: { tags: ['leads'], summary: 'Read lead detail with notes, follow-ups, and event history' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const detail = await leadsStore.getLeadDetail(id);
      if (!detail) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');

      const user = request.authUser!;
      const isPrivileged = user.roles.includes('owner') || user.roles.includes('admin');
      if (!isPrivileged && detail.lead.ownerUserId && detail.lead.ownerUserId !== user.id) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this lead.');
      }

      return detail;
    }
  );

  app.patch(
    '/api/v1/admin/leads/:id',
    {
      preHandler: requirePermission('leads:write'),
      schema: { tags: ['leads'], summary: 'Update lead stage, owner, or next action with version check' },
    },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      await ensureLeadScope(id, request.authUser!);
      const body = updateLeadSchema.parse(request.body);

      if (body.ownerUserId !== undefined && body.ownerUserId !== null) {
        const user = request.authUser!;
        const isManager = user.roles.includes('owner') || user.roles.includes('admin');
        if (!isManager && body.ownerUserId !== user.id) {
          throw new AppError(403, 'FORBIDDEN', 'Only managers can assign leads to another employee.');
        }
        await assertEligibleAssignee(body.ownerUserId);
      }

      const result = await leadsStore.updateLead({
        leadId: id,
        expectedVersion: body.expectedVersion,
        actorUserId: request.authUser!.id,
        stage: body.stage,
        lostReason: body.lostReason,
        ownerUserId: body.ownerUserId,
        nextAction: body.nextAction,
        nextFollowUpAt: body.nextFollowUpAt === undefined ? undefined : body.nextFollowUpAt ? new Date(body.nextFollowUpAt) : null,
        markFirstHumanReply: body.markFirstHumanReply,
      });

      if (!result) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');
      if (result.conflict) {
        return reply.code(409).send({
          error: {
            code: 'CONFLICT',
            message: 'This lead was updated by another teammate. Refresh before saving.',
            requestId: request.id,
          },
          conflict: { currentVersion: result.currentVersion },
        });
      }
      return { lead: result.lead };
    }
  );

  app.post(
    '/api/v1/admin/leads/:id/notes',
    {
      preHandler: requirePermission('leads:write'),
      schema: { tags: ['leads'], summary: 'Add an internal sales note to a lead' },
    },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      await ensureLeadScope(id, request.authUser!);
      const body = addNoteSchema.parse(request.body);
      const note = await leadsStore.addNote({
        leadId: id,
        authorUserId: request.authUser!.id,
        body: body.body,
      });
      if (!note) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');
      return reply.code(201).send({ note });
    }
  );

  app.post(
    '/api/v1/admin/leads/:id/follow-ups',
    {
      preHandler: requirePermission('leads:write'),
      schema: { tags: ['leads'], summary: 'Schedule a follow-up task for a lead' },
    },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      await ensureLeadScope(id, request.authUser!);
      const body = addFollowUpSchema.parse(request.body);
      const targetOwner = body.ownerUserId ?? request.authUser!.id;
      await assertEligibleAssignee(targetOwner);
      const followUp = await leadsStore.addFollowUp({
        leadId: id,
        ownerUserId: targetOwner,
        dueAt: new Date(body.dueAt),
        note: body.note,
      });
      if (!followUp) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');
      return reply.code(201).send({ followUp });
    }
  );

  app.post(
    '/api/v1/admin/leads/:id/meeting',
    {
      preHandler: requirePermission('leads:write'),
      schema: { tags: ['leads'], summary: 'Schedule or reschedule a meeting (UTC + timezone)' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      await ensureLeadScope(id, request.authUser!);
      const body = scheduleMeetingSchema.parse(request.body);
      const lead = await leadsStore.scheduleMeeting({
        leadId: id,
        actorUserId: request.authUser!.id,
        meetingAt: new Date(body.meetingAt),
        timezone: body.timezone,
      });
      if (!lead) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');
      return { lead };
    }
  );

  app.post(
    '/api/v1/admin/leads/:id/convert',
    {
      preHandler: requirePermission('leads:convert'),
      schema: { tags: ['leads'], summary: 'Idempotently convert a lead into a client org + project brief' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      await ensureLeadScope(id, request.authUser!);
      const result = await leadsStore.convertLeadOnce({
        leadId: id,
        actorUserId: request.authUser!.id,
      });
      if (!result) throw new AppError(404, 'NOT_FOUND', 'Lead not found.');
      return result;
    }
  );

  app.get(
    '/api/v1/admin/jobs',
    {
      preHandler: requirePermission('leads:read'),
      schema: { tags: ['leads'], summary: 'Inspect notification job delivery queue' },
    },
    async (request) => {
      const query = z.object({ status: z.string().optional() }).parse(request.query);
      const statuses = query.status
        ? query.status.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
        : undefined;
      const jobs = await leadsStore.listJobs(statuses);
      return { jobs };
    }
  );
}
