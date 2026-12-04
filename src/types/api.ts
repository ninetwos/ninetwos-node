/**
 * Hand-qualified public API contract for the NINETWO's inference API.
 *
 * These types are the transport boundary. They deliberately do not import
 * from `src/generated`: DE-00A may replace the generated OpenAPI projection at
 * any time without changing billing-sensitive transport behaviour.
 *
 * Source of truth inspected: ninetwos/ninetwos-platform@f49e10c579af0224d6e2458d3ee83a3223b1fb51
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export type ReasoningEffort = 'low' | 'xhigh';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface StreamOptions {
  include_usage?: boolean;
}

export interface ChatCompletionBase {
  /**
   * Caller-selected model identifier. The SDK never substitutes a default;
   * the server remains authoritative for the models it accepts.
   */
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  stop?: string[];
  reasoning_effort?: ReasoningEffort;
  stream?: boolean;
  stream_options?: StreamOptions;
}

/**
 * The server accepts `max_tokens` as a compatibility alias and prefers
 * `max_completion_tokens` when both are present. The SDK normalises either
 * spelling to `max_completion_tokens` on the wire so operation identity is
 * stable.
 */
export type ChatCompletionRequest = ChatCompletionBase &
  (
    | { max_completion_tokens: number; max_tokens?: number }
    | { max_completion_tokens?: number; max_tokens: number }
  );

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionChoice {
  index: number;
  message: {
    role: string;
    content: string;
  };
  finish_reason: string;
}

export interface ChatCompletion {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  /** Server-authoritative usage. Never computed or adjusted by the SDK. */
  usage: TokenUsage;
}

export interface ChatCompletionChunkChoice {
  index: number;
  delta: {
    role?: string;
    content?: string;
  };
  finish_reason: string | null;
}

export interface ChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: ChatCompletionChunkChoice[];
  usage?: TokenUsage;
}

export interface ModelPricing {
  currency: string;
  input_per_million_tokens: string;
  output_per_million_tokens: string;
}

export interface Model {
  id: string;
  object: 'model';
  owned_by: string;
  pricing?: ModelPricing;
}

export interface ModelList {
  object: 'list';
  data: Model[];
}

export type RequestLifecycleStatus =
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'requires_review';

export interface RequestState {
  id: string;
  status: RequestLifecycleStatus;
  status_detail: string;
  input_tokens: number | null;
  output_tokens: number | null;
  finish_reason: string | null;
  dispatched_at: string | null;
  first_token_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface UsagePrice {
  currency: string;
  input_per_million_tokens: string;
  output_per_million_tokens: string;
}

export interface MeteringRecord {
  id: string;
  execution_id: string;
  model: {
    id: string;
    name: string;
  };
  usage: TokenUsage;
  finish_reason: string;
  outcome: 'completed' | 'cancelled' | 'infrastructure_failure';
  price: UsagePrice | null;
  evidence: {
    digest: string;
    model_revision: string;
    tokenizer_revision: string;
    price_revision: string;
  };
  created_at: string;
}

export interface UsageSummary {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  measured: number;
  errors: number;
  completed: number;
  cancelled: number;
  infrastructure_failures: number;
}

export interface UsageList {
  object: 'list';
  summary: UsageSummary;
  data: MeteringRecord[];
}

export interface UsageQuery {
  /** Inclusive UTC date, YYYY-MM-DD. */
  from?: string;
  /** Inclusive UTC date, YYYY-MM-DD. */
  to?: string;
  /** Credential ID filter; must belong to the authenticated project. */
  key?: string;
}

/** Server error envelope: `{ error: { code, message } }` or `{ error: string }`. */
export interface ServerErrorEnvelope {
  error?:
    | {
        code?: string;
        message?: string;
      }
    | string;
}