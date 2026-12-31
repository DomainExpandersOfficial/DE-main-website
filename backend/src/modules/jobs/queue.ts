import type { PrismaClient } from '@prisma/client';

export interface ClaimedJob {
  id: string;
  type: string;
  payload_json: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  dedupe_key: string | null;
  locked_by: string | null;
}

export interface JobFinishInput {
  jobId: string;
  workerId: string;
  claimAttempt: number;
  status: 'SUCCEEDED' | 'FAILED' | 'DEAD';
  lastError?: string | null;
  retryDelaySeconds?: number;
}

/**
 * Pure lease-eligibility check (mirrors the SQL predicate in claimNextJob) for deterministic testing.
 */
export function isJobClaimable(
  job: { status: string; attempts: number; maxAttempts: number; availableAt: Date; lockedAt: Date | null },
  now: Date,
  maxAttemptsLimit: number,
  leaseSeconds: number
): boolean {
  const effectiveMax = Math.min(job.maxAttempts, maxAttemptsLimit);
  if (job.attempts >= effectiveMax) return false;
  if (job.status === 'PENDING' || job.status === 'FAILED') {
    return job.availableAt.getTime() <= now.getTime();
  }
  if (job.status === 'PROCESSING' && job.lockedAt) {
    return now.getTime() - job.lockedAt.getTime() >= leaseSeconds * 1000;
  }
  return false;
}

/**
 * Marks PROCESSING jobs whose lease expired after hitting max attempts as DEAD
 * so crashed final-attempt jobs surface in staff monitoring instead of staying stuck (A4.1).
 */
export async function reapExhaustedExpiredJobs(
  prisma: PrismaClient,
  maxAttemptsLimit: number,
  leaseSeconds: number
): Promise<number> {
  const cutoff = new Date(Date.now() - leaseSeconds * 1000);
  const res = await prisma.job.updateMany({
    where: {
      status: 'PROCESSING',
      lockedAt: { lte: cutoff },
      attempts: { gte: maxAttemptsLimit },
    },
    data: {
      status: 'DEAD',
      lastError: 'Lease expired after maximum attempts.',
      lockedAt: null,
      lockedBy: null,
    },
  });
  return res.count;
}

/**
 * Atomically claims either a due PENDING/FAILED job or a PROCESSING job with an expired lease (A4.1).
 */
export async function claimNextJob(
  prisma: PrismaClient,
  workerId: string,
  maxAttemptsLimit: number,
  leaseSeconds: number
): Promise<ClaimedJob | null> {
  const leaseCutoff = new Date(Date.now() - leaseSeconds * 1000);
  const rows = await prisma.$queryRaw<ClaimedJob[]>`
    WITH next_job AS (
      SELECT id
      FROM jobs
      WHERE attempts < LEAST(max_attempts, ${maxAttemptsLimit})
        AND (
          (status IN ('PENDING', 'FAILED') AND available_at <= NOW())
          OR (status = 'PROCESSING' AND locked_at <= ${leaseCutoff})
        )
      ORDER BY available_at ASC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE jobs
    SET status = 'PROCESSING',
        attempts = attempts + 1,
        locked_at = NOW(),
        locked_by = ${workerId},
        updated_at = NOW()
    FROM next_job
    WHERE jobs.id = next_job.id
    RETURNING jobs.id, jobs.type, jobs.payload_json, jobs.attempts, jobs.max_attempts, jobs.dedupe_key, jobs.locked_by
  `;
  return rows[0] ?? null;
}

/**
 * Completes a job ONLY if this worker still owns the exact claim (workerId + attempt number).
 * Prevents a slow/zombie worker from overwriting a reclaimed job's outcome (A4.2).
 */
export async function finishClaimedJob(
  prisma: Pick<PrismaClient, 'job'>,
  input: JobFinishInput
): Promise<boolean> {
  const res = await prisma.job.updateMany({
    where: {
      id: input.jobId,
      status: 'PROCESSING',
      lockedBy: input.workerId,
      attempts: input.claimAttempt,
    },
    data: {
      status: input.status,
      lastError: input.lastError ?? null,
      lockedAt: null,
      lockedBy: null,
      ...(input.retryDelaySeconds
        ? { availableAt: new Date(Date.now() + input.retryDelaySeconds * 1000) }
        : {}),
    },
  });
  return res.count === 1;
}

export interface CachePurgeResult {
  ok: boolean;
  retryable: boolean;
  reason?: string;
}

export async function runCachePurge(
  webhookUrl: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<CachePurgeResult> {
  try {
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return { ok: true, retryable: false };
    return {
      ok: false,
      retryable: res.status === 429 || res.status >= 500,
      reason: `Cache purge HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      reason: err instanceof Error ? err.message.slice(0, 240) : 'Cache purge network error',
    };
  }
}
