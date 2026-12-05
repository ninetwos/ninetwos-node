# @ninetwos-/sdk

Official **Node.js 22+** TypeScript/JavaScript SDK for the NINETWO's Zuv inference API.

> Pre-release: `0.1.0-pre.0`. This package is not published to npm from this
> repository. Install it from a packed tarball or a git checkout until DE-00A
> and release automation are accepted.

## Design constraints

- **ESM only.** Node 22+ is the supported runtime; CLI, MCP and CI consumers all
  run on Node. A CommonJS build is intentionally not emitted: it would add a
  dual-package hazard without a current consumer. Add one only when a concrete
  consumer requires it.
- **Native `fetch` with explicit transport control.** No generated client and no
  runtime dependencies. Connection handling, timeouts, retries and recovery are
  hand-qualified.
- **Server-authoritative money and usage.** The SDK never computes charges,
  token usage or settlement outcomes. It returns the server's `usage` and
  request state unchanged.
- **Dynamic capabilities.** Context/output limits and feature flags come from
  the versioned `GET /v1/models` projection; no protocol limit is hardcoded.
- **Node-only API keys.** The client refuses browser-like runtimes and non-HTTPS
  non-loopback origins. Keys are never included in errors, operation state or
  logs.

## Install (pre-release)

```bash
npm run build
npm pack
npm install ./ninetwos--sdk-0.1.0-pre.0.tgz
```

## Quick start

```ts
import { NinetwosClient } from '@ninetwos-/sdk';

const client = new NinetwosClient({
  apiKey: process.env.NINETWOS_API_KEY!,
  baseUrl: process.env.NINETWOS_BASE_URL!, // canonical API origin
});

const models = await client.models.list();

const completion = await client.chat.completions.create(
  {
    model: 'zuv-0.5',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 100,
  },
  { idempotencyKey: 'order-123-attempt-1' },
);

console.log(completion.choices[0]?.message.content);
console.log(completion.usage); // server-authoritative
```

`NINETWOS_API_KEY` and `NINETWOS_BASE_URL` are used when constructor options are
omitted. The default origin is `https://api.ninetwos.com`; set the environment
variable for staging/local deployments.

`model` is required and caller-selected. The SDK never inserts or substitutes a
model identity; it sends the caller's value unchanged and the server remains
authoritative for the models it accepts.

## API

| Method | Description |
| --- | --- |
| `client.models.list()` | Models that completed public discovery for the key, including dynamic capabilities. |
| `client.models.retrieve(id)` | Find a discoverable model and its capabilities. |
| `client.models.capabilities(id)` | Versioned capability projection (limits + feature flags). |
| `client.chat.completions.create(request, options?)` | Non-streaming chat completion (or streaming when `stream: true`). |
| `client.chat.completions.stream(request, options?)` | Streaming chat completion. |
| `client.chat.completions.operation(request, options?)` | Create/reuse one logical operation identity. |
| `client.chat.completions.replay(operation)` | Replay the same key + canonical payload. |
| `client.requests.retrieve(id)` | Server-authoritative request lifecycle state. |
| `client.usage.list({ from, to, key })` | Metered usage and authoritative summary. |
| `client.operations.get/list/restore` | Inspect or restore recovery state. |

### Dynamic model capabilities

`GET /v1/models` is the availability authority and returns a versioned
capability projection. Limits are dynamic; the SDK does not hardcode context or
output limits.

```ts
const model = await client.models.retrieve('zuv-0.5');
model.capabilities.limits.context_window.effective; // safe client context window
model.capabilities.limits.max_output_tokens.recommended; // safe output cap
model.capabilities.features.streaming; // boolean | null
```

`effective` and `recommended` are the minimum of profile and serving values
when both are known. Feature values may be `null` when no authoritative source
exists. Helper functions `effectiveContextWindow(model)`,
`recommendedMaxOutputTokens(model)` and `modelFeature(model, flag)` are also
exported.

### Streaming

```ts
const stream = await client.chat.completions.stream(
  {
    model: 'zuv-0.5',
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
[docs/de-00a-integration.md](docs/de-00a-integration.md) for generated-type
replacement points.

## License

MIT