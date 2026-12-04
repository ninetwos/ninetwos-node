# Generated types (replaceable)

`platform-api.ts` is generated from the vendored OpenAPI document in
`openapi/` by `npm run generate:types` (`scripts/generate-types.mjs`).

- Source: `ninetwos/ninetwos-platform@f49e10c579af0224d6e2458d3ee83a3223b1fb51`
- Generator: `openapi-typescript@7.13.0` (pinned dev dependency)
- The file is committed so builds are hermetic.

**DE-00A integration:** this directory is intentionally isolated. Replace
`platform-api.ts` (and, if desired, the vendored spec) with the DE-00A generated
output. The hand-qualified transport contract in `src/types/api.ts` and all
transport/financial semantics remain authoritative until DE-00A is accepted.
Do not import generated types into `src/transport` or `src/idempotency`.