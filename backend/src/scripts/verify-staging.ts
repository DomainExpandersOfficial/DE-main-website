import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../app.js';
import { loadEnv } from '../lib/env.js';
import { inspectFileBytes } from '../modules/content/magicBytes.js';
import { createPrismaContentStore } from '../modules/content/prismaStore.js';
import { createSupabaseStorageAdapter } from '../modules/content/supabaseStorage.js';
import { createPrismaIdentityStore } from '../modules/identity/prismaStore.js';
import { claimSpecificJobById, finishClaimedJob } from '../modules/jobs/queue.js';
import {
  evaluateStagingExitCode,
  maskEmailForLog,
  REQUIRED_STAGING_CHECK_IDS,
  validateStagingDestinations,
  validateStagingTarget,
} from '../modules/jobs/stagingGuard.js';
import { createPrismaLeadsStore } from '../modules/leads/prismaStore.js';
import { createResendEmailSender } from '../modules/leads/resendSender.js';

// Minimal valid 1x1 transparent PNG (67 bytes) for live Storage + magic-byte checks.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

interface CheckRecord {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';
  optional?: boolean;
  evidence: Record<string, unknown>;
}

async function deleteSupabaseObject(opts: {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket: string;
  storageKey: string;
}): Promise<boolean> {
  const baseUrl = opts.supabaseUrl.replace(/\/+$/, '');
  const encodedKey = opts.storageKey.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`${baseUrl}/storage/v1/object/${encodeURIComponent(opts.bucket)}/${encodedKey}`, {
    method: 'DELETE',
    headers: {
      apikey: opts.serviceRoleKey,
      Authorization: `Bearer ${opts.serviceRoleKey}`,
    },
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok || res.status === 404;
}

/**
 * R4-04 / R5-05 (T04): Isolated, repeatable, self-cleaning live staging verification script.
 * - Rejects production environments and unapproved real-email recipients BEFORE writing anything.
 * - Claims ONLY its own exact test job ID via claimSpecificJobById (NEVER touches unrelated jobs!).
 * - Uses fake email transport unless VERIFY_STAGING_ALLOW_EMAIL=true AND recipient matches STAGING_APPROVED_RECIPIENT.
 * - Returns non-zero exit code on FAIL, required BLOCKED, missing required check, or incomplete cleanup.
 * - Redacts email addresses in logs and never prints secrets/tokens/URLs.
 */
async function main() {
  const env = loadEnv();
  const allowRealEmail = process.env.VERIFY_STAGING_ALLOW_EMAIL === 'true';
  const approvedRecipient = process.env.STAGING_APPROVED_RECIPIENT ?? null;

  const targetValidation = validateStagingTarget({
    nodeEnv: env.NODE_ENV,
    allowRealEmail,
    recipientEmail: env.SALES_INBOX_EMAIL ?? null,
    approvedRecipientEmail: approvedRecipient,
  });
  if (!targetValidation.ok) {
    throw new Error(targetValidation.reason);
  }

  // R6-03: Verify resolved DB + Storage project identities against explicit staging allowlist
  // BEFORE creating Prisma clients, Fastify app, leads, objects, jobs, or emails.
  const destValidation = validateStagingDestinations({
    nodeEnv: env.NODE_ENV,
    databaseUrl: env.DATABASE_URL,
    supabaseUrl: env.SUPABASE_URL ?? null,
    publicBucket: env.SUPABASE_STORAGE_PUBLIC_BUCKET,
    privateBucket: env.SUPABASE_STORAGE_PRIVATE_BUCKET,
    approvedDbHost: process.env.STAGING_EXPECTED_DB_HOST ?? null,
    approvedDbName: process.env.STAGING_EXPECTED_DB_NAME ?? null,
    approvedDbTenantRef: process.env.STAGING_EXPECTED_DB_TENANT_REF ?? null,
    approvedSupabaseRef: process.env.STAGING_EXPECTED_SUPABASE_REF ?? null,
    approvedPublicBucket: process.env.STAGING_EXPECTED_PUBLIC_BUCKET ?? null,
    approvedPrivateBucket: process.env.STAGING_EXPECTED_PRIVATE_BUCKET ?? null,
  });
  if (!destValidation.ok) {
    throw new Error(destValidation.reason);
  }

  const runId = `t04-${crypto.randomUUID().slice(0, 8)}`;
  const checks: CheckRecord[] = [];
  const createdStorageObjects: { bucket: string; key: string }[] = [];
  let createdLeadId: string | null = null;
  let createdJobIds: string[] = [];

  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  const contentStore = createPrismaContentStore(prisma);
  const identityStore = createPrismaIdentityStore(prisma);
  const leadsStore = createPrismaLeadsStore(prisma);
  const storageAdapter =
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? createSupabaseStorageAdapter({
          supabaseUrl: env.SUPABASE_URL,
          serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
          publicBucket: env.SUPABASE_STORAGE_PUBLIC_BUCKET,
          privateBucket: env.SUPABASE_STORAGE_PRIVATE_BUCKET,
        })
      : undefined;

  const app = await buildApp({
    env,
    readinessCheck: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    identityStore,
    contentStore,
    leadsStore,
    storageAdapter,
  });

  try {
    // ── Check 1 (4.1 / 4.2): API readiness, published site ETag/304, fail-closed auth ──
    const liveRes = await app.inject({ method: 'GET', url: '/health/live' });
    const readyRes = await app.inject({ method: 'GET', url: '/health/ready' });
    const siteRes = await app.inject({ method: 'GET', url: '/api/v1/site' });
    const etag = siteRes.headers.etag as string | undefined;
    const site304 = etag
      ? await app.inject({ method: 'GET', url: '/api/v1/site', headers: { 'if-none-match': etag } })
      : null;
    const meRes = await app.inject({ method: 'GET', url: '/api/v1/me' });
    const openapiRes = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    const activePub = await contentStore.getActivePublished('default');
    const draftState = await contentStore.getWorkingDraft('default');

    const c1Pass =
      liveRes.statusCode === 200 &&
      readyRes.statusCode === 200 &&
      siteRes.statusCode === 200 &&
      site304?.statusCode === 304 &&
      meRes.statusCode === 401 &&
      openapiRes.statusCode === 200;

    checks.push({
      id: '4.1-api-readiness',
      name: 'Fastify API, staging DB readiness, /api/v1/site ETag/304, fail-closed /me',
      status: c1Pass ? 'PASS' : 'FAIL',
      evidence: {
        liveStatus: liveRes.statusCode,
        readyStatus: readyRes.statusCode,
        siteStatus: siteRes.statusCode,
        site304Status: site304?.statusCode ?? null,
        siteRequestId: siteRes.headers['x-request-id'] ?? null,
        meStatus: meRes.statusCode,
        openapiStatus: openapiRes.statusCode,
        activeRevisionId: activePub?.id ?? null,
        activeRevisionNumber: activePub?.revisionNumber ?? null,
        draftRevisionId: draftState.revision?.id ?? null,
        etag: etag ?? null,
      },
    });

    // ── Check 2 (4.3): Real Supabase Storage public/private isolation + magic bytes ──
    if (!storageAdapter || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      checks.push({
        id: '4.3-storage',
        name: 'Supabase Storage public/private upload, inspection, signed read, spoof reject',
        status: 'BLOCKED',
        evidence: { reason: 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not configured.' },
      });
    } else {
      const pubKey = `staging-verify/${runId}/team-sample.png`;
      const privKey = `staging-verify/${runId}/private-sample.png`;

      const pubTarget = await storageAdapter.createPresignedUpload({
        storageKey: pubKey,
        visibility: 'PUBLIC',
        mimeType: 'image/png',
        sizeBytes: TINY_PNG.length,
      });
      const pubPut = await fetch(pubTarget.uploadUrl, {
        method: pubTarget.method,
        headers: pubTarget.headers,
        body: TINY_PNG,
      });
      createdStorageObjects.push({ bucket: env.SUPABASE_STORAGE_PUBLIC_BUCKET, key: pubKey });

      const pubRead = await storageAdapter.readObjectForInspection({
        storageKey: pubKey,
        visibility: 'PUBLIC',
      });
      const inspectedPub = pubRead ? inspectFileBytes(pubRead.bytes, 'image/png') : null;
      const publicGet = await fetch(storageAdapter.getPublicUrl(pubKey));

      const privTarget = await storageAdapter.createPresignedUpload({
        storageKey: privKey,
        visibility: 'PRIVATE',
        mimeType: 'image/png',
        sizeBytes: TINY_PNG.length,
      });
      const privPut = await fetch(privTarget.uploadUrl, {
        method: privTarget.method,
        headers: privTarget.headers,
        body: TINY_PNG,
      });
      createdStorageObjects.push({ bucket: env.SUPABASE_STORAGE_PRIVATE_BUCKET, key: privKey });

      const privUnauthUrl = `${env.SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/public/${encodeURIComponent(env.SUPABASE_STORAGE_PRIVATE_BUCKET)}/${privKey.split('/').map(encodeURIComponent).join('/')}`;
      const privUnauthGet = await fetch(privUnauthUrl);
      const privSigned = await storageAdapter.createSignedReadUrl({
        storageKey: privKey,
        visibility: 'PRIVATE',
        ttlSeconds: 120,
      });
      const privSignedGet = await fetch(privSigned.url);
      const privBytes = privSignedGet.ok ? Buffer.from(await privSignedGet.arrayBuffer()) : Buffer.alloc(0);
      const expectedSha = crypto.createHash('sha256').update(TINY_PNG).digest('hex');
      const actualPrivSha = crypto.createHash('sha256').update(privBytes).digest('hex');
      const spoofCheck = inspectFileBytes(Buffer.from('not-a-real-png-file-bytes'), 'image/png');

      const c2Pass =
        pubPut.ok &&
        Boolean(inspectedPub && inspectedPub.width === 1 && inspectedPub.height === 1 && inspectedPub.sha256 === expectedSha) &&
        publicGet.status === 200 &&
        privPut.ok &&
        !privUnauthGet.ok &&
        privSignedGet.status === 200 &&
        actualPrivSha === expectedSha &&
        spoofCheck === null;

      checks.push({
        id: '4.3-storage',
        name: 'Supabase Storage public/private upload, inspection, signed read, spoof reject',
        status: c2Pass ? 'PASS' : 'FAIL',
        evidence: {
          pubPutStatus: pubPut.status,
          inspectedWidth: inspectedPub?.width ?? null,
          inspectedHeight: inspectedPub?.height ?? null,
          pubGetStatus: publicGet.status,
          privPutStatus: privPut.status,
          privUnauthBlockedStatus: privUnauthGet.status,
          privSignedGetStatus: privSignedGet.status,
          sha256Match: actualPrivSha === expectedSha,
          spoofRejected: spoofCheck === null,
        },
      });
    }

    // ── Check 3 (4.4a): Lead submit -> replay -> 409 conflict -> assign -> follow-up ──
    const syntheticContact = allowRealEmail && env.SALES_INBOX_EMAIL
      ? env.SALES_INBOX_EMAIL
      : `${runId}@staging.invalid`;
    const idemKey = `verify-${runId}`;
    const basePayload = {
      name: `Staging QA ${runId}`,
      contactMethod: 'EMAIL',
      contactValue: syntheticContact,
      company: 'Domain Expanders QA',
      brief: `Automated R5-05 staging verification run ${runId}. Safe to delete.`,
      source: 'WEB_FORM',
      marketingOptIn: false,
      privacyAccepted: true,
    };

    const submitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': idemKey },
      payload: basePayload,
    });
    const submitBody = submitRes.json() as { reference?: string; replayed?: boolean };
    const createdLeadRow = await prisma.lead.findUnique({
      where: { idempotencyKey: idemKey },
      select: { id: true },
    });
    createdLeadId = createdLeadRow?.id ?? null;

    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': idemKey },
      payload: basePayload,
    });
    const replayBody = replayRes.json() as { reference?: string; replayed?: boolean };

    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      headers: { 'idempotency-key': idemKey },
      payload: { ...basePayload, company: 'Tampered Payload' },
    });

    let assignOk = false;
    let followUpOk = false;
    let assigneeId: string | null = null;
    if (createdLeadId) {
      const users = await identityStore.listUsers();
      const eligible = users.filter(
        (u) => u.status === 'ACTIVE' && u.roles.some((r) => r === 'owner' || r === 'admin' || r === 'sales')
      );
      assigneeId = eligible[0]?.id ?? null;
      if (assigneeId) {
        const updated = await leadsStore.updateLead({
          leadId: createdLeadId,
          expectedVersion: 1,
          actorUserId: assigneeId,
          stage: 'CONTACTED',
          ownerUserId: assigneeId,
          nextAction: 'Staging verification follow-up',
          markFirstHumanReply: true,
        });
        assignOk = Boolean(updated && !updated.conflict && updated.lead.ownerUserId === assigneeId);

        const fu = await leadsStore.addFollowUp({
          leadId: createdLeadId,
          ownerUserId: assigneeId,
          dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          note: `Staging QA follow-up (${runId})`,
        });
        followUpOk = Boolean(fu?.id);
      }
    }

    const dbLeadCount = createdLeadId
      ? await prisma.lead.count({ where: { idempotencyKey: idemKey } })
      : 0;

    const c3Pass =
      submitRes.statusCode === 201 &&
      Boolean(submitBody.reference) &&
      replayRes.statusCode === 201 &&
      replayBody.reference === submitBody.reference &&
      conflictRes.statusCode === 409 &&
      dbLeadCount === 1 &&
      assignOk &&
      followUpOk;

    checks.push({
      id: '4.4-lead-lifecycle',
      name: 'Lead submit, idempotent replay, 409 payload conflict, assign, follow-up',
      status: c3Pass ? 'PASS' : 'FAIL',
      evidence: {
        submitStatus: submitRes.statusCode,
        submitRequestId: submitRes.headers['x-request-id'] ?? null,
        leadId: createdLeadId,
        reference: submitBody.reference ?? null,
        recipientMasked: maskEmailForLog(syntheticContact),
        replaySameReference: replayBody.reference === submitBody.reference,
        conflictStatus: conflictRes.statusCode,
        dbLeadCount,
        assignedTo: assigneeId,
        assignOk,
        followUpOk,
      },
    });

    // ── Check 4 (4.4b / R5-05): Claim ONLY the exact test job ID (no backdating, no unrelated claims!) ──
    if (!createdLeadId) {
      checks.push({
        id: '4.4-worker-email',
        name: 'Targeted job claim, interrupted worker reclaim, zombie reject, controlled email transport',
        status: 'FAIL',
        evidence: { reason: 'Lead creation failed so notification jobs were not created.' },
      });
    } else {
      const leadJobs = await prisma.job.findMany({
        where: { dedupeKey: { in: [`lead-staff-alert:${createdLeadId}`, `lead-client-receipt:${createdLeadId}`] } },
      });
      createdJobIds = leadJobs.map((j) => j.id);
      const staffJob = leadJobs.find((j) => j.type === 'leads.send_staff_alert');
      const receiptJob = leadJobs.find((j) => j.type === 'leads.send_client_receipt');

      if (receiptJob) {
        await prisma.job.update({
          where: { id: receiptJob.id },
          data: { status: 'DEAD', lastError: 'Cancelled by verify:staging to prevent duplicate test send.' },
        });
      }

      if (!staffJob) {
        checks.push({
          id: '4.4-worker-email',
          name: 'Targeted job claim, interrupted worker reclaim, zombie reject, controlled email transport',
          status: 'FAIL',
          evidence: { reason: 'Staff alert outbox job missing.' },
        });
      } else {
        const workerA = `verify-worker-A-${runId}`;
        const workerB = `verify-worker-B-${runId}`;

        // Strictly claim ONLY staffJob.id — never falls back to any unrelated queued job!
        const claim1 = await claimSpecificJobById(prisma, {
          jobId: staffJob.id,
          expectedType: 'leads.send_staff_alert',
          workerId: workerA,
          maxAttemptsLimit: env.WORKER_MAX_ATTEMPTS,
          leaseSeconds: env.WORKER_LEASE_SECONDS,
        });
        const claimedRight1 = claim1?.id === staffJob.id && claim1.attempts === 1;

        // Simulate worker A crash by expiring ONLY staffJob.id's lease.
        const expiredAt = new Date(Date.now() - (env.WORKER_LEASE_SECONDS + 15) * 1000);
        await prisma.job.update({ where: { id: staffJob.id }, data: { lockedAt: expiredAt } });

        const claim2 = await claimSpecificJobById(prisma, {
          jobId: staffJob.id,
          expectedType: 'leads.send_staff_alert',
          workerId: workerB,
          maxAttemptsLimit: env.WORKER_MAX_ATTEMPTS,
          leaseSeconds: env.WORKER_LEASE_SECONDS,
        });
        const reclaimedRight2 = claim2?.id === staffJob.id && claim2.attempts === 2 && claim2.locked_by === workerB;

        const zombieAccepted = await finishClaimedJob(prisma, {
          jobId: staffJob.id,
          workerId: workerA,
          claimAttempt: 1,
          status: 'SUCCEEDED',
        });

        let emailStatus: 'PASS' | 'BLOCKED' | 'FAIL' = 'BLOCKED';
        let transportMode: 'resend_live' | 'fake_dry_run' = 'fake_dry_run';
        let providerMessageId: string | null = null;
        let emailError: string | null = null;
        let ownerFinished = false;

        if (!allowRealEmail) {
          // Safe default: deterministic fake transport (no accidental emails in automated runs).
          providerMessageId = `fake-msg-${runId}`;
          ownerFinished = await finishClaimedJob(prisma, {
            jobId: staffJob.id,
            workerId: workerB,
            claimAttempt: 2,
            status: 'SUCCEEDED',
          });
          emailStatus = ownerFinished ? 'PASS' : 'FAIL';
        } else if (env.RESEND_API_KEY && env.EMAIL_FROM && env.SALES_INBOX_EMAIL) {
          transportMode = 'resend_live';
          const sender = createResendEmailSender({
            apiKey: env.RESEND_API_KEY,
            from: env.EMAIL_FROM,
          });
          const sendRes = await sender.send({
            to: env.SALES_INBOX_EMAIL,
            subject: `Domain Expanders R5-05 Staging Verify (${submitBody.reference ?? runId})`,
            text: `Live R5-05 staging verification.\nRun ID: ${runId}\nLead Reference: ${submitBody.reference ?? 'n/a'}\nTargeted job claim + reclaim verified.`,
            dedupeKey: `verify-staging:${staffJob.id}`,
          });
          if (sendRes.ok) {
            providerMessageId = sendRes.providerMessageId;
            ownerFinished = await finishClaimedJob(prisma, {
              jobId: staffJob.id,
              workerId: workerB,
              claimAttempt: 2,
              status: 'SUCCEEDED',
            });
            emailStatus = ownerFinished ? 'PASS' : 'FAIL';
          } else {
            emailError = sendRes.reason;
            await finishClaimedJob(prisma, {
              jobId: staffJob.id,
              workerId: workerB,
              claimAttempt: 2,
              status: sendRes.retryable ? 'FAILED' : 'DEAD',
              lastError: sendRes.reason,
            });
            emailStatus = 'FAIL';
          }
        } else {
          emailError = 'RESEND_API_KEY, EMAIL_FROM, or SALES_INBOX_EMAIL not configured.';
        }

        const c4Status: CheckRecord['status'] =
          !claimedRight1 || !reclaimedRight2 || zombieAccepted ? 'FAIL' : emailStatus;
        checks.push({
          id: '4.4-worker-email',
          name: 'Targeted job claim, interrupted worker reclaim, zombie reject, controlled email transport',
          status: c4Status,
          evidence: {
            staffJobId: staffJob.id,
            receiptJobCancelledForSingleSend: Boolean(receiptJob),
            claimedByWorkerA: claimedRight1,
            reclaimedByWorkerB: reclaimedRight2,
            zombieWorkerARejected: !zombieAccepted,
            ownerFinished,
            transportMode,
            recipientMasked: maskEmailForLog(allowRealEmail ? env.SALES_INBOX_EMAIL : syntheticContact),
            providerMessageId,
            emailError,
          },
        });
      }
    }
  } finally {
    let cleanedStorage = 0;
    let cleanupError: string | null = null;
    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      for (const obj of createdStorageObjects) {
        try {
          const ok = await deleteSupabaseObject({
            supabaseUrl: env.SUPABASE_URL,
            serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
            bucket: obj.bucket,
            storageKey: obj.key,
          });
          if (ok) cleanedStorage += 1;
        } catch (err) {
          cleanupError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    let cleanedJobs = 0;
    let cleanedLead = false;
    try {
      if (!createdLeadId) {
        const orphan = await prisma.lead.findUnique({
          where: { idempotencyKey: `verify-${runId}` },
          select: { id: true },
        });
        if (orphan) {
          createdLeadId = orphan.id;
          const extraJobs = await prisma.job.findMany({
            where: { dedupeKey: { in: [`lead-staff-alert:${orphan.id}`, `lead-client-receipt:${orphan.id}`] } },
            select: { id: true },
          });
          createdJobIds = [...new Set([...createdJobIds, ...extraJobs.map((j) => j.id)])];
        }
      }
      if (createdJobIds.length > 0) {
        const res = await prisma.job.deleteMany({ where: { id: { in: createdJobIds } } });
        cleanedJobs = res.count;
      }
      if (createdLeadId) {
        await prisma.lead.delete({ where: { id: createdLeadId } });
        cleanedLead = true;
      }
    } catch (err) {
      cleanupError = err instanceof Error ? err.message : String(err);
    }

    const expectedLeadCleanup = createdLeadId === null || cleanedLead;
    const cleanupOk =
      cleanupError === null &&
      cleanedStorage === createdStorageObjects.length &&
      cleanedJobs === createdJobIds.length &&
      expectedLeadCleanup;

    const evaluation = evaluateStagingExitCode({
      requiredCheckIds: REQUIRED_STAGING_CHECK_IDS,
      checks,
      cleanupOk,
    });

    await app.close();
    await prisma.$disconnect();

    const summary = {
      runId,
      executedAt: new Date().toISOString(),
      environment: env.NODE_ENV,
      targetAliases: {
        database: destValidation.database.redactedAlias,
        storage: destValidation.storage.redactedAlias,
        publicBucket: destValidation.buckets.publicBucket,
        privateBucket: destValidation.buckets.privateBucket,
      },
      requiredCheckIds: REQUIRED_STAGING_CHECK_IDS,
      checks,
      cleanup: {
        cleanedStorageObjects: cleanedStorage,
        expectedStorageObjects: createdStorageObjects.length,
        cleanedJobs,
        expectedJobs: createdJobIds.length,
        cleanedLead,
        cleanupOk,
        cleanupError,
      },
      exitCode: evaluation.exitCode,
      exitReasons: evaluation.reasons,
      manualChecksStillRequired: [
        '4.2: Two real Supabase Auth MFA (aal2) staff accounts concurrently editing Services & FAQ, resolving conflict, publishing, and verifying in fresh visitor session.',
        '4.3: Uploading real team & project images into a CMS draft, loading on a second device, rejecting malformed archive, and comparing against T03B restore evidence.',
        'R4-03: Persistent off-bucket BACKUP_DIR, BACKUP_ALERT_WEBHOOK_URL, daily cron, and isolated TARGET_SUPABASE_* restore drill with cloud-only + shared-twice assets.',
      ],
    };

    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = evaluation.exitCode;
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ event: 'verify_staging.fatal', error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
