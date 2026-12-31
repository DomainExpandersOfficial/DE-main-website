import crypto from 'node:crypto';
import { disconnectPrisma, getPrismaClient } from './lib/db.js';
import { loadEnv, type AppEnv } from './lib/env.js';
import {
  claimNextJob,
  finishClaimedJob,
  reapExhaustedExpiredJobs,
  runCachePurge,
  type ClaimedJob,
} from './modules/jobs/queue.js';
import { executeEmailJob, type EmailSenderAdapter } from './modules/leads/emailWorker.js';
import { createResendEmailSender } from './modules/leads/resendSender.js';

const workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
let stopping = false;

async function processJob(
  job: ClaimedJob,
  env: AppEnv,
  emailSender: EmailSenderAdapter | null
): Promise<void> {
  const prisma = getPrismaClient();
  const complete = async (
    status: 'SUCCEEDED' | 'FAILED' | 'DEAD',
    lastError?: string | null,
    retryDelaySeconds?: number
  ) => {
    const owned = await finishClaimedJob(prisma, {
      jobId: job.id,
      workerId,
      claimAttempt: job.attempts,
      status,
      lastError,
      retryDelaySeconds,
    });
    if (!owned) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          workerId,
          jobId: job.id,
          claimAttempt: job.attempts,
          msg: 'Ignored late completion: claim ownership lost to another worker',
        })
      );
    }
  };

  if (job.type === 'content.cache_refresh') {
    if (!env.CACHE_PURGE_WEBHOOK_URL) {
      // No shared cache configured — retire legacy placeholder jobs honestly (BUG-08, A4.4).
      await complete('DEAD', 'No CACHE_PURGE_WEBHOOK_URL configured.');
      return;
    }
    const purge = await runCachePurge(env.CACHE_PURGE_WEBHOOK_URL, job.payload_json);
    if (purge.ok) {
      await complete('SUCCEEDED');
      return;
    }
    const exhausted = job.attempts >= Math.min(job.max_attempts, env.WORKER_MAX_ATTEMPTS);
    await complete(
      !purge.retryable || exhausted ? 'DEAD' : 'FAILED',
      purge.reason,
      purge.retryable && !exhausted ? Math.min(300, 2 ** job.attempts * 5) : undefined
    );
    return;
  }

  if (
    job.type === 'leads.send_staff_alert' ||
    job.type === 'leads.send_client_receipt' ||
    job.type === 'leads.meeting_reminder'
  ) {
    if (!emailSender) {
      await complete('FAILED', 'Email provider (RESEND_API_KEY / EMAIL_FROM) not configured.', 60);
      return;
    }

    const ref = String(job.payload_json.reference ?? job.payload_json.leadId ?? 'N/A');
    const to =
      job.type === 'leads.send_client_receipt'
        ? String(job.payload_json.to ?? '')
        : env.SALES_INBOX_EMAIL ?? '';

    if (!to) {
      await complete('DEAD', 'Missing recipient email address.');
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

    await complete(outcome.nextStatus, outcome.errorMessage, outcome.retryDelaySeconds);
    return;
  }

  console.log(
    JSON.stringify({ level: 'warn', workerId, jobId: job.id, type: job.type, msg: 'No handler registered; marking DEAD' })
  );
  await complete('DEAD', `No handler registered for job type: ${job.type}`);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function startWorker(): Promise<void> {
  const env = loadEnv();
  const prisma = getPrismaClient();
  const emailSender: EmailSenderAdapter | null =
    env.RESEND_API_KEY && env.EMAIL_FROM
      ? createResendEmailSender({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM })
      : null;

  console.log(
    JSON.stringify({
      level: 'info',
      workerId,
      pollMs: env.WORKER_POLL_INTERVAL_MS,
      leaseSeconds: env.WORKER_LEASE_SECONDS,
      emailConfigured: Boolean(emailSender),
      cachePurgeConfigured: Boolean(env.CACHE_PURGE_WEBHOOK_URL),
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
      const reaped = await reapExhaustedExpiredJobs(prisma, env.WORKER_MAX_ATTEMPTS, env.WORKER_LEASE_SECONDS);
      if (reaped > 0) {
        console.warn(JSON.stringify({ level: 'warn', workerId, reaped, msg: 'Marked expired final-attempt jobs DEAD' }));
      }

      const job = await claimNextJob(prisma, workerId, env.WORKER_MAX_ATTEMPTS, env.WORKER_LEASE_SECONDS);
      if (!job) {
        await sleep(env.WORKER_POLL_INTERVAL_MS);
        continue;
      }

      try {
        await processJob(job, env, emailSender);
      } catch (err) {
        const exhausted = job.attempts >= Math.min(job.max_attempts, env.WORKER_MAX_ATTEMPTS);
        const delaySeconds = Math.min(300, 2 ** job.attempts * 5);
        await finishClaimedJob(prisma, {
          jobId: job.id,
          workerId,
          claimAttempt: job.attempts,
          status: exhausted ? 'DEAD' : 'FAILED',
          lastError: err instanceof Error ? err.message.slice(0, 500) : 'Unknown worker error',
          retryDelaySeconds: exhausted ? undefined : delaySeconds,
        });
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          workerId,
          errName: err instanceof Error ? err.name : 'UnknownError',
          msg: 'Worker poll error',
        })
      );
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
