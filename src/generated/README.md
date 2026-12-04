# Generated types (replaceable)

`platform-api.ts` is generated from the vendored OpenAPI document in
`openapi/` by `npm run generate:types` (`scripts/generate-types.mjs`).

- Source: `ninetwos/ninetwos-platform@a217bca27ff9e390c8ea3bb7d5e6676ece681e8a` (`de-00a/public-api-contract`)
- Generator: `openapi-typescript@7.13.0` (pinned dev dependency)
- The file is committed so builds are hermetic.

The qualified contract fixtures are vendored under `openapi/fixtures/` for
contract tests and SDK planning.

**DE-00A integration:** this directory is intentionally isolated. Replace
`platform-api.ts` (and, if desired, the vendored spec) with the DE-00A generated
output. The hand-qualified transport contract in `src/types/api.ts` and all
transport/financial semantics remain authoritative. Do not import generated
types into `src/transport` or `src/idempotency`.