export {
  NinetwosClient,
  type NinetwosClientOptions,
  type RecoveryOptions,
  type ResolvedRecoveryOptions,
} from './client.js';
export { Operation } from './idempotency/operation.js';
export { AgentsResource, AgentExecutionsResource } from './resources/agents.js';
export type {
  Agent,
  AgentDefinition,
  AgentDetail,
  AgentExecution,
  AgentExecutionLocation,
  AgentLibraryEntry,
  AgentLifecycle,
  AgentList,
  AgentScope,
  AgentVersion,
  CreateAgentInput,
  ExecuteAgentInput,
  InstantiateAgentInput,
  UpdateAgentInput,
} from './types/agents.js';
export type {
  OperationCallOptions,
  RecoveryCallOptions,
} from './idempotency/operation.js';
export type {
  OperationIdentity,
  OperationReason,
  PendingOperation,
} from './types/operation.js';
export {
  assertIdempotencyKey,
  canonicalize,
  canonicalChatRequest,
  isValidIdempotencyKey,
  normalizeStreamOptions,
  payloadDigest,
} from './idempotency/canonical.js';
export type { CanonicalChatRequest } from './idempotency/canonical.js';
export {
  effectiveContextWindow,
  effectiveMaxOutputTokens,
  modelCapabilities,
  modelDefaultReasoningEffort,
  modelFeature,
  modelHasReasoningControl,
  modelLimits,
  modelReasoningEfforts,
  modelSupportsReasoningEffort,
  recommendedMaxOutputTokens,
} from './capabilities.js';
export {
  MODEL_ID_PATTERN,
  REASONING_EFFORT_PATTERN,
  RESERVED_REASONING_EFFORTS,
  isValidModelId,
  isValidReasoningEffort,
  isValidReasoningEffortIdentifier,
} from './model-identifiers.js';
export { parseModelEntry, parseModelList } from './model-discovery.js';
export {
  NinetwosError,
  APIError,
  InvalidRequestError,
  AuthenticationError,
  PermissionError,
  NotFoundError,
  InsufficientFundsError,
  RateLimitError,
  ServiceUnavailableError,
  TerminalOutcomeError,
  InternalServerError,
  IdempotencyConflictError,
  RequestInProgressError,
  OutcomeUnknownError,
  RequestFailedError,
  RequestCancelledError,
  ReconciliationRequiredError,
  ConnectionError,
  TimeoutError,
  LocalAbortError,
  ResponseInterruptedError,
  InvalidResponseError,
  StreamInterruptedError,
  MissingUsageError,
  parseRetryAfter,
} from './errors.js';
export type { NinetwosErrorOptions, RetryClass, TimeoutPhase } from './errors.js';
export { ChatCompletionStream } from './streaming/chat-stream.js';
export type {
  ChatCompletionReplayInit,
  ChatCompletionReplayMetadata,
  ChatStreamEvent,
} from './streaming/chat-stream.js';
export { FetchTransport } from './transport/fetch-transport.js';
export type {
  Transport,
  TransportRequest,
  TransportResponse,
  TransportStreamResponse,
  TransportStreamState,
  TimeoutOptions,
  RetryOptions,
  ResolvedRetryOptions,
} from './transport/transport.js';
export { DEFAULT_RETRY, resolveRetry } from './transport/retry.js';
export type {
  ChatRole,
  ReasoningEffort,
  ChatMessage,
  StreamOptions,
  ChatCompletionRequest,
  TokenUsage,
  ChatCompletionChoice,
  ChatCompletion,
  ChatCompletionChunkChoice,
  ChatCompletionChunk,
  ModelPricing,
  Model,
  ModelList,
  ContextWindowLimits,
  MaxOutputTokenLimits,
  ModelLimits,
  ModelFeatures,
  ModelCapabilities,
  RequestLifecycleStatus,
  RequestState,
  UsagePrice,
  MeteringUsage,
  MeteringRecord,
  UsageSummary,
  UsageList,
  UsageQuery,
  ServerErrorEnvelope,
} from './types/api.js';
export { SDK_NAME, SDK_VERSION } from './version.js';

/** Alias matching the package name for `new Ninetwos()` ergonomics. */
export { NinetwosClient as Ninetwos } from './client.js';
export { NinetwosClient as default } from './client.js';