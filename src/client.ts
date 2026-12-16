import { randomUUID } from 'node:crypto';
import {
  APIError,
  ConnectionError,
  IdempotencyConflictError,
  InvalidResponseError,
  LocalAbortError,
  NinetwosError,
  OutcomeUnknownError,
  RateLimitError,
  ReconciliationRequiredError,
  RequestCancelledError,
  RequestFailedError,
  RequestInProgressError,
  ResponseInterruptedError,
  TerminalOutcomeError,
  TimeoutError,
  isPreDispatchCode,
  operationReasonForError,
} from './errors.js';
import {
  assertIdempotencyKey,
  canonicalChatRequest,
  payloadDigest,
} from './idempotency/canonical.js';
import {
  Operation,
  type OperationCallOptions,
  type OperationHost,
  type RecoveryCallOptions,
} from './idempotency/operation.js';
import { ChatCompletions } from './resources/chat.js';
import { ModelsResource } from './resources/models.js';
import { AgentsResource } from './resources/agents.js';
import { OperationsResource } from './resources/operations.js';
import type { RequestOptions } from './resources/options.js';
import { RequestsResource } from './resources/requests.js';
import { UsageResource } from './resources/usage.js';
import { ChatCompletionStream } from './streaming/chat-stream.js';
import { FetchTransport } from './transport/fetch-transport.js';
import { resolveRetry, sleep } from './transport/retry.js';
import type {
  ResolvedRetryOptions,
  RetryOptions,
  TimeoutOptions,
  Transport,
  TransportRequest,
} from './transport/transport.js';
import type {
  ChatCompletion,
  ChatCompletionRequest,
  ModelList,
  RequestState,
  UsageList,
  UsageQuery,
} from './types/api.js';
import type { PendingOperation } from './types/operation.js';

const DEFAULT_BASE_URL = 'https://api.ninetwos.com';
const DEFAULT_CHAT_TIMEOUT: Required<TimeoutOptions> = {
  headersTimeoutMs: 600_000,
  requestTimeoutMs: 600_000,
  streamIdleTimeoutMs: 60_000,
};
const DEFAULT_READ_TIMEOUT: Required<TimeoutOptions> = {
  headersTimeoutMs: 30_000,
  requestTimeoutMs: 30_000,
  streamIdleTimeoutMs: 60_000,
};

export interface RecoveryOptions {
  /** Automatic same-key recovery for ambiguous non-streaming outcomes. Default `automatic`. */
  mode?: 'automatic' | 'manual';
  /** Overall recovery deadline. Default 30_000ms. */
  timeoutMs?: number;
  /** Initial status poll interval. Default 250ms. */
  pollIntervalMs?: number;
  /** Maximum status poll interval. Default 2_000ms. */
  maxPollIntervalMs?: number;
}

export interface ResolvedRecoveryOptions {
  mode: 'automatic' | 'manual';
  timeoutMs: number;
  pollIntervalMs: number;
  maxPollIntervalMs: number;
}

export interface NinetwosClientOptions {
  /** Defaults to `NINETWOS_API_KEY`. Never expose this in browser code. */
  apiKey?: string;
  /** Defaults to `NINETWOS_BASE_URL` or `https://api.ninetwos.com`. */
  baseUrl?: string;
  /** Convenience default for non-streaming request and header timeouts. */
  timeoutMs?: number;
  headersTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
  timeout?: TimeoutOptions;
  retry?: RetryOptions;
  recovery?: RecoveryOptions;
  /** Test/advanced hook. Defaults to the global native `fetch`. */
  fetch?: typeof globalThis.fetch;
  userAgent?: string;
}

interface InternalRequest {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: string;
  idempotencyKey?: string;
  accept?: 'json' | 'sse';
  signal?: AbortSignal;
  timeout?: TimeoutOptions;
  retry?: RetryOptions;
}

interface OperationRecord {
  operation: Operation;
  inFlight?: Promise<ChatCompletion>;
  streamInFlight?: Promise<ChatCompletionStream>;
}

function assertNodeRuntime(): void {
  const isNode =
    typeof process !== 'undefined' &&
    typeof process.versions?.node === 'string' &&
    typeof window === 'undefined' &&
    typeof document === 'undefined';
  if (!isNode) {
    throw new Error(
      '@ninetwos-/sdk is a Node.js-only SDK. Refusing to run in a browser-like runtime so customer API keys are not exposed.',
    );
  }
}

function mediaType(contentType: string | null): string {
  return (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

function isJsonContentType(contentType: string | null): boolean {
  return mediaType(contentType) === 'application/json';
}

function isEventStreamContentType(contentType: string | null): boolean {
  return mediaType(contentType) === 'text/event-stream';
}

function isChatCompletion(value: unknown): value is ChatCompletion {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    record.object === 'chat.completion' &&
    typeof record.created === 'number' &&
    typeof record.model === 'string' &&
    Array.isArray(record.choices) &&
    record.usage !== null &&
    typeof record.usage === 'object'
  );
}

function isAmbiguousRecoverable(error: NinetwosError): boolean {
  if (
    error instanceof LocalAbortError ||
    error instanceof IdempotencyConflictError ||
    error instanceof TerminalOutcomeError
  ) {
    return false;
  }
  if (
    error instanceof RequestInProgressError ||
    error instanceof OutcomeUnknownError ||
    error instanceof ResponseInterruptedError ||
    error instanceof InvalidResponseError ||
    error instanceof TimeoutError
  ) {
    return true;
  }
  if (error instanceof ConnectionError) return !error.beforeDispatch;
  if (error instanceof APIError) {
    // 429 is handled by the transport retry policy. A conflict is never
    // retried. Post-admission errors carry X-Request-Id and can be recovered
    // through request status + same-key replay.
    if (error.status === 429) return false;
    if (error.requestId) {
      return (
        error.retryClass !== 'no' &&
        error.retryClass !== 'new_key' &&
        error.retryClass !== 'operator'
      );
    }
    // Without an id, retryable 5xx classes can safely replay the same key to
    // discover whether an execution was established. Availability failures
    // are excluded because they are known pre-dispatch outcomes.
    if (error.retryClass === 'poll_request') return true;
    return (
      error.retryClass === 'same_key_after_delay' &&
      (error.status ?? 0) >= 500 &&
      !isPreDispatchCode(error.code)
    );
  }
  return false;
}

/**
 * Node.js 22+ client for the NineTwo's inference API.
 *
 * All operations share the same transport, idempotency, retry and recovery
 * semantics. Customer API keys are sent only to the configured API origin and
 * are never included in errors, operation state or browser-compatible output.
 */
export class NinetwosClient implements OperationHost {
  readonly models: ModelsResource;
  readonly agents: AgentsResource;
  readonly chat: { completions: ChatCompletions };
  readonly requests: RequestsResource;
  readonly usage: UsageResource;
  readonly operations: OperationsResource;

  private readonly transport: Transport;
  private readonly retry: ResolvedRetryOptions;
  private readonly recovery: ResolvedRecoveryOptions;
  private readonly chatTimeout: Required<TimeoutOptions>;
  private readonly readTimeout: Required<TimeoutOptions>;
  private readonly records = new Map<string, OperationRecord>();

  constructor(options: NinetwosClientOptions = {}) {
    assertNodeRuntime();
    const apiKey = options.apiKey ?? process.env.NINETWOS_API_KEY;
    if (!apiKey) {
      throw new NinetwosError(
        'An API key is required. Pass apiKey or set NINETWOS_API_KEY. Never embed it in browser code.',
        { code: 'missing_api_key' },
      );
    }
    const baseUrl = options.baseUrl ?? process.env.NINETWOS_BASE_URL ?? DEFAULT_BASE_URL;

    const convenienceTimeout = options.timeoutMs;
    this.chatTimeout = {
      headersTimeoutMs:
        options.headersTimeoutMs ??
        options.timeout?.headersTimeoutMs ??
        convenienceTimeout ??
        DEFAULT_CHAT_TIMEOUT.headersTimeoutMs,
      requestTimeoutMs:
        options.timeout?.requestTimeoutMs ??
        convenienceTimeout ??
        DEFAULT_CHAT_TIMEOUT.requestTimeoutMs,
      streamIdleTimeoutMs:
        options.streamIdleTimeoutMs ??
        options.timeout?.streamIdleTimeoutMs ??
        DEFAULT_CHAT_TIMEOUT.streamIdleTimeoutMs,
    };
    this.readTimeout = {
      headersTimeoutMs:
        options.headersTimeoutMs ??
        options.timeout?.headersTimeoutMs ??
        convenienceTimeout ??
        DEFAULT_READ_TIMEOUT.headersTimeoutMs,
      requestTimeoutMs:
        options.timeout?.requestTimeoutMs ??
        convenienceTimeout ??
        DEFAULT_READ_TIMEOUT.requestTimeoutMs,
      streamIdleTimeoutMs:
        options.streamIdleTimeoutMs ??
        options.timeout?.streamIdleTimeoutMs ??
        DEFAULT_READ_TIMEOUT.streamIdleTimeoutMs,
    };
    this.retry = resolveRetry(options.retry);
    this.recovery = {
      mode: options.recovery?.mode ?? 'automatic',
      timeoutMs: options.recovery?.timeoutMs ?? 30_000,
      pollIntervalMs: options.recovery?.pollIntervalMs ?? 250,
      maxPollIntervalMs: options.recovery?.maxPollIntervalMs ?? 2_000,
    };
    this.transport = new FetchTransport({
      baseUrl,
      apiKey,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      timeout: this.chatTimeout,
      retry: this.retry,
      ...(options.userAgent ? { userAgent: options.userAgent } : {}),
    });

    this.models = new ModelsResource(this);
    this.agents = new AgentsResource(this);
    this.chat = { completions: new ChatCompletions(this) };
    this.requests = new RequestsResource(this);
    this.usage = new UsageResource(this);
    this.operations = new OperationsResource(this);
  }

  /** @internal Shared by resource classes; not part of the stable public API. */
  async _request<T>(input: InternalRequest): Promise<T> {
    const request: TransportRequest = {
      method: input.method,
      path: input.path,
      accept: input.accept ?? 'json',
      timeout: input.timeout ?? (input.method === 'GET' ? this.readTimeout : this.chatTimeout),
      retry: input.retry ?? this.retry,
      ...(input.query ? { query: input.query } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    };
    const response = await this.transport.request<T>(request);
    return response.data;
  }

  /** @internal */
  _createOperation(
    params: ChatCompletionRequest,
    options?: { idempotencyKey?: string },
  ): Operation {
    const { canonicalPayload, payloadDigest: digest, request } = canonicalChatRequest(params);
    const idempotencyKey = options?.idempotencyKey ?? randomUUID();
    assertIdempotencyKey(idempotencyKey);
    const existing = this.records.get(idempotencyKey);
    if (existing) {
      if (existing.operation.payloadDigest !== digest) {
        throw new IdempotencyConflictError(
          'This idempotency key was already used with a different canonical payload.',
          {
            code: 'idempotency_conflict',
            idempotencyKey,
            existingPayloadDigest: existing.operation.payloadDigest,
            attemptedPayloadDigest: digest,
            operation: existing.operation.toJSON(),
          },
        );
      }
      return existing.operation;
    }
    const operation = new Operation({
      host: this,
      request,
      idempotencyKey,
      canonicalPayload,
      payloadDigest: digest,
    });
    this.records.set(idempotencyKey, { operation });
    return operation;
  }

  /** @internal */
  _getOperation(idempotencyKey: string): Operation | undefined {
    return this.records.get(idempotencyKey)?.operation;
  }

  /** @internal */
  _listOperations(): Operation[] {
    return [...this.records.values()].map((record) => record.operation);
  }

  /** @internal */
  _restoreOperation(state: PendingOperation): Operation {
    if (state.version !== 1) throw new TypeError('Unsupported pending operation version.');
    assertIdempotencyKey(state.idempotencyKey);
    const digest = payloadDigest(state.canonicalPayload);
    if (digest !== state.payloadDigest) {
      throw new IdempotencyConflictError(
        'Pending operation payload digest does not match its canonical payload.',
        {
          code: 'idempotency_conflict',
          idempotencyKey: state.idempotencyKey,
          existingPayloadDigest: state.payloadDigest,
          attemptedPayloadDigest: digest,
        },
      );
    }
    const existing = this.records.get(state.idempotencyKey);
    if (existing) {
      if (existing.operation.payloadDigest !== digest) {
        throw new IdempotencyConflictError(
          'This idempotency key was already used with a different canonical payload.',
          {
            code: 'idempotency_conflict',
            idempotencyKey: state.idempotencyKey,
            existingPayloadDigest: existing.operation.payloadDigest,
            attemptedPayloadDigest: digest,
            operation: existing.operation.toJSON(),
          },
        );
      }
      return existing.operation;
    }
    const operation = new Operation({
      host: this,
      idempotencyKey: state.idempotencyKey,
      canonicalPayload: state.canonicalPayload,
      payloadDigest: state.payloadDigest,
      id: state.id,
      createdAt: state.createdAt,
      ...(state.requestId !== undefined ? { requestId: state.requestId } : {}),
      reason: state.reason,
      ...(state.lastStatus !== undefined ? { lastStatus: state.lastStatus } : {}),
    });
    this.records.set(state.idempotencyKey, { operation });
    return operation;
  }

  /** @internal */
  _executeOperation(
    operation: Operation,
    options?: OperationCallOptions,
  ): Promise<ChatCompletion> {
    const record = this.records.get(operation.idempotencyKey);
    if (!record) {
      return Promise.reject(new TypeError('Operation is not registered with this client.'));
    }
    if (record.inFlight) return record.inFlight;
    const promise = this.performOperation(operation, options, false).finally(() => {
      record.inFlight = undefined;
    });
    record.inFlight = promise;
    return promise;
  }

  /** @internal */
  async _streamOperation(
    operation: Operation,
    options?: OperationCallOptions,
  ): Promise<ChatCompletionStream> {
    const record = this.records.get(operation.idempotencyKey);
    if (!record) throw new TypeError('Operation is not registered with this client.');
    if (record.streamInFlight) return record.streamInFlight;
    const promise = (async () => {
      try {
        const response = await this.transport.stream({
          method: 'POST',
          path: '/v1/chat/completions',
          body: operation.canonicalPayload,
          idempotencyKey: operation.idempotencyKey,
          accept: 'sse',
          timeout: this.chatTimeout,
          retry: this.retry,
          ...(options?.signal ? { signal: options.signal } : {}),
        });
        const contentType = response.headers.get('content-type');
        if (isJsonContentType(contentType)) {
          // A same-key retry of an already-settled streaming request is
          // replayed by the server as a normal JSON chat completion. Surface
          // it as a completed replay; do not feed JSON to the SSE parser and
          // do not issue another request.
          let text: string;
          try {
            text = await new Response(response.body).text();
          } catch (error) {
            throw new ResponseInterruptedError('The JSON replay body was interrupted.', {
              code: 'response_interrupted',
              cause: error,
              requestId: response.requestId,
              status: response.status,
              headers: response.headers,
            });
          } finally {
            response.dispose();
          }
          let payload: unknown;
          try {
            payload = JSON.parse(text);
          } catch (error) {
            throw new InvalidResponseError('The JSON replay was not valid JSON.', {
              code: 'invalid_response',
              cause: error,
              requestId: response.requestId,
              status: response.status,
              headers: response.headers,
              body: text,
            });
          }
          if (!isChatCompletion(payload)) {
            throw new InvalidResponseError('The JSON replay was not a chat completion.', {
              code: 'invalid_response',
              requestId: response.requestId,
              status: response.status,
              headers: response.headers,
              body: payload,
            });
          }
          operation.requestId = response.requestId ?? payload.id;
          operation.lastStatus = 'completed';
          return new ChatCompletionStream({
            mode: 'replay',
            completion: payload,
            requestId: operation.requestId,
            operation,
            contentType: contentType ?? 'application/json',
          });
        }
        if (!isEventStreamContentType(contentType)) {
          await response.cancel('unsupported streaming content type').catch(() => undefined);
          throw new InvalidResponseError(
            `Expected text/event-stream or application/json but received ${
              contentType ?? 'no Content-Type'
            }.`,
            {
              code: 'invalid_response',
              requestId: response.requestId,
              status: response.status,
              headers: response.headers,
            },
          );
        }
        operation.requestId = response.requestId ?? operation.requestId;
        return new ChatCompletionStream({
          body: response.body,
          requestId: response.requestId,
          operation,
          transportState: response.state,
          idleTimeoutMs: this.chatTimeout.streamIdleTimeoutMs,
          signal: options?.signal,
          dispose: response.dispose,
          cancelTransport: response.cancel,
        });
      } catch (error) {
        throw this.attachOperation(operation, error);
      }
    })();
    record.streamInFlight = promise;
    try {
      return await promise;
    } catch (error) {
      record.streamInFlight = undefined;
      throw error;
    }
  }

  /** @internal */
  async _replayOperation(
    operation: Operation,
    options?: OperationCallOptions,
  ): Promise<ChatCompletion> {
    return this.performOperation(operation, options, true);
  }

  private async performOperation(
    operation: Operation,
    options: OperationCallOptions | undefined,
    replay: boolean,
  ): Promise<ChatCompletion> {
    try {
      const response = await this.transport.request<ChatCompletion>({
        method: 'POST',
        path: '/v1/chat/completions',
        body: operation.canonicalPayload,
        idempotencyKey: operation.idempotencyKey,
        accept: 'json',
        timeout: this.chatTimeout,
        retry: this.retry,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      operation.requestId = response.requestId ?? response.data.id;
      operation.lastStatus = 'completed';
      return response.data;
    } catch (error) {
      const normalized = this.attachOperation(operation, error);
      if (replay) throw normalized;
      if (this.recovery.mode === 'automatic' && isAmbiguousRecoverable(normalized)) {
        return this.recoverOperation(operation, {
          ...(options?.signal ? { signal: options.signal } : {}),
          timeoutMs: this.recovery.timeoutMs,
          pollIntervalMs: this.recovery.pollIntervalMs,
        });
      }
      throw normalized;
    }
  }

  private attachOperation(operation: Operation, error: unknown): NinetwosError {
    const normalized =
      error instanceof NinetwosError
        ? error
        : new NinetwosError(error instanceof Error ? error.message : 'Unknown SDK error.', {
            code: 'unknown_error',
            cause: error,
          });
    if (normalized.requestId) operation.requestId = normalized.requestId;
    operation.reason = operationReasonForError(normalized);
    normalized.operation = operation.toJSON();
    return normalized;
  }

  /** @internal */
  async _recoverOperation(
    operation: Operation,
    options?: RecoveryCallOptions,
  ): Promise<ChatCompletion> {
    return this.recoverOperation(operation, options);
  }

  private async recoverOperation(
    operation: Operation,
    options?: RecoveryCallOptions,
  ): Promise<ChatCompletion> {
    const timeoutMs = options?.timeoutMs ?? this.recovery.timeoutMs;
    const deadline = Date.now() + timeoutMs;
    let pollInterval = options?.pollIntervalMs ?? this.recovery.pollIntervalMs;
    const maxPoll = this.recovery.maxPollIntervalMs;
    let lastError: NinetwosError | undefined;

    while (Date.now() <= deadline) {
      if (options?.signal?.aborted) {
        throw new LocalAbortError('Recovery was aborted locally.', {
          code: 'aborted',
          requestId: operation.requestId,
          serverMayHaveExecuted: true,
          operation: operation.toJSON(),
        });
      }

      if (operation.requestId) {
        let state: RequestState;
        try {
          state = await this.requests.retrieve(operation.requestId, {
            ...(options?.signal ? { signal: options.signal } : {}),
          });
        } catch (error) {
          if (error instanceof LocalAbortError) throw error;
          const normalized = error instanceof NinetwosError ? error : undefined;
          if (normalized && normalized.status !== undefined && normalized.status < 500 && normalized.status !== 404) {
            throw normalized;
          }
          lastError = normalized;
          await this.recoveryWait(pollInterval, deadline, operation, options?.signal);
          pollInterval = Math.min(maxPoll, Math.max(pollInterval + 50, pollInterval * 2));
          continue;
        }

        operation.lastStatus = state.status;
        if (state.status === 'completed') {
          try {
            return await this.performReplayForRecovery(operation, options?.signal);
          } catch (error) {
            const normalized = this.attachOperation(operation, error);
            lastError = normalized;
            if (
              normalized instanceof RequestInProgressError ||
              normalized instanceof OutcomeUnknownError ||
              normalized instanceof ResponseInterruptedError ||
              normalized instanceof InvalidResponseError ||
              normalized instanceof TimeoutError ||
              (normalized instanceof ConnectionError && !normalized.beforeDispatch) ||
              (normalized instanceof APIError &&
                (normalized.status ?? 0) >= 500 &&
                !isPreDispatchCode(normalized.code))
            ) {
              await this.recoveryWait(pollInterval, deadline, operation, options?.signal);
              pollInterval = Math.min(maxPoll, Math.max(pollInterval + 50, pollInterval * 2));
              continue;
            }
            throw normalized;
          }
        }
        if (state.status === 'failed') {
          throw new RequestFailedError(state.status_detail, {
            code: 'request_failed',
            requestId: operation.requestId,
            request: state,
            operation: operation.toJSON(),
          });
        }
        if (state.status === 'cancelled') {
          throw new RequestCancelledError(state.status_detail, {
            code: 'request_cancelled',
            requestId: operation.requestId,
            request: state,
            operation: operation.toJSON(),
          });
        }
        if (state.status === 'requires_review') {
          throw new ReconciliationRequiredError(state.status_detail, {
            code: 'reconciliation_required',
            requestId: operation.requestId,
            request: state,
            operation: operation.toJSON(),
          });
        }
      } else {
        try {
          return await this.performReplayForRecovery(operation, options?.signal);
        } catch (error) {
          const normalized = this.attachOperation(operation, error);
          lastError = normalized;
          if (normalized instanceof LocalAbortError || normalized instanceof IdempotencyConflictError) {
            throw normalized;
          }
          if (normalized instanceof RateLimitError) {
            await this.recoveryWait(
              normalized.retryAfterMs ?? pollInterval,
              deadline,
              operation,
              options?.signal,
            );
            continue;
          }
          if (
            normalized instanceof RequestInProgressError ||
            normalized instanceof OutcomeUnknownError ||
            normalized instanceof ResponseInterruptedError ||
            normalized instanceof InvalidResponseError ||
            normalized instanceof TimeoutError ||
            normalized instanceof ConnectionError ||
            (normalized instanceof APIError &&
              (normalized.status ?? 0) >= 500 &&
              !isPreDispatchCode(normalized.code))
          ) {
            await this.recoveryWait(pollInterval, deadline, operation, options?.signal);
            pollInterval = Math.min(maxPoll, Math.max(pollInterval + 50, pollInterval * 2));
            continue;
          }
          throw normalized;
        }
      }

      await this.recoveryWait(pollInterval, deadline, operation, options?.signal);
      pollInterval = Math.min(maxPoll, Math.max(pollInterval + 50, pollInterval * 2));
    }

    if (operation.lastStatus === 'queued' || operation.lastStatus === 'processing') {
      throw new RequestInProgressError('The operation is still executing after the recovery deadline.', {
        code: 'execution_in_progress',
        requestId: operation.requestId,
        operation: operation.toJSON(),
        cause: lastError,
      });
    }
    throw new OutcomeUnknownError('The operation outcome is still unresolved.', {
      code: 'inference_outcome_unknown',
      requestId: operation.requestId,
      operation: operation.toJSON(),
      cause: lastError,
    });
  }

  private async performReplayForRecovery(
    operation: Operation,
    signal: AbortSignal | undefined,
  ): Promise<ChatCompletion> {
    return this.performOperation(operation, signal ? { signal } : undefined, true);
  }

  private async recoveryWait(
    ms: number,
    deadline: number,
    operation: Operation,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    try {
      await sleep(Math.min(ms, remaining), signal);
    } catch (cause) {
      throw new LocalAbortError('Recovery was aborted locally.', {
        code: 'aborted',
        cause,
        requestId: operation.requestId,
        serverMayHaveExecuted: true,
        operation: operation.toJSON(),
      });
    }
  }
}

export type { ModelList, RequestState, UsageList, UsageQuery };
export type { RequestOptions };