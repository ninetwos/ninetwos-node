import type { RetryOptions, TimeoutOptions } from '../transport/transport.js';

export interface RequestOptions {
  signal?: AbortSignal;
  timeout?: TimeoutOptions;
  retry?: RetryOptions;
}

export interface OperationRequestOptions extends RequestOptions {
  /** Stable idempotency key for one logical operation (1-200 characters). */
  idempotencyKey?: string;
}