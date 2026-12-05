import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  LocalAbortError,
  MissingUsageError,
  NinetwosClient,
  ReconciliationRequiredError,
  ServiceUnavailableError,
  StreamInterruptedError,
} from '../src/index.js';
import { TestServer } from './helpers/server.js';

const server = new TestServer();
const apiKey = 'ntw_test_streaming_key';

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
  messages: [{ role: 'user' as const, content: 'Stream this' }],
  max_completion_tokens: 20,
  stream_options: { include_usage: true },
};

/** Poll the mock server's durable state instead of relying on fixed sleeps. */
async function waitForOperationStatus(
  key: string,
  expected: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const operation = server.operation(key);
    if (operation?.status === expected) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for operation ${key} to become ` +
          `'${expected}' (last status: ${operation?.status ?? 'missing'}).`,
      );
    }
    await delay(10);
  }
}

test('streaming yields chunks, authoritative usage and terminal completion', async () => {
  const key = 'stream-ok';
  server.setBehavior(key, {
    kind: 'stream',
    chunks: ['Hello', ' world'],
    usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
    finishReason: 'length',
  });
  const sdk = client();
  const stream = await sdk.chat.completions.stream(request, { idempotencyKey: key });
  assert.ok(stream.requestId);
  assert.equal(stream.operation.idempotencyKey, key);

  const types: string[] = [];
  for await (const event of stream) {
    types.push(event.type);
    if (event.type === 'chunk') assert.equal(event.chunk.object, 'chat.completion.chunk');
    if (event.type === 'usage') {
      assert.deepEqual(event.usage, { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 });
    }
  }
  assert.deepEqual(types, ['chunk', 'chunk', 'chunk', 'usage', 'done']);

  const completion = await stream.finalCompletion();
  assert.equal(completion.id, stream.requestId);
  assert.equal(completion.choices[0]?.message.content, 'Hello world');
  assert.equal(completion.choices[0]?.finish_reason, 'length');
  assert.deepEqual(completion.usage, { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 });
  assert.equal(server.dispatchCount(key), 1);

  const sent = server.requests.find((entry) => entry.path === '/v1/chat/completions');
  const body = JSON.parse(sent?.body ?? '{}');
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });

  const replay = await stream.operation.replay();
  assert.equal(replay.id, completion.id);
  assert.deepEqual(replay.usage, completion.usage);
  assert.equal(server.dispatchCount(key), 1);
});

test('completed streaming replay is surfaced as JSON completion without redispatch', async () => {
  const key = 'stream-json-replay';
  server.setBehavior(key, {
    kind: 'stream',
    chunks: ['Hello', ' replay'],
    usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
    finishReason: 'stop',
  });

  const firstClient = client();
  const first = await firstClient.chat.completions.stream(request, { idempotencyKey: key });
  assert.equal(first.replayed, false);
  assert.equal(first.replay, undefined);
  const firstCompletion = await first.finalCompletion();
  assert.equal(server.dispatchCount(key), 1);

  // Durable replay is resolved before serving dependencies: the completed
  // operation remains replayable during a model/serving outage.
  server.servingAvailable = false;
  const replay = await client().chat.completions.stream(request, { idempotencyKey: key });
  assert.equal(replay.replayed, true);
  assert.equal(replay.replay?.transport, 'json');
  assert.match(replay.replay?.contentType ?? '', /application\/json/);
  assert.equal(replay.requestId, firstCompletion.id);
  assert.equal(replay.operation.requestId, firstCompletion.id);

  const events = [];
  for await (const event of replay) events.push(event);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'completion');
  if (events[0]?.type === 'completion') {
    assert.deepEqual(events[0].completion, firstCompletion);
    assert.equal(events[0].replay.replayed, true);
    assert.equal(events[0].replay.operationId, replay.operation.id);
  }

  assert.deepEqual(await replay.finalCompletion(), firstCompletion);
  assert.equal(await replay.text(), 'Hello replay');
  assert.equal(server.dispatchCount(key), 1);
  assert.equal(server.operation(key)?.requestCount, 2);

  // New work is unavailable during the outage; it must not be dispatched.
  await assert.rejects(
    client().chat.completions.create(
      { model: 'zuv-0.5', messages: [{ role: 'user', content: 'new work' }], max_completion_tokens: 4 },
      { idempotencyKey: 'new-during-outage' },
    ),
    (error: unknown) => {
      assert.ok(error instanceof ServiceUnavailableError);
      assert.equal(error.code, 'model_unavailable');
      return true;
    },
  );
  assert.equal(server.dispatchCount('new-during-outage'), 0);
});

test('include_usage=false is preserved and does not fabricate usage', async () => {
  const key = 'stream-no-usage';
  server.setBehavior(key, {
    kind: 'stream',
    chunks: ['Hello'],
    usage: { prompt_tokens: 11, completion_tokens: 1, total_tokens: 12 },
  });
  const stream = await client().chat.completions.stream(
    { ...request, stream_options: { include_usage: false } },
    { idempotencyKey: key },
  );
  const types: string[] = [];
  for await (const event of stream) types.push(event.type);
  assert.deepEqual(types, ['chunk', 'chunk', 'done']);
  assert.equal(stream.usage, undefined);
  await assert.rejects(stream.finalCompletion(), (error: unknown) => {
    assert.ok(error instanceof MissingUsageError);
    return true;
  });
});

test('interrupted stream surfaces partial evidence and never blind-restarts', async () => {
  const key = 'stream-interrupted';
  server.setBehavior(key, {
    kind: 'stream-interrupt',
    chunks: ['Hel', 'lo'],
    completeAfterMs: 60,
    finalState: 'completed',
  });
  const sdk = client();
  const stream = await sdk.chat.completions.stream(request, { idempotencyKey: key });
  const error = await (async () => {
    try {
      for await (const event of stream) void event;
      return null;
    } catch (reason) {
      return reason;
    }
  })();
  assert.ok(error instanceof StreamInterruptedError, String(error));
  assert.equal(error.requestId, stream.requestId);
  assert.equal(error.partialContent, 'Hello');
  assert.equal(server.dispatchCount(key), 1);

  // Repeating the same operation must not create a second logical dispatch.
  const sameStream = await sdk.chat.completions.stream(request, { idempotencyKey: key });
  assert.equal(sameStream, stream);
  const secondError = await sameStream.finalCompletion().then(() => null, (reason: unknown) => reason);
  assert.ok(secondError instanceof StreamInterruptedError);
  assert.equal(server.dispatchCount(key), 1);

  const recovered = await stream.operation.recover({ timeoutMs: 1_000, pollIntervalMs: 10 });
  assert.equal(recovered.choices[0]?.message.content, 'Hello');
  assert.deepEqual(recovered.usage, { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });
  assert.equal(server.dispatchCount(key), 1);
});

test('interrupted stream can remain unresolved until server recovery completes', async () => {
  const key = 'stream-requires-review';
  server.setBehavior(key, {
    kind: 'stream-interrupt',
    chunks: ['partial'],
    completeAfterMs: 20,
    finalState: 'requires_review',
  });
  const sdk = client();
  const stream = await sdk.chat.completions.stream(request, { idempotencyKey: key });
  const error = await stream.finalCompletion().then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof StreamInterruptedError);

  const recoveryError = await stream.operation
    .recover({ timeoutMs: 1_000, pollIntervalMs: 10 })
    .then(() => null, (reason: unknown) => reason);
  assert.ok(recoveryError instanceof ReconciliationRequiredError, String(recoveryError));
  assert.equal(recoveryError.operation?.lastStatus, 'requires_review');

  server.complete(key, 'completed');
  const recovered = await stream.operation.recover({ timeoutMs: 1_000, pollIntervalMs: 10 });
  assert.equal(recovered.choices[0]?.message.content, 'partial');
  assert.equal(server.dispatchCount(key), 1);
});

test('local stream abort is distinct from server execution and settlement', async () => {
  const key = 'stream-abort';
  server.setBehavior(key, {
    kind: 'stream',
    chunks: ['a', 'b', 'c'],
    gateAfterChunks: 1,
  });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    server.releaseStream(key);
  };

  try {
    const sdk = client();
    const stream = await sdk.chat.completions.stream(request, { idempotencyKey: key });
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.equal(first.value?.type, 'chunk');
    // The server is paused after the first chunk, so it cannot have settled.
    assert.equal(server.operation(key)?.status, 'processing');

    await stream.abort('user cancelled locally');
    const error = await (async () => {
      try {
        for (;;) {
          const next = await iterator.next();
          if (next.done) return null;
        }
      } catch (reason) {
        return reason;
      }
    })();
    assert.ok(error instanceof LocalAbortError, String(error));
    assert.equal(error.serverMayHaveExecuted, true);
    assert.equal(server.dispatchCount(key), 1);

    // Let the gated server finish and independently model the server reaching
    // its terminal state; recovery must still observe one dispatch.
    release();
    server.complete(key, 'completed');
    await waitForOperationStatus(key, 'completed');
    assert.equal(server.operation(key)?.status, 'completed');
    const recovered = await stream.operation.recover({ timeoutMs: 1_000, pollIntervalMs: 10 });
    assert.equal(recovered.choices[0]?.message.content, 'abc');
    assert.equal(server.dispatchCount(key), 1);
  } finally {
    // Never leave the mock server gated, including on assertion failure.
    release();
  }
});