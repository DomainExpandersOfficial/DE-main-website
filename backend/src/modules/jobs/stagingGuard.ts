import {
  parseDatabaseTargetIdentity,
  parseSupabaseStorageIdentity,
  type DatabaseTargetIdentity,
  type SupabaseStorageIdentity,
} from './targetIdentity.js';

export const REQUIRED_STAGING_CHECK_IDS = [
  '4.1-api-readiness',
  '4.3-storage',
  '4.4-lead-lifecycle',
  '4.4-worker-email',
] as const;

export type StagingCheckStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';

export interface StagingCheckSummary {
  id: string;
  status: StagingCheckStatus;
  optional?: boolean;
}

/**
 * Redacts email local-part before writing diagnostic logs (R5-05).
 */
export function maskEmailForLog(email: string | null | undefined): string {
  if (!email) return 'none';
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  return `***${email.slice(at)}`;
}

/**
 * Validates target environment and recipient approval before any write or email send (R5-05).
 */
export function validateStagingTarget(input: {
  nodeEnv: string;
  allowRealEmail: boolean;
  recipientEmail?: string | null;
  approvedRecipientEmail?: string | null;
}): { ok: true } | { ok: false; reason: string } {
  if (input.nodeEnv === 'production') {
    return { ok: false, reason: 'Refusing to run staging verification against NODE_ENV=production.' };
  }
  if (input.allowRealEmail) {
    const recipient = (input.recipientEmail ?? '').trim().toLowerCase();
    const approved = (input.approvedRecipientEmail ?? '').trim().toLowerCase();
    if (!recipient || !approved) {
      return {
        ok: false,
        reason: 'Real email delivery requires both SALES_INBOX_EMAIL and STAGING_APPROVED_RECIPIENT to be set.',
      };
    }
    if (recipient !== approved) {
      return {
        ok: false,
        reason: 'SALES_INBOX_EMAIL does not match STAGING_APPROVED_RECIPIENT; refusing to send unapproved email.',
      };
    }
  }
  return { ok: true };
}

export interface StagingDestinationPolicy {
  nodeEnv: string;
  databaseUrl: string | null | undefined;
  supabaseUrl: string | null | undefined;
  publicBucket: string | null | undefined;
  privateBucket: string | null | undefined;
  approvedDbHost: string | null | undefined;
  approvedDbName: string | null | undefined;
  approvedDbTenantRef?: string | null | undefined;
  approvedSupabaseRef: string | null | undefined;
  approvedPublicBucket: string | null | undefined;
  approvedPrivateBucket: string | null | undefined;
}

export type StagingDestinationCheckResult =
  | {
      ok: true;
      database: DatabaseTargetIdentity;
      storage: SupabaseStorageIdentity;
      buckets: { publicBucket: string; privateBucket: string };
    }
  | { ok: false; reason: string };

/**
 * R6-03: Validates resolved database & storage identities against an explicit staging allowlist
 * BEFORE any side effect (lead insert, upload, job claim, email send).
 * A development NODE_ENV label or approved recipient alone NEVER establishes isolation.
 */
export function validateStagingDestinations(
  input: StagingDestinationPolicy
): StagingDestinationCheckResult {
  if (input.nodeEnv === 'production') {
    return { ok: false, reason: 'Refusing to run staging verification against NODE_ENV=production.' };
  }

  const approvedDbHost = (input.approvedDbHost ?? '').trim().toLowerCase();
  const approvedDbName = (input.approvedDbName ?? '').trim().toLowerCase();
  const approvedDbTenantRef = (input.approvedDbTenantRef ?? '').trim().toLowerCase() || null;
  const approvedSupabaseRef = (input.approvedSupabaseRef ?? '').trim().toLowerCase();
  const approvedPublic = (input.approvedPublicBucket ?? '').trim();
  const approvedPrivate = (input.approvedPrivateBucket ?? '').trim();

  if (!approvedDbHost || !approvedDbName || !approvedSupabaseRef || !approvedPublic || !approvedPrivate) {
    return {
      ok: false,
      reason:
        'Missing explicit staging destination allowlist (STAGING_EXPECTED_DB_HOST, STAGING_EXPECTED_DB_NAME, STAGING_EXPECTED_SUPABASE_REF, STAGING_EXPECTED_PUBLIC_BUCKET, STAGING_EXPECTED_PRIVATE_BUCKET).',
    };
  }

  if (approvedPublic === approvedPrivate) {
    return { ok: false, reason: 'Approved public and private buckets must be distinct.' };
  }

  const dbRes = parseDatabaseTargetIdentity(input.databaseUrl);
  if (!dbRes.ok) return dbRes;
  const db = dbRes.value;

  const storageRes = parseSupabaseStorageIdentity(input.supabaseUrl);
  if (!storageRes.ok) return storageRes;
  const storage = storageRes.value;

  if (db.isSharedPooler && !approvedDbTenantRef) {
    return {
      ok: false,
      reason:
        'Shared Supabase pooler host requires explicit STAGING_EXPECTED_DB_TENANT_REF to prevent cross-tenant writes.',
    };
  }

  if (db.host !== approvedDbHost || db.database !== approvedDbName) {
    return {
      ok: false,
      reason: `Database destination mismatch (resolved ${db.redactedAlias}, not matching approved staging DB).`,
    };
  }

  if (approvedDbTenantRef && db.tenantRef !== approvedDbTenantRef) {
    return {
      ok: false,
      reason: `Database tenant mismatch on ${db.host} (resolved ${db.redactedAlias}, expected ref=${approvedDbTenantRef}).`,
    };
  }

  const resolvedStorageRef = storage.projectRef ?? storage.host;
  if (resolvedStorageRef !== approvedSupabaseRef) {
    return {
      ok: false,
      reason: `Storage project mismatch (resolved ${storage.redactedAlias}, expected ref=${approvedSupabaseRef}).`,
    };
  }

  const publicBucket = (input.publicBucket ?? '').trim();
  const privateBucket = (input.privateBucket ?? '').trim();
  if (!publicBucket || !privateBucket || publicBucket === privateBucket) {
    return { ok: false, reason: 'Configured public and private buckets must be present and distinct.' };
  }
  if (publicBucket !== approvedPublic || privateBucket !== approvedPrivate) {
    return {
      ok: false,
      reason: 'Configured storage bucket names do not match the approved staging allowlist.',
    };
  }

  return {
    ok: true,
    database: db,
    storage,
    buckets: { publicBucket, privateBucket },
  };
}

/**
 * Computes the process exit code strictly (R5-05):
 * - 0 ONLY when every required check is present with status === 'PASS' AND cleanupOk === true.
 * - 1 on any FAIL, any required BLOCKED, any missing required check, or incomplete cleanup.
 * - Optional SKIPPED checks do not cause failure.
 */
export function evaluateStagingExitCode(input: {
  requiredCheckIds: readonly string[];
  checks: StagingCheckSummary[];
  cleanupOk: boolean;
}): { exitCode: 0 | 1; reasons: string[] } {
  const reasons: string[] = [];
  const byId = new Map(input.checks.map((c) => [c.id, c]));

  for (const check of input.checks) {
    if (check.status === 'FAIL') {
      reasons.push(`Check ${check.id} failed.`);
    }
    if (check.status === 'BLOCKED' && !check.optional) {
      reasons.push(`Required check ${check.id} is blocked.`);
    }
  }

  for (const reqId of input.requiredCheckIds) {
    const found = byId.get(reqId);
    if (!found) {
      reasons.push(`Required check ${reqId} is missing.`);
    } else if (found.status !== 'PASS') {
      reasons.push(`Required check ${reqId} ended with status ${found.status}.`);
    }
  }

  if (!input.cleanupOk) {
    reasons.push('Cleanup was incomplete or reported an error.');
  }

  return {
    exitCode: reasons.length === 0 ? 0 : 1,
    reasons: [...new Set(reasons)],
  };
}
