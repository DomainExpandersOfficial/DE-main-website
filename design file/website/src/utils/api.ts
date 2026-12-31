export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    requestId: string;
    fieldErrors?: Record<string, string[]>;
  };
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId?: string;
  public readonly fieldErrors?: Record<string, string[]>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    fieldErrors?: Record<string, string[]>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.fieldErrors = fieldErrors;
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Safe automatic retries apply only to GET requests (or writes with idempotencyKey). */
  retries?: number;
  idempotencyKey?: string;
}

const API_BASE = '/api/v1';
const STATE_CHANGING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const prefix = `${encodeURIComponent(name)}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

function canRetry(method: string, idempotencyKey?: string): boolean {
  return method === 'GET' || Boolean(idempotencyKey);
}

/**
 * Shared typed fetch helper for /api/v1 requests.
 * Sends HTTP-only cookies, attaches CSRF header on mutations, enforces timeout/cancellation,
 * and invokes the registered handler on 401 so callers can preserve unsaved edits in memory.
 */
export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const timeoutMs = options.timeoutMs ?? 12000;
  const maxRetries = canRetry(method, options.idempotencyKey) ? (options.retries ?? 0) : 0;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }
  if (STATE_CHANGING.has(method)) {
    const csrf = readCookie('de_csrf');
    if (csrf) headers['x-csrf-token'] = csrf;
  }

  let attempt = 0;
  while (true) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const response = await fetch(`${API_BASE}${path}`, {
        method,
        headers,
        credentials: 'include',
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      });

      if (response.ok) {
        if (response.status === 204) return undefined as T;
        return (await response.json()) as T;
      }

      let parsed: ApiErrorPayload | null = null;
      try {
        parsed = (await response.json()) as ApiErrorPayload;
      } catch {
        parsed = null;
      }

      const apiErr = new ApiError(
        response.status,
        parsed?.error?.code ?? 'HTTP_ERROR',
        parsed?.error?.message ?? `Request failed (${response.status}).`,
        parsed?.error?.requestId,
        parsed?.error?.fieldErrors
      );

      if (response.status === 401 && unauthorizedHandler && path !== '/auth/session') {
        unauthorizedHandler();
      }

      if (response.status >= 500 && attempt < maxRetries) {
        attempt += 1;
        await new Promise((r) => window.setTimeout(r, 250 * 2 ** (attempt - 1)));
        continue;
      }

      throw apiErr;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (options.signal?.aborted) throw err;
      if (attempt < maxRetries) {
        attempt += 1;
        await new Promise((r) => window.setTimeout(r, 250 * 2 ** (attempt - 1)));
        continue;
      }
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        err instanceof Error && err.name === 'AbortError'
          ? 'The request timed out. Please try again.'
          : 'Unable to reach the server. Check your connection and retry.'
      );
    } finally {
      window.clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
