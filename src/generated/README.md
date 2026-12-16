# Generated types (replaceable)

`platform-api.ts` is generated from the vendored OpenAPI document in
`openapi/` by `npm run generate:types` (`scripts/generate-types.mjs`).

- Public contract: [public-contract-v0.5.0](https://github.com/ninetwos/ninetwos-docs/releases/tag/public-contract-v0.5.0)
- Vendored snapshot: `de2-01-model-agnostic`
- Spec: `openapi/platform-de2-01.openapi.yaml`
- Spec SHA-256: `70ca211835bc4d2529d7a7ad68ca16811b65da7d0104a9ae76eaf857b9b07e69`
- Generator: `openapi-typescript@7.13.0` (pinned dev dependency)
- The file is committed so builds are hermetic.

The qualified contract fixtures are vendored under `openapi/fixtures/` for
contract tests and SDK planning.

This directory is intentionally isolated. Replace `platform-api.ts` (and, if
needed, the vendored spec) with the accepted public-contract output. The
hand-qualified transport contract in `src/types/api.ts` and all
transport/financial semantics remain authoritative. Do not import generated
types into `src/transport` or `src/idempotency`.