import {
  APIError,
  ConnectionError,
  InvalidResponseError,
  LocalAbortError,
  NinetwosError,
  ResponseInterruptedError,
  TimeoutError,
  errorFromResponse,
  type TimeoutPhase,
} from '../errors.js';
import { SDK_NAME, SDK_VERSION } from '../version.js';
import {
  resolveRetry,
  retryDelayMs,
  shouldRetryHttp,
  shouldRetryTransport,
  sleepForRetry,
} from './retry.js';
import type {
  TimeoutOptions,
  Transport,
  ResolvedRetryOptions,
  TransportRequest,
  TransportResponse,
  TransportStreamResponse,
} from './transport.js';

const PRE_DISPATCH_CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

export interface FetchTransportOptions {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
  timeout?: TimeoutOptions;
  retry?: ResolvedRetryOptions;
  userAgent?: string;
}

interface MutableStreamState {
  dispatchStarted: boolean;
  userAborted: boolean;
  timedOutPhase: TimeoutPhase | undefined;
}

class RequestAbortScope {
  readonly controller = new AbortController();
  readonly state: MutableStreamState = {
    dispatchStarted: false,
    userAborted: false,
    timedOutPhase: undefined,
  };
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly userSignal: AbortSignal | undefined;
  private readonly onUserAbort: (() => void) | undefined;

  constructor(userSignal?: AbortSignal) {
    this.userSignal = userSignal;
    if (userSignal) {
      this.onUserAbort = () => {
        this.state.userAborted = true;
        this.controller.abort(userSignal.reason);
      };
      if (userSignal.aborted) this.onUserAbort();
      else userSignal.addEventListener('abort', this.onUserAbort, { once: true });
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  startTimer(phase: TimeoutPhase, ms: number | undefined): ReturnType<typeof setTimeout> | undefined {
    if (ms === undefined || ms <= 0) return undefined;
    const timer = setTimeout(() => {
      this.state.timedOutPhase ??= phase;
      this.controller.abort(new Error(`NineTwo's SDK ${phase} timeout`));
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  clearTimer(timer: ReturnType<typeof setTimeout> | undefined): void {
    if (!timer) return;
    clearTimeout(timer);
    this.timers.delete(timer);
  }

  dispose(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    if (this.userSignal && this.onUserAbort) {
      this.userSignal.removeEventListener('abort', this.onUserAbort);
    }
  }
}

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && cause !== error) return extractErrorCode(cause);
  return undefined;
}

function isAbortLike(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR')
  );
}

function normalizeTransportFailure(
  error: unknown,
  scope: RequestAbortScope,
  requestId?: string,
): Error {
  if (error instanceof NinetwosError) return error;
  if (scope.state.userAborted) {
    return new LocalAbortError('The request was aborted locally.', {
      code: 'aborted',
      cause: error,
      requestId,
      serverMayHaveExecuted: scope.state.dispatchStarted,
    });
  }
  if (scope.state.timedOutPhase) {
    return new TimeoutError(`The request timed out during ${scope.state.timedOutPhase}.`, {
      code: 'timeout',
      cause: error,
      requestId,
      phase: scope.state.timedOutPhase,
    });
  }
  if (isAbortLike(error)) {
    return new LocalAbortError('The request was aborted locally.', {
      code: 'aborted',
      cause: error,
      requestId,
      serverMayHaveExecuted: scope.state.dispatchStarted,
    });
  }
  const code = extractErrorCode(error);
  const beforeDispatch = code !== undefined && PRE_DISPATCH_CONNECT_CODES.has(code);
  return new ConnectionError(
    beforeDispatch
      ? `Connection failed before request dispatch${code ? ` (${code})` : ''}.`
      : `Connection failed after request dispatch may have started${code ? ` (${code})` : ''}.`,
    {
      code: code ?? 'connection_error',
      cause: error,
      requestId,
      beforeDispatch,
    },
  );
}

function requestIdFrom(headers: Headers): string | undefined {
  return headers.get('x-request-id') ?? undefined;
}

export class FetchTransport implements Transport {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeout: TimeoutOptions;
  private readonly retry: ResolvedRetryOptions;
  private readonly userAgent: string;

  constructor(options: FetchTransportOptions) {
    const url = new URL(options.baseUrl);
    const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new TypeError(
        'NineTwo\'s SDK requires HTTPS for non-loopback API origins to protect the API key.',
      );
    }
    if (url.username || url.password) {
      throw new TypeError('NineTwo\'s SDK baseUrl must not contain credentials.');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeout = options.timeout ?? {};
    this.retry = options.retry ?? resolveRetry();
    this.userAgent = options.userAgent ?? `${SDK_NAME}/${SDK_VERSION} node/${process.versions.node}`;
  }

  private url(request: TransportRequest): string {
    const url = new URL(this.baseUrl + request.path);
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private headers(request: TransportRequest): Headers {
    const headers = new Headers(request.headers);
    headers.set('Authorization', `Bearer ${this.apiKey}`);
    headers.set('Accept', request.accept === 'sse' ? 'text/event-stream' : 'application/json');
    headers.set('User-Agent', this.userAgent);
    if (request.body !== undefined) headers.set('Content-Type', 'application/json');
    if (request.idempotencyKey) headers.set('Idempotency-Key', request.idempotencyKey);
    return headers;
  }

  private async send(request: TransportRequest, scope: RequestAbortScope): Promise<Response> {
    scope.state.dispatchStarted = true;
    const init: RequestInit = {
      method: request.method,
      headers: this.headers(request),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: scope.signal,
    };
    if (request.body !== undefined) init.body = request.body;
    return this.fetchImpl(this.url(request), init);
  }

  async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
    let attempt = 0;
    for (;;) {
      const scope = new RequestAbortScope(request.signal);
      const headersTimer = scope.startTimer(
        'headers',
        request.timeout?.headersTimeoutMs ?? this.timeout.headersTimeoutMs,
      );
      const totalTimer = scope.startTimer(
        'total',
        request.timeout?.requestTimeoutMs ?? this.timeout.requestTimeoutMs,
      );
      try {
        if (scope.signal.aborted) {
          throw new LocalAbortError('The request was aborted before dispatch.', {
            code: 'aborted',
            serverMayHaveExecuted: false,
          });
        }
        const response = await this.send(request, scope);
        scope.clearTimer(headersTimer);
        const requestId = requestIdFrom(response.headers);
        let text: string;
        try {
          text = await response.text();
        } catch (error) {
          throw new ResponseInterruptedError('The response body was interrupted.', {
            code: 'response_interrupted',
            cause: error,
            requestId,
            status: response.status,
            headers: response.headers,
          });
        }
        if (!response.ok) {
          let body: unknown = text;
          if (text.length > 0) {
            try {
              body = JSON.parse(text);
            } catch {
              // Keep the raw text for diagnostics; never echo request secrets.
            }
          }
          throw errorFromResponse({
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
            body,
            requestId,
          });
        }
        let data: T;
        if (text.length === 0) {
          data = undefined as T;
        } else {
          try {
            data = JSON.parse(text) as T;
          } catch (error) {
            throw new InvalidResponseError('The API returned an invalid JSON response.', {
              code: 'invalid_response',
              cause: error,
              requestId,
              status: response.status,
              headers: response.headers,
              body: text,
            });
          }
        }
        return { status: response.status, headers: response.headers, requestId, data };
      } catch (error) {
        const normalized =
          error instanceof NinetwosError ? error : normalizeTransportFailure(error, scope);
        if (normalized instanceof APIError && shouldRetryHttp(normalized, request.method, this.retry, attempt)) {
          const retryAfter =
            normalized instanceof Error && 'retryAfterMs' in normalized
              ? (normalized as { retryAfterMs?: number }).retryAfterMs
              : undefined;
          await sleepForRetry(
            retryDelayMs(attempt, this.retry, retryAfter),
            request.signal,
            true,
          );
          attempt += 1;
          continue;
        }
        if (shouldRetryTransport(normalized, request.method, this.retry, attempt)) {
          await sleepForRetry(retryDelayMs(attempt, this.retry), request.signal, true);
          attempt += 1;
          continue;
        }
        throw normalized;
      } finally {
        scope.dispose();
      }
    }
  }

  async stream(request: TransportRequest): Promise<TransportStreamResponse> {
    let attempt = 0;
    for (;;) {
      const scope = new RequestAbortScope(request.signal);
      const headersTimer = scope.startTimer(
        'headers',
        request.timeout?.headersTimeoutMs ?? this.timeout.headersTimeoutMs,
      );
      try {
        if (scope.signal.aborted) {
          throw new LocalAbortError('The request was aborted before dispatch.', {
            code: 'aborted',
            serverMayHaveExecuted: false,
          });
        }
        const response = await this.send(request, scope);
        scope.clearTimer(headersTimer);
        const requestId = requestIdFrom(response.headers);
        if (!response.ok) {
          let text = '';
          try {
            text = await response.text();
          } catch {
            // Error status is still authoritative even if the body is lost.
          }
          let body: unknown = text;
          if (text.length > 0) {
            try {
              body = JSON.parse(text);
            } catch {
              // Keep raw text.
            }
          }
          throw errorFromResponse({
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
            body,
            requestId,
          });
        }
        if (!response.body) {
          throw new ResponseInterruptedError('The streaming response had no body.', {
            code: 'response_interrupted',
            requestId,
            status: response.status,
            headers: response.headers,
          });
        }
        const body = response.body;
        return {
          status: response.status,
          headers: response.headers,
          requestId,
          body,
          state: scope.state,
          cancel: async (reason?: unknown) => {
            scope.controller.abort(reason);
            await body.cancel(reason).catch(() => undefined);
            scope.dispose();
          },
          dispose: () => scope.dispose(),
        };
      } catch (error) {
        const normalized =
          error instanceof NinetwosError ? error : normalizeTransportFailure(error, scope);
        if (normalized instanceof APIError && shouldRetryHttp(normalized, request.method, this.retry, attempt)) {
          const retryAfter =
            normalized instanceof Error && 'retryAfterMs' in normalized
              ? (normalized as { retryAfterMs?: number }).retryAfterMs
              : undefined;
          await sleepForRetry(
            retryDelayMs(attempt, this.retry, retryAfter),
            request.signal,
            true,
          );
          attempt += 1;
          scope.dispose();
          continue;
        }
        if (shouldRetryTransport(normalized, request.method, this.retry, attempt)) {
          await sleepForRetry(retryDelayMs(attempt, this.retry), request.signal, true);
          attempt += 1;
          scope.dispose();
          continue;
        }
        scope.dispose();
        throw normalized;
      }
    }
  }
}