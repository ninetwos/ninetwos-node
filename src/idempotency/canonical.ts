import { createHash } from 'node:crypto';
import type { ChatCompletionRequest, ChatMessage } from '../types/api.js';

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

function normalizeMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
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
  const maxCompletionTokens = input.max_completion_tokens ?? input.max_tokens;
  if (maxCompletionTokens === undefined) {
    throw new TypeError('max_completion_tokens is required.');
  }

  const stream = input.stream === true;
  const includeUsage = input.stream_options?.include_usage;
  const request: ChatCompletionRequest = {
    model: input.model ?? 'zuv-0.5',
    messages: normalizeMessages(input.messages),
    max_completion_tokens: maxCompletionTokens,
    stream,
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    ...(input.top_p !== undefined ? { top_p: input.top_p } : {}),
    ...(input.stop !== undefined ? { stop: [...input.stop] } : {}),
    ...(input.reasoning_effort !== undefined
      ? { reasoning_effort: input.reasoning_effort }
      : {}),
    ...(stream
      ? { stream_options: { include_usage: includeUsage ?? true } }
      : includeUsage !== undefined
        ? { stream_options: { include_usage: includeUsage } }
        : {}),
  };

  const canonicalPayload = canonicalize(request);
  return { canonicalPayload, payloadDigest: payloadDigest(canonicalPayload), request };
}