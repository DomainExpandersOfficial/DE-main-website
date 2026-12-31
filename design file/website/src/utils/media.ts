import { apiRequest } from './api';

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

interface CreateMediaResponse {
  mediaId: string;
  status: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  uploadTarget: {
    url: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresAt: string;
  };
}

interface FinalizeMediaResponse {
  mediaId: string;
  status: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  url: string | null;
}

const resolvedUrlCache = new Map<string, string>();

export function validateImageFile(file: File): string | null {
  if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
    return 'Only JPEG, PNG, or WebP images are supported.';
  }
  if (file.size <= 0) {
    return 'Selected file is empty.';
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return 'Image must be 10 MB or smaller.';
  }
  return null;
}

/**
 * Full Phase A2 upload flow (BUG-04):
 * 1. POST /api/v1/admin/media -> presigned upload target
 * 2. Separate PUT to storage URL with credentials: 'omit' (NO site cookies/CSRF sent!)
 * 3. POST /api/v1/admin/media/{id}/finalize -> magic-byte + dimension verification
 * Returns durable { mediaId, url } — never stores the temporary upload URL.
 */
export async function uploadPublicImage(
  file: File,
  ownerType: 'team' | 'projects',
  ownerId: string,
  signal?: AbortSignal
): Promise<{ mediaId: string; url: string; width: number | null; height: number | null }> {
  const errMsg = validateImageFile(file);
  if (errMsg) throw new Error(errMsg);

  const created = await apiRequest<CreateMediaResponse>('/admin/media', {
    method: 'POST',
    body: {
      visibility: 'PUBLIC',
      mimeType: file.type,
      sizeBytes: file.size,
      filename: file.name,
      ownerType,
      ownerId,
    },
    signal,
  });

  const uploadRes = await fetch(created.uploadTarget.url, {
    method: created.uploadTarget.method,
    headers: created.uploadTarget.headers,
    credentials: 'omit',
    body: file,
    signal,
  });

  if (!uploadRes.ok) {
    throw new Error(`Image upload failed (${uploadRes.status}). Your previous image is unchanged.`);
  }

  const finalized = await apiRequest<FinalizeMediaResponse>(
    `/admin/media/${encodeURIComponent(created.mediaId)}/finalize`,
    { method: 'POST', signal }
  );

  if (!finalized.url) {
    throw new Error('Server did not return a public image URL after finalization.');
  }

  resolvedUrlCache.set(finalized.mediaId, finalized.url);
  return {
    mediaId: finalized.mediaId,
    url: finalized.url,
    width: finalized.width,
    height: finalized.height,
  };
}

/**
 * Resolves a durable mediaId into a display URL via GET /api/v1/media/{id}/url.
 */
export async function resolveMediaDisplayUrl(mediaId: string): Promise<string | undefined> {
  const cached = resolvedUrlCache.get(mediaId);
  if (cached) return cached;
  try {
    const res = await apiRequest<{ url: string; expiresAt: string | null }>(
      `/media/${encodeURIComponent(mediaId)}/url`,
      { timeoutMs: 5000, retries: 1 }
    );
    if (res.url && !res.expiresAt) {
      resolvedUrlCache.set(mediaId, res.url);
    }
    return res.url;
  } catch {
    return undefined;
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function sha256BlobHex(blob: Blob): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
