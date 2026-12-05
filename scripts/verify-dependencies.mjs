#!/usr/bin/env node
/**
 * Verify the SDK ships with zero runtime dependencies and that every
 * transitive development dependency has an approved permissive license.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));

const allowed = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
  'Python-2.0.1',
]);

function licenseAllowed(license) {
  const normalized = license.trim().replace(/^\(/, '').replace(/\)$/, '');
  if (allowed.has(normalized)) return true;
  if (normalized.includes(' OR ')) {
    return normalized.split(' OR ').some((part) => licenseAllowed(part));
  }
  if (normalized.includes(' AND ')) {
    return normalized.split(' AND ').every((part) => licenseAllowed(part));
  }
  return false;
}

const failures = [];
const runtimeDeps = Object.keys(pkg.dependencies ?? {});
if (runtimeDeps.length > 0) {
  failures.push(`Runtime dependencies are not allowed in this SDK: ${runtimeDeps.join(', ')}`);
}
if (pkg.version !== lock.version) {
  failures.push(`package.json version ${pkg.version} != package-lock version ${lock.version}`);
}

let checked = 0;
for (const [path, entry] of Object.entries(lock.packages ?? {})) {
  if (path === '') continue;
  checked += 1;
  const license = typeof entry.license === 'string' ? entry.license : entry.license?.type;
  if (!license) {
    failures.push(`${path} has no declared license`);
    continue;
  }
  if (!licenseAllowed(license)) {
    failures.push(`${path} has unapproved license ${license}`);
  }
  if (entry.dev !== true) {
    failures.push(`${path} is not marked as a development dependency`);
  }
}

if (failures.length > 0) {
  console.error('Dependency verification failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`Dependency verification passed: 0 runtime dependencies, ${checked} development packages with approved licenses.`);