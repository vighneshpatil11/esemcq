const RAW_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
const API_BASE_URL = RAW_BASE_URL.replace(/\/+$/, '');

export function getApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function generateIdempotencyKey(prefix = 'op'): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'op';
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${safePrefix}_${uuid}`;
}

export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs = 600,
  maxDelayMs = 8000
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(maxDelayMs, exp + jitter);
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.body = body;
  }
}

export interface RetryFetchOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function fetchJsonWithRetry<T>(
  path: string,
  init: RequestInit,
  retryOptions: RetryFetchOptions = {}
): Promise<T> {
  const {
    maxRetries = 3,
    baseDelayMs = 600,
    maxDelayMs = 8000,
    onRetry,
  } = retryOptions;

  const url = getApiUrl(path);
  let attempt = 0;

  while (true) {
    try {
      const resp = await fetch(url, init);
      const body = (await resp.json().catch(() => ({}))) as { error?: string } & T;

      if (resp.ok) {
        return body;
      }

      if (!isRetryableStatus(resp.status) || attempt >= maxRetries) {
        throw new ApiRequestError(
          resp.status,
          body?.error || `Request failed (${resp.status})`,
          body
        );
      }

      attempt += 1;
      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs);
      onRetry?.(attempt, delayMs, `Server returned ${resp.status}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch (err) {
      if (err instanceof ApiRequestError) {
        throw err;
      }
      if (attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs);
      const reason =
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'Offline'
          : 'Network error';
      onRetry?.(attempt, delayMs, reason);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
