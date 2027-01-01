import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRecoveryTargetConfig } from '../dist/modules/content/recoveryGuard.js';

const BASE = {
  targetDatabaseUrl: 'postgresql://postgres.recref222:TargetSecret@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require',
  targetSupabaseUrl: 'https://recref222.supabase.co',
  targetServiceRoleKey: 'sb_secret_target_only',
  targetPublicBucket: 'rec-public',
  targetPrivateBucket: 'rec-private',
  sourceDatabaseUrl: 'postgresql://postgres.srcref111:SourceSecret@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require',
  sourceSupabaseUrl: 'https://srcref111.supabase.co',
  allowInPlace: false,
};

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

test('R6-04: rejects source-equivalent, mixed targets, and duplicate buckets; never leaks secrets', () => {
  // Valid independent target passes with redacted aliases
  const ok = validateRecoveryTargetConfig(BASE);
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, 'independent');
  assert.equal(ok.targetDatabase.redactedAlias, 'db:ref=recref222@aws-1-ap-south-1.pooler.supabase.com:5432/postgres');
  assert.equal(JSON.stringify(ok).includes('SourceSecret'), false);

  // Same DB + same storage without --allow-in-place -> rejected
  const sameBoth = validateRecoveryTargetConfig({
    ...BASE,
    targetDatabaseUrl: BASE.sourceDatabaseUrl,
    targetSupabaseUrl: BASE.sourceSupabaseUrl,
  });
  assert.equal(sameBoth.ok, false);
  assert.match(sameBoth.reason, /--allow-in-place/);
  assert.equal(sameBoth.reason.includes('SourceSecret'), false);

  // Same source DB + new storage buckets (mixed!) -> rejected
  const sameDbOnly = validateRecoveryTargetConfig({
    ...BASE,
    targetDatabaseUrl: BASE.sourceDatabaseUrl,
  });
  assert.equal(sameDbOnly.ok, false);
  assert.match(sameDbOnly.reason, /Mixed target rejected/i);

  // New DB + same source storage project (mixed!) -> rejected
  const sameStorageOnly = validateRecoveryTargetConfig({
    ...BASE,
    targetSupabaseUrl: BASE.sourceSupabaseUrl,
  });
  assert.equal(sameStorageOnly.ok, false);
  assert.match(sameStorageOnly.reason, /Mixed target rejected/i);

  // Identical public & private buckets -> rejected
  const dupBuckets = validateRecoveryTargetConfig({
    ...BASE,
    targetPrivateBucket: BASE.targetPublicBucket,
  });
  assert.equal(dupBuckets.ok, false);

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
