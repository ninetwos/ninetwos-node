import {
  APIError,
  ConnectionError,
  InvalidResponseError,
  LocalAbortError,
  RateLimitError,
  ResponseInterruptedError,
  TimeoutError,
} from '../errors.js';
import type { ResolvedRetryOptions, RetryOptions } from './transport.js';

export const DEFAULT_RETRY: ResolvedRetryOptions = {
  maxRetries: 2,
  baseDelayMs: 250,
  maxDelayMs: 5_000,
  retryOnConnection: true,
  retryOn429: true,
  jitter: true,
};

export function resolveRetry(options?: RetryOptions): ResolvedRetryOptions {
  return {
    maxRetries: options?.maxRetries ?? DEFAULT_RETRY.maxRetries,
    baseDelayMs: options?.baseDelayMs ?? DEFAULT_RETRY.baseDelayMs,
    maxDelayMs: options?.maxDelayMs ?? DEFAULT_RETRY.maxDelayMs,
    retryOnConnection: options?.retryOnConnection ?? DEFAULT_RETRY.retryOnConnection,
    retryOn429: options?.retryOn429 ?? DEFAULT_RETRY.retryOn429,
    jitter: options?.jitter ?? DEFAULT_RETRY.jitter,
  };
}

/**
 * Only failures that are known to precede server dispatch are retried for
 * non-idempotent-looking POSTs. All inference POSTs carry an idempotency key,
 * but the server may already have reserved/dispatched when a connection drops.
 */
export function shouldRetryHttp(
  error: APIError,
  method: 'GET' | 'POST',
  retry: ResolvedRetryOptions,
  attempt: number,
): boolean {
  if (attempt >= retry.maxRetries) return false;
  if (error instanceof RateLimitError) return retry.retryOn429;
  if (method === 'GET') {
    const status = error.status;
    return status === 408 || status === 429 || status === 502 || status === 503 || status === 504;
  }
  // A POST is never blindly retried on a 5xx: the request may have dispatched.
  return false;
}

export function shouldRetryTransport(
  error: unknown,
  method: 'GET' | 'POST',
  retry: ResolvedRetryOptions,
  attempt: number,
): boolean {
  if (attempt >= retry.maxRetries) return false;
  if (error instanceof LocalAbortError) return false;
  if (error instanceof ConnectionError) {
    return retry.retryOnConnection && error.beforeDispatch;
  }
  if (
    method === 'GET' &&
    (error instanceof TimeoutError ||
      error instanceof ResponseInterruptedError ||
      error instanceof InvalidResponseError)
  ) {
    return true;
  }
  return false;
}

export function retryDelayMs(
  attempt: number,
  retry: ResolvedRetryOptions,
  retryAfterMs?: number,
): number {
  if (retryAfterMs !== undefined) return retryAfterMs;
  const exponential = Math.min(retry.maxDelayMs, retry.baseDelayMs * 2 ** attempt);
  if (!retry.jitter) return exponential;
  return Math.floor(exponential / 2 + Math.random() * (exponential / 2));
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
/** Sleep between retries, translating a caller abort into a typed error. */
export async function sleepForRetry(
  ms: number,
  signal: AbortSignal | undefined,
  serverMayHaveExecuted: boolean,
): Promise<void> {
  try {
    await sleep(ms, signal);
  } catch (cause) {
    throw new LocalAbortError('The request was aborted locally during retry backoff.', {
      code: 'aborted',
      cause,
      serverMayHaveExecuted,
    });
  }
}
