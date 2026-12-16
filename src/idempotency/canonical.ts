import { createHash } from 'node:crypto';
import { InvalidRequestError } from '../errors.js';
import { isValidModelId, isValidReasoningEffort } from '../model-identifiers.js';
import type {
  ChatCompletionRequest,
  ChatContentPart,
  ChatFunctionTool,
  ChatMessage,
  ChatResponseFormat,
  ChatToolCall,
  ChatToolChoice,
  ReasoningEffort,
  StreamOptions,
} from '../types/api.js';

/** Contract: 1–200 printable, non-whitespace characters; no controls. */
export function isValidIdempotencyKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 200 &&
    !/[\p{Cc}\s]/u.test(value)
  );
}

/** Validate an idempotency key before any network call. */
export function assertIdempotencyKey(value: unknown): string {
  if (!isValidIdempotencyKey(value)) {
    throw new InvalidRequestError(
      'Idempotency-Key must be 1–200 printable, non-whitespace characters.',
      { code: 'idempotency_key_required', status: 400 },
    );
  }
  return value;
}

/**
 * Strict `stream_options` validation matching the qualified contract.
 * Unknown properties and non-boolean `include_usage` are rejected.
 */
export function normalizeStreamOptions(value: unknown): StreamOptions | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidRequestError('stream_options must be an object.', {
      code: 'invalid_stream_options',
      status: 400,
    });
  }
  const candidate = value as Record<string, unknown>;
  for (const key of Object.keys(candidate)) {
    if (key !== 'include_usage') {
      throw new InvalidRequestError('stream_options contains unsupported properties.', {
        code: 'invalid_stream_options',
        status: 400,
      });
    }
  }
  if ('include_usage' in candidate && typeof candidate.include_usage !== 'boolean') {
    throw new InvalidRequestError('stream_options.include_usage must be a boolean.', {
      code: 'invalid_stream_options',
      status: 400,
    });
  }
  return 'include_usage' in candidate
    ? { include_usage: candidate.include_usage as boolean }
    : {};
}

/**
 * Deterministic JSON canonicalisation used for idempotency identity.
 *
 * Rules: object keys sorted, `undefined` omitted, array order preserved,
 * non-finite numbers rejected. The resulting string is both the wire body and
 * the input to the payload digest, so a replay is byte-identical.
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(normalize(value, new Set()));
}

function normalize(value: unknown, seen: Set<object>): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError('Canonical payload cannot contain non-finite numbers.');
      }
      return value;
    case 'undefined':
      return undefined;
    case 'bigint':
    case 'function':
    case 'symbol':
      throw new TypeError(`Canonical payload cannot contain ${typeof value} values.`);
    case 'object':
      break;
    default:
      throw new TypeError('Unsupported canonical payload value.');
  }

  const object = value as object;
  if (seen.has(object)) throw new TypeError('Canonical payload cannot contain cycles.');
  seen.add(object);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        const normalized = normalize(entry, seen);
        return normalized === undefined ? null : normalized;
      });
    }
    const record = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const normalized = normalize(record[key], seen);
      if (normalized !== undefined) output[key] = normalized;
    }
    return output;
  } finally {
    seen.delete(object);
  }
}

export function payloadDigest(canonicalPayload: string): string {
  return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

function invalid(code: string, message: string): never {
  throw new InvalidRequestError(message, { code, status: 400 });
}

function validateMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    return invalid('invalid_messages', 'Supply between 1 and 100 messages.');
  }
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return invalid('invalid_messages', `Message ${index} must be an object.`);
    }
    const message = entry as Record<string, unknown>;
    if (
      typeof message.role !== 'string' ||
      !['system', 'user', 'assistant', 'tool'].includes(message.role)
    ) {
      return invalid(
        'invalid_message_role',
        `Message ${index}: role must be system, user, assistant or tool.`,
      );
    }
    let content: ChatMessage['content'] = null;
    if (typeof message.content === 'string') {
      if (message.content.length > 32_768) {
        return invalid(
          'invalid_message_content',
          `Message ${index}: content must be at most 32768 characters.`,
        );
      }
      content = message.content;
    } else if (Array.isArray(message.content)) {
      let textLength = 0;
      for (const raw of message.content) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          return invalid(
            'invalid_message_content',
            `Message ${index}: invalid content part.`,
          );
        }
        const part = raw as Record<string, unknown>;
        if (part.type === 'text' && typeof part.text === 'string') {
          textLength += part.text.length;
        } else if (
          part.type === 'image_url' &&
          typeof part.image_url === 'object' &&
          part.image_url !== null &&
          !Array.isArray(part.image_url) &&
          typeof (part.image_url as Record<string, unknown>).url === 'string'
        ) {
          const url = (part.image_url as Record<string, unknown>).url as string;
          if (url.length > 32_768) {
            return invalid(
              'invalid_message_content',
              `Message ${index}: invalid image content.`,
            );
          }
        } else {
          return invalid(
            'invalid_message_content',
            `Message ${index}: unsupported content part.`,
          );
        }
      }
      if (textLength > 32_768) {
        return invalid(
          'invalid_message_content',
          `Message ${index}: content must be at most 32768 characters.`,
        );
      }
      content = message.content as ChatContentPart[];
    } else if (message.content !== null && message.content !== undefined) {
      return invalid(
        'invalid_message_content',
        `Message ${index}: content must be a string, content parts, or null.`,
      );
    }
    const result: ChatMessage = {
      role: message.role as ChatMessage['role'],
      content,
    };
    if (message.tool_calls !== undefined) {
      if (!Array.isArray(message.tool_calls) || message.tool_calls.length > 64) {
        return invalid(
          'invalid_tool_calls',
          `Message ${index}: tool_calls must be a bounded array.`,
        );
      }
      result.tool_calls = message.tool_calls.map((raw, toolIndex) => {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          return invalid(
            'invalid_tool_calls',
            `Message ${index} tool call ${toolIndex} is invalid.`,
          );
        }
        const call = raw as Record<string, unknown>;
        const fn = call.function as Record<string, unknown> | undefined;
        if (
          typeof call.id !== 'string' ||
          call.type !== 'function' ||
          !fn ||
          typeof fn.name !== 'string' ||
          typeof fn.arguments !== 'string' ||
          !/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(fn.name)
        ) {
          return invalid(
            'invalid_tool_calls',
            `Message ${index} tool call ${toolIndex} is invalid.`,
          );
        }
        const normalized: ChatToolCall = {
          id: call.id,
          type: 'function',
          function: { name: fn.name, arguments: fn.arguments },
        };
        return normalized;
      });
    }
    if (message.tool_call_id !== undefined) {
      if (typeof message.tool_call_id !== 'string' || !message.tool_call_id) {
        return invalid(
          'invalid_tool_calls',
          `Message ${index}: tool_call_id is invalid.`,
        );
      }
      result.tool_call_id = message.tool_call_id;
    }
    if (message.role === 'tool' && !result.tool_call_id) {
      return invalid(
        'invalid_tool_calls',
        `Message ${index}: tool messages require tool_call_id.`,
      );
    }
    if (message.name !== undefined) {
      if (typeof message.name !== 'string' || !message.name) {
        return invalid('invalid_messages', `Message ${index}: name is invalid.`);
      }
      result.name = message.name;
    }
    return result;
  });
}

function normalizeTools(value: unknown): ChatFunctionTool[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) {
    return invalid('invalid_tools', 'tools must be a bounded array of function tools.');
  }
  return value.map((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return invalid('invalid_tools', `Tool ${index} is invalid.`);
    }
    const tool = raw as Record<string, unknown>;
    const fn = tool.function as Record<string, unknown> | undefined;
    if (
      tool.type !== 'function' ||
      !fn ||
      typeof fn.name !== 'string' ||
      !/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(fn.name) ||
      (fn.parameters !== undefined &&
        (typeof fn.parameters !== 'object' ||
          fn.parameters === null ||
          Array.isArray(fn.parameters)))
    ) {
      return invalid('invalid_tools', `Tool ${index} is invalid.`);
    }
    return {
      type: 'function',
      function: {
        name: fn.name,
        ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
        ...(fn.parameters !== undefined
          ? { parameters: fn.parameters as Record<string, unknown> }
          : {}),
        ...(typeof fn.strict === 'boolean' ? { strict: fn.strict } : {}),
      },
    };
  });
}

function normalizeToolChoice(value: unknown): ChatToolChoice | undefined {
  if (value === undefined) return undefined;
  if (value === 'none' || value === 'auto' || value === 'required') return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalid('invalid_tool_choice', 'tool_choice is invalid.');
  }
  const choice = value as Record<string, unknown>;
  const fn = choice.function as Record<string, unknown> | undefined;
  if (choice.type !== 'function' || !fn || typeof fn.name !== 'string') {
    return invalid('invalid_tool_choice', 'tool_choice is invalid.');
  }
  return { type: 'function', function: { name: fn.name } };
}

function normalizeResponseFormat(value: unknown): ChatResponseFormat | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalid('invalid_response_format', 'response_format must be an object.');
  }
  const format = value as Record<string, unknown>;
  if (format.type === 'text' || format.type === 'json_object') {
    return { type: format.type };
  }
  if (
    format.type === 'json_schema' &&
    typeof format.json_schema === 'object' &&
    format.json_schema !== null &&
    !Array.isArray(format.json_schema)
  ) {
    return {
      type: 'json_schema',
      json_schema: format.json_schema as Record<string, unknown>,
    };
  }
  return invalid('invalid_response_format', 'response_format is invalid.');
}

export interface CanonicalChatRequest {
  /** Canonical JSON body sent on the wire. */
  canonicalPayload: string;
  payloadDigest: string;
  /** Normalised request used to build the body. */
  request: ChatCompletionRequest;
}

/**
 * Build the exact wire representation for a chat completion.
 *
 * The server validates and re-canonicalises its own subset of fields. We send
 * only those fields (no `undefined`, no caller-specific extras) so the
 * SDK-side digest and the server-side payload digest describe the same
 * logical operation.
 */
export function canonicalChatRequest(input: ChatCompletionRequest): CanonicalChatRequest {
  // Structural validation mirrors the qualified contract. It runs before
  // canonicalisation/replay identity so malformed input is never coerced.
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return invalid('invalid_request', 'Request body must be a JSON object.');
  }
  const candidate = input as unknown as Record<string, unknown>;

  if (!isValidModelId(candidate.model)) {
    return invalid(
      'invalid_model',
      'model must be a registered model identifier (lowercase letters, digits, dot, underscore or hyphen).',
    );
  }

  const contextProfile = candidate.context_profile;
  if (
    contextProfile !== undefined &&
    (typeof contextProfile !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,49}$/.test(contextProfile))
  ) {
    return invalid('invalid_context_profile', 'context_profile must be a valid profile identifier.');
  }

  const messages = validateMessages(candidate.messages);

  const maxCompletionTokens = candidate.max_completion_tokens ?? candidate.max_tokens;
  if (
    typeof maxCompletionTokens !== 'number' ||
    !Number.isInteger(maxCompletionTokens) ||
    maxCompletionTokens < 1
  ) {
    return invalid(
      'invalid_max_completion_tokens',
      'max_completion_tokens must be an integer of at least 1.',
    );
  }

  if (candidate.stream !== undefined && typeof candidate.stream !== 'boolean') {
    return invalid('invalid_stream', 'stream must be a boolean.');
  }
  const stream = candidate.stream === true;

  const temperature = candidate.temperature;
  if (
    temperature !== undefined &&
    (typeof temperature !== 'number' ||
      !Number.isFinite(temperature) ||
      temperature < 0 ||
      temperature > 2)
  ) {
    return invalid('invalid_temperature', 'temperature must be between 0 and 2.');
  }
  const topP = candidate.top_p;
  if (
    topP !== undefined &&
    (typeof topP !== 'number' || !Number.isFinite(topP) || topP < 0 || topP > 1)
  ) {
    return invalid('invalid_top_p', 'top_p must be between 0 and 1.');
  }
  const stop = candidate.stop;
  if (
    stop !== undefined &&
    (!Array.isArray(stop) || stop.length > 4 || !stop.every((entry) => typeof entry === 'string'))
  ) {
    return invalid('invalid_stop', 'stop must be an array of at most 4 strings.');
  }
  const reasoningEffort = candidate.reasoning_effort;
  if (reasoningEffort !== undefined && !isValidReasoningEffort(reasoningEffort)) {
    return invalid(
      'invalid_reasoning_effort',
      'reasoning_effort must be a valid model-defined reasoning identifier; "default" is a UI-only selection.',
    );
  }

  const streamOptions = normalizeStreamOptions(candidate.stream_options);
  const tools = normalizeTools(candidate.tools);
  const toolChoice = normalizeToolChoice(candidate.tool_choice);
  const parallelToolCalls = candidate.parallel_tool_calls;
  if (parallelToolCalls !== undefined && typeof parallelToolCalls !== 'boolean') {
    return invalid('invalid_tool_choice', 'parallel_tool_calls must be a boolean.');
  }
  const responseFormat = normalizeResponseFormat(candidate.response_format);
  const request: ChatCompletionRequest = {
    model: candidate.model,
    ...(contextProfile !== undefined ? { context_profile: contextProfile as string } : {}),
    messages,
    max_completion_tokens: maxCompletionTokens,
    stream,
    ...(temperature !== undefined ? { temperature: temperature as number } : {}),
    ...(topP !== undefined ? { top_p: topP as number } : {}),
    ...(stop !== undefined ? { stop: [...(stop as string[])] } : {}),
    ...(reasoningEffort !== undefined
      ? { reasoning_effort: reasoningEffort as ReasoningEffort }
      : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
    ...(parallelToolCalls !== undefined
      ? { parallel_tool_calls: parallelToolCalls as boolean }
      : {}),
    ...(responseFormat !== undefined ? { response_format: responseFormat } : {}),
    // Preserve the caller's stream_options exactly; the server hashes it as
    // supplied. In particular, do not inject include_usage=true.
    ...(streamOptions !== undefined ? { stream_options: streamOptions } : {}),
  };

  const canonicalPayload = canonicalize(request);
  return { canonicalPayload, payloadDigest: payloadDigest(canonicalPayload), request };
}
