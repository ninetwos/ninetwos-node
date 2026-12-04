import type { NinetwosClient } from '../client.js';
import { Operation } from '../idempotency/operation.js';
import type { ChatCompletionStream } from '../streaming/chat-stream.js';
import type { ChatCompletion, ChatCompletionRequest } from '../types/api.js';
import type { PendingOperation } from '../types/operation.js';
import type { OperationRequestOptions } from './options.js';

export type ChatCompletionCreateOptions = OperationRequestOptions;

export class ChatCompletions {
  constructor(private readonly client: NinetwosClient) {}

  /**
   * Create or retrieve the logical operation for this request.
   *
   * Reusing an idempotency key with the same canonical payload returns the
   * same operation. Reusing it with a different payload throws
   * `IdempotencyConflictError` before any network call.
   */
  operation(
    params: ChatCompletionRequest,
    options?: ChatCompletionCreateOptions,
  ): Operation {
    return this.client._createOperation(params, options);
  }

  create(
    params: ChatCompletionRequest & { stream?: false },
    options?: ChatCompletionCreateOptions,
  ): Promise<ChatCompletion>;
  create(
    params: ChatCompletionRequest & { stream: true },
    options?: ChatCompletionCreateOptions,
  ): Promise<ChatCompletionStream>;
  create(
    params: ChatCompletionRequest,
    options?: ChatCompletionCreateOptions,
  ): Promise<ChatCompletion | ChatCompletionStream>;
  create(
    params: ChatCompletionRequest,
    options?: ChatCompletionCreateOptions,
  ): Promise<ChatCompletion | ChatCompletionStream> {
    const operation = this.operation(params, options);
    return operation.request?.stream
      ? operation.stream({ signal: options?.signal })
      : operation.execute({ signal: options?.signal });
  }

  /** Start a streaming chat completion. */
  stream(
    params: ChatCompletionRequest & { stream?: true },
    options?: ChatCompletionCreateOptions,
  ): Promise<ChatCompletionStream> {
    const operation = this.operation({ ...params, stream: true }, options);
    return operation.stream({ signal: options?.signal });
  }

  /** Replay a previously created (or restored) operation. */
  replay(
    operation: Operation | PendingOperation,
    options?: { signal?: AbortSignal },
  ): Promise<ChatCompletion> {
    const resolved =
      operation instanceof Operation ? operation : this.client.operations.restore(operation);
    return resolved.replay({ signal: options?.signal });
  }
}