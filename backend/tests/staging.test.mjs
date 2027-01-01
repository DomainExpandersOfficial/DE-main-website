import assert from 'node:assert/strict';
import test from 'node:test';
import { claimSpecificJobById } from '../dist/modules/jobs/queue.js';
import {
  evaluateStagingExitCode,
  maskEmailForLog,
  REQUIRED_STAGING_CHECK_IDS,
  validateStagingDestinations,
  validateStagingTarget,
} from '../dist/modules/jobs/stagingGuard.js';
import {
  parseDatabaseTargetIdentity,
  parseSupabaseStorageIdentity,
} from '../dist/modules/jobs/targetIdentity.js';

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

test('R6-03: validateStagingDestinations rejects missing, mixed, cross-tenant pooler, and invalid endpoints without leaking secrets', () => {
  const basePolicy = {
    nodeEnv: 'development',
    databaseUrl: 'postgresql://postgres.stagingref1:SuperSecretPass@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require',
    supabaseUrl: 'https://stagingref1.supabase.co',
    publicBucket: 'de-public',
    privateBucket: 'de-private',
    approvedDbHost: 'aws-1-ap-south-1.pooler.supabase.com',
    approvedDbName: 'postgres',
    approvedDbTenantRef: 'stagingref1',
    approvedSupabaseRef: 'stagingref1',
    approvedPublicBucket: 'de-public',
    approvedPrivateBucket: 'de-private',
  };

  // Approved pair succeeds with redacted aliases (ZERO password leakage!)
  const ok = validateStagingDestinations(basePolicy);
  assert.equal(ok.ok, true);
  assert.equal(ok.database.redactedAlias, 'db:ref=stagingref1@aws-1-ap-south-1.pooler.supabase.com:5432/postgres');
  assert.equal(ok.storage.redactedAlias, 'storage:ref=stagingref1');
  assert.equal(JSON.stringify(ok).includes('SuperSecretPass'), false);

  // Development label paired with simulated production DB -> rejected!
  const prodDb = validateStagingDestinations({
    ...basePolicy,
    databaseUrl: 'postgresql://postgres.prodref999:TopSecret@aws-1-ap-south-1.pooler.supabase.com:5432/postgres',
  });
  assert.equal(prodDb.ok, false);
  assert.equal(prodDb.reason.includes('TopSecret'), false);
  assert.match(prodDb.reason, /tenant mismatch/i);

  // Right DB paired with WRONG storage project -> rejected!
  const wrongStorage = validateStagingDestinations({
    ...basePolicy,
    supabaseUrl: 'https://prodref999.supabase.co',
  });
  assert.equal(wrongStorage.ok, false);
  assert.match(wrongStorage.reason, /Storage project mismatch/i);

  // Ambiguous shared pooler URL (missing .tenantRef suffix) -> rejected!
  const ambig = parseDatabaseTargetIdentity('postgresql://postgres:pw@aws-1-ap-south-1.pooler.supabase.com:5432/postgres');
  assert.equal(ambig.ok, false);
  assert.match(ambig.reason, /ambiguous/i);

  // Shared pooler policy without approvedDbTenantRef -> rejected!
  const noTenantPolicy = validateStagingDestinations({
    ...basePolicy,
    approvedDbTenantRef: null,
  });
  assert.equal(noTenantPolicy.ok, false);
  assert.match(noTenantPolicy.reason, /STAGING_EXPECTED_DB_TENANT_REF/);

  // Missing allowlist -> rejected!
  const noAllowlist = validateStagingDestinations({
    ...basePolicy,
    approvedDbHost: '',
  });
  assert.equal(noAllowlist.ok, false);

  // Wrong buckets or identical public/private buckets -> rejected!
  assert.equal(validateStagingDestinations({ ...basePolicy, publicBucket: 'other-bucket' }).ok, false);
  assert.equal(
    validateStagingDestinations({
      ...basePolicy,
      publicBucket: 'de-public',
      privateBucket: 'de-public',
      approvedPrivateBucket: 'de-public',
    }).ok,
    false
  );

  // Invalid URLs -> rejected!
  assert.equal(parseDatabaseTargetIdentity('mysql://u:p@host/db').ok, false);
  assert.equal(parseSupabaseStorageIdentity('ftp://stagingref1.supabase.co').ok, false);
  assert.equal(parseSupabaseStorageIdentity('not-a-url').ok, false);
});
