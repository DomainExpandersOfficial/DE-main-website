export interface DatabaseTargetIdentity {
  host: string;
  port: string;
  database: string;
  tenantRef: string | null;
  isSharedPooler: boolean;
  redactedAlias: string;
}

export interface SupabaseStorageIdentity {
  host: string;
  projectRef: string | null;
  redactedAlias: string;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * Pure database URL parser & identity resolver (R6-03 / R6-04).
 * Kept strictly separate from staging/recovery policy decisions so a staging approval
 * can never authorize a restore. NEVER returns passwords or raw connection URLs.
 */
export function parseDatabaseTargetIdentity(rawUrl: string | null | undefined): ParseResult<DatabaseTargetIdentity> {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: false, reason: 'Database URL is missing.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Database URL is malformed.' };
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    return { ok: false, reason: 'Database URL must use postgres:// or postgresql:// scheme.' };
  }

  const host = parsed.hostname.trim().toLowerCase();
  if (!host) {
    return { ok: false, reason: 'Database URL is missing a host.' };
  }
  const port = parsed.port || '5432';
  const database = parsed.pathname.replace(/^\/+/, '').trim().toLowerCase();
  if (!database) {
    return { ok: false, reason: 'Database URL is missing a database name.' };
  }

  const isSharedPooler = host.endsWith('.pooler.supabase.com') || host === 'pooler.supabase.com';
  const decodedUser = decodeURIComponent(parsed.username || '').trim().toLowerCase();
  let tenantRef: string | null = null;

  if (isSharedPooler) {
    const dotIdx = decodedUser.indexOf('.');
    const refPart = dotIdx >= 0 ? decodedUser.slice(dotIdx + 1).trim() : '';
    if (!refPart) {
      return {
        ok: false,
        reason: 'Shared Supabase pooler URL is ambiguous: username must include tenant suffix (e.g. postgres.<projectRef>).',
      };
    }
    tenantRef = refPart;
  } else {
    const directMatch = /^db\.([a-z0-9-]+)\.supabase\.co$/.exec(host);
    if (directMatch) {
      tenantRef = directMatch[1];
    }
  }

  const aliasTenant = tenantRef ? `ref=${tenantRef}` : 'ref=none';
  return {
    ok: true,
    value: {
      host,
      port,
      database,
      tenantRef,
      isSharedPooler,
      redactedAlias: `db:${aliasTenant}@${host}:${port}/${database}`,
    },
  };
}

/**
 * Pure Supabase Storage endpoint parser & identity resolver (R6-03 / R6-04).
 * NEVER returns tokens, keys, or query strings.
 */
export function parseSupabaseStorageIdentity(rawUrl: string | null | undefined): ParseResult<SupabaseStorageIdentity> {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: false, reason: 'Supabase URL is missing.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Supabase URL is malformed.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Supabase URL must use https:// or http:// scheme.' };
  }

  const host = parsed.hostname.trim().toLowerCase();
  if (!host) {
    return { ok: false, reason: 'Supabase URL is missing a host.' };
  }

  const supaMatch = /^([a-z0-9-]+)\.supabase\.co$/.exec(host);
  const projectRef = supaMatch ? supaMatch[1] : null;
  const redactedAlias = projectRef ? `storage:ref=${projectRef}` : `storage:host=${host}`;

  return {
    ok: true,
    value: { host, projectRef, redactedAlias },
  };
}

/**
 * Returns true if two database identities refer to the same logical database/tenant.
 */
export function isSameDatabaseIdentity(a: DatabaseTargetIdentity, b: DatabaseTargetIdentity): boolean {
  if (a.tenantRef && b.tenantRef) {
    return a.tenantRef === b.tenantRef && a.database === b.database;
  }
  return a.host === b.host && a.port === b.port && a.database === b.database;
}

/**
 * Returns true if two Supabase storage identities refer to the same project/host.
 */
export function isSameStorageIdentity(a: SupabaseStorageIdentity, b: SupabaseStorageIdentity): boolean {
  if (a.projectRef && b.projectRef) {
    return a.projectRef === b.projectRef;
  }
  return a.host === b.host;
}
