import { InvalidResponseError } from './errors.js';
import { isValidModelId } from './model-identifiers.js';
import type {
  ContextWindowLimits,
  MaxOutputTokenLimits,
  Model,
  ModelCapabilities,
  ModelContextProfile,
  ModelFeatures,
  ModelLimits,
  ModelList,
  ModelPricing,
  ReasoningEffort,
} from './types/api.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string, body: unknown): never {
  throw new InvalidResponseError(`Malformed model discovery response: ${message}`, {
    code: 'invalid_response',
    body,
  });
}

function nullableNumber(value: unknown, field: string, body: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(`${field} must be a finite number or null.`, body);
  }
  return value;
}

function nullableBoolean(value: unknown, field: string, body: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'boolean') {
    return invalid(`${field} must be a boolean or null.`, body);
  }
  return value;
}

function nullableString(value: unknown, field: string, body: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    return invalid(`${field} must be a string or null.`, body);
  }
  return value;
}

function parseContextWindow(
  value: unknown,
  field: string,
  body: unknown,
): ContextWindowLimits {
  if (!isRecord(value)) return invalid(`${field} must be an object.`, body);
  return {
    profile: nullableNumber(value.profile, `${field}.profile`, body),
    serving: nullableNumber(value.serving, `${field}.serving`, body),
    effective: nullableNumber(value.effective, `${field}.effective`, body),
  };
}

function parseMaxOutputTokens(
  value: unknown,
  field: string,
  body: unknown,
): MaxOutputTokenLimits {
  if (!isRecord(value)) return invalid(`${field} must be an object.`, body);
  return {
    profile: nullableNumber(value.profile, `${field}.profile`, body),
    serving: nullableNumber(value.serving, `${field}.serving`, body),
    effective: nullableNumber(value.effective, `${field}.effective`, body),
    recommended: nullableNumber(value.recommended, `${field}.recommended`, body),
  };
}

function parseLimits(value: unknown, body: unknown): ModelLimits {
  if (!isRecord(value)) return invalid('capabilities.limits must be an object.', body);
  return {
    context_window: parseContextWindow(
      value.context_window,
      'capabilities.limits.context_window',
      body,
    ),
    max_output_tokens: parseMaxOutputTokens(
      value.max_output_tokens,
      'capabilities.limits.max_output_tokens',
      body,
    ),
  };
}

function parseFeatures(value: unknown, body: unknown): ModelFeatures {
  if (!isRecord(value)) return invalid('capabilities.features must be an object.', body);
  const reasoning = value.reasoning_effort;
  if (reasoning !== null && reasoning !== undefined && typeof reasoning !== 'string') {
    return invalid('capabilities.features.reasoning_effort must be a string or null.', body);
  }
  return {
    streaming: nullableBoolean(value.streaming, 'capabilities.features.streaming', body),
    cancellation: nullableBoolean(
      value.cancellation,
      'capabilities.features.cancellation',
      body,
    ),
    execution_lookup: nullableBoolean(
      value.execution_lookup,
      'capabilities.features.execution_lookup',
      body,
    ),
    tool_calls: nullableBoolean(value.tool_calls, 'capabilities.features.tool_calls', body),
    reasoning_effort: reasoning ?? null,
  };
}

function parseReasoningEfforts(value: unknown, field: string, body: unknown): ReasoningEffort[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    return invalid(`${field} must be an array of strings.`, body);
  }
  return [...value];
}

function parseCapabilities(value: unknown, body: unknown): ModelCapabilities {
  if (!isRecord(value)) return invalid('capabilities must be an object.', body);
  if (value.version !== '1') {
    return invalid('capabilities.version must be "1".', body);
  }
  const capabilities: ModelCapabilities = {
    ...(value as unknown as ModelCapabilities),
    version: '1',
    limits: parseLimits(value.limits, body),
    features: parseFeatures(value.features, body),
  };
  if (value.reasoning_efforts !== undefined && value.reasoning_efforts !== null) {
    capabilities.reasoning_efforts = parseReasoningEfforts(
      value.reasoning_efforts,
      'capabilities.reasoning_efforts',
      body,
    );
  } else {
    delete capabilities.reasoning_efforts;
  }
  if (value.default_reasoning_effort !== undefined) {
    capabilities.default_reasoning_effort = nullableString(
      value.default_reasoning_effort,
      'capabilities.default_reasoning_effort',
      body,
    );
  }
  return capabilities;
}

function parseContextProfile(value: unknown, body: unknown): ModelContextProfile {
  if (!isRecord(value)) return invalid('context_profiles entries must be objects.', body);
  if (typeof value.id !== 'string' || value.id.length === 0) {
    return invalid('context_profiles.id must be a non-empty string.', body);
  }
  if (typeof value.display_name !== 'string') {
    return invalid('context_profiles.display_name must be a string.', body);
  }
  if (
    typeof value.context_window !== 'number' ||
    !Number.isFinite(value.context_window) ||
    typeof value.max_output_tokens !== 'number' ||
    !Number.isFinite(value.max_output_tokens)
  ) {
    return invalid('context_profiles token limits must be finite numbers.', body);
  }
  if (typeof value.default !== 'boolean') {
    return invalid('context_profiles.default must be a boolean.', body);
  }
  if (
    value.qualification !== 'unqualified' &&
    value.qualification !== 'qualified' &&
    value.qualification !== 'retired'
  ) {
    return invalid('context_profiles.qualification is not recognized.', body);
  }
  const pricing = value.pricing === undefined ? undefined : parsePricing(value.pricing, body);
  return {
    ...(value as unknown as ModelContextProfile),
    id: value.id,
    display_name: value.display_name,
    context_window: value.context_window,
    max_output_tokens: value.max_output_tokens,
    default: value.default,
    qualification: value.qualification,
    ...(pricing ? { pricing } : {}),
  };
}

function parsePricing(value: unknown, body: unknown): ModelPricing {
  if (!isRecord(value)) return invalid('pricing must be an object.', body);
  if (
    typeof value.currency !== 'string' ||
    typeof value.input_per_million_tokens !== 'string' ||
    typeof value.output_per_million_tokens !== 'string'
  ) {
    return invalid('pricing must contain currency and decimal price strings.', body);
  }
  return {
    ...(value as unknown as ModelPricing),
    currency: value.currency,
    input_per_million_tokens: value.input_per_million_tokens,
    output_per_million_tokens: value.output_per_million_tokens,
  };
}

function parseModel(value: unknown): Model {
  if (!isRecord(value)) return invalid('each model must be an object.', value);
  if (!isValidModelId(value.id)) {
    return invalid('model.id must be a valid registered model identifier.', value);
  }
  if (value.object !== 'model') return invalid('model.object must be "model".', value);
  if (typeof value.owned_by !== 'string') {
    return invalid('model.owned_by must be a string.', value);
  }

  const model: Model = {
    ...(value as unknown as Model),
    id: value.id,
    object: 'model',
    owned_by: value.owned_by,
    capabilities: parseCapabilities(value.capabilities, value),
  };

  if (value.pricing !== undefined && value.pricing !== null) {
    model.pricing = parsePricing(value.pricing, value);
  } else {
    delete model.pricing;
  }

  if (value.context_profiles !== undefined && value.context_profiles !== null) {
    if (!Array.isArray(value.context_profiles)) {
      return invalid('context_profiles must be an array.', value);
    }
    model.context_profiles = value.context_profiles.map((profile) =>
      parseContextProfile(profile, value),
    );
  } else {
    delete model.context_profiles;
  }

  if (value.reasoning_efforts !== undefined && value.reasoning_efforts !== null) {
    model.reasoning_efforts = parseReasoningEfforts(
      value.reasoning_efforts,
      'reasoning_efforts',
      value,
    );
  } else {
    delete model.reasoning_efforts;
  }
  if (value.default_reasoning_effort !== undefined) {
    model.default_reasoning_effort = nullableString(
      value.default_reasoning_effort,
      'default_reasoning_effort',
      value,
    );
  }
  return model;
}

/**
 * Validate the authoritative `GET /v1/models` envelope.
 *
 * Discovery failures must be visible to callers. Unknown model ids and
 * reasoning identifiers are preserved exactly; no default model, context,
 * reasoning mode, or pricing is synthesized when the server omits data.
 */
export function parseModelList(payload: unknown): ModelList {
  if (!isRecord(payload) || payload.object !== 'list' || !Array.isArray(payload.data)) {
    return invalid('expected an object with object="list" and a data array.', payload);
  }
  return {
    ...(payload as unknown as ModelList),
    object: 'list',
    data: payload.data.map((entry) => parseModel(entry)),
  };
}

/** Validate one model entry using the same rules as list discovery. */
export function parseModelEntry(payload: unknown): Model {
  return parseModel(payload);
}