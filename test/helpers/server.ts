import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

const capabilityFixture = JSON.parse(
  readFileSync(new URL('../../openapi/fixtures/model-capabilities.json', import.meta.url), 'utf8'),
) as {
  discovery_examples: {
    commercial: Record<string, unknown>;
    enterprise: Record<string, unknown>;
  };
};
const COMMERCIAL_CAPABILITIES = capabilityFixture.discovery_examples.commercial;

function defaultModelsPayload(): { object: 'list'; data: unknown[] } {
  return {
    object: 'list',
    data: [
      {
        id: 'zuv-0.5',
        object: 'model',
        owned_by: "NineTwo's",
        capabilities: COMMERCIAL_CAPABILITIES,
        reasoning_efforts: ['low', 'medium', 'high'],
        default_reasoning_effort: 'medium',
        pricing: {
          currency: 'USD',
          input_per_million_tokens: '$1.00',
          output_per_million_tokens: '$6.00',
        },
      },
    ],
  };
}

function isIdempotencyKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 200 &&
    !/[\p{Cc}\s]/u.test(value)
  );
}

function validStreamOptions(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  for (const key of Object.keys(candidate)) {
    if (key !== 'include_usage') return false;
  }
  return !('include_usage' in candidate) || typeof candidate.include_usage === 'boolean';
}

export interface TestUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export type FinalState = 'completed' | 'failed' | 'cancelled' | 'requires_review';

export type ChatBehavior =
  | {
      kind: 'normal';
      delayMs?: number;
      content?: string;
      finishReason?: string;
      usage?: TestUsage;
    }
  | {
      kind: 'http-error';
      status: number;
      body: unknown;
      headers?: Record<string, string>;
    }
  | {
      kind: 'post-admission-error';
      status: number;
      body: unknown;
      headers?: Record<string, string>;
      finalState?: FinalState;
    }
  | {
      kind: 'rate-limit-then-normal';
      failures: number;
      retryAfterSeconds?: number;
      content?: string;
    }
  | {
      kind: 'drop-before-headers';
      completeAfterMs?: number;
      content?: string;
      usage?: TestUsage;
      finalState?: FinalState;
    }
  | {
      kind: 'drop-after-headers';
      completeAfterMs?: number;
      content?: string;
      usage?: TestUsage;
      finalState?: FinalState;
    }
  | {
      kind: 'hang';
      content?: string;
      usage?: TestUsage;
    }
  | {
      kind: 'stream';
      chunks: string[];
      usage?: TestUsage;
      finishReason?: string;
      delayMs?: number;
      /** Pause after this many chunks until releaseStream(key) is called. */
      gateAfterChunks?: number;
    }
  | {
      kind: 'stream-interrupt';
      chunks: string[];
      usage?: TestUsage;
      completeAfterMs?: number;
      finalState?: FinalState;
      delayMs?: number;
    };

interface StoredOperation {
  key: string;
  canonicalPayload: string;
  requestId: string;
  credentialId: string;
  model: string;
  status: 'processing' | FinalState;
  response?: Record<string, unknown>;
  content: string;
  usage: TestUsage;
  finishReason: string;
  requestCount: number;
  dispatchCount: number;
  behavior: ChatBehavior;
  completionTimer?: ReturnType<typeof setTimeout>;
}

export interface RecordedRequest {
  method: string;
  path: string;
  idempotencyKey?: string;
  authorization?: string;
  body?: string;
}

function canonicalize(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') return input;
    if (Array.isArray(input)) return input.map(normalize);
    const record = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) out[key] = normalize(record[key]);
    }
    return out;
  };
  return JSON.stringify(normalize(value));
}

function defaultUsage(prompt = 11, completion = 7): TestUsage {
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

function completionFor(op: StoredOperation, model: string): Record<string, unknown> {
  return {
    id: op.requestId,
    object: 'chat.completion',
    created: 1_700_000_000,
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: op.content },
        finish_reason: op.finishReason,
      },
    ],
    usage: op.usage,
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'private, no-store',
    ...headers,
  });
  res.end(payload);
}

export class TestServer {
  readonly requests: RecordedRequest[] = [];
  readonly behaviors = new Map<string, ChatBehavior>();
  /** Simulates a model/serving outage; durable replay must still work. */
  servingAvailable = true;
  /** Authoritative discovery payload; replace in tests to model other models. */
  modelsPayload: { object: 'list'; data: unknown[] } = defaultModelsPayload();
  /** Force an explicit discovery failure without a fallback payload. */
  modelsFailure: { status: number; body: unknown } | null = null;
  private readonly operations = new Map<string, StoredOperation>();
  private readonly byRequestId = new Map<string, StoredOperation>();
  private readonly rateLimitAttempts = new Map<string, number>();
  private readonly heldResponses = new Map<string, ServerResponse>();
  private readonly releaseRequested = new Set<string>();
  private readonly streamGates = new Map<string, { promise: Promise<void>; release: () => void }>();
  private readonly releasedStreams = new Set<string>();
  private readonly server = createServer((req, res) => {
    void this.handle(req, res).catch((error) => {
      if (!res.headersSent) sendJson(res, 500, { error: { code: 'test_server_error', message: String(error) } });
      else res.destroy();
    });
  });
  private port = 0;

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const op of this.operations.values()) {
      if (op.completionTimer) clearTimeout(op.completionTimer);
    }
    for (const res of this.heldResponses.values()) res.destroy();
    this.heldResponses.clear();
    for (const gate of this.streamGates.values()) gate.release();
    this.streamGates.clear();
    this.releasedStreams.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    for (const op of this.operations.values()) {
      if (op.completionTimer) clearTimeout(op.completionTimer);
    }
    this.operations.clear();
    this.byRequestId.clear();
    this.behaviors.clear();
    this.rateLimitAttempts.clear();
    this.requests.length = 0;
    this.servingAvailable = true;
    this.modelsPayload = defaultModelsPayload();
    this.modelsFailure = null;
    for (const gate of this.streamGates.values()) gate.release();
    this.streamGates.clear();
    this.releasedStreams.clear();
  }

  setBehavior(key: string, behavior: ChatBehavior): void {
    this.behaviors.set(key, behavior);
  }

  /** Release a stream paused by `gateAfterChunks`. Safe before the gate is reached. */
  releaseStream(key: string): void {
    this.releasedStreams.add(key);
    this.streamGates.get(key)?.release();
  }

  /** Hold a request until the returned function is called. */
  hold(key: string): () => void {
    this.behaviors.set(key, { kind: 'hang' });
    return () => {
      this.releaseRequested.add(key);
      const op = this.operations.get(key);
      if (op) this.finish(op, 'completed');
    };
  }

  operation(key: string): { requestId: string; status: string; dispatchCount: number; requestCount: number } | undefined {
    const op = this.operations.get(key);
    return op
      ? {
          requestId: op.requestId,
          status: op.status,
          dispatchCount: op.dispatchCount,
          requestCount: op.requestCount,
        }
      : undefined;
  }

  dispatchCount(key?: string): number {
    if (key) return this.operations.get(key)?.dispatchCount ?? 0;
    return [...this.operations.values()].reduce((sum, op) => sum + op.dispatchCount, 0);
  }

  /** Force a terminal state; used to model asynchronous server recovery. */
  complete(key: string, state: FinalState = 'completed'): void {
    const op = this.operations.get(key);
    if (!op) throw new Error(`Unknown test operation ${key}`);
    this.finish(op, state);
  }

  private finish(op: StoredOperation, state: FinalState): void {
    if (op.status !== 'processing' && op.status !== 'requires_review') return;
    op.status = state;
    op.response = completionFor(op, op.model);
    const held = this.heldResponses.get(op.key);
    if (held) {
      this.heldResponses.delete(op.key);
      if (!held.destroyed && !held.writableEnded) {
        sendJson(held, 200, op.response, { 'X-Request-Id': op.requestId });
      }
    }
  }

  private scheduleCompletion(op: StoredOperation, delayMs: number, state: FinalState): void {
    op.completionTimer = setTimeout(() => this.finish(op, state), delayMs);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.origin);
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      ...(req.headers['idempotency-key']
        ? { idempotencyKey: String(req.headers['idempotency-key']) }
        : {}),
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
    };
    this.requests.push(recorded);

    if (url.pathname === '/v1/models' && req.method === 'GET') {
      if (!this.authorized(req)) {
        sendJson(res, 401, { error: { code: 'invalid_key', message: 'Invalid API key.' } });
        return;
      }
      if (this.modelsFailure) {
        sendJson(res, this.modelsFailure.status, this.modelsFailure.body);
        return;
      }
      sendJson(res, 200, this.modelsPayload);
      return;
    }

    if (url.pathname === '/v1/usage' && req.method === 'GET') {
      if (!this.authorized(req)) {
        sendJson(res, 401, { error: { code: 'invalid_key', message: 'Invalid API key.' } });
        return;
      }
      const completed = [...this.operations.values()].filter((op) => op.status === 'completed');
      const data = completed.map((op) => ({
        id: randomUUID(),
        execution_id: op.requestId,
        model: { id: op.model, name: op.model },
        usage: op.usage,
        finish_reason: op.finishReason,
        outcome: 'completed',
        price: {
          currency: 'USD',
          input_per_million_tokens: '$1.00',
          output_per_million_tokens: '$6.00',
        },
        evidence: {
          digest: 'a'.repeat(64),
          model_revision: 'rev',
          tokenizer_revision: 'tok',
          price_revision: 'price',
        },
        created_at: new Date().toISOString(),
      }));
      const summary = {
        requests: data.length,
        input_tokens: data.reduce((sum, row) => sum + ((row.usage as { input_tokens?: number }).input_tokens ?? 0), 0),
        output_tokens: data.reduce((sum, row) => sum + ((row.usage as { output_tokens?: number }).output_tokens ?? 0), 0),
        measured: data.length,
        errors: 0,
        completed: data.length,
        cancelled: 0,
        infrastructure_failures: 0,
      };
      sendJson(res, 200, { object: 'list', summary, data });
      return;
    }

    const requestMatch = /^\/v1\/requests\/([0-9a-f-]{36})$/i.exec(url.pathname);
    if (requestMatch && req.method === 'GET') {
      if (!this.authorized(req)) {
        sendJson(res, 401, { error: { code: 'invalid_key', message: 'Invalid API key.' } });
        return;
      }
      const op = this.byRequestId.get(requestMatch[1] as string);
      if (!op) {
        sendJson(res, 404, { error: { code: 'not_found', message: 'Request not found.' } });
        return;
      }
      const status =
        op.status === 'processing'
          ? 'processing'
          : op.status === 'completed'
            ? 'completed'
            : op.status === 'failed'
              ? 'failed'
              : op.status === 'cancelled'
                ? 'cancelled'
                : 'requires_review';
      sendJson(res, 200, {
        id: op.requestId,
        status,
        status_detail:
          status === 'completed'
            ? 'The request completed.'
            : status === 'processing'
              ? 'The request is being processed.'
              : status === 'requires_review'
                ? 'The outcome is being verified before billing is finalised.'
                : 'The request reached a terminal state.',
        input_tokens: op.status === 'completed' ? op.usage.prompt_tokens : null,
        output_tokens: op.status === 'completed' ? op.usage.completion_tokens : null,
        finish_reason: op.status === 'completed' ? op.finishReason : null,
        dispatched_at: new Date().toISOString(),
        first_token_at: null,
        completed_at: op.status === 'completed' ? new Date().toISOString() : null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      const raw = await readBody(req);
      recorded.body = raw;
      if (!this.authorized(req)) {
        sendJson(res, 401, { error: { code: 'invalid_key', message: 'Invalid API key.' } });
        return;
      }
      const key = String(req.headers['idempotency-key'] ?? '');
      if (!isIdempotencyKey(key)) {
        sendJson(res, 400, {
          error: {
            code: 'idempotency_key_required',
            message: 'Supply an Idempotency-Key header (1–200 printable, non-whitespace characters).',
          },
        });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendJson(res, 400, { error: { code: 'invalid_json', message: 'Invalid JSON body.' } });
        return;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        sendJson(res, 400, {
          error: { code: 'invalid_request', message: 'Request body must be a JSON object.' },
        });
        return;
      }
      const body = parsed as Record<string, unknown>;
      if (
        typeof body.model !== 'string' ||
        !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(body.model)
      ) {
        sendJson(res, 400, {
          error: {
            code: 'invalid_model',
            message: 'model must be a registered model identifier.',
          },
        });
        return;
      }
      if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 100) {
        sendJson(res, 400, {
          error: { code: 'invalid_messages', message: 'Supply between 1 and 100 messages.' },
        });
        return;
      }
      const messages: Array<{ role: string; content: string }> = [];
      for (const [index, value] of body.messages.entries()) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          sendJson(res, 400, {
            error: { code: 'invalid_messages', message: `Message ${index} must be an object.` },
          });
          return;
        }
        const message = value as Record<string, unknown>;
        if (
          typeof message.role !== 'string' ||
          !['system', 'user', 'assistant'].includes(message.role)
        ) {
          sendJson(res, 400, {
            error: {
              code: 'invalid_message_role',
              message: `Message ${index}: role must be system, user or assistant.`,
            },
          });
          return;
        }
        if (typeof message.content !== 'string' || message.content.length > 32_768) {
          sendJson(res, 400, {
            error: {
              code: 'invalid_message_content',
              message: `Message ${index}: content must be a string of at most 32768 characters.`,
            },
          });
          return;
        }
        messages.push({ role: message.role, content: message.content });
      }
      const maxTokens = body.max_completion_tokens ?? body.max_tokens;
      if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1) {
        sendJson(res, 400, {
          error: {
            code: 'invalid_max_completion_tokens',
            message: 'max_completion_tokens must be an integer of at least 1.',
          },
        });
        return;
      }
      if (body.stream !== undefined && typeof body.stream !== 'boolean') {
        sendJson(res, 400, {
          error: { code: 'invalid_stream', message: 'stream must be a boolean.' },
        });
        return;
      }
      const stream = body.stream === true;
      const temperature = body.temperature;
      if (
        temperature !== undefined &&
        (typeof temperature !== 'number' ||
          !Number.isFinite(temperature) ||
          temperature < 0 ||
          temperature > 2)
      ) {
        sendJson(res, 400, {
          error: { code: 'invalid_temperature', message: 'temperature must be between 0 and 2.' },
        });
        return;
      }
      const topP = body.top_p;
      if (
        topP !== undefined &&
        (typeof topP !== 'number' || !Number.isFinite(topP) || topP < 0 || topP > 1)
      ) {
        sendJson(res, 400, {
          error: { code: 'invalid_top_p', message: 'top_p must be between 0 and 1.' },
        });
        return;
      }
      const stop = body.stop;
      if (
        stop !== undefined &&
        (!Array.isArray(stop) || stop.length > 4 || !stop.every((entry) => typeof entry === 'string'))
      ) {
        sendJson(res, 400, {
          error: { code: 'invalid_stop', message: 'stop must be an array of at most 4 strings.' },
        });
        return;
      }
      const contextProfile = body.context_profile;
      if (
        contextProfile !== undefined &&
        (typeof contextProfile !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,49}$/.test(contextProfile))
      ) {
        sendJson(res, 400, {
          error: { code: 'invalid_context_profile', message: 'context_profile must be a valid profile identifier.' },
        });
        return;
      }
      const reasoningEffort = body.reasoning_effort;
      if (
        reasoningEffort !== undefined &&
        (typeof reasoningEffort !== 'string' || !/^(?!default$)[a-z][a-z0-9_-]{0,63}$/.test(reasoningEffort))
      ) {
        sendJson(res, 400, {
          error: {
            code: 'invalid_reasoning_effort',
            message: 'reasoning_effort must be a valid reasoning identifier.',
          },
        });
        return;
      }
      if (!validStreamOptions(body.stream_options)) {
        sendJson(res, 400, {
          error: {
            code: 'invalid_stream_options',
            message: 'stream_options must contain only a boolean include_usage.',
          },
        });
        return;
      }
      const canonical = canonicalize({
        model: body.model,
        ...(contextProfile !== undefined ? { context_profile: contextProfile } : {}),
        messages,
        max_completion_tokens: maxTokens,
        stream,
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { top_p: topP } : {}),
        ...(stop !== undefined ? { stop } : {}),
        ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
        ...(body.stream_options !== undefined ? { stream_options: body.stream_options } : {}),
      });
      const credential = String(req.headers.authorization ?? '');
      const existing = this.operations.get(key);
      if (existing) {
        existing.requestCount += 1;
        if (existing.credentialId !== credential) {
          sendJson(
            res,
            409,
            {
              error: {
                code: 'idempotency_conflict',
                message: 'This Idempotency-Key was already used by a different credential.',
              },
            },
            { 'X-Request-Id': existing.requestId },
          );
          return;
        }
        if (existing.canonicalPayload !== canonical) {
          sendJson(
            res,
            409,
            { error: { code: 'idempotency_conflict', message: 'Same key, different payload.' } },
            { 'X-Request-Id': existing.requestId },
          );
          return;
        }
        if (existing.status === 'processing' || existing.status === 'requires_review') {
          sendJson(
            res,
            409,
            {
              error: {
                code: 'execution_in_progress',
                message: 'This idempotent request is already executing.',
              },
            },
            { 'X-Request-Id': existing.requestId },
          );
          return;
        }
        if (existing.status === 'completed' && existing.response) {
          sendJson(res, 200, existing.response, { 'X-Request-Id': existing.requestId });
          return;
        }
        sendJson(
          res,
          409,
          { error: { code: 'terminal_outcome', message: 'This execution has reached a terminal outcome.' } },
          { 'X-Request-Id': existing.requestId },
        );
        return;
      }

      const behavior = this.behaviors.get(key) ?? { kind: 'normal' };
      if (behavior.kind === 'http-error') {
        sendJson(res, behavior.status, behavior.body, behavior.headers);
        return;
      }
      if (!this.servingAvailable && behavior.kind !== 'post-admission-error') {
        sendJson(res, 503, {
          error: {
            code: 'model_unavailable',
            message: 'The model is unavailable for new work; durable replay remains available.',
          },
        });
        return;
      }
      if (behavior.kind === 'rate-limit-then-normal') {
        const attempts = (this.rateLimitAttempts.get(key) ?? 0) + 1;
        this.rateLimitAttempts.set(key, attempts);
        if (attempts <= behavior.failures) {
          sendJson(
            res,
            429,
            { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded.' } },
            { 'Retry-After': String(behavior.retryAfterSeconds ?? 0) },
          );
          return;
        }
      }

      const op: StoredOperation = {
        key,
        canonicalPayload: canonical,
        requestId: randomUUID(),
        credentialId: credential,
        model: typeof body.model === 'string' ? body.model : '',
        status: 'processing',
        content:
          behavior.kind === 'normal' ||
            behavior.kind === 'hang' ||
            behavior.kind === 'drop-before-headers' ||
            behavior.kind === 'drop-after-headers'
            ? (behavior.content ?? 'Hello from Zuv.')
            : behavior.kind === 'rate-limit-then-normal'
              ? (behavior.content ?? 'Hello after retry.')
              : behavior.kind === 'stream' || behavior.kind === 'stream-interrupt'
                ? behavior.chunks.join('')
                : 'Recovered answer.',
        usage: 'usage' in behavior && behavior.usage ? behavior.usage : defaultUsage(),
        finishReason:
          ('finishReason' in behavior ? behavior.finishReason : undefined) ?? 'stop',
        requestCount: 1,
        dispatchCount: 1,
        behavior,
      };
      this.operations.set(key, op);
      this.byRequestId.set(op.requestId, op);

      if (behavior.kind === 'post-admission-error') {
        this.finish(op, behavior.finalState ?? 'failed');
        sendJson(res, behavior.status, behavior.body, {
          ...behavior.headers,
          'X-Request-Id': op.requestId,
        });
        return;
      }

      if (behavior.kind === 'drop-before-headers') {
        this.scheduleCompletion(op, behavior.completeAfterMs ?? 50, behavior.finalState ?? 'completed');
        req.socket.destroy();
        return;
      }
      if (behavior.kind === 'hang') {
        this.heldResponses.set(key, res);
        if (this.releaseRequested.has(key)) this.finish(op, 'completed');
        return;
      }

      const model = typeof body.model === 'string' ? body.model : '';
      if (body.stream === true) {
        const streamBehavior: Extract<ChatBehavior, { kind: 'stream' | 'stream-interrupt' }> =
          behavior.kind === 'stream' || behavior.kind === 'stream-interrupt'
            ? behavior
            : { kind: 'stream', chunks: [op.content], usage: op.usage, finishReason: op.finishReason };
        const includeUsage =
          typeof body.stream_options === 'object' &&
          body.stream_options !== null &&
          (body.stream_options as Record<string, unknown>).include_usage === true;
        await this.handleStream(res, op, streamBehavior, model, includeUsage);
        return;
      }

      if (behavior.kind === 'drop-after-headers') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-request-id': op.requestId,
        });
        res.flushHeaders();
        res.write('{"id":', () => res.socket?.destroy());
        this.scheduleCompletion(op, behavior.completeAfterMs ?? 50, behavior.finalState ?? 'completed');
        return;
      }

      const delay = behavior.kind === 'normal' ? (behavior.delayMs ?? 0) : 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      this.finish(op, 'completed');
      sendJson(res, 200, op.response, { 'X-Request-Id': op.requestId });
    }
  }

  private authorized(req: IncomingMessage): boolean {
    return /^Bearer ntw_[A-Za-z0-9_-]+$/.test(String(req.headers.authorization ?? ''));
  }

  private async handleStream(
    res: ServerResponse,
    op: StoredOperation,
    behavior: Extract<ChatBehavior, { kind: 'stream' | 'stream-interrupt' }>,
    model: string,
    includeUsage: boolean,
  ): Promise<void> {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'private, no-store',
      connection: 'keep-alive',
      'x-request-id': op.requestId,
    });
    res.flushHeaders();
    const write = async (payload: unknown): Promise<void> => {
      if (res.destroyed || res.writableEnded) return;
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          res.off('close', done);
          res.off('error', done);
          resolve();
        };
        // A write to an aborted response may never invoke its callback.
        // Resolve on close/error as well so the mock server cannot hang.
        res.once('close', done);
        res.once('error', done);
        try {
          res.write(`data: ${JSON.stringify(payload)}\n\n`, () => done());
        } catch {
          done();
        }
      });
    };
    try {
      const delay = behavior.delayMs ?? 0;
      let index = 0;
      for (const content of behavior.chunks) {
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        await write({
          id: op.requestId,
          object: 'chat.completion.chunk',
          created: 1_700_000_000,
          model,
          choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
        });
        index += 1;
        if (behavior.kind === 'stream-interrupt' && index >= behavior.chunks.length) break;
        if (behavior.kind === 'stream' && behavior.gateAfterChunks === index) {
          if (!this.releasedStreams.delete(op.key)) {
            let release!: () => void;
            const promise = new Promise<void>((resolve) => {
              release = resolve;
            });
            this.streamGates.set(op.key, { promise, release });
            try {
              await promise;
            } finally {
              this.streamGates.delete(op.key);
            }
          }
        }
      }
      if (behavior.kind === 'stream-interrupt') {
        res.socket?.destroy();
        this.scheduleCompletion(
          op,
          behavior.completeAfterMs ?? 50,
          behavior.finalState ?? 'completed',
        );
        return;
      }
      const finishReason = behavior.finishReason ?? 'stop';
      await write({
        id: op.requestId,
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      });
      if (includeUsage) await write({ usage: op.usage });
      this.finish(op, 'completed');
      if (!res.destroyed && !res.writableEnded) {
        try {
          res.write('data: [DONE]\n\n');
          res.end();
        } catch {
          // The client disappeared after settlement; the outcome is final.
        }
      }
    } finally {
      // A closed response must not leave a mock operation stuck in processing.
      if (behavior.kind === 'stream' && op.status === 'processing') {
        this.finish(op, 'completed');
      }
    }
  }
}