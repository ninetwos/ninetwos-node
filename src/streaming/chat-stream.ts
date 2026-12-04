import {
  InvalidResponseError,
  LocalAbortError,
  MissingUsageError,
  NinetwosError,
  StreamInterruptedError,
  TimeoutError,
} from '../errors.js';
import type { Operation } from '../idempotency/operation.js';
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionChoice,
  TokenUsage,
} from '../types/api.js';
import type { TransportStreamState } from '../transport/transport.js';
import { parseSSE, SSEIdleTimeoutError } from './sse.js';

export type ChatStreamEvent =
  | { type: 'chunk'; chunk: ChatCompletionChunk }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done'; finishReason: string | null };

export interface ChatCompletionStreamInit {
  body: ReadableStream<Uint8Array>;
  requestId: string | undefined;
  operation: Operation;
  transportState: TransportStreamState;
  idleTimeoutMs: number | undefined;
  signal: AbortSignal | undefined;
  dispose: () => void;
  cancelTransport: (reason?: unknown) => Promise<void>;
}

interface AccumulatedChoice {
  role: string;
  content: string;
  finishReason: string | null;
}

function sameUsage(a: TokenUsage | undefined, b: TokenUsage): boolean {
  return (
    a !== undefined &&
    a.prompt_tokens === b.prompt_tokens &&
    a.completion_tokens === b.completion_tokens &&
    a.total_tokens === b.total_tokens
  );
}

function isUsageEnvelope(value: unknown): value is { usage: TokenUsage } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'usage' in value &&
    !('choices' in value)
  );
}

/**
 * A replayable async stream of server-sent chat events.
 *
 * Every consumer sees the events from the beginning. The SDK never restarts a
 * stream after an ambiguous interruption; `finalCompletion()` throws a typed
 * error carrying the operation identity so the caller can recover explicitly.
 */
export class ChatCompletionStream implements AsyncIterable<ChatStreamEvent> {
  readonly requestId: string | undefined;
  readonly operation: Operation;
  private readonly init: ChatCompletionStreamInit;
  private readonly events: ChatStreamEvent[] = [];
  private readonly waiters = new Set<() => void>();
  private readonly choices = new Map<number, AccumulatedChoice>();
  private firstChunk: ChatCompletionChunk | undefined;
  private lastUsage: TokenUsage | undefined;
  private terminal = false;
  private finished = false;
  private failure: NinetwosError | undefined;
  private runPromise: Promise<void> | undefined;
  private localAbortRequested = false;

  constructor(init: ChatCompletionStreamInit) {
    this.init = init;
    this.requestId = init.requestId;
    this.operation = init.operation;
  }

  get usage(): TokenUsage | undefined {
    return this.lastUsage;
  }

  private notify(): void {
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  private waitForChange(): Promise<void> {
    return new Promise((resolve) => this.waiters.add(resolve));
  }

  private push(event: ChatStreamEvent): void {
    this.events.push(event);
    this.notify();
  }

  private partialContent(): string {
    return [...this.choices.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, choice]) => choice.content)
      .join('');
  }

  private recordUsage(usage: TokenUsage): void {
    if (sameUsage(this.lastUsage, usage)) return;
    this.lastUsage = usage;
    this.push({ type: 'usage', usage });
  }

  private observeChunk(chunk: ChatCompletionChunk): void {
    this.firstChunk ??= chunk;
    for (const choice of chunk.choices) {
      const current = this.choices.get(choice.index) ?? {
        role: choice.delta.role ?? 'assistant',
        content: '',
        finishReason: null,
      };
      if (choice.delta.role) current.role = choice.delta.role;
      if (choice.delta.content) current.content += choice.delta.content;
      if (choice.finish_reason !== null) current.finishReason = choice.finish_reason;
      this.choices.set(choice.index, current);
    }
  }

  private normalizeFailure(error: unknown): NinetwosError {
    if (error instanceof NinetwosError) return error;
    if (error instanceof SSEIdleTimeoutError) {
      return new TimeoutError(error.message, {
        code: 'timeout',
        cause: error,
        requestId: this.requestId,
        phase: 'stream-idle',
        operation: this.operation.toJSON(),
      });
    }
    if (
      this.localAbortRequested ||
      this.init.transportState.userAborted ||
      (error instanceof Error &&
        (error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR'))
    ) {
      return new LocalAbortError('The stream was aborted locally.', {
        code: 'aborted',
        cause: error,
        requestId: this.requestId,
        serverMayHaveExecuted: this.init.transportState.dispatchStarted,
        operation: this.operation.toJSON(),
      });
    }
    if (this.init.transportState.timedOutPhase) {
      return new TimeoutError(
        `The stream timed out during ${this.init.transportState.timedOutPhase}.`,
        {
          code: 'timeout',
          cause: error,
          requestId: this.requestId,
          phase: this.init.transportState.timedOutPhase,
          operation: this.operation.toJSON(),
        },
      );
    }
    return new StreamInterruptedError(
      'The stream ended before the server terminal marker; the outcome requires recovery.',
      {
        code: 'stream_interrupted',
        cause: error,
        requestId: this.requestId,
        partialContent: this.partialContent(),
        operation: this.operation.toJSON(),
      },
    );
  }

  private start(): Promise<void> {
    this.runPromise ??= this.run();
    return this.runPromise;
  }

  private async run(): Promise<void> {
    try {
      for await (const event of parseSSE(this.init.body, {
        signal: this.init.signal,
        idleTimeoutMs: this.idleTimeoutMs,
      })) {
        if (event.data === '[DONE]') {
          this.terminal = true;
          this.push({ type: 'done', finishReason: this.currentFinishReason() });
          break;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          // The serving adapter ignores malformed SSE data lines; mirror that
          // behaviour rather than inventing a terminal outcome.
          continue;
        }
        if (isUsageEnvelope(parsed)) {
          this.recordUsage(parsed.usage);
          continue;
        }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as ChatCompletionChunk).choices)) {
          continue;
        }
        const chunk = parsed as ChatCompletionChunk;
        this.observeChunk(chunk);
        this.push({ type: 'chunk', chunk });
        if (chunk.usage) this.recordUsage(chunk.usage);
      }
      if (!this.terminal) {
        throw new StreamInterruptedError(
          'The stream ended before the server terminal marker; the outcome requires recovery.',
          {
            code: 'stream_interrupted',
            requestId: this.requestId,
            partialContent: this.partialContent(),
            operation: this.operation.toJSON(),
          },
        );
      }
    } catch (error) {
      this.failure = this.normalizeFailure(error);
    } finally {
      this.finished = true;
      this.notify();
      this.init.dispose();
    }
  }

  private get idleTimeoutMs(): number | undefined {
    return this.init.idleTimeoutMs;
  }

  private currentFinishReason(): string | null {
    for (const choice of this.choices.values()) {
      if (choice.finishReason !== null) return choice.finishReason;
    }
    return null;
  }

  /** Abort the local HTTP response. Server execution/settlement may continue. */
  async abort(reason?: unknown): Promise<void> {
    this.localAbortRequested = true;
    await this.init.cancelTransport(reason);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<ChatStreamEvent> {
    const run = this.start();
    let index = 0;
    for (;;) {
      if (index < this.events.length) {
        yield this.events[index] as ChatStreamEvent;
        index += 1;
        continue;
      }
      if (this.finished) {
        if (this.failure) throw this.failure;
        return;
      }
      await Promise.race([this.waitForChange(), run]);
    }
  }

  /** Consume the stream and return the server-authoritative final completion. */
  async finalCompletion(): Promise<ChatCompletion> {
    await this.start();
    if (this.failure) throw this.failure;
    if (!this.lastUsage) {
      throw new MissingUsageError(
        'The stream completed without server-authoritative usage; do not fabricate usage.',
        { code: 'missing_usage', requestId: this.requestId, operation: this.operation.toJSON() },
      );
    }
    const model = this.firstChunk?.model ?? this.operation.request?.model;
    if (!model) {
      throw new InvalidResponseError('The stream completed without a model identity.', {
        code: 'invalid_response',
        requestId: this.requestId,
        operation: this.operation.toJSON(),
      });
    }
    const choices: ChatCompletionChoice[] = [...this.choices.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, choice]) => ({
        index,
        message: { role: choice.role, content: choice.content },
        finish_reason: choice.finishReason ?? this.currentFinishReason() ?? 'stop',
      }));
    return {
      id: this.firstChunk?.id ?? this.requestId ?? this.operation.requestId ?? '',
      object: 'chat.completion',
      created: this.firstChunk?.created ?? Math.floor(Date.now() / 1000),
      model,
      choices,
      usage: this.lastUsage,
    };
  }

  /** Consume the stream and return concatenated assistant text. */
  async text(): Promise<string> {
    await this.start();
    if (this.failure) throw this.failure;
    return this.partialContent();
  }
}