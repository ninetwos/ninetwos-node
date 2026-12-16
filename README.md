<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ninetwos/ninetwos-docs/main/public/media/ninetwos-white.svg">
    <img alt="NineTwo's" src="https://raw.githubusercontent.com/ninetwos/ninetwos-docs/main/public/media/ninetwos-black.svg" width="220">
  </picture>
</p>

# NineTwo's TypeScript SDK

The official TypeScript/JavaScript SDK for NineTwo's inference API. Package: `@ninetwos-/sdk`.

[![npm](https://img.shields.io/npm/v/@ninetwos-/sdk?label=npm)](https://www.npmjs.com/package/@ninetwos-/sdk) [![Node](https://img.shields.io/badge/node-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/) [![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Documentation](https://docs.ninetwos.com) · [Console](https://console.ninetwos.com) · [API reference](https://docs.ninetwos.com/docs/api-reference) · [Releases](https://github.com/ninetwos/ninetwos-node/releases)

## Installation

```bash
npm install @ninetwos-/sdk
```

Node.js 22 or newer is required. The package is ESM-only and has zero runtime
dependencies.

## Quick start

```ts
import { NinetwosClient } from '@ninetwos-/sdk';

const client = new NinetwosClient({
  apiKey: process.env.NINETWOS_API_KEY!,
});

const model = await client.models.retrieve('your-model-id');
const maxOutput = model.capabilities.limits.max_output_tokens.recommended;
if (maxOutput === null) {
  throw new Error('The selected model did not advertise a safe output cap.');
}
const completion = await client.chat.completions.create(
  {
    model: model.id,
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: maxOutput,
  },
  { idempotencyKey: 'order-123-attempt-1' },
);

console.log(completion.choices[0]?.message.content);
console.log(completion.usage);
```

`NINETWOS_API_KEY` and `NINETWOS_BASE_URL` are read from the environment when
constructor options are omitted. The default origin is
`https://api.ninetwos.com`. `model` is required and caller-selected; the SDK
never substitutes a model identity.

## Design principles

- **ESM only.** Node 22+ is the supported runtime; a CommonJS build is not
  emitted.
- **Native `fetch` with explicit transport control.** No generated client and no
  runtime dependencies.
- **Server-authoritative money and usage.** The SDK never computes charges,
  token usage, or settlement outcomes.
- **Dynamic capabilities.** Context/output limits and feature flags come from
  the versioned `GET /v1/models` projection.
- **Node-only API keys.** The client refuses browser-like runtimes and
  non-HTTPS non-loopback origins. Keys are never included in errors, operation
  state, or logs.

## API

| Method | Description |
| --- | --- |
| `client.models.list()` | Models available to the key, including dynamic capabilities. |
| `client.models.retrieve(id)` | Find a discoverable model and its capabilities. |
| `client.chat.completions.create(request, options?)` | Non-streaming or streaming chat completion. |
| `client.chat.completions.stream(request, options?)` | Streaming chat completion. |
| `client.chat.completions.operation(request, options?)` | Create/reuse one logical operation identity. |
| `client.chat.completions.replay(operation)` | Replay the same key and canonical payload. |
| `client.requests.retrieve(id)` | Server-authoritative request lifecycle state. |
| `client.usage.list({ from, to, key })` | Metered usage and authoritative summary. |
| `client.operations.get/list/restore` | Inspect or restore recovery state. |
| `client.agents.list()/retrieve(id)` | Shared agent configurations and library. |
| `client.agents.create/update/instantiate` | Versioned `ninetwos.agent/v1` configuration management. |
| `client.agents.executions.create/list/retrieve/cancel` | Queue and inspect durable Agent Core executions. |

### Shared agent configurations

Account and agent calls use a scoped `ntwd_` CLI/device token rather than an
inference API key. Pass the token as `apiKey`; requests are sent only to the
configured API origin.

```ts
const account = new NinetwosClient({
  apiKey: process.env.NINETWOS_DEVICE_TOKEN,
  baseUrl: 'https://api.ninetwos.com',
});
const { agents, library } = await account.agents.list();
const agent = await account.agents.create({ config }); // ninetwos.agent/v1
const execution = await account.agents.executions.create({
  agentId: agent.id,
  input: 'Review the authorized repository scope',
  idempotencyKey: 'review-2026-12-16',
});
const status = await account.agents.executions.retrieve(execution.id);
```

Execution snapshots are immutable versioned configurations. The SDK does not
contain a second agent runtime and does not fabricate a model when none is
configured. Custom Agents, library entries, Missions and worker executions all
use the same account records.

### Dynamic model capabilities

`GET /v1/models` is the availability authority and returns a versioned
capability projection. Limits are dynamic; the SDK does not hardcode context or
output limits.

```ts
const model = await client.models.retrieve('your-model-id');
model.capabilities.limits.context_window.effective; // safe client context window
model.capabilities.limits.max_output_tokens.recommended; // safe output cap
model.capabilities.features.streaming; // boolean | null

// Reasoning identifiers are model data, not an SDK enum.
model.reasoning_efforts; // e.g. ['none', 'minimal'] or a future set
model.default_reasoning_effort; // string | null | undefined
```

`effective` and `recommended` are the minimum of profile and serving values
when both are known. Feature values may be `null` when no authoritative source
exists. Helper functions `effectiveContextWindow(model)`,
`recommendedMaxOutputTokens(model)`, `modelReasoningEfforts(model)`,
`modelDefaultReasoningEffort(model)` and `modelFeature(model, flag)` are also
exported. `modelReasoningEfforts` returns an empty list when discovery
advertises no reasoning capability, so consumers can omit the control.
When `reasoning_effort` is omitted the SDK leaves it out of the wire payload.
The literal `default` is a UI-only selection and is rejected; represent it by
omitting `reasoning_effort`.

### Streaming

```ts
const stream = await client.chat.completions.stream(
  {
    model: 'your-model-id',
    messages: [{ role: 'user', content: 'Write a haiku' }],
    max_completion_tokens: 100,
    stream_options: { include_usage: true },
  },
  { idempotencyKey: 'haiku-1' },
);

for await (const event of stream) {
  if (event.type === 'chunk') process.stdout.write(event.chunk.choices[0]?.delta.content ?? '');
  if (event.type === 'usage') console.log('authoritative usage', event.usage);
}

const completion = await stream.finalCompletion();
```

`stream_options` is validated strictly (only a boolean `include_usage` is
allowed) and preserved exactly as supplied. Set
`stream_options: { include_usage: true }` to receive the authoritative usage
frame. `finalCompletion()` throws `MissingUsageError` rather than inventing
usage if the server did not provide it. Streams are replayable within the
process; a second consumer sees the same events. The SDK never blindly
restarts an interrupted stream.

If a same-key streaming retry reaches an already-settled execution, the server
replays it as a normal JSON `chat.completion` (`Content-Type:
application/json`), not SSE. The SDK surfaces that as a completed replay:
`stream.replayed === true`, `stream.replay` metadata, one `completion` event,
and `finalCompletion()` returning the stored completion. It does not issue a
second dispatch or pretend the replay was a live SSE stream.

### AbortSignal

Every request accepts `signal`. Aborting is a **local** action:

```ts
const controller = new AbortController();
const pending = client.chat.completions.create(request, {
  idempotencyKey: 'abort-example',
  signal: controller.signal,
});
controller.abort();
```

A `LocalAbortError` means the local HTTP request stopped. Once dispatched, the
server may still execute and settle the operation. Use the operation's
`recover()` to learn the authoritative outcome.

## Idempotency and recovery

One logical operation = one immutable idempotency key + one canonical payload.
The SDK canonicalises the request (sorted keys, `undefined` omitted, stable
array order) and sends that exact JSON on every retry/replay.

Idempotency keys must be 1–200 printable, non-whitespace characters. The SDK
rejects blank, whitespace and control-character keys locally with
`idempotency_key_required` before any network call.

Structural validation also happens before any network call: the request must
be an object, messages must be valid objects, `stream` must be a boolean
(`invalid_stream`, never coerced), and documented parameter types are checked.
Durable replay is resolved before serving dependencies, so a completed retry
works during a model/serving outage and creates no new financial or metering
rows. Reusing a key from a different credential is an
`idempotency_conflict`.

- Same key + same payload: replays the stored result; no second dispatch.
- Same key + different payload: `IdempotencyConflictError` **before** network.
- Concurrent duplicates in one process coalesce; across processes the server
  returns `execution_in_progress`, and the SDK reconciles via request status
  and same-key replay.
- Connection failures that are provably before dispatch (DNS, refused,
  unreachable) are retried with the same identity.
- Ambiguous post-dispatch failures are **not** blindly retried. The SDK uses
  `GET /v1/requests/{id}` and same-key replay to recover the server outcome.
- `requires_review` is surfaced as `ReconciliationRequiredError`. Persist
  `error.operation` and call `client.operations.restore(...).recover()` later.
- A timeout or dropped connection never creates a new idempotency key.

```ts
try {
  await client.chat.completions.create(request, { idempotencyKey: 'order-123' });
} catch (error) {
  if (error instanceof ReconciliationRequiredError) {
    const pending = error.operation; // JSON-serializable
    // later, possibly in another process:
    const restored = client.operations.restore(pending);
    const result = await restored.recover();
  }
}
```

### Retry and timeout policy

| Setting | Default | Notes |
| --- | --- | --- |
| `retry.maxRetries` | 2 | Retries only pre-dispatch connection failures and 429. |
| `retry.baseDelayMs` / `maxDelayMs` | 250 / 5000 | Exponential backoff with jitter. |
| `retry.retryOn429` | true | Honors `Retry-After`. |
| `timeoutMs` | 600000 | Non-streaming total/header timeout. |
| `streamIdleTimeoutMs` | 60000 | Maximum gap between SSE chunks. |
| `recovery.mode` | `automatic` | Same-key recovery for ambiguous non-streaming outcomes. |
| `recovery.timeoutMs` | 30000 | Overall recovery deadline. |

Streaming calls do not have a total duration cap; they are bounded by
`headersTimeoutMs` (default 600s) and `streamIdleTimeoutMs`. Set
`recovery.mode: 'manual'` to handle ambiguous outcomes yourself.

## Errors

All public errors use the single coded envelope
`{ "error": { "code", "message", "details?" } }`. All errors extend
`NinetwosError` with `code`, `status`, `requestId`, `body`, `details`,
`retryable`, `ambiguous`, `retryClass` and optional `operation` recovery state.
`retryClass` is one of `no`, `same_key`, `same_key_after_delay`, `new_key`,
`poll_request` or `operator` from the qualified error catalogue.

Notable classes: `AuthenticationError`, `PermissionError`, `InvalidRequestError`,
`InsufficientFundsError`, `RateLimitError`, `IdempotencyConflictError`,
`RequestInProgressError`, `OutcomeUnknownError`,
`ReconciliationRequiredError`, `RequestFailedError`, `RequestCancelledError`,
`ConnectionError`, `TimeoutError`, `LocalAbortError`,
`ResponseInterruptedError`, `StreamInterruptedError`, `MissingUsageError`.

`ConnectionError.beforeDispatch === true` is the only connection failure the
SDK retries automatically for POST. `LocalAbortError` never claims the server
cancelled or waived a charge.

## Development

```bash
npm ci
npm run typecheck
npm test              # real SDK logic against a local HTTP server
npm run build
npm run test:built    # tests the built ESM artifact
npm run verify:deps   # zero runtime deps + approved dev licenses
npm run pack:test     # clean pack/install/import smoke test
npm run generate:types
```

See [docs/transport-boundaries.md](docs/transport-boundaries.md) for the shared
CLI/MCP/CI transport contract and
[docs/contract-integration.md](docs/contract-integration.md) for contract
integration notes.

## Support and security

- [Documentation](https://docs.ninetwos.com)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Support](SUPPORT.md)

## License

MIT © NineTwo's. See [LICENSE](LICENSE).
