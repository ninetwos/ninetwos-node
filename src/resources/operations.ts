import type { NinetwosClient } from '../client.js';
import { Operation } from '../idempotency/operation.js';
import type { ChatCompletionRequest } from '../types/api.js';
import type { PendingOperation } from '../types/operation.js';
import type { OperationRequestOptions } from './options.js';

export class OperationsResource {
  constructor(private readonly client: NinetwosClient) {}

  /** Create or retrieve the logical operation for an idempotency key. */
  create(params: ChatCompletionRequest, options?: OperationRequestOptions): Operation {
    return this.client._createOperation(params, options);
  }

  /** Look up a known operation by idempotency key. */
  get(idempotencyKey: string): Operation | undefined {
    return this.client._getOperation(idempotencyKey);
  }

  /** List operations known to this client instance. */
  list(): Operation[] {
    return this.client._listOperations();
  }

  /**
   * Restore serializable recovery state from a previous process.
   * The payload digest is verified before the operation can be replayed.
   */
  restore(state: PendingOperation): Operation {
    return this.client._restoreOperation(state);
  }
}