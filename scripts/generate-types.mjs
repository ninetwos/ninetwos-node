#!/usr/bin/env node
/**
 * Reproducibly generate TypeScript types from the vendored platform OpenAPI.
 *
 * Usage: npm run generate:types
 * The generated file is committed; CI verifies it is up to date.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const specRelative = 'openapi/platform-4103ec16519fedafaad0cc4b12b09277c2a4e5a9.openapi.yaml';
const specPath = join(root, specRelative);
const outputPath = join(root, 'src/generated/platform-api.ts');
const generatorVersion = '7.13.0';
const vendoredSnapshot = '4103ec16519fedafaad0cc4b12b09277c2a4e5a9';

const spec = readFileSync(specPath);
const specSha256 = createHash('sha256').update(spec).digest('hex');
const binary = join(root, 'node_modules', '.bin', 'openapi-typescript');

mkdirSync(dirname(outputPath), { recursive: true });
const generated = execFileSync(binary, [specPath, '--output', outputPath], {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});

const body = readFileSync(outputPath, 'utf8');
const header = `/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Source: NineTwo's public API contract snapshot
 * Public release: https://github.com/ninetwos/ninetwos-docs/releases/tag/public-contract-v0.5.0
 * Vendored snapshot: ${vendoredSnapshot}
 * Spec: ${specRelative}
 * Spec SHA-256: ${specSha256}
 * Generator: openapi-typescript@${generatorVersion}
 *
 * Regenerate with: npm run generate:types
 * Transport code must not depend on this replaceable projection.
 */

`;
writeFileSync(outputPath, header + body);
console.log(`Generated ${outputPath} (${generated.length + header.length} bytes)`);