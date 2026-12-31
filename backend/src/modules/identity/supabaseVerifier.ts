import type { ExternalAuthVerifier, VerifiedExternalIdentity } from './types.js';

export interface SupabaseVerifierOptions {
  supabaseUrl: string;
  supabaseAnonKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface SupabaseUserResponse {
  id?: string;
  email?: string;
  user_metadata?: { full_name?: string; name?: string };
  factors?: { status?: string }[];
}

function extractAalFromJwt(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as { aal?: unknown };
    return typeof payload.aal === 'string' ? payload.aal : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Supabase Auth access token server-side against GET /auth/v1/user (ADR-006).
 * Only trusts the token's `aal` claim AFTER Supabase confirms the token is valid and active.
 * Fails closed (returns null) on invalid tokens, network failures, or timeouts.
 */
export function createSupabaseAuthVerifier(options: SupabaseVerifierOptions): ExternalAuthVerifier {
  const baseUrl = options.supabaseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;

  return {
    async verifyToken(token: string): Promise<VerifiedExternalIdentity | null> {
      try {
        const res = await fetchFn(`${baseUrl}/auth/v1/user`, {
          method: 'GET',
          headers: {
            apikey: options.supabaseAnonKey,
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!res.ok) return null;
        const data = (await res.json()) as SupabaseUserResponse;
        if (!data.id || !data.email) return null;

        const aal = extractAalFromJwt(token);
        const hasVerifiedFactor = Array.isArray(data.factors)
          ? data.factors.some((f) => f.status === 'verified')
          : false;

        return {
          sub: data.id,
          email: data.email.trim().toLowerCase(),
          displayName: data.user_metadata?.full_name ?? data.user_metadata?.name,
          mfaVerified: aal === 'aal2' || hasVerifiedFactor,
        };
      } catch {
        return null;
      }
    },
  };
}
