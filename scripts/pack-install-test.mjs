#!/usr/bin/env node
/**
 * Clean package build/pack/install test.
 *
 * Packs the SDK, installs the tarball into a fresh temporary project, imports
 * the installed ESM artifact and exercises it against a real local HTTP server.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'ninetwos--sdk-pack-'));
const installDir = join(temp, 'consumer');
mkdirSync(installDir);

function run(command, args, cwd = root) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

try {
  run('npm', ['run', 'build']);
  const packOutput = run('npm', ['pack', '--json', '--pack-destination', temp]);
  const [pack] = JSON.parse(packOutput);
  assert.ok(pack.filename.endsWith('.tgz'));
  assert.equal(pack.filename, 'ninetwos--sdk-0.1.0-pre.0.tgz');
  const files = pack.files.map((file) => file.path);
  assert.ok(files.includes('dist/index.js'));
  assert.ok(files.includes('dist/index.d.ts'));
  assert.ok(files.includes('package.json'));
  assert.ok(files.includes('README.md'));
  assert.ok(files.includes('DISCLOSURE'));
  assert.ok(files.includes('LICENSE'));
  assert.ok(!files.some((file) => file.startsWith('src/')), 'source must not be published');
  assert.ok(!files.some((file) => file.startsWith('test')), 'tests must not be published');
  assert.ok(!files.some((file) => file.startsWith('.github')), 'CI files must not be published');
  assert.ok(!files.some((file) => file.includes('.env')), 'env files must not be published');

  const tarball = join(temp, pack.filename);
  const tarListing = run('tar', ['-xOf', tarball, 'package/package.json']);
  assert.ok(!/ghp_[A-Za-z0-9]+/.test(tarListing), 'no GitHub token in package metadata');
  const packedPkg = JSON.parse(tarListing);
  assert.deepEqual(packedPkg.contentPolicy, { class: 'dual-use' });

  writeFileSync(join(installDir, 'package.json'), JSON.stringify({ name: 'sdk-consumer', private: true, type: 'module' }, null, 2));
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], installDir);

  const installedPkg = JSON.parse(
    readFileSync(join(installDir, 'node_modules', '@ninetwos-', 'sdk', 'package.json'), 'utf8'),
  );
  assert.equal(installedPkg.type, 'module');
  assert.deepEqual(installedPkg.dependencies ?? {}, {});
  assert.equal(installedPkg.version, '0.1.0-pre.0');

  const smoke = `
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { NinetwosClient, Ninetwos, SDK_VERSION } from '@ninetwos-/sdk';

const CAPS = {
            version: '1',
            limits: {
              context_window: { profile: 32768, serving: 98304, effective: 32768 },
              max_output_tokens: { profile: 4096, serving: 8192, effective: 4096, recommended: 4096 },
            },
            features: { streaming: true, cancellation: true, execution_lookup: true, tool_calls: false, reasoning_effort: null },
          };

const server = createServer((req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'zuv-0.5', object: 'model', owned_by: "NINETWO's", capabilities: CAPS }] }));
    return;
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': '22222222-2222-4222-8222-222222222222' });
      res.end(JSON.stringify({
        id: '22222222-2222-4222-8222-222222222222',
        object: 'chat.completion',
        created: 1,
        model: parsed.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'installed' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      }));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const client = new NinetwosClient({ apiKey: 'ntw_installed_smoke', baseUrl: 'http://127.0.0.1:' + port, retry: { maxRetries: 0 } });
assert.equal(SDK_VERSION, '0.1.0-pre.0');
assert.equal(typeof Ninetwos, 'function');
const models = await client.models.list();
assert.equal(models.data[0].id, 'zuv-0.5');
assert.equal(models.data[0].capabilities.limits.context_window.effective, 32768);
const completion = await client.chat.completions.create({
  model: 'caller-selected-model',
  messages: [{ role: 'user', content: 'install test' }],
  max_completion_tokens: 4,
}, { idempotencyKey: 'installed-smoke' });
assert.equal(completion.choices[0].message.content, 'installed');
assert.deepEqual(completion.usage, { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
await new Promise((resolve) => server.close(resolve));
console.log('Installed ESM artifact smoke test passed.');
`;
  writeFileSync(join(installDir, 'smoke.mjs'), smoke);
  const output = run(process.execPath, ['smoke.mjs'], installDir);
  process.stdout.write(output);

  const typeConsumer = `
import { NinetwosClient, type ChatCompletion, type PendingOperation } from '@ninetwos-/sdk';
import type { components } from '@ninetwos-/sdk/generated';

const client = new NinetwosClient({ apiKey: 'ntw_types', baseUrl: 'http://127.0.0.1:1' });
const request: Parameters<typeof client.chat.completions.create>[0] = {
  model: 'caller-selected-model',
  messages: [{ role: 'user', content: 'types' }],
  max_completion_tokens: 1,
};
const operation = client.chat.completions.operation(request, { idempotencyKey: 'types' });
const pending: PendingOperation = operation.toJSON();
const generated: components['schemas']['ChatCompletionRequest'] = {
  model: 'zuv-0.5',
  messages: [{ role: 'user', content: 'types' }],
  max_completion_tokens: 1,
  stream: false,
};
void [client, pending, generated];
`;
  writeFileSync(join(installDir, 'consumer.ts'), typeConsumer);
  run(
    join(root, 'node_modules', '.bin', 'tsc'),
    ['--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'consumer.ts'],
    installDir,
  );
  console.log(`Pack/install verification passed (${files.length} packaged files, typed consumer compiled).`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}