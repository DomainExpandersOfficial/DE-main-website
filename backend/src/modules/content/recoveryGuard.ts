import {
  isSameDatabaseIdentity,
  isSameStorageIdentity,
  parseDatabaseTargetIdentity,
  parseSupabaseStorageIdentity,
  type DatabaseTargetIdentity,
  type SupabaseStorageIdentity,
} from '../jobs/targetIdentity.js';

export interface ApprovedRecoveryProfile {
  dbHost: string | null | undefined;
  dbName: string | null | undefined;
  dbTenantRef?: string | null | undefined;
  supabaseRef: string | null | undefined;
  publicBucket: string | null | undefined;
  privateBucket: string | null | undefined;
}

export interface RecoveryTargetPolicyInput {
  targetDatabaseUrl: string | null | undefined;
  targetSupabaseUrl: string | null | undefined;
  targetServiceRoleKey: string | null | undefined;
  targetPublicBucket: string | null | undefined;
  targetPrivateBucket: string | null | undefined;
  sourceDatabaseUrl?: string | null | undefined;
  sourceSupabaseUrl?: string | null | undefined;
  approvedProfile?: ApprovedRecoveryProfile | null | undefined;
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
 * R6-04 / R7-02: Enforces explicit, complete, non-fallback recovery target configuration
 * AND validates independent recovery destinations against an approved pairing profile
 * (RECOVERY_EXPECTED_*) BEFORE creating Prisma clients, media records, or uploading any bytes.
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

    // R7-02: Require an independently approved recovery pairing profile (rejects B+C, C+B, swapped buckets, missing profile!)
    const profile = input.approvedProfile;
    const expDbHost = (profile?.dbHost ?? '').trim().toLowerCase();
    const expDbName = (profile?.dbName ?? '').trim().toLowerCase();
    const expDbTenant = (profile?.dbTenantRef ?? '').trim().toLowerCase() || null;
    const expSupaRef = (profile?.supabaseRef ?? '').trim().toLowerCase();
    const expPublic = (profile?.publicBucket ?? '').trim();
    const expPrivate = (profile?.privateBucket ?? '').trim();

    if (!expDbHost || !expDbName || !expSupaRef || !expPublic || !expPrivate) {
      return {
        ok: false,
        reason:
          'Independent recovery requires a complete approved recovery profile (RECOVERY_EXPECTED_DB_HOST, RECOVERY_EXPECTED_DB_NAME, RECOVERY_EXPECTED_SUPABASE_REF, RECOVERY_EXPECTED_PUBLIC_BUCKET, RECOVERY_EXPECTED_PRIVATE_BUCKET).',
      };
    }
    if (expPublic === expPrivate) {
      return {
        ok: false,
        reason: 'Approved recovery profile public and private buckets must be distinct.',
      };
    }
    if (targetDatabase.isSharedPooler && !expDbTenant) {
      return {
        ok: false,
        reason:
          'Shared Supabase pooler recovery target requires explicit RECOVERY_EXPECTED_DB_TENANT_REF to prevent unapproved cross-tenant pairing.',
      };
    }

    if (targetDatabase.host !== expDbHost || targetDatabase.database !== expDbName) {
      return {
        ok: false,
        reason: `Unapproved recovery database (${targetDatabase.redactedAlias}) does not match RECOVERY_EXPECTED profile.`,
      };
    }
    if (expDbTenant && targetDatabase.tenantRef !== expDbTenant) {
      return {
        ok: false,
        reason: `Unapproved recovery database tenant (${targetDatabase.redactedAlias}, expected ref=${expDbTenant}).`,
      };
    }

    const resolvedStorageRef = targetStorage.projectRef ?? targetStorage.host;
    if (resolvedStorageRef !== expSupaRef) {
      return {
        ok: false,
        reason: `Unapproved recovery storage project (${targetStorage.redactedAlias}, expected ref=${expSupaRef}).`,
      };
    }

    if (targetPublic !== expPublic || targetPrivate !== expPrivate) {
      return {
        ok: false,
        reason: 'Recovery bucket names do not match the approved RECOVERY_EXPECTED profile (check for swapped or wrong buckets).',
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
