import crypto from 'node:crypto';
import { disconnectPrisma, getPrismaClient } from './lib/db.js';
import { loadEnv, type AppEnv } from './lib/env.js';
import { executeEmailJob, type EmailSenderAdapter } from './modules/leads/emailWorker.js';
import { createResendEmailSender } from './modules/leads/resendSender.js';

interface ClaimedJob {
  id: string;
  type: string;
  payload_json: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  dedupe_key: string | null;
}

const workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
let stopping = false;

async function claimNextJob(maxAttempts: number): Promise<ClaimedJob | null> {
  const prisma = getPrismaClient();
  const rows = await prisma.$queryRaw<ClaimedJob[]>`
    WITH next_job AS (
      SELECT id
      FROM jobs
      WHERE status IN ('PENDING', 'FAILED')
        AND attempts < LEAST(max_attempts, ${maxAttempts})
        AND available_at <= NOW()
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
    RETURNING jobs.id, jobs.type, jobs.payload_json, jobs.attempts, jobs.max_attempts, jobs.dedupe_key
  `;
  return rows[0] ?? null;
}

async function finishJob(jobId: string, status: 'SUCCEEDED' | 'FAILED' | 'DEAD', lastError?: string | null, retryDelaySeconds?: number): Promise<void> {
  const prisma = getPrismaClient();
  await prisma.job.update({
    where: { id: jobId },
    data: {
      status,
      lastError: lastError ?? null,
      lockedAt: null,
      lockedBy: null,
      ...(retryDelaySeconds ? { availableAt: new Date(Date.now() + retryDelaySeconds * 1000) } : {}),
    },
  });
}

async function processJob(job: ClaimedJob, env: AppEnv, emailSender: EmailSenderAdapter | null): Promise<void> {
  if (job.type === 'content.cache_refresh') {
    // Public snapshot cache purge hook (CDN invalidation can be wired here when deployed).
    console.log(JSON.stringify({ level: 'info', workerId, jobId: job.id, type: job.type, msg: 'Cache refresh acknowledged' }));
    await finishJob(job.id, 'SUCCEEDED');
    return;
  }

  if (
    job.type === 'leads.send_staff_alert' ||
    job.type === 'leads.send_client_receipt' ||
    job.type === 'leads.meeting_reminder'
  ) {
    if (!emailSender) {
      await finishJob(job.id, 'FAILED', 'Email provider (RESEND_API_KEY / EMAIL_FROM) not configured.', 60);
      return;
    }

    const ref = String(job.payload_json.reference ?? job.payload_json.leadId ?? 'N/A');
    const to =
      job.type === 'leads.send_client_receipt'
        ? String(job.payload_json.to ?? '')
        : env.SALES_INBOX_EMAIL ?? '';

    if (!to) {
      await finishJob(job.id, 'DEAD', 'Missing recipient email address.');
      return;
    }

    const subject =
      job.type === 'leads.send_client_receipt'
        ? `We received your enquiry (${ref}) — Domain Expanders`
        : job.type === 'leads.meeting_reminder'
          ? `Upcoming meeting reminder (${ref})`
          : `New project enquiry (${ref})`;

    const text =
      job.type === 'leads.send_client_receipt'
        ? `Thank you for contacting Domain Expanders. Your enquiry reference is ${ref}. Our team will follow up shortly.`
        : job.type === 'leads.meeting_reminder'
          ? `Reminder for meeting on ${String(job.payload_json.meetingAt ?? '')} (${String(job.payload_json.timezone ?? 'UTC')}). Lead ref: ${ref}.`
          : `A new project enquiry has been logged in the CRM inbox with reference ${ref}. Sign in to review and assign an owner.`;

    const outcome = await executeEmailJob({
      sender: emailSender,
      to,
      subject,
      text,
      dedupeKey: job.dedupe_key ?? undefined,
      attempts: job.attempts,
      maxAttempts: Math.min(job.max_attempts, env.WORKER_MAX_ATTEMPTS),
    });

    console.log(
      JSON.stringify({
        level: outcome.nextStatus === 'SUCCEEDED' ? 'info' : 'warn',
        workerId,
        jobId: job.id,
        type: job.type,
        status: outcome.nextStatus,
        providerMessageId: outcome.providerMessageId,
      })
    );

    await finishJob(job.id, outcome.nextStatus, outcome.errorMessage, outcome.retryDelaySeconds);
    return;
  }

  console.log(JSON.stringify({ level: 'warn', workerId, jobId: job.id, type: job.type, msg: 'No handler registered for job type; marking DEAD' }));
  await finishJob(job.id, 'DEAD', `No handler registered for job type: ${job.type}`);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function startWorker(): Promise<void> {
  const env = loadEnv();
  const emailSender: EmailSenderAdapter | null =
    env.RESEND_API_KEY && env.EMAIL_FROM
      ? createResendEmailSender({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM })
      : null;

  console.log(
    JSON.stringify({
      level: 'info',
      workerId,
      pollMs: env.WORKER_POLL_INTERVAL_MS,
      emailConfigured: Boolean(emailSender),
      msg: 'Worker started',
    })
  );

  const handleSignal = (signal: string) => {
    console.log(JSON.stringify({ level: 'info', workerId, signal, msg: 'Worker stopping gracefully' }));
    stopping = true;
  };
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  while (!stopping) {
    try {
      const job = await claimNextJob(env.WORKER_MAX_ATTEMPTS);
      if (!job) {
        await sleep(env.WORKER_POLL_INTERVAL_MS);
        continue;
      }
      try {
        await processJob(job, env, emailSender);
      } catch (err) {
        const exhausted = job.attempts >= Math.min(job.max_attempts, env.WORKER_MAX_ATTEMPTS);
        const delaySeconds = Math.min(300, 2 ** job.attempts * 5);
        await finishJob(
          job.id,
          exhausted ? 'DEAD' : 'FAILED',
          err instanceof Error ? err.message.slice(0, 500) : 'Unknown worker error',
          exhausted ? undefined : delaySeconds
        );
      }
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', workerId, errName: err instanceof Error ? err.name : 'UnknownError', msg: 'Worker poll error' }));
      await sleep(env.WORKER_POLL_INTERVAL_MS);
    }
  }

  await disconnectPrisma();
  console.log(JSON.stringify({ level: 'info', workerId, msg: 'Worker stopped' }));
}

startWorker().catch((err) => {
  console.error('Fatal worker startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
