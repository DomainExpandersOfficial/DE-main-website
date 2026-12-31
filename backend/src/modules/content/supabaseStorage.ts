import type { MediaStorageAdapter, MediaVisibility, PresignedUploadTarget } from './types.js';

export interface SupabaseStorageOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
  publicBucket: string;
  privateBucket: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function encodeStoragePath(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Server-side Supabase Storage adapter (ADR-007, Phase 2I).
 * Keeps public and private buckets strictly separated. Requires the server-only
 * service role / secret key — NEVER expose this key in browser or VITE_* vars.
 */
export function createSupabaseStorageAdapter(options: SupabaseStorageOptions): MediaStorageAdapter {
  const baseUrl = options.supabaseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  const bucketFor = (visibility: MediaVisibility) =>
    visibility === 'PUBLIC' ? options.publicBucket : options.privateBucket;

  const authHeaders = () => ({
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
  });

  return {
    async createPresignedUpload({ storageKey, visibility, mimeType }): Promise<PresignedUploadTarget> {
      const bucket = bucketFor(visibility);
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/upload/sign/${encodeURIComponent(bucket)}/${encodeStoragePath(storageKey)}`,
        {
          method: 'POST',
          headers: {
            ...authHeaders(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ upsert: false }),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      if (!res.ok) {
        throw new Error(`Supabase Storage sign upload failed (${res.status}).`);
      }

      const data = (await res.json()) as { url?: string };
      if (!data.url) {
        throw new Error('Supabase Storage returned no upload URL.');
      }

      const uploadUrl = data.url.startsWith('http')
        ? data.url
        : `${baseUrl}/storage/v1${data.url.startsWith('/') ? '' : '/'}${data.url}`;

      return {
        uploadUrl,
        method: 'PUT',
        headers: { 'Content-Type': mimeType },
        // Supabase signed upload tokens expire after 2 hours.
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      };
    },

    async readObjectForInspection({ storageKey, visibility }) {
      const bucket = bucketFor(visibility);
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${encodeStoragePath(storageKey)}`,
        {
          method: 'GET',
          headers: authHeaders(),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) {
        throw new Error(`Supabase Storage read failed (${res.status}).`);
      }

      const bytes = Buffer.from(await res.arrayBuffer());
      return { bytes, sizeBytes: bytes.length };
    },

    getPublicUrl(storageKey: string): string {
      return `${baseUrl}/storage/v1/object/public/${encodeURIComponent(options.publicBucket)}/${encodeStoragePath(storageKey)}`;
    },

    async createSignedReadUrl({ storageKey, visibility, ttlSeconds }) {
      const bucket = bucketFor(visibility);
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodeStoragePath(storageKey)}`,
        {
          method: 'POST',
          headers: {
            ...authHeaders(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ expiresIn: ttlSeconds }),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      if (!res.ok) {
        throw new Error(`Supabase Storage sign read failed (${res.status}).`);
      }

      const data = (await res.json()) as { signedURL?: string; signedUrl?: string };
      const rel = data.signedURL ?? data.signedUrl;
      if (!rel) {
        throw new Error('Supabase Storage returned no signed URL.');
      }

      const url = rel.startsWith('http')
        ? rel
        : `${baseUrl}/storage/v1${rel.startsWith('/') ? '' : '/'}${rel}`;

      return {
        url,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      };
    },
  };
}
