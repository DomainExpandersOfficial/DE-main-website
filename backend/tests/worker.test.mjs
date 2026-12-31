import assert from 'node:assert/strict';
import test from 'node:test';
import {
  finishClaimedJob,
  isJobClaimable,
  reapExhaustedExpiredJobs,
  runCachePurge,
} from '../dist/modules/jobs/queue.js';

test('A4.1 / BUG-06: expired PROCESSING lease is reclaimable; active lease and exhausted jobs are not', () => {
  const now = new Date('2027-01-01T12:00:00.000Z');
  const freshLock = new Date(now.getTime() - 10_000);
  const expiredLock = new Date(now.getTime() - 90_000);

  assert.equal(
    isJobClaimable({ status: 'PENDING', attempts: 0, maxAttempts: 5, availableAt: now, lockedAt: null }, now, 5, 60),
    true
  );
  assert.equal(
    isJobClaimable({ status: 'PROCESSING', attempts: 1, maxAttempts: 5, availableAt: now, lockedAt: freshLock }, now, 5, 60),
    false
  );
  assert.equal(
    isJobClaimable({ status: 'PROCESSING', attempts: 1, maxAttempts: 5, availableAt: now, lockedAt: expiredLock }, now, 5, 60),
    true
  );
  assert.equal(
    isJobClaimable({ status: 'PROCESSING', attempts: 5, maxAttempts: 5, availableAt: now, lockedAt: expiredLock }, now, 5, 60),
    false
  );
});

test('A4.2 / BUG-06: late completion from a zombie worker is rejected when ownership mismatches', async () => {
  const row = { id: 'job-1', status: 'PROCESSING', lockedBy: 'worker-B', attempts: 2 };
  const fakePrisma = {
    job: {
      async updateMany({ where, data }) {
        const match =
          row.id === where.id &&
          row.status === where.status &&
          row.lockedBy === where.lockedBy &&
          row.attempts === where.attempts;
        if (!match) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };

  // Stale worker-A (attempt 1) tries to finish -> REJECTED (count 0)
  const staleOk = await finishClaimedJob(fakePrisma, {
    jobId: 'job-1',
    workerId: 'worker-A',
    claimAttempt: 1,
    status: 'SUCCEEDED',
  });
  assert.equal(staleOk, false);
  assert.equal(row.status, 'PROCESSING');
  assert.equal(row.lockedBy, 'worker-B');

  // Active owner worker-B (attempt 2) finishes -> ACCEPTED
  const ownerOk = await finishClaimedJob(fakePrisma, {
    jobId: 'job-1',
    workerId: 'worker-B',
    claimAttempt: 2,
    status: 'SUCCEEDED',
  });
  assert.equal(ownerOk, true);
  assert.equal(row.status, 'SUCCEEDED');
});

test('A4.1 / BUG-06: reapExhaustedExpiredJobs moves final-attempt crashed jobs to DEAD', async () => {
  let capturedWhere = null;
  let capturedData = null;
  const fakePrisma = {
    job: {
      async updateMany({ where, data }) {
        capturedWhere = where;
        capturedData = data;
        return { count: 2 };
      },
    },
  };
  const count = await reapExhaustedExpiredJobs(fakePrisma, 5, 60);
  assert.equal(count, 2);
  assert.equal(capturedWhere.status, 'PROCESSING');
  assert.deepEqual(capturedWhere.attempts, { gte: 5 });
  assert.equal(capturedData.status, 'DEAD');
  assert.equal(capturedData.lockedAt, null);
  assert.equal(capturedData.lockedBy, null);
});

test('A4.4 / BUG-08: runCachePurge verifies HTTP response and classifies retryable vs permanent failures', async () => {
  const ok = await runCachePurge(
    'https://cdn.example/purge',
    { revisionId: 'rev-2' },
    async () => new Response('ok', { status: 200 })
  );
  assert.equal(ok.ok, true);

  const retry = await runCachePurge(
    'https://cdn.example/purge',
    { revisionId: 'rev-2' },
    async () => new Response('down', { status: 503 })
  );
  assert.equal(retry.ok, false);
  assert.equal(retry.retryable, true);

  const perm = await runCachePurge(
    'https://cdn.example/purge',
    { revisionId: 'rev-2' },
    async () => new Response('bad request', { status: 400 })
  );
  assert.equal(perm.ok, false);
  assert.equal(perm.retryable, false);
});
