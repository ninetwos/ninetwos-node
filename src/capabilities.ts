import type {
  Model,
  ModelCapabilities,
  ModelFeatures,
  ModelLimits,
  ReasoningEffort,
} from './types/api.js';

/** Return the model's versioned capability projection. */
export function modelCapabilities(model: Model): ModelCapabilities {
  return model.capabilities;
}

/** Return the model's dynamic limits without substituting protocol constants. */
export function modelLimits(model: Model): ModelLimits {
  return model.capabilities.limits;
}

/** Safe client-facing context window, or null when no authoritative value exists. */
export function effectiveContextWindow(model: Model): number | null {
  return model.capabilities.limits.context_window.effective;
}

/** Safe effective output cap, or null when no authoritative value exists. */
export function effectiveMaxOutputTokens(model: Model): number | null {
  return model.capabilities.limits.max_output_tokens.effective;
}

/** Recommended client output cap, or null when no authoritative value exists. */
export function recommendedMaxOutputTokens(model: Model): number | null {
  return model.capabilities.limits.max_output_tokens.recommended;
}

/** Return a feature flag, preserving null when the server has no authority. */
export function modelFeature<K extends keyof ModelFeatures>(
  model: Model,
  feature: K,
): ModelFeatures[K] {
  return model.capabilities.features[feature];
}

/**
 * Reasoning identifiers advertised for this model by `GET /v1/models`.
 *
 * The top-level field is the public convenience projection; older/newer
 * discovery documents may place the same data under `capabilities`. An absent
 * declaration returns an empty list, meaning the caller should omit reasoning
 * controls rather than inventing a model default.
 */
export function modelReasoningEfforts(model: Model): ReasoningEffort[] {
  const declared = model.reasoning_efforts ?? model.capabilities?.reasoning_efforts;
  return Array.isArray(declared) ? [...declared] : [];
}

/**
 * Selection used when `reasoning_effort` is omitted, or null when discovery
 * does not declare one. The SDK never substitutes the first advertised mode.
 */
export function modelDefaultReasoningEffort(model: Model): ReasoningEffort | null {
  if (model.default_reasoning_effort !== undefined) {
    return model.default_reasoning_effort;
  }
  return model.capabilities?.default_reasoning_effort ?? null;
}

/** Whether the model advertises at least one reasoning mode. */
export function modelHasReasoningControl(model: Model): boolean {
  return modelReasoningEfforts(model).length > 0;
}

/** Whether `effort` appears in the model's authoritative discovery data. */
export function modelSupportsReasoningEffort(
  model: Model,
  effort: ReasoningEffort,
): boolean {
  return modelReasoningEfforts(model).includes(effort);
}
