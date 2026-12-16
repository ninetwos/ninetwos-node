/**
 * Public API contract types for the NineTwo's inference API.
 *
 * These types are the transport boundary. They deliberately do not import
 * from `src/generated`: the generated OpenAPI projection may be replaced at
 * any time without changing billing-sensitive transport behaviour.
 *
 * Vendored contract provenance is recorded in `src/generated/README.md`.
 */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatFunctionTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
    strict?: boolean;
  };
}

export type ChatToolChoice =
  | 'none'
  | 'auto'
  | 'required'
  | { type: 'function'; function: { name: string } };

export type ChatResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | { type: 'json_schema'; json_schema: Record<string, unknown> };

/**
 * Model-defined reasoning identifier.
 *
 * This is intentionally a validated string rather than a consumer enum:
 * `GET /v1/models` advertises the identifiers each model supports, including
 * future values the SDK does not know about. Structural validation lives in
 * `isValidReasoningEffort`.
 */
export type ReasoningEffort = string;

export interface ChatMessage {
  role: ChatRole;
  content: string | ChatContentPart[] | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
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
  /** Optional model-defined context profile (e.g. standard or extended). */
  context_profile?: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  stop?: string[];
  reasoning_effort?: ReasoningEffort;
  tools?: ChatFunctionTool[];
  tool_choice?: ChatToolChoice;
  parallel_tool_calls?: boolean;
  response_format?: ChatResponseFormat;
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
    /** Final answer text; may be empty/null when the backend emits reasoning separately. */
    content: string | null;
    /** Unstable, unmodelled backend passthrough. */
    reasoning_content?: string;
    /** Tool calls emitted by the model, when the request enabled tools. */
    tool_calls?: ChatToolCall[];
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
    /** Unstable, unmodelled backend passthrough; not accumulated by the SDK. */
    reasoning_content?: string;
    tool_calls?: ChatToolCall[];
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

export interface ContextWindowLimits {
  /** Capability-profile context window; null when unknown. */
  profile: number | null;
  /** Serving/release context window; null when unknown. */
  serving: number | null;
  /** Safe client context window: min(profile, serving) when both are known. */
  effective: number | null;
}

export interface MaxOutputTokenLimits {
  /** Capability-profile output cap; null when unknown. */
  profile: number | null;
  /** Serving/release output cap; null when unknown. */
  serving: number | null;
  /** Safe effective cap: min(profile, serving) when both are known. */
  effective: number | null;
  /** Recommended client cap; currently equal to effective. */
  recommended: number | null;
}

export interface ModelLimits {
  context_window: ContextWindowLimits;
  max_output_tokens: MaxOutputTokenLimits;
}

export interface ModelFeatures {
  streaming: boolean | null;
  cancellation: boolean | null;
  execution_lookup: boolean | null;
  tool_calls: boolean | null;
  /** No authoritative reasoning capability flag; null means not advertised. */
  reasoning_effort: ReasoningEffort | null;
}

/**
 * Versioned dynamic capability projection from `GET /v1/models`.
 * Limits are advisory client-facing values and must not be hardcoded.
 */
export interface ModelCapabilities {
  version: '1';
  limits: ModelLimits;
  features: ModelFeatures;
  /** Model-supported reasoning modes; independent of model identity. */
  reasoning_efforts?: ReasoningEffort[];
  /** Selection used when reasoning_effort is omitted; null means no declared default. */
  default_reasoning_effort?: ReasoningEffort | null;
}

export interface ModelContextProfile {
  id: string;
  display_name: string;
  context_window: number;
  max_output_tokens: number;
  default: boolean;
  qualification: 'unqualified' | 'qualified' | 'retired';
  /** Profile-specific price when the registry defines one; never inferred from another profile. */
  pricing?: ModelPricing;
}

export interface Model {
  id: string;
  object: 'model';
  owned_by: string;
  pricing?: ModelPricing;
  capabilities: ModelCapabilities;
  /** Available context settings for the same model identity. */
  context_profiles?: ModelContextProfile[];
  /** Convenience projection of capabilities.reasoning_efforts. */
  reasoning_efforts?: ReasoningEffort[];
  /** Selection used when reasoning_effort is omitted; null means no declared default. */
  default_reasoning_effort?: ReasoningEffort | null;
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

export interface MeteringUsage {
  /** Public metering uses input/output naming; chat completions use prompt/completion. */
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface MeteringRecord {
  id: string;
  execution_id: string;
  model: {
    id: string;
    name: string;
  };
  usage: MeteringUsage;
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
        details?: Record<string, unknown>;
      }
    | string;
}
