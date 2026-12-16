/**
 * Structural identifier validation for model-selected wire fields.
 *
 * These patterns deliberately do not enumerate model generations or reasoning
 * modes. `GET /v1/models` is the authority for which registered models and
 * reasoning identifiers are available; the SDK only rejects malformed wire
 * values before dispatch.
 */

/** Registered model identifier shape accepted by the public gateway. */
export const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;

/**
 * Wire-safe reasoning identifier shape.
 *
 * Reasoning modes are model data, not a provider-wide enum. Values such as
 * `none`, `minimal`, `xhigh`, `max`, or future identifiers pass unchanged.
 * The literal `default` is reserved for UI state and is rejected: selecting
 * Default must omit `reasoning_effort` from the public request.
 */
export const REASONING_EFFORT_PATTERN = /^(?!default$)[a-z][a-z0-9_-]{0,63}$/;

/** UI-only reasoning selections that must never appear on the wire. */
export const RESERVED_REASONING_EFFORTS = ['default'] as const;

/** Validate the structural shape of a caller-selected model id. */
export function isValidModelId(value: unknown): value is string {
  return typeof value === 'string' && MODEL_ID_PATTERN.test(value);
}

/** Validate the structural shape of a model-defined reasoning identifier. */
export function isValidReasoningEffort(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !(RESERVED_REASONING_EFFORTS as readonly string[]).includes(value) &&
    REASONING_EFFORT_PATTERN.test(value)
  );
}

/** Alias matching the gateway's terminology for the same wire-level check. */
export const isValidReasoningEffortIdentifier = isValidReasoningEffort;