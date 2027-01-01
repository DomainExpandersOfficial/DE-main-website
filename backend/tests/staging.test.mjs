import assert from 'node:assert/strict';
import test from 'node:test';
import { claimSpecificJobById } from '../dist/modules/jobs/queue.js';
import {
  evaluateStagingExitCode,
  maskEmailForLog,
  REQUIRED_STAGING_CHECK_IDS,
  validateStagingTarget,
} from '../dist/modules/jobs/stagingGuard.js';

test('R5-05: validateStagingTarget blocks production and unapproved real email recipients', () => {
  assert.equal(
    validateStagingTarget({ nodeEnv: 'production', allowRealEmail: false }).ok,
    false
  );
  assert.equal(
    validateStagingTarget({ nodeEnv: 'development', allowRealEmail: false }).ok,
    true
  );
  assert.equal(
    validateStagingTarget({
      nodeEnv: 'staging',
      allowRealEmail: true,
      recipientEmail: 'other@example.com',
      approvedRecipientEmail: 'approved@example.com',
    }).ok,
    false
  );
  assert.equal(
    validateStagingTarget({
      nodeEnv: 'staging',
      allowRealEmail: true,
      recipientEmail: 'Approved@Example.com',
      approvedRecipientEmail: 'approved@example.com',
    }).ok,
    true
  );
});

test('R5-05: evaluateStagingExitCode returns non-zero on FAIL, required BLOCKED, missing check, or cleanup failure', () => {
  const allPass = REQUIRED_STAGING_CHECK_IDS.map((id) => ({ id, status: 'PASS' }));
  assert.equal(evaluateStagingExitCode({ requiredCheckIds: REQUIRED_STAGING_CHECK_IDS, checks: allPass, cleanupOk: true }).exitCode, 0);

  // Optional skip still exits 0
  assert.equal(
    evaluateStagingExitCode({
      requiredCheckIds: REQUIRED_STAGING_CHECK_IDS,
      checks: [...allPass, { id: 'optional-extra', status: 'SKIPPED', optional: true }],
      cleanupOk: true,
    }).exitCode,
    0
  );

  // Required BLOCKED MUST exit 1
  const blocked = allPass.map((c) => (c.id === '4.3-storage' ? { ...c, status: 'BLOCKED' } : c));
  const blockedRes = evaluateStagingExitCode({ requiredCheckIds: REQUIRED_STAGING_CHECK_IDS, checks: blocked, cleanupOk: true });
  assert.equal(blockedRes.exitCode, 1);
  assert.match(blockedRes.reasons.join(' '), /blocked/i);

  // Missing required check MUST exit 1
  const missing = allPass.slice(0, 3);
  assert.equal(
    evaluateStagingExitCode({ requiredCheckIds: REQUIRED_STAGING_CHECK_IDS, checks: missing, cleanupOk: true }).exitCode,
    1
  );

  // Incomplete cleanup MUST exit 1
  assert.equal(
    evaluateStagingExitCode({ requiredCheckIds: REQUIRED_STAGING_CHECK_IDS, checks: allPass, cleanupOk: false }).exitCode,
    1
  );
});

test('R5-05: claimSpecificJobById targets ONLY the specified job ID and returns null when unavailable', async () => {
  let capturedValues = [];
  let capturedSql = '';
  const mockPrisma = {
    async $queryRaw(strings, ...values) {
      capturedSql = strings.join('?');
      capturedValues = values;
      // Simulate only returning a row when target ID matches 'job-target'
      return values[0] === 'job-target'
        ? [{ id: 'job-target', type: 'leads.send_staff_alert', payload_json: {}, attempts: 1, max_attempts: 5, dedupe_key: null, locked_by: 'w-1' }]
        : [];
    },
  };

  const claimed = await claimSpecificJobById(mockPrisma, {
    jobId: 'job-target',
    expectedType: 'leads.send_staff_alert',
    workerId: 'w-1',
    maxAttemptsLimit: 5,
    leaseSeconds: 60,
  });
  assert.equal(claimed?.id, 'job-target');
  assert.match(capturedSql, /WHERE id = \?/);
  assert.equal(capturedValues[0], 'job-target');

  const missed = await claimSpecificJobById(mockPrisma, {
    jobId: 'job-missing-or-already-claimed',
    expectedType: 'leads.send_staff_alert',
    workerId: 'w-2',
    maxAttemptsLimit: 5,
    leaseSeconds: 60,
  });
  assert.equal(missed, null);
});

test('R5-05: maskEmailForLog hides local email part', () => {
  assert.equal(maskEmailForLog('harsh.founder@domainexpanders.com'), '***@domainexpanders.com');
  assert.equal(maskEmailForLog(null), 'none');
});
