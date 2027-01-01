import {
  isSameDatabaseIdentity,
  isSameStorageIdentity,
  parseDatabaseTargetIdentity,
  parseSupabaseStorageIdentity,
  type DatabaseTargetIdentity,
  type SupabaseStorageIdentity,
} from '../jobs/targetIdentity.js';

export interface RecoveryTargetPolicyInput {
  targetDatabaseUrl: string | null | undefined;
  targetSupabaseUrl: string | null | undefined;
  targetServiceRoleKey: string | null | undefined;
  targetPublicBucket: string | null | undefined;
  targetPrivateBucket: string | null | undefined;
  sourceDatabaseUrl?: string | null | undefined;
  sourceSupabaseUrl?: string | null | undefined;
  allowInPlace: boolean;
}

export type RecoveryTargetValidationResult =
  | {
      ok: true;
      mode: 'independent' | 'in_place';
      targetDatabaseUrl: string;
      targetSupabaseUrl: string;
      targetServiceRoleKey: string;
      targetPublicBucket: string;
      targetPrivateBucket: string;
      targetDatabase: DatabaseTargetIdentity;
      targetStorage: SupabaseStorageIdentity;
      sourceDatabase: DatabaseTargetIdentity | null;
      sourceStorage: SupabaseStorageIdentity | null;
    }
  | { ok: false; reason: string };

/**
 * R6-04: Enforces explicit, complete, non-fallback recovery target configuration
 * BEFORE creating Prisma clients, media records, or uploading any bytes.
 * Reuses targetIdentity.ts parsers while keeping recovery policy strictly separate from staging.
 */
export function validateRecoveryTargetConfig(
  input: RecoveryTargetPolicyInput
): RecoveryTargetValidationResult {
  const targetDbUrl = (input.targetDatabaseUrl ?? '').trim();
  const targetSupaUrl = (input.targetSupabaseUrl ?? '').trim();
  const targetKey = (input.targetServiceRoleKey ?? '').trim();
  const targetPublic = (input.targetPublicBucket ?? '').trim();
  const targetPrivate = (input.targetPrivateBucket ?? '').trim();

  const missing: string[] = [];
  if (!targetDbUrl) missing.push('TARGET_DATABASE_URL');
  if (!targetSupaUrl) missing.push('TARGET_SUPABASE_URL');
  if (!targetKey) missing.push('TARGET_SUPABASE_SERVICE_ROLE_KEY');
  if (!targetPublic) missing.push('TARGET_SUPABASE_PUBLIC_BUCKET');
  if (!targetPrivate) missing.push('TARGET_SUPABASE_PRIVATE_BUCKET');

  if (missing.length > 0) {
    return {
      ok: false,
      reason: `Recovery --apply requires explicit target configuration (no fallback to source). Missing: ${missing.join(', ')}.`,
    };
  }

  if (targetPublic === targetPrivate) {
    return {
      ok: false,
      reason: 'TARGET_SUPABASE_PUBLIC_BUCKET and TARGET_SUPABASE_PRIVATE_BUCKET must be distinct.',
    };
  }

  const targetDbRes = parseDatabaseTargetIdentity(targetDbUrl);
  if (!targetDbRes.ok) {
    return { ok: false, reason: `Invalid TARGET_DATABASE_URL: ${targetDbRes.reason}` };
  }
  const targetStorageRes = parseSupabaseStorageIdentity(targetSupaUrl);
  if (!targetStorageRes.ok) {
    return { ok: false, reason: `Invalid TARGET_SUPABASE_URL: ${targetStorageRes.reason}` };
  }

  const targetDatabase = targetDbRes.value;
  const targetStorage = targetStorageRes.value;

  let sourceDatabase: DatabaseTargetIdentity | null = null;
  if (input.sourceDatabaseUrl && input.sourceDatabaseUrl.trim()) {
    const srcDbRes = parseDatabaseTargetIdentity(input.sourceDatabaseUrl);
    if (!srcDbRes.ok) {
      return { ok: false, reason: `Invalid source DATABASE_URL for isolation comparison: ${srcDbRes.reason}` };
    }
    sourceDatabase = srcDbRes.value;
  }

  let sourceStorage: SupabaseStorageIdentity | null = null;
  if (input.sourceSupabaseUrl && input.sourceSupabaseUrl.trim()) {
    const srcStorageRes = parseSupabaseStorageIdentity(input.sourceSupabaseUrl);
    if (!srcStorageRes.ok) {
      return { ok: false, reason: `Invalid source SUPABASE_URL for isolation comparison: ${srcStorageRes.reason}` };
    }
    sourceStorage = srcStorageRes.value;
  }

  const sameDb = sourceDatabase ? isSameDatabaseIdentity(targetDatabase, sourceDatabase) : false;
  const sameStorage = sourceStorage ? isSameStorageIdentity(targetStorage, sourceStorage) : false;

  if (!input.allowInPlace) {
    if (sameDb && sameStorage) {
      return {
        ok: false,
        reason: `Refusing to restore into the source project (${targetDatabase.redactedAlias}, ${targetStorage.redactedAlias}). Pass --allow-in-place for intentional in-place recovery.`,
      };
    }
    if (sameDb) {
      return {
        ok: false,
        reason: `Mixed target rejected: TARGET_DATABASE_URL points to the source DB (${targetDatabase.redactedAlias}). Separate buckets alone do not isolate restored drafts and media records.`,
      };
    }
    if (sameStorage) {
      return {
        ok: false,
        reason: `Mixed target rejected: TARGET_SUPABASE_URL points to the source storage project (${targetStorage.redactedAlias}).`,
      };
    }
  } else {
    if (!sourceDatabase || !sourceStorage) {
      return {
        ok: false,
        reason: 'In-place recovery (--allow-in-place) requires source DATABASE_URL and SUPABASE_URL to verify matching identity.',
      };
    }
    if (!sameDb || !sameStorage) {
      return {
        ok: false,
        reason: '--allow-in-place requires target DB and storage to match the source identity; omit the flag for independent recovery.',
      };
    }
  }

  return {
    ok: true,
    mode: input.allowInPlace ? 'in_place' : 'independent',
    targetDatabaseUrl: targetDbUrl,
    targetSupabaseUrl: targetSupaUrl,
    targetServiceRoleKey: targetKey,
    targetPublicBucket: targetPublic,
    targetPrivateBucket: targetPrivate,
    targetDatabase,
    targetStorage,
    sourceDatabase,
    sourceStorage,
  };
}
