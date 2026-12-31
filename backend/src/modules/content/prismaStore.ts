import type { Prisma, PrismaClient } from '@prisma/client';
import type { CollectionKey, SiteContent } from './schema.js';
import type {
  ContentStore,
  MediaAssetRecord,
  RevisionRecord,
  SitePointerState,
} from './types.js';

function mapRevision(row: {
  id: string;
  siteKey: string;
  revisionNumber: number;
  parentRevisionId: string | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  contentJson: unknown;
  changeSummary: string | null;
  authorId: string;
  approvedById: string | null;
  approvedAt: Date | null;
  createdAt: Date;
}): RevisionRecord {
  return {
    id: row.id,
    siteKey: row.siteKey,
    revisionNumber: row.revisionNumber,
    parentRevisionId: row.parentRevisionId,
    status: row.status,
    content: row.contentJson as SiteContent,
    changeSummary: row.changeSummary,
    authorId: row.authorId,
    approvedById: row.approvedById,
    approvedAt: row.approvedAt,
    createdAt: row.createdAt,
  };
}

function collectMediaIdsFromContent(content: SiteContent, out: Set<string>): void {
  for (const p of content.projects ?? []) {
    if (p.mediaId) out.add(p.mediaId);
  }
  for (const m of content.team ?? []) {
    if (m.mediaId) out.add(m.mediaId);
  }
}

export function createPrismaContentStore(prisma: PrismaClient): ContentStore {
  return {
    async getPointer(siteKey: string): Promise<SitePointerState | null> {
      return prisma.sitePointer.findUnique({ where: { siteKey } });
    },

    async getRevisionById(id: string): Promise<RevisionRecord | null> {
      const row = await prisma.siteRevision.findUnique({ where: { id } });
      return row ? mapRevision(row) : null;
    },

    async listRevisions(siteKey: string, limit: number): Promise<RevisionRecord[]> {
      const rows = await prisma.siteRevision.findMany({
        where: { siteKey },
        orderBy: { revisionNumber: 'desc' },
        take: Math.min(Math.max(limit, 1), 100),
      });
      return rows.map(mapRevision);
    },

    async getActivePublished(siteKey: string): Promise<RevisionRecord | null> {
      const ptr = await prisma.sitePointer.findUnique({
        where: { siteKey },
        include: { activeRevision: true },
      });
      return ptr?.activeRevision ? mapRevision(ptr.activeRevision) : null;
    },

    async getWorkingDraft(siteKey: string) {
      const ptr = await prisma.sitePointer.findUnique({
        where: { siteKey },
        include: { draftRevision: true, activeRevision: true },
      });
      const rev = ptr?.draftRevision ?? ptr?.activeRevision ?? null;
      return {
        pointer: ptr
          ? {
              siteKey: ptr.siteKey,
              activeRevisionId: ptr.activeRevisionId,
              draftRevisionId: ptr.draftRevisionId,
              updatedAt: ptr.updatedAt,
            }
          : null,
        revision: rev ? mapRevision(rev) : null,
      };
    },

    async seedInitialRevision(input): Promise<RevisionRecord> {
      return prisma.$transaction(async (tx) => {
        const last = await tx.siteRevision.findFirst({
          where: { siteKey: input.siteKey },
          orderBy: { revisionNumber: 'desc' },
        });
        const nextNum = (last?.revisionNumber ?? 0) + 1;
        const created = await tx.siteRevision.create({
          data: {
            siteKey: input.siteKey,
            revisionNumber: nextNum,
            parentRevisionId: last?.id ?? null,
            status: input.publishImmediately ? 'PUBLISHED' : 'DRAFT',
            contentJson: input.content as unknown as Prisma.InputJsonValue,
            changeSummary: input.changeSummary,
            authorId: input.authorId,
            ...(input.publishImmediately
              ? { approvedById: input.authorId, approvedAt: new Date() }
              : {}),
          },
        });

        await tx.sitePointer.upsert({
          where: { siteKey: input.siteKey },
          update: input.publishImmediately
            ? { activeRevisionId: created.id, draftRevisionId: created.id }
            : { draftRevisionId: created.id },
          create: {
            siteKey: input.siteKey,
            activeRevisionId: input.publishImmediately ? created.id : null,
            draftRevisionId: created.id,
          },
        });

        return mapRevision(created);
      });
    },

    async saveDraftItem(input) {
      return prisma.$transaction(async (tx) => {
        const ptr = await tx.sitePointer.findUnique({
          where: { siteKey: input.siteKey },
          include: { draftRevision: true, activeRevision: true },
        });
        const base = ptr?.draftRevision ?? ptr?.activeRevision ?? null;
        const currentId = base?.id ?? null;

        if (currentId !== input.baseRevisionId) {
          const currentContent = base ? (base.contentJson as SiteContent) : null;
          const list = currentContent ? (currentContent[input.collection] as { id: string }[]) : [];
          const currentItem = list.find((it) => it.id === input.itemId) ?? null;
          return { conflict: true as const, currentRevisionId: currentId, currentItem };
        }

        const currentContent = base ? structuredClone(base.contentJson as SiteContent) : ({
          services: [],
          projects: [],
          pipeline: [],
          team: [],
          testimonials: [],
          faqs: [],
          advisorKb: [],
        } as SiteContent);

        const list = currentContent[input.collection] as ({ id: string } & Record<string, unknown>)[];
        const idx = list.findIndex((it) => it.id === input.itemId);
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...input.item, id: input.itemId };
        } else {
          list.push({ ...input.item, id: input.itemId });
        }

        const last = await tx.siteRevision.findFirst({
          where: { siteKey: input.siteKey },
          orderBy: { revisionNumber: 'desc' },
        });
        const created = await tx.siteRevision.create({
          data: {
            siteKey: input.siteKey,
            revisionNumber: (last?.revisionNumber ?? 0) + 1,
            parentRevisionId: currentId,
            status: 'DRAFT',
            contentJson: currentContent as unknown as Prisma.InputJsonValue,
            changeSummary: input.changeSummary ?? `Updated ${input.collection}:${input.itemId}`,
            authorId: input.authorId,
          },
        });

        await tx.sitePointer.upsert({
          where: { siteKey: input.siteKey },
          update: { draftRevisionId: created.id },
          create: { siteKey: input.siteKey, draftRevisionId: created.id },
        });

        return { conflict: false as const, revision: mapRevision(created) };
      });
    },

    async replaceDraftCollection(input) {
      return prisma.$transaction(async (tx) => {
        const ptr = await tx.sitePointer.findUnique({
          where: { siteKey: input.siteKey },
          include: { draftRevision: true, activeRevision: true },
        });
        const base = ptr?.draftRevision ?? ptr?.activeRevision ?? null;
        const currentId = base?.id ?? null;

        if (currentId !== input.baseRevisionId) {
          const currentContent = base ? (base.contentJson as SiteContent) : null;
          return {
            conflict: true as const,
            currentRevisionId: currentId,
            currentItem: currentContent ? currentContent[input.collection] : null,
          };
        }

        const currentContent = base ? structuredClone(base.contentJson as SiteContent) : ({
          services: [],
          projects: [],
          pipeline: [],
          team: [],
          testimonials: [],
          faqs: [],
          advisorKb: [],
        } as SiteContent);
        (currentContent as Record<CollectionKey, unknown>)[input.collection] = input.items;

        const last = await tx.siteRevision.findFirst({
          where: { siteKey: input.siteKey },
          orderBy: { revisionNumber: 'desc' },
        });
        const created = await tx.siteRevision.create({
          data: {
            siteKey: input.siteKey,
            revisionNumber: (last?.revisionNumber ?? 0) + 1,
            parentRevisionId: currentId,
            status: 'DRAFT',
            contentJson: currentContent as unknown as Prisma.InputJsonValue,
            changeSummary: input.changeSummary ?? `Replaced ${input.collection}`,
            authorId: input.authorId,
          },
        });

        await tx.sitePointer.upsert({
          where: { siteKey: input.siteKey },
          update: { draftRevisionId: created.id },
          create: { siteKey: input.siteKey, draftRevisionId: created.id },
        });

        return { conflict: false as const, revision: mapRevision(created) };
      });
    },

    async importDraftRevision(input) {
      return prisma.$transaction(async (tx) => {
        const ptr = await tx.sitePointer.findUnique({
          where: { siteKey: input.siteKey },
          include: { draftRevision: true, activeRevision: true },
        });
        const base = ptr?.draftRevision ?? ptr?.activeRevision ?? null;
        const currentId = base?.id ?? null;

        if (currentId !== input.baseRevisionId) {
          return {
            conflict: true as const,
            currentRevisionId: currentId,
            currentItem: base ? base.contentJson : null,
          };
        }

        const last = await tx.siteRevision.findFirst({
          where: { siteKey: input.siteKey },
          orderBy: { revisionNumber: 'desc' },
        });
        // Always creates a DRAFT revision — never modifies activeRevisionId (NEW-01).
        const created = await tx.siteRevision.create({
          data: {
            siteKey: input.siteKey,
            revisionNumber: (last?.revisionNumber ?? 0) + 1,
            parentRevisionId: currentId,
            status: 'DRAFT',
            contentJson: input.content as unknown as Prisma.InputJsonValue,
            changeSummary: input.changeSummary ?? 'Imported backup archive as draft',
            authorId: input.authorId,
          },
        });

        await tx.sitePointer.upsert({
          where: { siteKey: input.siteKey },
          update: { draftRevisionId: created.id },
          create: { siteKey: input.siteKey, draftRevisionId: created.id },
        });

        await tx.auditEvent.create({
          data: {
            actorUserId: input.authorId,
            action: 'cms.import_draft',
            targetType: 'site_revision',
            targetId: created.id,
            outcome: 'SUCCESS',
            requestId: input.requestId,
            metadataJson: { revisionNumber: created.revisionNumber },
          },
        });

        return { conflict: false as const, revision: mapRevision(created) };
      });
    },

    async publishRevision(input): Promise<RevisionRecord | null> {
      return prisma.$transaction(async (tx) => {
        const target = await tx.siteRevision.findFirst({
          where: { id: input.revisionId, siteKey: input.siteKey },
        });
        if (!target) return null;

        const ptr = await tx.sitePointer.findUnique({ where: { siteKey: input.siteKey } });
        if (ptr?.activeRevisionId && ptr.activeRevisionId !== target.id) {
          await tx.siteRevision.update({
            where: { id: ptr.activeRevisionId },
            data: { status: 'ARCHIVED' },
          });
        }

        const published = await tx.siteRevision.update({
          where: { id: target.id },
          data: {
            status: 'PUBLISHED',
            approvedById: input.approverId,
            approvedAt: new Date(),
          },
        });

        await tx.sitePointer.upsert({
          where: { siteKey: input.siteKey },
          update: { activeRevisionId: published.id, draftRevisionId: published.id },
          create: {
            siteKey: input.siteKey,
            activeRevisionId: published.id,
            draftRevisionId: published.id,
          },
        });

        // Only enqueue cache_refresh when a real CDN/cache invalidation target is configured (BUG-08, A4.4).
        if (input.enqueueCacheRefresh) {
          await tx.job.create({
            data: {
              type: 'content.cache_refresh',
              payloadJson: { siteKey: input.siteKey, revisionId: published.id, revisionNumber: published.revisionNumber },
              dedupeKey: `cache-refresh:${published.id}`,
            },
          });
        }

        await tx.auditEvent.create({
          data: {
            actorUserId: input.approverId,
            action: 'cms.publish',
            targetType: 'site_revision',
            targetId: published.id,
            outcome: 'SUCCESS',
            requestId: input.requestId,
            metadataJson: { revisionNumber: published.revisionNumber },
          },
        });

        return mapRevision(published);
      });
    },

    async restoreRevision(input): Promise<RevisionRecord | null> {
      return prisma.$transaction(async (tx) => {
        const source = await tx.siteRevision.findFirst({
          where: { id: input.revisionId, siteKey: input.siteKey },
        });
        if (!source) return null;

        const ptr = await tx.sitePointer.findUnique({ where: { siteKey: input.siteKey } });
        if (ptr?.activeRevisionId) {
          await tx.siteRevision.update({
            where: { id: ptr.activeRevisionId },
            data: { status: 'ARCHIVED' },
          });
        }

        const last = await tx.siteRevision.findFirst({
          where: { siteKey: input.siteKey },
          orderBy: { revisionNumber: 'desc' },
        });

        // Restore publishes the prior snapshot as a NEW revision so history stays immutable (2D).
        const restored = await tx.siteRevision.create({
          data: {
            siteKey: input.siteKey,
            revisionNumber: (last?.revisionNumber ?? 0) + 1,
            parentRevisionId: ptr?.activeRevisionId ?? null,
            status: 'PUBLISHED',
            contentJson: source.contentJson as Prisma.InputJsonValue,
            changeSummary: `Restored from revision #${source.revisionNumber}`,
            authorId: input.approverId,
            approvedById: input.approverId,
            approvedAt: new Date(),
          },
        });

        await tx.sitePointer.upsert({
          where: { siteKey: input.siteKey },
          update: { activeRevisionId: restored.id, draftRevisionId: restored.id },
          create: {
            siteKey: input.siteKey,
            activeRevisionId: restored.id,
            draftRevisionId: restored.id,
          },
        });

        if (input.enqueueCacheRefresh) {
          await tx.job.create({
            data: {
              type: 'content.cache_refresh',
              payloadJson: { siteKey: input.siteKey, revisionId: restored.id, restoredFrom: source.id },
              dedupeKey: `cache-refresh:${restored.id}`,
            },
          });
        }

        await tx.auditEvent.create({
          data: {
            actorUserId: input.approverId,
            action: 'cms.restore',
            targetType: 'site_revision',
            targetId: restored.id,
            outcome: 'SUCCESS',
            requestId: input.requestId,
            metadataJson: { restoredFromRevisionId: source.id, restoredFromNumber: source.revisionNumber },
          },
        });

        return mapRevision(restored);
      });
    },

    async createPendingMedia(input): Promise<MediaAssetRecord> {
      return prisma.mediaAsset.create({
        data: {
          visibility: input.visibility,
          status: 'PENDING',
          storageKey: input.storageKey,
          mimeType: input.mimeType,
          expectedSizeBytes: input.expectedSizeBytes,
          ownerType: input.ownerType ?? null,
          ownerId: input.ownerId ?? null,
          uploadedById: input.uploadedById,
        },
      });
    },

    async findMediaById(id: string): Promise<MediaAssetRecord | null> {
      return prisma.mediaAsset.findUnique({ where: { id } });
    },

    async updateMediaStatus(input): Promise<MediaAssetRecord | null> {
      const existing = await prisma.mediaAsset.findUnique({ where: { id: input.id } });
      if (!existing) return null;
      return prisma.mediaAsset.update({
        where: { id: input.id },
        data: {
          status: input.status,
          ...(input.actualSizeBytes !== undefined ? { actualSizeBytes: input.actualSizeBytes } : {}),
          ...(input.width !== undefined ? { width: input.width } : {}),
          ...(input.height !== undefined ? { height: input.height } : {}),
          ...(input.sha256 !== undefined ? { sha256: input.sha256 } : {}),
          ...(input.mimeType !== undefined ? { mimeType: input.mimeType } : {}),
        },
      });
    },

    async listAllMedia(): Promise<MediaAssetRecord[]> {
      return prisma.mediaAsset.findMany({ orderBy: { createdAt: 'desc' } });
    },

    async listAllReferencedMediaIds(siteKey: string): Promise<Set<string>> {
      const revs = await prisma.siteRevision.findMany({
        where: { siteKey },
        select: { contentJson: true },
      });
      const ids = new Set<string>();
      for (const rev of revs) {
        collectMediaIdsFromContent(rev.contentJson as SiteContent, ids);
      }
      return ids;
    },
  };
}
