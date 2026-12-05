# Generated types (replaceable)

`platform-api.ts` is generated from the vendored OpenAPI document in
`openapi/` by `npm run generate:types` (`scripts/generate-types.mjs`).

- Public contract: [public-contract-v0.5.0](https://github.com/ninetwos/ninetwos-docs/releases/tag/public-contract-v0.5.0)
- Vendored snapshot: `4103ec16519fedafaad0cc4b12b09277c2a4e5a9`
- Spec: `openapi/platform-4103ec16519fedafaad0cc4b12b09277c2a4e5a9.openapi.yaml`
- Spec SHA-256: `4359ef82d181ec35e98cb08f2371871663a66d309ec078e83aee0a016d3c97f8`
- Generator: `openapi-typescript@7.13.0` (pinned dev dependency)
- The file is committed so builds are hermetic.

The qualified contract fixtures are vendored under `openapi/fixtures/` for
contract tests and SDK planning.

This directory is intentionally isolated. Replace `platform-api.ts` (and, if
needed, the vendored spec) with the accepted public-contract output. The
hand-qualified transport contract in `src/types/api.ts` and all
transport/financial semantics remain authoritative. Do not import generated
types into `src/transport` or `src/idempotency`.