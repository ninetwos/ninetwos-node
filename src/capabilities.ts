import type {
  Model,
  ModelCapabilities,
  ModelFeatures,
  ModelLimits,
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
