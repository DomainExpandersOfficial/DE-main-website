import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRecoveryTargetConfig } from '../dist/modules/content/recoveryGuard.js';

const APPROVED_B = {
  dbHost: 'aws-1-ap-south-1.pooler.supabase.com',
  dbName: 'postgres',
  dbTenantRef: 'recrefB222',
  supabaseRef: 'recrefB222',
  publicBucket: 'rec-public',
  privateBucket: 'rec-private',
};

const BASE = {
  targetDatabaseUrl: 'postgresql://postgres.recrefB222:TargetSecret@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require',
  targetSupabaseUrl: 'https://recrefB222.supabase.co',
  targetServiceRoleKey: 'sb_secret_target_only',
  targetPublicBucket: 'rec-public',
  targetPrivateBucket: 'rec-private',
  sourceDatabaseUrl: 'postgresql://postgres.srcrefA111:SourceSecret@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require',
  sourceSupabaseUrl: 'https://srcrefA111.supabase.co',
  approvedProfile: APPROVED_B,
  allowInPlace: false,
};

const DB_C = 'postgresql://postgres.otherC333:OtherSecret@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require';
const STORAGE_C = 'https://otherC333.supabase.co';

test('R6-04: validateRecoveryTargetConfig requires ALL 5 explicit target values with zero fallback', () => {
  const fields = [
    'targetDatabaseUrl',
    'targetSupabaseUrl',
    'targetServiceRoleKey',
    'targetPublicBucket',
    'targetPrivateBucket',
  ];
  for (const field of fields) {
    const res = validateRecoveryTargetConfig({ ...BASE, [field]: '' });
    assert.equal(res.ok, false, `expected missing ${field} to fail`);
    assert.match(res.reason, /no fallback to source/i);
  }
});

test('R6-04 / R7-02: approves B+B pair, rejects B+C, C+B, swapped buckets, missing profile, source-equivalent, and unapproved pooler tenant', () => {
  // Approved B + B succeeds with redacted aliases (ZERO secret leakage!)
  const ok = validateRecoveryTargetConfig(BASE);
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, 'independent');
  assert.equal(ok.targetDatabase.redactedAlias, 'db:ref=recrefB222@aws-1-ap-south-1.pooler.supabase.com:5432/postgres'.toLowerCase());
  assert.equal(ok.targetDatabase.redactedAlias.includes('TargetSecret'), false);
  assert.equal(ok.targetStorage.redactedAlias.includes('TargetSecret'), false);
  assert.equal(ok.targetDatabase.redactedAlias.includes('SourceSecret'), false);

  // R7-02: Unapproved pair B (DB) + C (Storage) -> rejected!
  const bc = validateRecoveryTargetConfig({ ...BASE, targetSupabaseUrl: STORAGE_C });
  assert.equal(bc.ok, false);
  assert.match(bc.reason, /Unapproved recovery storage project/i);

  // R7-02: Unapproved pair C (DB) + B (Storage) -> rejected!
  const cb = validateRecoveryTargetConfig({ ...BASE, targetDatabaseUrl: DB_C });
  assert.equal(cb.ok, false);
  assert.match(cb.reason, /Unapproved recovery database tenant/i);

  // R7-02: Swapped buckets -> rejected!
  const swapped = validateRecoveryTargetConfig({
    ...BASE,
    targetPublicBucket: 'rec-private',
    targetPrivateBucket: 'rec-public',
  });
  assert.equal(swapped.ok, false);
  assert.match(swapped.reason, /bucket names/i);

  // R7-02: Missing or partial approved profile -> rejected!
  assert.equal(validateRecoveryTargetConfig({ ...BASE, approvedProfile: null }).ok, false);
  assert.equal(validateRecoveryTargetConfig({ ...BASE, approvedProfile: { ...APPROVED_B, dbHost: '' } }).ok, false);
  assert.equal(validateRecoveryTargetConfig({ ...BASE, approvedProfile: { ...APPROVED_B, dbTenantRef: '' } }).ok, false);

  // Same DB + same storage without --allow-in-place -> rejected
  const sameBoth = validateRecoveryTargetConfig({
    ...BASE,
    targetDatabaseUrl: BASE.sourceDatabaseUrl,
    targetSupabaseUrl: BASE.sourceSupabaseUrl,
  });
  assert.equal(sameBoth.ok, false);
  assert.match(sameBoth.reason, /--allow-in-place/);
  assert.equal(sameBoth.reason.includes('SourceSecret'), false);

  // Mixed source DB + new storage / new DB + source storage -> rejected
  assert.equal(validateRecoveryTargetConfig({ ...BASE, targetDatabaseUrl: BASE.sourceDatabaseUrl }).ok, false);
  assert.equal(validateRecoveryTargetConfig({ ...BASE, targetSupabaseUrl: BASE.sourceSupabaseUrl }).ok, false);

  // Identical public & private buckets -> rejected
  assert.equal(validateRecoveryTargetConfig({ ...BASE, targetPrivateBucket: BASE.targetPublicBucket }).ok, false);

  // Intentional --allow-in-place succeeds ONLY when matching source identity
  const inPlaceOk = validateRecoveryTargetConfig({
    ...BASE,
    targetDatabaseUrl: BASE.sourceDatabaseUrl,
    targetSupabaseUrl: BASE.sourceSupabaseUrl,
    allowInPlace: true,
  });
  assert.equal(inPlaceOk.ok, true);
  assert.equal(inPlaceOk.mode, 'in_place');

  const inPlaceMismatch = validateRecoveryTargetConfig({
    ...BASE,
    allowInPlace: true,
  });
  assert.equal(inPlaceMismatch.ok, false);
  assert.match(inPlaceMismatch.reason, /match the source identity/i);
});
