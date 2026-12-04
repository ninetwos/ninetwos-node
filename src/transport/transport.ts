import type { TimeoutPhase } from '../errors.js';

export interface TimeoutOptions {
  /** Time allowed to receive response headers. */
  headersTimeoutMs?: number;
  /** Total time for a non-streaming request, including its body. */
  requestTimeoutMs?: number;
  /** Maximum gap between SSE chunks once a stream has started. */
  streamIdleTimeoutMs?: number;
}

export interface RetryOptions {
  /** Number of retries after the initial attempt. Default 2. */
  maxRetries?: number;
  /** Base delay for exponential backoff. Default 250ms. */
  baseDelayMs?: number;
  /** Maximum backoff delay. Default 5_000ms. */
  maxDelayMs?: number;
  /** Retry safe pre-dispatch connection failures. Default true. */
  retryOnConnection?: boolean;
  /** Retry HTTP 429 responses (server has not dispatched). Default true. */
  retryOn429?: boolean;
  /** Apply full jitter to exponential backoff. Default true. */
  jitter?: boolean;
}

export interface ResolvedRetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryOnConnection: boolean;
  retryOn429: boolean;
  jitter: boolean;
}

export interface TransportRequest {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number | undefined>;
  /** Canonical JSON body; only valid for POST. */
  body?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  accept?: 'json' | 'sse';
  signal?: AbortSignal;
  timeout?: TimeoutOptions;
  retry?: RetryOptions;
}

export interface TransportResponse<T> {
  status: number;
  headers: Headers;
  requestId: string | undefined;
  data: T;
}

export interface TransportStreamState {
  readonly dispatchStarted: boolean;
  readonly userAborted: boolean;
  readonly timedOutPhase: TimeoutPhase | undefined;
}

export interface TransportStreamResponse {
  status: number;
  headers: Headers;
  requestId: string | undefined;
  body: ReadableStream<Uint8Array>;
  state: TransportStreamState;
  cancel(reason?: unknown): Promise<void>;
  dispose(): void;
}

/**
 * Transport boundary shared by CLI, MCP and CI consumers.
 *
 * Implementations own connection management, timeouts, safe pre-dispatch
 * retries and response normalisation. They must never generate an idempotency
 * key, alter usage/charges, or retry a potentially dispatched operation with a
 * new logical identity.
 */
export interface Transport {
  request<T>(request: TransportRequest): Promise<TransportResponse<T>>;
  stream(request: TransportRequest): Promise<TransportStreamResponse>;
}