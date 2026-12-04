import type { RequestLifecycleStatus } from './api.js';

export type OperationReason =
  | 'manual'
  | 'in_progress'
  | 'ambiguous_response'
  | 'outcome_unknown'
  | 'stream_interrupted'
  | 'local_abort';

/**
 * Serializable recovery state for one logical inference operation.
 *
 * Persist this when an outcome is unresolved. The same idempotency key and
 * canonical payload can later be replayed/recovered without creating a second
 * logical operation or a second charge.
 */
export interface PendingOperation {
  version: 1;
  /** SDK-local operation id (not the server execution id). */
  id: string;
  idempotencyKey: string;
  /** Exact canonical JSON body used on the wire. */
  canonicalPayload: string;
  /** SHA-256 hex digest of `canonicalPayload`. */
  payloadDigest: string;
  /** Server execution id, when known. */
  requestId?: string;
  createdAt: string;
  reason: OperationReason;
  lastStatus?: RequestLifecycleStatus;
}

export interface OperationIdentity {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly canonicalPayload: string;
  readonly payloadDigest: string;
  readonly requestId: string | undefined;
  readonly createdAt: string;
  readonly reason: OperationReason;
  readonly lastStatus: RequestLifecycleStatus | undefined;
}