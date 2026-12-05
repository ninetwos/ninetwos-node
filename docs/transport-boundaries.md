# Shared transport boundaries (SDK → CLI / MCP / CI)

The SDK is intended to underpin the NineTwo's CLI, MCP server and CI automation.
Those consumers must share the same transport semantics rather than
reimplementing them. This document defines the boundary.

## Layering

```
CLI / MCP / CI
      │  typed calls, operation identity, recovery state
      ▼
NinetwosClient (resources: models, chat, requests, usage, operations)
      │  canonical payload + idempotency key + retry/recovery policy
      ▼
Transport interface (src/transport/transport.ts)
      │  FetchTransport: native fetch, timeouts, safe retries, errors
      ▼
NineTwo's API origin (HTTPS)
```

Rules:

1. **Only `FetchTransport` calls `fetch`.** CLI/MCP/CI must not bypass the
   transport to make raw HTTP calls with customer keys. This keeps timeout,
   retry, redaction and recovery behavior consistent.
2. **Transport never invents identity.** It receives an idempotency key and a
   canonical body from the operation layer. It must not generate a new key on
   retry or replay.
3. **Transport never interprets billing.** It returns server `usage`,
   `RequestState` and error envelopes unchanged. It does not compute charges,
   token counts or settlement state.
4. **Retries are classified, not blanket.** Only provably pre-dispatch
   connection failures (DNS, connection refused, unreachable network) and HTTP
   429 are retried for POST. GET may additionally retry 408/502/503/504. Any
   ambiguous post-dispatch outcome goes to the recovery layer.
5. **Recovery is same-identity.** `Operation.recover()` uses
   `GET /v1/requests/{id}` and same-key replay. It never creates a new logical
   operation. `requires_review` is a durable state, not a failure to hide.
6. **Local abort is not server cancellation.** `LocalAbortError` exposes
   `serverMayHaveExecuted`. Consumers must not report "cancelled, no charge"
   unless the server's request state says so.
7. **Coded errors drive retry.** Every public error uses
   `{error:{code,message,details?}}`. The SDK exposes `retryClass` from the
   qualified catalogue: `no`, `same_key`, `same_key_after_delay`, `new_key`,
   `poll_request`, `operator`. `idempotency_conflict` is never retried;
   `execution_in_progress`/`execution_already_processing` are recoverable
   same-key states; `terminal_outcome` requires a new logical key;
   `inference_outcome_unknown` is recovered with the same key.
8. **Capabilities are dynamic.** `GET /v1/models` supplies versioned
   `capabilities.limits` (profile/serving/effective/recommended) and feature
   flags. Consumers must use those values rather than hardcoding context,
   output or reasoning limits.
9. **Validation is strict and precedes replay.** Idempotency keys are 1–200
   printable, non-whitespace characters. Top-level JSON must be an object,
   message entries must be objects, `stream` must be boolean (`invalid_stream`),
   and documented parameter types are validated before replay. The SDK mirrors
   these checks locally and never coerces invalid types.
10. **Durable replay precedes serving dependencies.** Replay lookup uses
    organisation + project + idempotency key, then credential binding, then
    the durable canonical payload digest. Completed replay works during a
    model/serving outage and creates no new financial/metering rows. A
    different credential in the same project receives `idempotency_conflict`;
    there is no cross-credential replay, dispatch or charge.

## Consumer guidance

### CLI

- Read `NINETWOS_API_KEY` and `NINETWOS_BASE_URL` from the environment or a
  secret store; never write keys to disk or logs.
- Use `client.chat.completions.operation(...)` so interactive retries and
  `--resume <operation.json>` share one identity.
- For long streams, handle `StreamInterruptedError` by printing the request id
  and suggesting `ninetwos requests get <id>` / resume, not by re-running the
  prompt.

### MCP server

- The MCP process is a trusted server-side boundary. It may hold a service
  credential, but must never forward that credential to a browser or to an MCP
  client.
- Expose tools that return the SDK's typed results plus the serializable
  `PendingOperation` when an outcome is unresolved.
- Do not map `requires_review` to a generic tool failure without the request id;
  callers need it to reconcile later.

### CI

- Use a short-lived service credential from the CI secret store.
- Set explicit `timeoutMs`, `recovery.timeoutMs` and `maxRetries` appropriate
  for the job budget.
- Persist `error.operation` as a build artifact on ambiguous outcomes. A later
  job can restore it and call `recover()` without duplicating the operation.

## Shared types

- `PendingOperation` (versioned JSON) is the portable recovery artifact.
- `RequestState.status` is the public lifecycle vocabulary:
  `queued | processing | completed | failed | cancelled | requires_review`.
- `TokenUsage` is always server-provided. Never derive it from text length.

## Transport implementation contract

A custom transport (for a proxy, test harness or future runtime) must:

- implement `Transport` (`request` and `stream`);
- preserve the supplied `Idempotency-Key` and body bytes on every retry;
- throw the typed errors from `src/errors.ts` with correct
  `beforeDispatch`/`ambiguous` classification and `X-Request-Id` propagation;
- parse the single coded error envelope and preserve `code`, `message`,
  `details` and `retryClass`;
- never retry a POST that may have dispatched with a new identity;
- never retry `idempotency_conflict` or `terminal_outcome`;
- treat a successful `application/json` response to a streaming call as a
  completed replay: expose the stored completion through the streaming API
  with replay metadata, never feed it to the SSE parser and never re-execute;
- expose `X-Request-Id` as `requestId` whenever present.