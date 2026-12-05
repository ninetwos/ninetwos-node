import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  IdempotencyConflictError,
  NinetwosClient,
  ReconciliationRequiredError,
} from '../src/index.js';
import { TestServer } from './helpers/server.js';

const server = new TestServer();
const apiKey = 'ntw_test_idempotency_key';

before(async () => server.start());
after(async () => server.stop());
beforeEach(() => server.reset());

function client(options: ConstructorParameters<typeof NinetwosClient>[0] = {}) {
  return new NinetwosClient({
    apiKey,
    baseUrl: server.origin,
    retry: { maxRetries: 0, baseDelayMs: 1, jitter: false },
    recovery: { mode: 'automatic', timeoutMs: 2_000, pollIntervalMs: 10 },
    ...options,
  });
}

const request = {
  model: 'zuv-0.5',
  messages: [{ role: 'user' as const, content: 'One logical operation' }],
  max_completion_tokens: 12,
};

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await delay(5);
  }
}

test('concurrent duplicate calls coalesce to one dispatch and one result', async () => {
  const key = 'concurrent-duplicate';
  const release = server.hold(key);
  const firstClient = client();
  const secondClient = client();

  const first = firstClient.chat.completions.create(request, { idempotencyKey: key });
  await waitFor(() => server.operation(key) !== undefined);
  const second = secondClient.chat.completions.create(request, { idempotencyKey: key });
  await waitFor(() => (server.operation(key)?.requestCount ?? 0) >= 2);
  release();

  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.id, b.id);
  assert.equal(server.dispatchCount(key), 1);
  assert.equal(server.operation(key)?.status, 'completed');
});

test('drop before response headers is ambiguous and recovered without redispatch', async () => {
  const key = 'drop-before-headers';
  server.setBehavior(key, {
    kind: 'drop-before-headers',
    completeAfterMs: 60,
    content: 'Recovered after connection loss',
  });
  const result = await client().chat.completions.create(request, { idempotencyKey: key });
  assert.equal(result.choices[0]?.message.content, 'Recovered after connection loss');
  assert.equal(server.dispatchCount(key), 1);
  const posts = server.requests.filter((entry) => entry.path === '/v1/chat/completions');
  assert.ok(posts.length >= 2, 'recovery uses same-key replay');
  assert.ok(posts.every((entry) => entry.body === posts[0]?.body));
  assert.ok(posts.every((entry) => entry.idempotencyKey === key));
});

test('drop after response headers is ambiguous and recovered by request id', async () => {
  const key = 'drop-after-headers';
  server.setBehavior(key, {
    kind: 'drop-after-headers',
    completeAfterMs: 60,
    content: 'Recovered after partial body',
  });
  const sdk = client();
  const result = await sdk.chat.completions.create(request, { idempotencyKey: key });
  assert.equal(result.choices[0]?.message.content, 'Recovered after partial body');
  assert.equal(server.dispatchCount(key), 1);
  const operation = sdk.operations.get(key);
  assert.ok(operation?.requestId);
  assert.equal(result.id, operation?.requestId);
});

test('unresolved recovery state is serializable and can be restored later', async () => {
  const key = 'unresolved-recovery';
  server.setBehavior(key, {
    kind: 'drop-before-headers',
    completeAfterMs: 20,
    finalState: 'requires_review',
  });
  const sdk = client({ recovery: { mode: 'automatic', timeoutMs: 150, pollIntervalMs: 10 } });
  const error = await sdk.chat.completions
    .create(request, { idempotencyKey: key })
    .then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof ReconciliationRequiredError, String(error));
  assert.ok(error.operation);
  assert.equal(error.operation?.idempotencyKey, key);
  assert.equal(error.operation?.lastStatus, 'requires_review');

  const serialized = JSON.stringify(error.operation);
  const restored = sdk.operations.restore(JSON.parse(serialized));
  assert.equal(restored.payloadDigest, error.operation?.payloadDigest);

  server.complete(key, 'completed');
  const recovered = await restored.recover({ timeoutMs: 1_000, pollIntervalMs: 10 });
  assert.equal(recovered.id, error.operation?.requestId);
  assert.equal(server.dispatchCount(key), 1);
});

test('restored operation rejects a tampered canonical payload', async () => {
  const key = 'tampered';
  const operation = client().operations.create(request, { idempotencyKey: key });
  const state = operation.toJSON();
  assert.throws(
    () =>
      client().operations.restore({
        ...state,
        canonicalPayload: state.canonicalPayload.replace('One logical operation', 'Tampered'),
      }),
    IdempotencyConflictError,
  );
});

test('recovery deadline surfaces in-progress state with operation identity', async () => {
  const key = 'still-processing';
  server.setBehavior(key, { kind: 'drop-before-headers', completeAfterMs: 5_000 });
  const sdk = client({ recovery: { mode: 'automatic', timeoutMs: 100, pollIntervalMs: 10 } });
  const error = await sdk.chat.completions
    .create(request, { idempotencyKey: key })
    .then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof Error);
  assert.equal((error as { code?: string }).code, 'execution_in_progress');
  assert.equal((error as { operation?: { idempotencyKey?: string } }).operation?.idempotencyKey, key);
  assert.equal(server.dispatchCount(key), 1);
});