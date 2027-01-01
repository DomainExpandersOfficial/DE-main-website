import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/env.js';
import { createAuthGuards } from '../identity/routes.js';
import type { IdentityStore } from '../identity/types.js';
import { buildRevisionMediaInventory } from './cloudBackup.js';
import { inspectFileBytes } from './magicBytes.js';
import {
  COLLECTION_KEYS,
  COLLECTION_SCHEMAS,
  createMediaRequestSchema,
  MAX_PRIVATE_FILE_BYTES,
  MAX_PUBLIC_IMAGE_BYTES,
  siteContentSchema,
  stableIdSchema,
  type CollectionKey,
} from './schema.js';
import type { ContentStore, MediaStorageAdapter } from './types.js';

export interface ContentRoutesOptions {
  env: AppEnv;
  identityStore: IdentityStore;
  contentStore: ContentStore;
  storage: MediaStorageAdapter;
  siteKey?: string;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const patchBodySchema = z.object({
  baseRevision: z.string().min(1).nullable(),
  data: z.record(z.unknown()),
  changeSummary: z.string().trim().max(240).optional(),
});

const replaceCollectionSchema = z.object({
  baseRevision: z.string().min(1).nullable(),
  items: z.array(z.record(z.unknown())),
  changeSummary: z.string().trim().max(240).optional(),
});

export async function registerContentRoutes(
  app: FastifyInstance,
  options: ContentRoutesOptions
): Promise<void> {
  const { env, identityStore, contentStore, storage } = options;
  const siteKey = options.siteKey ?? 'default';
  const { requireAuth, requirePermission } = createAuthGuards({ env, store: identityStore });

  // ── Public read: approved published revision ONLY ──────────────────────────
  app.get(
    '/api/v1/site',
    { schema: { tags: ['content'], summary: 'Read active published site snapshot (public)' } },
    async (request, reply) => {
      const rev = await contentStore.getActivePublished(siteKey);
      if (!rev) {
        throw new AppError(404, 'NOT_FOUND', 'No published site revision exists yet.');
      }

      const etag = `"rev-${rev.revisionNumber}-${rev.id}"`;
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }

      const query = z.object({ sections: z.string().optional() }).parse(request.query);
      const requested = query.sections
        ? query.sections
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : null;

      const full = rev.content;
      const body: Record<string, unknown> = {
        revision: rev.id,
        revisionNumber: rev.revisionNumber,
        updatedAt: (rev.approvedAt ?? rev.createdAt).toISOString(),
      };

      if (requested && requested.length > 0) {
        for (const key of requested) {
          if (key in full) {
            body[key] = full[key as keyof typeof full];
          }
        }
      } else {
        Object.assign(body, full);
      }

      reply.header('ETag', etag);
      reply.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return reply.code(200).send(body);
    }
  );

  // ── Admin draft read ───────────────────────────────────────────────────────
  app.get(
    '/api/v1/admin/site',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['content'], summary: 'Read working draft and revision pointers (staff)' },
    },
    async () => {
      const { pointer, revision } = await contentStore.getWorkingDraft(siteKey);
      return {
        siteKey,
        activeRevisionId: pointer?.activeRevisionId ?? null,
        draftRevisionId: pointer?.draftRevisionId ?? null,
        revision: revision
          ? {
              id: revision.id,
              revisionNumber: revision.revisionNumber,
              status: revision.status,
              parentRevisionId: revision.parentRevisionId,
              changeSummary: revision.changeSummary,
              updatedAt: revision.createdAt.toISOString(),
              content: revision.content,
            }
          : null,
      };
    }
  );

  app.get(
    '/api/v1/admin/revisions',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['content'], summary: 'List revision history' },
    },
    async (request) => {
      const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }).parse(request.query);
      const revisions = await contentStore.listRevisions(siteKey, limit);
      return {
        revisions: revisions.map((r) => ({
          id: r.id,
          revisionNumber: r.revisionNumber,
          parentRevisionId: r.parentRevisionId,
          status: r.status,
          changeSummary: r.changeSummary,
          authorId: r.authorId,
          approvedById: r.approvedById,
          approvedAt: r.approvedAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    }
  );

  app.get(
    '/api/v1/admin/revisions/:id',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['content'], summary: 'Inspect a single revision payload' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const rev = await contentStore.getRevisionById(id);
      if (!rev) throw new AppError(404, 'NOT_FOUND', 'Revision not found.');
      return {
        revision: {
          ...rev,
          approvedAt: rev.approvedAt?.toISOString() ?? null,
          createdAt: rev.createdAt.toISOString(),
        },
      };
    }
  );

  // ── Draft item save with optimistic concurrency (409 on stale baseRevision) ─
  app.patch(
    '/api/v1/admin/:collection/:id',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['content'], summary: 'Save a single item edit to a new draft revision' },
    },
    async (request, reply) => {
      const params = z
        .object({ collection: z.enum(COLLECTION_KEYS), id: stableIdSchema })
        .parse(request.params);
      const body = patchBodySchema.parse(request.body);
      const itemSchema = COLLECTION_SCHEMAS[params.collection as CollectionKey];
      const validatedItem = itemSchema.parse({ ...body.data, id: params.id });

      const result = await contentStore.saveDraftItem({
        siteKey,
        collection: params.collection as CollectionKey,
        itemId: params.id,
        item: validatedItem as { id: string } & Record<string, unknown>,
        baseRevisionId: body.baseRevision,
        authorId: request.authUser!.id,
        changeSummary: body.changeSummary,
      });

      if (result.conflict) {
        return reply.code(409).send({
          error: {
            code: 'CONFLICT',
            message: 'This content was updated by another editor. Review the latest version before resubmitting.',
            requestId: request.id,
          },
          conflict: {
            currentRevisionId: result.currentRevisionId,
            currentItem: result.currentItem,
          },
        });
      }

      return reply.code(200).send({
        revisionId: result.revision.id,
        revisionNumber: result.revision.revisionNumber,
        status: result.revision.status,
        item: validatedItem,
      });
    }
  );

  // ── Replace/reorder whole collection with optimistic concurrency ───────────
  app.put(
    '/api/v1/admin/:collection',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['content'], summary: 'Replace/reorder a CMS collection in a new draft revision' },
    },
    async (request, reply) => {
      const params = z.object({ collection: z.enum(COLLECTION_KEYS) }).parse(request.params);
      const body = replaceCollectionSchema.parse(request.body);
      const itemSchema = COLLECTION_SCHEMAS[params.collection as CollectionKey];
      const validatedItems = z.array(itemSchema).parse(body.items);

      const seen = new Set<string>();
      for (const item of validatedItems) {
        if (seen.has(item.id)) {
          throw new AppError(422, 'VALIDATION_ERROR', `Duplicate ID "${item.id}" in ${params.collection}.`);
        }
        seen.add(item.id);
      }

      const result = await contentStore.replaceDraftCollection({
        siteKey,
        collection: params.collection as CollectionKey,
        items: validatedItems as ({ id: string } & Record<string, unknown>)[],
        baseRevisionId: body.baseRevision,
        authorId: request.authUser!.id,
        changeSummary: body.changeSummary,
      });

      if (result.conflict) {
        return reply.code(409).send({
          error: {
            code: 'CONFLICT',
            message: 'Collection was modified in another session. Review the current revision first.',
            requestId: request.id,
          },
          conflict: {
            currentRevisionId: result.currentRevisionId,
            currentItems: result.currentItem,
          },
        });
      }

      return reply.code(200).send({
        revisionId: result.revision.id,
        revisionNumber: result.revision.revisionNumber,
        status: result.revision.status,
        count: validatedItems.length,
      });
    }
  );

  // ── Atomic draft import (NEW-01: keeps published pointer untouched) ────────
  app.post(
    '/api/v1/admin/revisions/import',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['content'], summary: 'Atomically import a validated archive as a new DRAFT revision' },
    },
    async (request, reply) => {
      const importBodySchema = z.object({
        baseRevision: z.string().min(1).nullable(),
        content: siteContentSchema,
        changeSummary: z.string().trim().max(240).optional(),
      });
      const body = importBodySchema.parse(request.body);

      // R3-03 (2D): Server-side duplicate-ID and READY media reference validation before draft write.
      for (const col of COLLECTION_KEYS) {
        const seen = new Set<string>();
        const list = body.content[col] as ({ id: string } & Record<string, unknown>)[];
        for (const item of list) {
          if (seen.has(item.id)) {
            throw new AppError(422, 'VALIDATION_ERROR', `Duplicate ID "${item.id}" in ${col}.`);
          }
          seen.add(item.id);
        }
      }
      const mediaRefs: { col: 'team' | 'projects'; id: string; mediaId: string }[] = [];
      for (const m of body.content.team) {
        if (m.mediaId) mediaRefs.push({ col: 'team', id: m.id, mediaId: m.mediaId });
      }
      for (const p of body.content.projects) {
        if (p.mediaId) mediaRefs.push({ col: 'projects', id: p.id, mediaId: p.mediaId });
      }
      for (const ref of mediaRefs) {
        const asset = await contentStore.findMediaById(ref.mediaId);
        if (!asset || asset.status !== 'READY') {
          throw new AppError(
            422,
            'VALIDATION_ERROR',
            `Referenced media "${ref.mediaId}" for ${ref.col}.${ref.id} is missing or not ready.`
          );
        }
      }

      const result = await contentStore.importDraftRevision({
        siteKey,
        content: body.content,
        baseRevisionId: body.baseRevision,
        authorId: request.authUser!.id,
        requestId: request.id,
        changeSummary: body.changeSummary,
      });

      if (result.conflict) {
        return reply.code(409).send({
          error: {
            code: 'CONFLICT',
            message: 'Draft revision changed since preview. Reload before importing.',
            requestId: request.id,
          },
          conflict: { currentRevisionId: result.currentRevisionId },
        });
      }

      return reply.code(201).send({
        revisionId: result.revision.id,
        revisionNumber: result.revision.revisionNumber,
        status: result.revision.status,
      });
    }
  );

  // ── Atomic publish & immutable restore (admin / owner + MFA only) ──────────
  app.post(
    '/api/v1/admin/revisions/:id/publish',
    {
      preHandler: requirePermission('cms:publish'),
      schema: { tags: ['content'], summary: 'Publish a draft revision atomically (publisher role + MFA)' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const published = await contentStore.publishRevision({
        siteKey,
        revisionId: id,
        approverId: request.authUser!.id,
        requestId: request.id,
        enqueueCacheRefresh: Boolean(env.CACHE_PURGE_WEBHOOK_URL),
      });
      if (!published) {
        throw new AppError(404, 'NOT_FOUND', 'Revision not found.');
      }
      return {
        revisionId: published.id,
        revisionNumber: published.revisionNumber,
        status: published.status,
        approvedAt: published.approvedAt?.toISOString() ?? null,
      };
    }
  );

  app.post(
    '/api/v1/admin/revisions/:id/restore',
    {
      preHandler: requirePermission('cms:restore'),
      schema: { tags: ['content'], summary: 'Restore an earlier revision by publishing it as a new version' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const restored = await contentStore.restoreRevision({
        siteKey,
        revisionId: id,
        approverId: request.authUser!.id,
        requestId: request.id,
        enqueueCacheRefresh: Boolean(env.CACHE_PURGE_WEBHOOK_URL),
      });
      if (!restored) {
        throw new AppError(404, 'NOT_FOUND', 'Source revision not found.');
      }
      return {
        revisionId: restored.id,
        revisionNumber: restored.revisionNumber,
        status: restored.status,
        changeSummary: restored.changeSummary,
      };
    }
  );

  // ── Media lifecycle (presigned upload target -> finalize magic-byte check) ─
  app.post(
    '/api/v1/admin/media',
    {
      preHandler: requirePermission('cms:media:upload'),
      schema: { tags: ['media'], summary: 'Request a presigned upload target for S3/R2' },
    },
    async (request, reply) => {
      const input = createMediaRequestSchema.parse(request.body);
      const ext = MIME_TO_EXT[input.mimeType] ?? 'bin';
      const prefix = input.visibility === 'PUBLIC' ? 'public' : 'private';
      const storageKey = `${prefix}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;

      const asset = await contentStore.createPendingMedia({
        visibility: input.visibility,
        storageKey,
        mimeType: input.mimeType,
        expectedSizeBytes: input.sizeBytes,
        ownerType: input.ownerType,
        ownerId: input.ownerId,
        uploadedById: request.authUser!.id,
      });

      const target = await storage.createPresignedUpload({
        storageKey,
        visibility: input.visibility,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
      });

      return reply.code(201).send({
        mediaId: asset.id,
        status: asset.status,
        visibility: asset.visibility,
        uploadTarget: {
          url: target.uploadUrl,
          method: target.method,
          headers: target.headers,
          expiresAt: target.expiresAt.toISOString(),
        },
      });
    }
  );

  app.post(
    '/api/v1/admin/media/:id/finalize',
    {
      preHandler: requirePermission('cms:media:upload'),
      schema: { tags: ['media'], summary: 'Inspect actual object bytes and mark media READY' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const asset = await contentStore.findMediaById(id);
      if (!asset) throw new AppError(404, 'NOT_FOUND', 'Media asset not found.');

      const obj = await storage.readObjectForInspection({
        storageKey: asset.storageKey,
        visibility: asset.visibility,
      });
      if (!obj) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Uploaded file could not be found in storage.');
      }

      const maxAllowed = asset.visibility === 'PUBLIC' ? MAX_PUBLIC_IMAGE_BYTES : MAX_PRIVATE_FILE_BYTES;
      if (obj.sizeBytes <= 0 || obj.sizeBytes > maxAllowed) {
        await contentStore.updateMediaStatus({ id: asset.id, status: 'QUARANTINED', actualSizeBytes: obj.sizeBytes });
        throw new AppError(422, 'VALIDATION_ERROR', 'Uploaded file size violates policy.');
      }

      const inspected = inspectFileBytes(obj.bytes, asset.mimeType);
      if (!inspected) {
        await contentStore.updateMediaStatus({ id: asset.id, status: 'QUARANTINED', actualSizeBytes: obj.sizeBytes });
        await identityStore.recordAuditEvent({
          actorUserId: request.authUser!.id,
          action: 'media.content_rejected',
          targetType: 'media_asset',
          targetId: asset.id,
          outcome: 'DENY',
          requestId: request.id,
        });
        throw new AppError(422, 'VALIDATION_ERROR', 'File content does not match the declared file type.');
      }

      const updated = await contentStore.updateMediaStatus({
        id: asset.id,
        status: 'READY',
        actualSizeBytes: obj.sizeBytes,
        width: inspected.width,
        height: inspected.height,
        sha256: inspected.sha256,
        mimeType: inspected.detectedMime,
      });

      return {
        mediaId: updated!.id,
        status: updated!.status,
        visibility: updated!.visibility,
        mimeType: updated!.mimeType,
        width: updated!.width,
        height: updated!.height,
        sizeBytes: updated!.actualSizeBytes,
        url: updated!.visibility === 'PUBLIC' ? storage.getPublicUrl(updated!.storageKey) : null,
      };
    }
  );

  // Public READY media returns public URL; PRIVATE or unpublished media requires auth check.
  app.get(
    '/api/v1/media/:id/url',
    { schema: { tags: ['media'], summary: 'Get display URL or short-lived signed private URL' } },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const asset = await contentStore.findMediaById(id);
      if (!asset || asset.status !== 'READY') {
        throw new AppError(404, 'NOT_FOUND', 'Media asset not available.');
      }

      if (asset.visibility === 'PUBLIC') {
        return { url: storage.getPublicUrl(asset.storageKey), expiresAt: null };
      }

      await requireAuth(request);
      const user = request.authUser!;
      const allowedRoles = ['owner', 'admin', 'editor', 'hr', 'finance', 'developer'];
      if (!user.roles.some((r) => allowedRoles.includes(r))) {
        await identityStore.recordAuditEvent({
          actorUserId: user.id,
          action: 'media.private_access_denied',
          targetType: 'media_asset',
          targetId: asset.id,
          outcome: 'DENY',
          requestId: request.id,
        });
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this file.');
      }

      const signed = await storage.createSignedReadUrl({
        storageKey: asset.storageKey,
        visibility: asset.visibility,
        ttlSeconds: 300,
      });
      return { url: signed.url, expiresAt: signed.expiresAt.toISOString() };
    }
  );

  // ── Dry-run orphan media report (preserves all assets in recoverable revisions)
  app.get(
    '/api/v1/admin/revisions/:id/media-manifest',
    {
      preHandler: requirePermission('cms:draft'),
      schema: { tags: ['media'], summary: 'Export cloud media recovery manifest for a revision (NEW-07)' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const { verifyStorage } = z
        .object({ verifyStorage: z.enum(['true', 'false']).default('false') })
        .parse(request.query);

      const revision = await contentStore.getRevisionById(id);
      if (!revision) throw new AppError(404, 'NOT_FOUND', 'Revision not found.');

      const allMedia = await contentStore.listAllMedia();
      const inventory = buildRevisionMediaInventory(revision, allMedia);

      const verificationFailures: { mediaId: string; storageKey: string; reason: string }[] = [];
      if (verifyStorage === 'true') {
        for (const entry of inventory.cloudAssets) {
          const obj = await storage.readObjectForInspection({
            storageKey: entry.storageKey,
            visibility: entry.visibility,
          });
          if (!obj) {
            verificationFailures.push({
              mediaId: entry.mediaId,
              storageKey: entry.storageKey,
              reason: 'object_missing_in_storage',
            });
            continue;
          }
          if (entry.sha256) {
            const actualSha = crypto.createHash('sha256').update(obj.bytes).digest('hex');
            if (actualSha !== entry.sha256.toLowerCase()) {
              verificationFailures.push({
                mediaId: entry.mediaId,
                storageKey: entry.storageKey,
                reason: 'checksum_mismatch',
              });
            }
          }
        }
      }

      return {
        ...inventory,
        status:
          inventory.status === 'complete' && verificationFailures.length === 0
            ? 'complete'
            : 'incomplete',
        storageVerified: verifyStorage === 'true',
        verificationFailures,
        generatedAt: new Date().toISOString(),
      };
    }
  );

  app.get(
    '/api/v1/admin/media/orphans',
    {
      preHandler: requirePermission('cms:publish'),
      schema: { tags: ['media'], summary: 'Preview unreferenced media assets before retirement' },
    },
    async () => {
      const [all, referenced] = await Promise.all([
        contentStore.listAllMedia(),
        contentStore.listAllReferencedMediaIds(siteKey),
      ]);
      const orphans = all.filter((asset) => !referenced.has(asset.id));
      return {
        totalAssets: all.length,
        referencedCount: referenced.size,
        orphanCount: orphans.length,
        orphans: orphans.map((a) => ({
          id: a.id,
          storageKey: a.storageKey,
          status: a.status,
          visibility: a.visibility,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    }
  );
}
