import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { LeadJobSummary, LeadMetricsResult, LeadRecord, LeadsStore } from './types.js';

function makeReference(): string {
  const num = crypto.randomInt(1000, 9999);
  const tag = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `DE-${num}-${tag}`;
}

function makeSlug(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || 'client'}-${crypto.randomBytes(3).toString('hex')}`;
}

export function computeLeadMetricsFromRows(
  leads: Pick<LeadRecord, 'stage' | 'source' | 'serviceId' | 'createdAt' | 'firstHumanReplyAt'>[]
): LeadMetricsResult {
  const cohortTotal = leads.length;
  let wonCount = 0;
  let lostCount = 0;
  let openCount = 0;
  let replySumMs = 0;
  let replyCount = 0;
  const bySource: Record<string, number> = {};
  const byService: Record<string, number> = {};

  for (const lead of leads) {
    bySource[lead.source] = (bySource[lead.source] ?? 0) + 1;
    const svc = lead.serviceId ?? 'unspecified';
    byService[svc] = (byService[svc] ?? 0) + 1;

    if (lead.stage === 'WON') wonCount += 1;
    else if (lead.stage === 'LOST') lostCount += 1;
    else openCount += 1;

    if (lead.firstHumanReplyAt) {
      const diff = lead.firstHumanReplyAt.getTime() - lead.createdAt.getTime();
      if (diff >= 0) {
        replySumMs += diff;
        replyCount += 1;
      }
    }
  }

  return {
    cohortTotal,
    wonCount,
    lostCount,
    openCount,
    // Explicit zero-denominator behavior (7G).
    conversionRate: cohortTotal === 0 ? 0 : wonCount / cohortTotal,
    avgFirstResponseMinutes:
      replyCount === 0 ? null : Math.round((replySumMs / replyCount / 60000) * 10) / 10,
    bySource,
    byService,
  };
}

export function createPrismaLeadsStore(prisma: PrismaClient): LeadsStore {
  return {
    async createLeadAtomic(input) {
      return prisma.$transaction(async (tx) => {
        const existing = await tx.lead.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) {
          if (existing.payloadFingerprint !== input.payloadFingerprint) {
            return { status: 'conflict' as const, lead: null, reference: existing.reference };
          }
          return { status: 'replayed' as const, lead: existing, reference: existing.reference };
        }

        const reference = makeReference();
        const lead = await tx.lead.create({
          data: {
            reference,
            idempotencyKey: input.idempotencyKey,
            payloadFingerprint: input.payloadFingerprint,
            name: input.data.name,
            contactMethod: input.data.contactMethod,
            contactValue: input.data.contactValue,
            serviceId: input.data.serviceId ?? null,
            company: input.data.company ?? null,
            budgetRange: input.data.budgetRange ?? null,
            targetDate: input.data.targetDate ?? null,
            referenceUrl: input.data.referenceUrl ?? null,
            brief: input.data.brief,
            source: input.data.source,
            marketingOptIn: input.data.marketingOptIn,
            attachmentMediaId: input.data.attachmentMediaId ?? null,
          },
        });

        await tx.leadEvent.create({
          data: {
            leadId: lead.id,
            eventType: 'lead.created',
            toStage: 'NEW',
            metadataJson: { source: lead.source, serviceId: lead.serviceId },
          },
        });

        // Separate transactional outbox jobs so an email outage cannot lose the lead (3B, 3H).
        await tx.job.create({
          data: {
            type: 'leads.send_staff_alert',
            payloadJson: { leadId: lead.id, reference: lead.reference },
            dedupeKey: `lead-staff-alert:${lead.id}`,
          },
        });

        if (lead.contactMethod === 'EMAIL') {
          await tx.job.create({
            data: {
              type: 'leads.send_client_receipt',
              payloadJson: { leadId: lead.id, reference: lead.reference, to: lead.contactValue },
              dedupeKey: `lead-client-receipt:${lead.id}`,
            },
          });
        }

        return { status: 'created' as const, lead, reference: lead.reference };
      }, { maxWait: 10_000, timeout: 15_000 });
    },

    async listLeads(filters) {
      const take = Math.min(Math.max(filters.limit, 1), 100);
      const where: Record<string, unknown> = {};
      if (filters.stage) where.stage = filters.stage;
      if (filters.restrictToOwnerId) {
        where.OR = [{ ownerUserId: filters.restrictToOwnerId }, { ownerUserId: null }];
      } else if (filters.ownerUserId) {
        where.ownerUserId = filters.ownerUserId;
      }
      if (filters.overdueOnly) {
        where.nextFollowUpAt = { lt: new Date() };
        where.stage = { notIn: ['WON', 'LOST'] };
      }
      if (filters.search) {
        const q = filters.search.trim();
        if (q) {
          where.AND = [
            {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { reference: { contains: q, mode: 'insensitive' } },
                { company: { contains: q, mode: 'insensitive' } },
              ],
            },
          ];
        }
      }

      const rows = await prisma.lead.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
      });

      const hasMore = rows.length > take;
      const leads = hasMore ? rows.slice(0, take) : rows;
      return { leads, nextCursor: hasMore ? leads[leads.length - 1]!.id : null };
    },

    async getLeadDetail(id: string) {
      const lead = await prisma.lead.findUnique({
        where: { id },
        include: {
          notes: { orderBy: { createdAt: 'desc' } },
          followUps: { orderBy: { dueAt: 'asc' } },
          events: { orderBy: { createdAt: 'desc' }, take: 50 },
        },
      });
      if (!lead) return null;
      return {
        lead,
        notes: lead.notes.map((n) => ({
          id: n.id,
          authorUserId: n.authorUserId,
          body: n.body,
          createdAt: n.createdAt,
        })),
        followUps: lead.followUps.map((f) => ({
          id: f.id,
          ownerUserId: f.ownerUserId,
          dueAt: f.dueAt,
          note: f.note,
          completedAt: f.completedAt,
          createdAt: f.createdAt,
        })),
        events: lead.events.map((e) => ({
          id: e.id,
          actorUserId: e.actorUserId,
          eventType: e.eventType,
          fromStage: e.fromStage,
          toStage: e.toStage,
          metadata: e.metadataJson,
          createdAt: e.createdAt,
        })),
      };
    },

    async findLeadById(id: string): Promise<LeadRecord | null> {
      return prisma.lead.findUnique({ where: { id } });
    },

    async updateLead(input) {
      return prisma.$transaction(async (tx) => {
        const current = await tx.lead.findUnique({ where: { id: input.leadId } });
        if (!current) return null;
        if (current.version !== input.expectedVersion) {
          return { conflict: true as const, currentVersion: current.version };
        }

        const updated = await tx.lead.update({
          where: { id: input.leadId },
          data: {
            version: { increment: 1 },
            ...(input.stage ? { stage: input.stage } : {}),
            ...(input.lostReason ? { lostReason: input.lostReason } : {}),
            ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}),
            ...(input.nextAction !== undefined ? { nextAction: input.nextAction } : {}),
            ...(input.nextFollowUpAt !== undefined ? { nextFollowUpAt: input.nextFollowUpAt } : {}),
            ...(input.markFirstHumanReply && !current.firstHumanReplyAt
              ? { firstHumanReplyAt: new Date() }
              : {}),
          },
        });

        await tx.leadEvent.create({
          data: {
            leadId: updated.id,
            actorUserId: input.actorUserId,
            eventType: input.stage && input.stage !== current.stage ? 'lead.stage_changed' : 'lead.updated',
            fromStage: current.stage,
            toStage: updated.stage,
            metadataJson: {
              ...(input.lostReason ? { lostReason: input.lostReason } : {}),
              ...(input.ownerUserId !== undefined ? { ownerUserId: input.ownerUserId } : {}),
            },
          },
        });

        return { conflict: false as const, lead: updated };
      });
    },

    async addNote(input) {
      const exists = await prisma.lead.findUnique({ where: { id: input.leadId }, select: { id: true } });
      if (!exists) return null;
      const note = await prisma.leadNote.create({
        data: { leadId: input.leadId, authorUserId: input.authorUserId, body: input.body },
      });
      return { id: note.id, body: note.body, createdAt: note.createdAt };
    },

    async addFollowUp(input) {
      return prisma.$transaction(async (tx) => {
        const exists = await tx.lead.findUnique({ where: { id: input.leadId }, select: { id: true } });
        if (!exists) return null;
        const fu = await tx.followUp.create({
          data: {
            leadId: input.leadId,
            ownerUserId: input.ownerUserId,
            dueAt: input.dueAt,
            note: input.note,
          },
        });
        await tx.lead.update({
          where: { id: input.leadId },
          data: { nextFollowUpAt: input.dueAt, nextAction: input.note },
        });
        return { id: fu.id, dueAt: fu.dueAt, note: fu.note };
      });
    },

    async scheduleMeeting(input) {
      return prisma.$transaction(async (tx) => {
        const current = await tx.lead.findUnique({ where: { id: input.leadId } });
        if (!current) return null;

        // Cancel obsolete pending meeting reminders on reschedule (3G).
        await tx.job.updateMany({
          where: {
            type: 'leads.meeting_reminder',
            status: { in: ['PENDING', 'FAILED'] },
            dedupeKey: { startsWith: `meeting-reminder:${current.id}:` },
          },
          data: { status: 'DEAD', lastError: 'Cancelled: meeting rescheduled.' },
        });

        const updated = await tx.lead.update({
          where: { id: current.id },
          data: {
            version: { increment: 1 },
            stage: current.stage === 'NEW' || current.stage === 'CONTACTED' ? 'MEETING_SCHEDULED' : current.stage,
            meetingAt: input.meetingAt,
            meetingTimezone: input.timezone,
          },
        });

        const remindAt = new Date(Math.max(Date.now(), input.meetingAt.getTime() - 60 * 60 * 1000));
        await tx.job.create({
          data: {
            type: 'leads.meeting_reminder',
            payloadJson: {
              leadId: updated.id,
              meetingAt: input.meetingAt.toISOString(),
              timezone: input.timezone,
            },
            availableAt: remindAt,
            dedupeKey: `meeting-reminder:${updated.id}:${input.meetingAt.getTime()}`,
          },
        });

        await tx.leadEvent.create({
          data: {
            leadId: updated.id,
            actorUserId: input.actorUserId,
            eventType: 'lead.meeting_scheduled',
            fromStage: current.stage,
            toStage: updated.stage,
            metadataJson: { meetingAt: input.meetingAt.toISOString(), timezone: input.timezone },
          },
        });

        return updated;
      });
    },

    async convertLeadOnce(input) {
      return prisma.$transaction(async (tx) => {
        const lead = await tx.lead.findUnique({
          where: { id: input.leadId },
          include: { convertedClientOrg: true, convertedProjectBrief: true },
        });
        if (!lead) return null;

        if (lead.convertedClientOrg && lead.convertedProjectBrief) {
          return {
            alreadyConverted: true,
            clientOrg: {
              id: lead.convertedClientOrg.id,
              name: lead.convertedClientOrg.name,
              slug: lead.convertedClientOrg.slug,
            },
            projectBrief: {
              id: lead.convertedProjectBrief.id,
              title: lead.convertedProjectBrief.title,
            },
            lead,
          };
        }

        const orgName = lead.company?.trim() || `${lead.name} Organization`;
        const org = await tx.clientOrg.create({
          data: { name: orgName, slug: makeSlug(orgName) },
        });

        const brief = await tx.projectBrief.create({
          data: {
            clientOrgId: org.id,
            title: `${lead.company?.trim() || lead.name} — Initial Brief`,
            summary: lead.brief,
            serviceId: lead.serviceId,
            budgetRange: lead.budgetRange,
            targetDate: lead.targetDate,
          },
        });

        const updatedLead = await tx.lead.update({
          where: { id: lead.id },
          data: {
            version: { increment: 1 },
            stage: 'WON',
            convertedClientOrgId: org.id,
            convertedProjectBriefId: brief.id,
          },
        });

        await tx.leadEvent.create({
          data: {
            leadId: lead.id,
            actorUserId: input.actorUserId,
            eventType: 'lead.converted',
            fromStage: lead.stage,
            toStage: 'WON',
            metadataJson: { clientOrgId: org.id, projectBriefId: brief.id },
          },
        });

        return {
          alreadyConverted: false,
          clientOrg: { id: org.id, name: org.name, slug: org.slug },
          projectBrief: { id: brief.id, title: brief.title },
          lead: updatedLead,
        };
      });
    },

    async recordOutboundEvent(input) {
      await prisma.outboundEvent.create({
        data: {
          eventType: input.eventType,
          pagePath: input.pagePath,
          serviceId: input.serviceId ?? null,
        },
      });
    },

    async getMetrics(input): Promise<LeadMetricsResult> {
      const where: Record<string, unknown> = {};
      if (input.from || input.to) {
        where.createdAt = {
          ...(input.from ? { gte: input.from } : {}),
          ...(input.to ? { lte: input.to } : {}),
        };
      }
      const rows = await prisma.lead.findMany({
        where,
        select: { stage: true, source: true, serviceId: true, createdAt: true, firstHumanReplyAt: true },
      });
      return computeLeadMetricsFromRows(rows);
    },

    async listJobs(statusFilter): Promise<LeadJobSummary[]> {
      const rows = await prisma.job.findMany({
        where: statusFilter && statusFilter.length > 0
          ? { status: { in: statusFilter as LeadJobSummary['status'][] } }
          : undefined,
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      return rows.map((r) => ({
        id: r.id,
        type: r.type,
        status: r.status,
        attempts: r.attempts,
        maxAttempts: r.maxAttempts,
        lastError: r.lastError,
        dedupeKey: r.dedupeKey,
        availableAt: r.availableAt,
        createdAt: r.createdAt,
      }));
    },
  };
}
