# NineTwo's public contract integration

The SDK's generated projection is isolated so it can be regenerated without
changing reviewed transport or financial semantics.

## Vendored source

- Public contract release: [public-contract-v0.5.0](https://github.com/ninetwos/ninetwos-docs/releases/tag/public-contract-v0.5.0)
- Vendored snapshot: `de2-01-model-agnostic`
- Spec: `openapi/platform-de2-01.openapi.yaml`
- Spec SHA-256: `70ca211835bc4d2529d7a7ad68ca16811b65da7d0104a9ae76eaf857b9b07e69`
- Fixtures: `openapi/fixtures/*.json`

## Replaceable surface

| Path | Owner | Replacement rule |
| --- | --- | --- |
| `src/generated/platform-api.ts` | public contract | Replace wholesale. Do not hand-edit. |
| `openapi/platform-de2-01.openapi.yaml` | public contract | Replace with the accepted spec; update `scripts/generate-types.mjs` source metadata. |
| `openapi/fixtures/*.json` | public contract | Replace with the accepted contract fixtures; tests consume them. |
| `src/generated/README.md` | public contract | Update provenance. |
| `src/types/api.ts` | SDK (reviewed) | Keep as the transport contract; reconcile deliberately against generated schemas. |
| `src/transport/**`, `src/idempotency/**` | SDK | Must not import generated types. Billing-sensitive behavior is reviewed. |
| `src/streaming/**` | SDK | SSE/terminal/usage semantics are reviewed. |

## Current generation

```bash
npm run generate:types
```

- Source: the vendored public contract snapshot listed above
- Generator: `openapi-typescript@7.13.0` (exact dev dependency)
- Output: `src/generated/platform-api.ts` (committed for hermetic builds)
- CI check: regenerate and fail if the committed output differs.

The generated projection is also available to consumers as the
`@ninetwos-/sdk/generated` subpath. It is **not** re-exported from the package
root, so replacing it cannot accidentally change the stable SDK surface.

## Compatibility checklist for public contract

1. Replace `src/generated/platform-api.ts`, the vendored spec and fixtures.
2. Update `scripts/generate-types.mjs` (vendored snapshot metadata) and
   `src/generated/README.md`.
3. Run `npm run generate:types` and commit the reproducible output.
4. Run `npm run typecheck`, `npm test`, `npm run build`, `npm run test:built`,
   `npm run verify:deps`, `npm run pack:test`.
5. Compare generated schemas for `ChatCompletionRequest`, `ChatCompletion`,
   `ChatCompletionChunk`, `RequestState`, `UsageSummary`, `MeteringRecord`,
   `Model`, `ModelCapabilities` and `CodedError` against `src/types/api.ts`.
   If the server contract changed, update the reviewed types deliberately
   and add compatibility tests.
6. Keep transport behavior (idempotency, retry, recovery, usage authority)
   unchanged unless the server protocol itself changed.

## Verified contract facts the transport relies on

### Identity and canonicalization

- `model` is required and caller-selected. The SDK sends it unchanged and never
  substitutes a model identity or default. `reasoning_effort` is structurally
  validated as a model-defined identifier, not matched against a consumer
  enum.
- `POST /v1/chat/completions` requires `Idempotency-Key` with 1–200 printable,
  non-whitespace characters. Blank/control/whitespace keys are rejected with
  `400 idempotency_key_required`.
- The server canonicalises the validated request; the SDK sends only validated
  fields and normalises `max_tokens` to `max_completion_tokens`.
- Unknown top-level fields are accepted and ignored by the server; the SDK
  strips them from the canonical payload. `stream_options` accepts only a
  boolean `include_usage`; unknown properties and non-boolean values are
  rejected with `400 invalid_stream_options`.
- `stream_options` is preserved exactly as supplied. The SDK does not inject
  `include_usage` or any other field into caller identity.
- Structural validation precedes replay: top-level JSON must be an object
  (`invalid_request`), message entries must be objects (`invalid_messages`),
  `stream` must be boolean (`invalid_stream`), and documented parameter types
  are validated before any replay lookup. The SDK mirrors these checks locally
  and never coerces `stream: "true"` or `stream: 123`.
- Dynamic capability limits are enforced only for new/resumable work; a
  previously accepted request remains replayable.

### Dynamic capabilities

- `GET /v1/models` is the availability authority and returns a versioned
  `capabilities` projection (`version: '1'`).
- `limits.context_window.{profile,serving,effective}` and
  `limits.max_output_tokens.{profile,serving,effective,recommended}` are
  dynamic values, not protocol constants. The SDK never hardcodes them.
- `features.{streaming,cancellation,execution_lookup,tool_calls}` may be
  `null`; `reasoning_effort` is not advertised as an authoritative flag.
- Reasoning identifiers and defaults are model data. The SDK validates only
  the wire-safe identifier shape and passes `none`, `minimal`, `xhigh`, `max`,
  and future values through unchanged; omission remains omitted. The literal
  `default` is a UI-only selection and is rejected on the wire. There is no
  model-generation fallback or synthetic default reasoning mode.
- The SDK exposes these values through `models.list()`, `models.retrieve(id)`,
  `models.capabilities(id)` and the `effectiveContextWindow`,
  `recommendedMaxOutputTokens`, `modelReasoningEfforts`,
  `modelDefaultReasoningEffort` and `modelFeature` helpers.
- Discovery HTTP failures and malformed discovery payloads are surfaced
  explicitly. The SDK never fabricates a model, pricing, or capability
  metadata and never falls back to the first listed model.

### Coded errors and retry classes

- Every public error uses `{ "error": { "code", "message", "details?" } }`.
  The SDK exposes `code`, `details` and the catalogue `retryClass`.
- Retry classes: `no`, `same_key`, `same_key_after_delay`, `new_key`,
  `poll_request`, `operator`.
- `409 idempotency_conflict` means same key + different canonical payload, or
  the same key reused by a different credential in the project. It is never
  retried and never dispatches/charges. It is distinct from
  `409 execution_in_progress` / `execution_already_processing`, which are
  recoverable same-key states.
- `409 terminal_outcome` means a released/rejected execution; a new logical
  request requires a new key.
- `429 rate_limit_exceeded` includes `Retry-After`; `429 concurrency_limit`
  does not, but retains the reservation for a same-key retry.
- `503 inference_unavailable` is a definite pre-dispatch refusal; the same key
  becomes terminal. `503 inference_outcome_unknown` is ambiguous and must be
  recovered with the same key.

### Request identification and recovery

- `X-Request-Id` is the gateway execution UUID. It appears on successful
  responses, streaming headers, replays, and post-admission errors where an
  execution exists, including in-progress/processing 409s, post-reservation
  concurrency 429s and post-dispatch 503s.
- The SDK copies `X-Request-Id` into `error.requestId` and the operation's
  recovery state for every error response.
- A completed same-key/same-payload replay returns the stored response with
  `X-Request-Id`, even if the original request was streaming. For an
  originally streaming request this replay is a normal JSON
  `chat.completion` (`Content-Type: application/json`), not SSE. The SDK
  detects it in the streaming path and exposes a completed replay with
  `replayed=true`, replay metadata and a single `completion` event; it does
  not re-execute or feed JSON to the SSE parser.
- An unfinished same-key replay returns `409` with `X-Request-Id`.
- `GET /v1/requests/{id}` returns public lifecycle status; `requires_review`
  means the server has not finalized the outcome.
- Recovery without an id retries the same key/payload: settled work replays,
  in-flight work returns an id, reserved work resumes, and terminal
  released/rejected work returns `terminal_outcome`.
- Durable replay is resolved before endpoint resolution, health checks,
  tokenization, rate limiting or new charging. A completed retry therefore
  succeeds during a model/serving outage for requests with durable replay
  evidence and creates no new financial or metering rows. Historical rows
  without durable evidence fall back to the live path server-side; the SDK
  does not need to distinguish them.

### Streaming and usage

- Streaming is SSE. `[DONE]` is emitted only after settlement; a stream ending
  without `finish_reason`/`[DONE]` is interrupted, not completed.
- `stream_options.include_usage=true` controls the client-visible
  `{"usage":{...}}` frame. The gateway still settles from verified serving
  usage when the frame is not requested. The SDK never fabricates usage.
- `reasoning_content` is an unstable backend passthrough. It is typed for
  consumers but is not accumulated into the SDK's final completion.
- `GET /v1/usage` returns an authoritative `summary` for the same filters as
  `data`.
