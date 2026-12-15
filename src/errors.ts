import type { PendingOperation, OperationReason } from './types/operation.js';
import type { RequestLifecycleStatus, RequestState } from './types/api.js';

export type RetryClass =
  | 'no'
  | 'same_key'
  | 'same_key_after_delay'
  | 'new_key'
  | 'poll_request'
  | 'operator';

export interface NinetwosErrorOptions {
  code: string;
  status?: number;
  requestId?: string;
  headers?: Headers;
  body?: unknown;
  /** Optional structured details from the coded error envelope. */
  details?: Record<string, unknown>;
  cause?: unknown;
  retryable?: boolean;
  /** True when the request may have reached the server and its outcome is unknown. */
  ambiguous?: boolean;
  operation?: PendingOperation;
}

/** Base class for every SDK error. */
export class NinetwosError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  readonly requestId: string | undefined;
  readonly headers: Headers | undefined;
  readonly body: unknown;
  readonly details: Record<string, unknown> | undefined;
  readonly retryable: boolean;
  readonly ambiguous: boolean;
  operation: PendingOperation | undefined;

  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.status = options.status;
    this.requestId = options.requestId;
    this.headers = options.headers;
    this.body = options.body;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
    this.ambiguous = options.ambiguous ?? false;
    this.operation = options.operation;
  }

  /** Serializable recovery state when this error relates to a logical operation. */
  get recovery(): PendingOperation | undefined {
    return this.operation;
  }

  withOperation(operation: PendingOperation): this {
    this.operation = operation;
    return this;
  }
}

/** HTTP 4xx/5xx response from the API. */
export class APIError extends NinetwosError {
  /** Retry guidance from the qualified public error catalogue. */
  readonly retryClass: RetryClass | undefined;

  constructor(message: string, options: NinetwosErrorOptions & { retryClass?: RetryClass }) {
    super(message, options);
    this.retryClass = options.retryClass ?? retryClassForCode(options.code);
  }
}

export class InvalidRequestError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'invalid_request' });
  }
}

export class AuthenticationError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'invalid_key' });
  }
}

export class PermissionError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'permission_denied' });
  }
}

export class NotFoundError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'not_found' });
  }
}

export class InsufficientFundsError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'insufficient_funds' });
  }
}

export class RateLimitError extends APIError {
  readonly retryAfterMs: number | undefined;

  constructor(message: string, options: NinetwosErrorOptions & { retryAfterMs?: number }) {
    super(message, { ...options, code: options.code || 'rate_limit_exceeded', retryable: true });
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** Released/rejected terminal execution; a new logical key is required. */
export class TerminalOutcomeError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, {
      ...options,
      code: options.code || 'terminal_outcome',
      retryable: false,
      ambiguous: false,
    });
  }
}

export class ServiceUnavailableError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'service_unavailable' });
  }
}

export class InternalServerError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, { ...options, code: options.code || 'internal_error', ambiguous: true });
  }
}

/** Same idempotency key was used with a different canonical payload. */
export class IdempotencyConflictError extends APIError {
  readonly idempotencyKey: string | undefined;
  readonly existingPayloadDigest: string | undefined;
  readonly attemptedPayloadDigest: string | undefined;

  constructor(
    message: string,
    options: NinetwosErrorOptions & {
      idempotencyKey?: string;
      existingPayloadDigest?: string;
      attemptedPayloadDigest?: string;
    },
  ) {
    super(message, { ...options, code: options.code || 'idempotency_conflict' });
    this.idempotencyKey = options.idempotencyKey;
    this.existingPayloadDigest = options.existingPayloadDigest;
    this.attemptedPayloadDigest = options.attemptedPayloadDigest;
  }
}

/** The same logical operation is already executing on the server. */
export class RequestInProgressError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, {
      ...options,
      code: options.code || 'execution_in_progress',
      retryable: true,
      ambiguous: true,
    });
  }
}

/** The server accepted the request but the outcome must be reconciled. */
export class OutcomeUnknownError extends APIError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, {
      ...options,
      code: options.code || 'inference_outcome_unknown',
      retryable: true,
      ambiguous: true,
    });
  }
}

/** A request reached a terminal failed state. */
export class RequestFailedError extends NinetwosError {
  readonly request: RequestState | undefined;

  constructor(message: string, options: NinetwosErrorOptions & { request?: RequestState }) {
    super(message, { ...options, code: options.code || 'request_failed' });
    this.request = options.request;
  }
}

/** A request was cancelled; the server reports whether any usage was settled. */
export class RequestCancelledError extends NinetwosError {
  readonly request: RequestState | undefined;

  constructor(message: string, options: NinetwosErrorOptions & { request?: RequestState }) {
    super(message, { ...options, code: options.code || 'request_cancelled' });
    this.request = options.request;
  }
}

/** The server has not reached a terminal state; do not retry blindly. */
export class ReconciliationRequiredError extends NinetwosError {
  readonly request: RequestState | undefined;

  constructor(message: string, options: NinetwosErrorOptions & { request?: RequestState }) {
    super(message, {
      ...options,
      code: options.code || 'reconciliation_required',
      retryable: false,
      ambiguous: true,
    });
    this.request = options.request;
  }
}

/** Connection-level failure before an HTTP response was received. */
export class ConnectionError extends NinetwosError {
  /**
   * True only when the failure happened before a connection/request could have
   * been dispatched (DNS, connection refused, unreachable network). Such
   * failures are safe to retry for idempotent operations.
   */
  readonly beforeDispatch: boolean;

  constructor(
    message: string,
    options: NinetwosErrorOptions & { beforeDispatch: boolean },
  ) {
    super(message, {
      ...options,
      code: options.code || 'connection_error',
      retryable: options.beforeDispatch,
      ambiguous: !options.beforeDispatch,
    });
    this.beforeDispatch = options.beforeDispatch;
  }
}

export type TimeoutPhase = 'headers' | 'body' | 'total' | 'stream-idle';

/** A configured client timeout elapsed. */
export class TimeoutError extends NinetwosError {
  readonly phase: TimeoutPhase;

  constructor(message: string, options: NinetwosErrorOptions & { phase: TimeoutPhase }) {
    super(message, {
      ...options,
      code: options.code || 'timeout',
      retryable: false,
      ambiguous: true,
    });
    this.phase = options.phase;
  }
}

/**
 * The caller aborted the local HTTP request.
 *
 * This is deliberately NOT a claim that the server cancelled or did not charge
 * the operation. Once dispatched, the server may continue executing and may
 * settle usage. Use `operation` to recover the authoritative outcome.
 */
export class LocalAbortError extends NinetwosError {
  readonly localAbort = true;
  readonly serverMayHaveExecuted: boolean;

  constructor(
    message: string,
    options: NinetwosErrorOptions & { serverMayHaveExecuted: boolean },
  ) {
    super(message, {
      ...options,
      code: options.code || 'aborted',
      retryable: false,
      ambiguous: options.serverMayHaveExecuted,
    });
    this.serverMayHaveExecuted = options.serverMayHaveExecuted;
  }
}

/** HTTP response started but the body ended before a complete response arrived. */
export class ResponseInterruptedError extends NinetwosError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, {
      ...options,
      code: options.code || 'response_interrupted',
      retryable: true,
      ambiguous: true,
    });
  }
}

/** A 200 response was not valid JSON / did not match the expected envelope. */
export class InvalidResponseError extends NinetwosError {
  constructor(message: string, options: NinetwosErrorOptions) {
    super(message, {
      ...options,
      code: options.code || 'invalid_response',
      retryable: true,
      ambiguous: true,
    });
  }
}

/** SSE stream ended without the server's terminal `[DONE]` marker. */
export class StreamInterruptedError extends NinetwosError {
  readonly partialContent: string;
  readonly lastEventId: string | undefined;

  constructor(
    message: string,
    options: NinetwosErrorOptions & { partialContent?: string; lastEventId?: string },
  ) {
    super(message, {
      ...options,
      code: options.code || 'stream_interrupted',
      retryable: false,
      ambiguous: true,
    });
    this.partialContent = options.partialContent ?? '';
    this.lastEventId = options.lastEventId;
  }
}

/** The stream completed without authoritative usage evidence. */
export class MissingUsageError extends NinetwosError {
  constructor(message: string, options: NinetwosErrorOptions = { code: 'missing_usage' }) {
    super(message, { ...options, code: options.code || 'missing_usage' });
  }
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

interface ErrorBody {
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
}

function extractErrorBody(body: unknown): ErrorBody {
  if (body && typeof body === 'object') {
    const envelope = (body as { error?: unknown }).error;
    if (typeof envelope === 'string') return { message: envelope };
    if (envelope && typeof envelope === 'object') {
      const record = envelope as Record<string, unknown>;
      return {
        code: typeof record.code === 'string' ? record.code : undefined,
        message: typeof record.message === 'string' ? record.message : undefined,
        details:
          record.details && typeof record.details === 'object' && !Array.isArray(record.details)
            ? (record.details as Record<string, unknown>)
            : undefined,
      };
    }
    const record = body as Record<string, unknown>;
    return {
      code: typeof record.code === 'string' ? record.code : undefined,
      message: typeof record.message === 'string' ? record.message : undefined,
      details:
        record.details && typeof record.details === 'object' && !Array.isArray(record.details)
          ? (record.details as Record<string, unknown>)
          : undefined,
    };
  }
  return {};
}

const RETRY_CLASS_BY_CODE: Readonly<Record<string, RetryClass>> = {
  invalid_json: 'no',
  invalid_model: 'no',
  invalid_messages: 'no',
  invalid_message_role: 'no',
  invalid_message_content: 'no',
  invalid_max_completion_tokens: 'no',
  invalid_stream: 'no',
  invalid_temperature: 'no',
  invalid_top_p: 'no',
  invalid_stop: 'no',
  invalid_reasoning_effort: 'no',
  invalid_context_profile: 'no',
  invalid_stream_options: 'no',
  invalid_tools: 'no',
  invalid_tool_calls: 'no',
  invalid_tool_choice: 'no',
  invalid_response_format: 'no',
  unsupported_parameter: 'no',
  invalid_request: 'no',
  idempotency_key_required: 'no',
  idempotency_conflict: 'no',
  context_window_exceeded: 'no',
  invalid_key: 'no',
  unauthenticated: 'no',
  credential_expired_or_revoked: 'no',
  scope_denied: 'no',
  forbidden: 'no',
  model_not_authorized: 'no',
  capability_denied: 'no',
  organization_unavailable: 'no',
  project_unavailable: 'no',
  personal_owner_access_removed: 'no',
  access_denied: 'no',
  invalid_id: 'no',
  not_found: 'no',
  invalid_date: 'no',
  invalid_key_filter: 'no',
  insufficient_funds: 'no',
  payment_required: 'no',
  execution_in_progress: 'same_key_after_delay',
  execution_already_processing: 'same_key_after_delay',
  terminal_outcome: 'new_key',
  conflict: 'no',
  rate_limit_exceeded: 'same_key_after_delay',
  rate_limited: 'same_key_after_delay',
  concurrency_limit: 'same_key_after_delay',
  model_unavailable: 'same_key_after_delay',
  serving_unavailable: 'same_key_after_delay',
  serving_revision_mismatch: 'operator',
  streaming_unavailable: 'same_key_after_delay',
  tokenizer_unavailable: 'same_key_after_delay',
  completed_evidence_unavailable: 'same_key_after_delay',
  reservation_unconfirmed: 'same_key_after_delay',
  inference_unavailable: 'new_key',
  inference_outcome_unknown: 'poll_request',
  payload_too_large: 'no',
  service_unavailable: 'same_key_after_delay',
  serving_profile_unavailable: 'same_key_after_delay',
  request_failed: 'no',
};

export function retryClassForCode(code: string | undefined): RetryClass | undefined {
  return code === undefined ? undefined : RETRY_CLASS_BY_CODE[code];
}

/**
 * Codes that are known to be resolved before a new execution can be
 * dispatched. They must not trigger automatic same-key recovery.
 */
const PRE_DISPATCH_CODES = new Set([
  'invalid_json',
  'invalid_model',
  'invalid_messages',
  'invalid_message_role',
  'invalid_message_content',
  'invalid_max_completion_tokens',
  'invalid_temperature',
  'invalid_top_p',
  'invalid_stop',
  'invalid_reasoning_effort',
  'invalid_context_profile',
  'invalid_stream_options',
  'invalid_tools',
  'invalid_tool_calls',
  'invalid_tool_choice',
  'invalid_response_format',
  'unsupported_parameter',
  'invalid_request',
  'idempotency_key_required',
  'idempotency_conflict',
  'context_window_exceeded',
  'invalid_key',
  'unauthenticated',
  'credential_expired_or_revoked',
  'scope_denied',
  'forbidden',
  'model_not_authorized',
  'capability_denied',
  'organization_unavailable',
  'project_unavailable',
  'personal_owner_access_removed',
  'access_denied',
  'invalid_id',
  'not_found',
  'invalid_date',
  'invalid_key_filter',
  'insufficient_funds',
  'payment_required',
  'terminal_outcome',
  'conflict',
  'payload_too_large',
  'request_failed',
  'inference_unavailable',
  'serving_revision_mismatch',
  'model_unavailable',
  'serving_unavailable',
  'streaming_unavailable',
  'tokenizer_unavailable',
]);

export function isPreDispatchCode(code: string | undefined): boolean {
  return code !== undefined && PRE_DISPATCH_CODES.has(code);
}

/** Normalize an HTTP error response into a typed SDK error. */
export function errorFromResponse(input: {
  status: number;
  statusText: string;
  headers: Headers;
  body: unknown;
  requestId?: string;
}): APIError {
  const { status, statusText, headers, body, requestId } = input;
  const extracted = extractErrorBody(body);
  const code = extracted.code;
  const message =
    extracted.message ??
    (typeof body === 'string' && body.length > 0 ? body : undefined) ??
    statusText ??
    `HTTP ${status}`;
  const retryAfterMs = parseRetryAfter(headers.get('retry-after'));
  const base: NinetwosErrorOptions = {
    code: code ?? `http_${status}`,
    status,
    requestId,
    headers,
    body,
    ...(extracted.details !== undefined ? { details: extracted.details } : {}),
    retryable: false,
    ambiguous: !isPreDispatchCode(code),
  };

  if (status === 400 || status === 422) return new InvalidRequestError(message, base);
  if (status === 401) return new AuthenticationError(message, base);
  if (status === 402) return new InsufficientFundsError(message, base);
  if (status === 403) return new PermissionError(message, base);
  if (status === 404) return new NotFoundError(message, base);
  if (status === 409) {
    if (code === 'execution_in_progress' || code === 'execution_already_processing') {
      return new RequestInProgressError(message, { ...base, code });
    }
    if (code === 'terminal_outcome') {
      return new TerminalOutcomeError(message, { ...base, code });
    }
    if (
      code === 'idempotency_conflict' ||
      code === 'idempotency_key_conflict' ||
      /idempoten/i.test(message)
    ) {
      return new IdempotencyConflictError(message, { ...base, code: code ?? 'idempotency_conflict' });
    }
    return new APIError(message, { ...base, code: code ?? 'conflict', ambiguous: false });
  }
  if (status === 429) {
    return new RateLimitError(message, { ...base, code: code ?? 'rate_limit_exceeded', retryAfterMs });
  }
  if (status === 413) {
    return new InvalidRequestError(message, { ...base, code: code ?? 'payload_too_large' });
  }
  if (status === 503) {
    if (code === 'inference_outcome_unknown') {
      return new OutcomeUnknownError(message, { ...base, code });
    }
    return new ServiceUnavailableError(message, {
      ...base,
      code: code ?? 'service_unavailable',
      retryable: false,
    });
  }
  if (status >= 500) {
    return new InternalServerError(message, { ...base, code: code ?? 'internal_error' });
  }
  return new APIError(message, base);
}

export function operationReasonForError(error: NinetwosError): OperationReason {
  if (error instanceof LocalAbortError) return 'local_abort';
  if (error instanceof StreamInterruptedError) return 'stream_interrupted';
  if (error instanceof RequestInProgressError) return 'in_progress';
  if (error instanceof OutcomeUnknownError) return 'outcome_unknown';
  return 'ambiguous_response';
}

export function isRecoverableStatus(status: RequestLifecycleStatus): boolean {
  return status === 'queued' || status === 'processing' || status === 'completed';
}