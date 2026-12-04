import { randomUUID } from 'node:crypto';
import type { ChatCompletion, ChatCompletionRequest, RequestLifecycleStatus } from '../types/api.js';
import type { OperationIdentity, OperationReason, PendingOperation } from '../types/operation.js';
import type { ChatCompletionStream } from '../streaming/chat-stream.js';

export interface OperationCallOptions {
  signal?: AbortSignal;
}

export interface RecoveryCallOptions extends OperationCallOptions {
  /** Overall recovery deadline. Default comes from the client recovery policy. */
  timeoutMs?: number;
  /** Initial status poll interval. */
  pollIntervalMs?: number;
}

export interface OperationHost {
  _executeOperation(operation: Operation, options?: OperationCallOptions): Promise<ChatCompletion>;
  _streamOperation(
    operation: Operation,
    options?: OperationCallOptions,
  ): Promise<ChatCompletionStream>;
  _replayOperation(operation: Operation, options?: OperationCallOptions): Promise<ChatCompletion>;
  _recoverOperation(
    operation: Operation,
    options?: RecoveryCallOptions,
  ): Promise<ChatCompletion>;
}

export interface OperationInit {
  host: OperationHost;
  idempotencyKey: string;
  canonicalPayload: string;
  payloadDigest: string;
  request?: ChatCompletionRequest;
  id?: string;
  createdAt?: string;
  requestId?: string;
  reason?: OperationReason;
  lastStatus?: RequestLifecycleStatus;
}

/**
 * One logical inference operation.
 *
 * The idempotency key and canonical payload are immutable for the lifetime of
 * the operation. Retries, replays and recovery all reuse this identity; a new
 * key is never generated implicitly after dispatch may have occurred.
 */
export class Operation implements OperationIdentity {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly canonicalPayload: string;
  readonly payloadDigest: string;
  readonly createdAt: string;
  readonly request: ChatCompletionRequest | undefined;
  requestId: string | undefined;
  reason: OperationReason;
  lastStatus: RequestLifecycleStatus | undefined;
  private readonly host: OperationHost;

  constructor(init: OperationInit) {
    this.host = init.host;
    this.id = init.id ?? randomUUID();
    this.idempotencyKey = init.idempotencyKey;
    this.canonicalPayload = init.canonicalPayload;
    this.payloadDigest = init.payloadDigest;
    this.request = init.request;
    this.createdAt = init.createdAt ?? new Date().toISOString();
    this.requestId = init.requestId;
    this.reason = init.reason ?? 'manual';
    this.lastStatus = init.lastStatus;
  }

  /** Execute this logical operation, coalescing concurrent identical calls. */
  execute(options?: OperationCallOptions): Promise<ChatCompletion> {
    return this.host._executeOperation(this, options);
  }

  /** Start a streaming execution of this logical operation. */
  stream(options?: OperationCallOptions): Promise<ChatCompletionStream> {
    return this.host._streamOperation(this, options);
  }

  /**
   * Replay the same canonical payload and idempotency key.
   *
   * A settled server operation returns its stored response. An unfinished
   * operation returns 409/execution_in_progress, which the SDK surfaces as a
   * recoverable in-progress state rather than dispatching new work.
   */
  replay(options?: OperationCallOptions): Promise<ChatCompletion> {
    return this.host._replayOperation(this, options);
  }

  /**
   * Recover an ambiguous/interrupted operation using the authoritative request
   * status endpoint and same-key replay. Never creates a new logical operation.
   */
  recover(options?: RecoveryCallOptions): Promise<ChatCompletion> {
    return this.host._recoverOperation(this, options);
  }

  toJSON(): PendingOperation {
    return {
      version: 1,
      id: this.id,
      idempotencyKey: this.idempotencyKey,
      canonicalPayload: this.canonicalPayload,
      payloadDigest: this.payloadDigest,
      ...(this.requestId !== undefined ? { requestId: this.requestId } : {}),
      createdAt: this.createdAt,
      reason: this.reason,
      ...(this.lastStatus !== undefined ? { lastStatus: this.lastStatus } : {}),
    };
  }
}