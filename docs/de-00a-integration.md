# DE-00A integration points

DE-00A is producing generated/provisional API types concurrently. This SDK is
structured so those types can replace the local projection without touching
transport or financial semantics.

## Replaceable surface

| Path | Owner | Replacement rule |
| --- | --- | --- |
| `src/generated/platform-api.ts` | DE-00A | Replace wholesale. Do not hand-edit. |
| `openapi/platform-f49e10c….openapi.yaml` | DE-00A | Replace with the accepted spec; update `scripts/generate-types.mjs` source metadata. |
| `src/generated/README.md` | DE-00A | Update provenance. |
| `src/types/api.ts` | SDK (hand-qualified) | Keep as the transport contract until DE-00A is accepted and compatibility is proven. |
| `src/transport/**`, `src/idempotency/**` | SDK | Must not import generated types. Billing-sensitive behavior is hand-qualified. |
| `src/streaming/**` | SDK | SSE/terminal/usage semantics are hand-qualified. |

## Current generation

```bash
npm run generate:types
```

- Spec: `ninetwos/ninetwos-platform@f49e10c579af0224d6e2458d3ee83a3223b1fb51`
- Generator: `openapi-typescript@7.13.0` (exact dev dependency)
- Output: `src/generated/platform-api.ts` (committed for hermetic builds)
- CI check: regenerate and fail if the committed output differs.

The generated projection is also available to consumers as the
`@ninetwos/sdk/generated` subpath. It is **not** re-exported from the package
root, so replacing it cannot accidentally change the stable SDK surface.

## Compatibility checklist for DE-00A

1. Replace `src/generated/platform-api.ts` and the vendored spec.
2. Update `scripts/generate-types.mjs` (`platformCommit`, spec filename) and
   `src/generated/README.md`.
3. Run `npm run generate:types` and commit the reproducible output.
4. Run `npm run typecheck`, `npm test`, `npm run build`, `npm run test:built`,
   `npm run verify:deps`, `npm run pack:test`.
5. Compare generated schemas for `ChatCompletionRequest`, `ChatCompletion`,
   `ChatCompletionChunk`, `RequestState`, `UsageSummary`, `MeteringRecord` and
   `Model` against `src/types/api.ts`. If the server contract changed, update
   the hand-qualified types deliberately and add compatibility tests.
6. Keep transport behavior (idempotency, retry, recovery, usage authority)
   unchanged unless the server protocol itself changed.

## Contract facts the transport relies on

- `POST /v1/chat/completions` requires `Idempotency-Key` (1–200 chars).
- `model` is required and caller-selected. The SDK sends it unchanged and never
  substitutes a model identity or default.
- The server canonicalises the validated request; the SDK sends only the
  validated fields and normalises `max_tokens` to `max_completion_tokens`.
- A completed same-key/same-payload replay returns the stored response with
  `X-Request-Id`.
- An unfinished same-key replay returns `409` with code
  `execution_in_progress` and `X-Request-Id`.
- Same key + different payload is an idempotency conflict (the platform may
  surface this as 409 or a generic 503 depending on deployment); the SDK also
  detects it locally before any network call.
- `GET /v1/requests/{id}` returns public lifecycle status; `requires_review`
  means the server has not finalized the outcome.
- Streaming is SSE. `[DONE]` is a transport marker; `finish_reason` and the
  final usage record are authoritative. A stream ending without `[DONE]` is
  interrupted, not completed.
- `GET /v1/usage` returns an authoritative `summary` for the same filters as
  `data`.