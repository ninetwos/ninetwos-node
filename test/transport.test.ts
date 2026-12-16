import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AuthenticationError,
  IdempotencyConflictError,
  InsufficientFundsError,
  InvalidRequestError,
  LocalAbortError,
  NinetwosClient,
  NotFoundError,
  OutcomeUnknownError,
  RateLimitError,
  RequestInProgressError,
  ServiceUnavailableError,
  TerminalOutcomeError,
  effectiveContextWindow,
  modelFeature,
  recommendedMaxOutputTokens,
} from '../src/index.js';
import { TestServer } from './helpers/server.js';

const server = new TestServer();
const apiKey = 'ntw_test_transport_key';

before(async () => server.start());
after(async () => server.stop());
beforeEach(() => server.reset());

function client(options: ConstructorParameters<typeof NinetwosClient>[0] = {}) {
  return new NinetwosClient({
    apiKey,
    baseUrl: server.origin,
    retry: { maxRetries: 0, baseDelayMs: 1, jitter: false },
    recovery: { mode: 'manual' },
    ...options,
  });
}

const baseRequest = {
  model: 'zuv-0.5',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  max_completion_tokens: 16,
};

test('model discovery returns typed models, dynamic capabilities and sends bearer auth', async () => {
  const sdk = client();
  const result = await sdk.models.list();
  assert.equal(result.object, 'list');
  assert.equal(result.data[0]?.id, 'zuv-0.5');
  assert.equal(result.data[0]?.pricing?.currency, 'USD');
  assert.equal(result.data[0]?.capabilities.version, '1');
  assert.equal(result.data[0]?.capabilities.limits.context_window.effective, 98304);
  assert.equal(result.data[0]?.capabilities.limits.max_output_tokens.recommended, 8192);
  assert.equal(result.data[0]?.capabilities.features.streaming, true);
  assert.equal(result.data[0]?.capabilities.features.reasoning_effort, null);
  assert.deepEqual(result.data[0]?.reasoning_efforts, ['low', 'medium', 'high']);
  assert.equal(result.data[0]?.default_reasoning_effort, 'medium');
  const request = server.requests.find((entry) => entry.path === '/v1/models');
  assert.equal(request?.authorization, `Bearer ${apiKey}`);

  const capabilities = await sdk.models.capabilities('zuv-0.5');
  assert.equal(capabilities.limits.max_output_tokens.serving, 8192);
  await assert.rejects(sdk.models.capabilities('not-discoverable'), NotFoundError);
});

test('capability helpers consume discovery values without hardcoded limits', async () => {
  const model = await client().models.retrieve('zuv-0.5');
  assert.equal(effectiveContextWindow(model), 98304);
  assert.equal(recommendedMaxOutputTokens(model), 8192);
  assert.equal(modelFeature(model, 'streaming'), true);
  assert.equal(modelFeature(model, 'execution_lookup'), true);
  assert.equal(modelFeature(model, 'reasoning_effort'), null);
});

test('chat completion is typed, server-authoritative and uses an idempotency key', async () => {
  const key = 'chat-basic';
  const result = await client().chat.completions.create(baseRequest, { idempotencyKey: key });
  assert.equal(result.object, 'chat.completion');
  assert.equal(result.id, server.operation(key)?.requestId);
  assert.deepEqual(result.usage, { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });
  assert.equal(result.choices[0]?.message.content, 'Hello from Zuv.');
  assert.equal(server.dispatchCount(key), 1);

  const sent = server.requests.find((entry) => entry.path === '/v1/chat/completions');
  assert.equal(sent?.idempotencyKey, key);
  const body = JSON.parse(sent?.body ?? '{}');
  assert.equal(body.model, 'zuv-0.5');
  assert.equal(body.max_completion_tokens, 16);
  assert.equal(body.stream, false);
});

test('context profile and reasoning effort are preserved in the wire payload', async () => {
  const key = 'context-reasoning';
  await client().chat.completions.create(
    { ...baseRequest, model: 'zuv-1', context_profile: 'extended', reasoning_effort: 'medium' },
    { idempotencyKey: key },
  );
  const sent = server.requests.find((entry) => entry.path === '/v1/chat/completions');
  const body = JSON.parse(sent?.body ?? '{}');
  assert.equal(body.model, 'zuv-1');
  assert.equal(body.context_profile, 'extended');
  assert.equal(body.reasoning_effort, 'medium');
});

test('caller-selected model is sent unchanged and never replaced', async () => {
  const key = 'caller-model';
  const result = await client().chat.completions.create(
    { ...baseRequest, model: 'caller-selected-model' },
    { idempotencyKey: key },
  );
  const sent = server.requests.find((entry) => entry.path === '/v1/chat/completions');
  const body = JSON.parse(sent?.body ?? '{}');
  assert.equal(body.model, 'caller-selected-model');
  assert.equal(body.model.includes('zuv-0.5'), false);
  assert.equal(result.model, 'caller-selected-model');
});

test('same key from a different credential is an idempotency conflict', async () => {
  const key = 'cross-credential';
  await client().chat.completions.create(baseRequest, { idempotencyKey: key });
  const other = new NinetwosClient({
    apiKey: 'ntw_other_credential',
    baseUrl: server.origin,
    retry: { maxRetries: 0 },
    recovery: { mode: 'manual' },
  });
  await assert.rejects(
    other.chat.completions.create(baseRequest, { idempotencyKey: key }),
    (error: unknown) => {
      assert.ok(error instanceof IdempotencyConflictError);
      assert.equal(error.code, 'idempotency_conflict');
      return true;
    },
  );
  assert.equal(server.dispatchCount(key), 1);
});

test('mock server enforces structural validation with coded errors', async () => {
  const post = (body: unknown) =>
    fetch(`${server.origin}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        'idempotency-key': `raw-${Math.random().toString(36).slice(2)}`,
      },
      body: JSON.stringify(body),
    });
  const valid = {
    model: 'zuv-0.5',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 4,
  };
  const cases: Array<[unknown, string]> = [
    [[], 'invalid_request'],
    [{ ...valid, messages: [null] }, 'invalid_messages'],
    [{ ...valid, stream: 'true' }, 'invalid_stream'],
    [{ ...valid, stream_options: { extra: true } }, 'invalid_stream_options'],
  ];
  for (const [body, code] of cases) {
    const response = await post(body);
    assert.equal(response.status, 400);
    const payload = await response.json();
    assert.equal(payload.error.code, code);
  }
});

test('invalid idempotency keys are rejected before any network call', async () => {
  const sdk = client();
  const before = server.requests.length;
  await assert.rejects(
    async () => sdk.chat.completions.create(baseRequest, { idempotencyKey: 'bad key' }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'idempotency_key_required');
      return true;
    },
  );
  assert.equal(server.requests.length, before);
});

test('coded error envelope exposes details and retry classification', async () => {
  const key = 'coded-error';
  server.setBehavior(key, {
    kind: 'http-error',
    status: 400,
    body: {
      error: {
        code: 'invalid_stream_options',
        message: 'stream_options contains unsupported properties.',
        details: { field: 'stream_options' },
      },
    },
  });
  await assert.rejects(
    client().chat.completions.create(baseRequest, { idempotencyKey: key }),
    (error: unknown) => {
      assert.ok(error instanceof InvalidRequestError);
      assert.equal(error.code, 'invalid_stream_options');
      assert.deepEqual(error.details, { field: 'stream_options' });
      assert.equal(error.retryClass, 'no');
      return true;
    },
  );
});

test('409 idempotency_conflict is distinct and never retried or recovered', async () => {
  const key = 'conflict-409';
  server.setBehavior(key, {
    kind: 'http-error',
    status: 409,
    body: {
      error: {
        code: 'idempotency_conflict',
        message: 'This Idempotency-Key was already used with a different request payload.',
      },
    },
    headers: { 'X-Request-Id': '44444444-4444-4444-8444-444444444444' },
  });
  const sdk = client({ recovery: { mode: 'automatic', timeoutMs: 100, pollIntervalMs: 5 } });
  await assert.rejects(
    sdk.chat.completions.create(baseRequest, { idempotencyKey: key }),
    (error: unknown) => {
      assert.ok(error instanceof IdempotencyConflictError);
      assert.equal(error.code, 'idempotency_conflict');
      assert.equal(error.retryClass, 'no');
      return true;
    },
  );
  assert.equal(server.requests.filter((entry) => entry.path === '/v1/chat/completions').length, 1);
});

test('409 execution_already_processing is an in-progress recovery state', async () => {
  const key = 'already-processing';
  const requestId = '55555555-5555-4555-8555-555555555555';
  server.setBehavior(key, {
    kind: 'http-error',
    status: 409,
    body: {
      error: {
        code: 'execution_already_processing',
        message: 'Execution is already being processed by another worker.',
      },
    },
    headers: { 'X-Request-Id': requestId },
  });
  await assert.rejects(
    client().chat.completions.create(baseRequest, { idempotencyKey: key }),
    (error: unknown) => {
      assert.ok(error instanceof RequestInProgressError);
      assert.equal(error.requestId, requestId);
      return true;
    },
  );
});

test('terminal_outcome is typed and never retried', async () => {
  const key = 'terminal-outcome';
  server.setBehavior(key, {
    kind: 'http-error',
    status: 409,
    body: {
      error: { code: 'terminal_outcome', message: 'This execution has reached a terminal outcome.' },
    },
  });
  const sdk = client({ recovery: { mode: 'automatic', timeoutMs: 100, pollIntervalMs: 5 } });
  await assert.rejects(
    sdk.chat.completions.create(baseRequest, { idempotencyKey: key }),
    (error: unknown) => {
      assert.ok(error instanceof TerminalOutcomeError);
      assert.equal(error.retryClass, 'new_key');
      return true;
    },
  );
  assert.equal(server.requests.filter((entry) => entry.path === '/v1/chat/completions').length, 1);
});

test('post-admission errors expose X-Request-Id on the error and operation', async () => {
  const key = 'post-admission-error';
  server.setBehavior(key, {
    kind: 'post-admission-error',
    status: 503,
    body: {
      error: {
        code: 'inference_unavailable',
        message: 'Inference backend is temporarily unavailable.',
      },
    },
    finalState: 'failed',
  });
  const sdk = client({ recovery: { mode: 'automatic', timeoutMs: 100, pollIntervalMs: 5 } });
  const error = await sdk.chat.completions
    .create(baseRequest, { idempotencyKey: key })
    .then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof ServiceUnavailableError);
  const requestId = server.operation(key)?.requestId;
  assert.ok(requestId);
  assert.equal(error.requestId, requestId);
  assert.equal(sdk.operations.get(key)?.requestId, requestId);
  assert.equal(server.dispatchCount(key), 1);
});

test('post-admission 503 recovers through X-Request-Id and same-key replay', async () => {
  const key = 'post-admission-recovery';
  server.setBehavior(key, {
    kind: 'post-admission-error',
    status: 503,
    body: {
      error: {
        code: 'service_unavailable',
        message: 'The request could not be completed.',
      },
    },
    finalState: 'completed',
  });
  const sdk = client({
    recovery: { mode: 'automatic', timeoutMs: 1_000, pollIntervalMs: 10 },
  });
  const result = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  assert.equal(result.id, server.operation(key)?.requestId);
  assert.equal(server.dispatchCount(key), 1);
});

test('429 concurrency_limit exposes X-Request-Id and is retryable', async () => {
  const key = 'concurrency-limit';
  const requestId = '66666666-6666-4666-8666-666666666666';
  server.setBehavior(key, {
    kind: 'http-error',
    status: 429,
    body: { error: { code: 'concurrency_limit', message: 'Too many concurrent requests.' } },
    headers: { 'X-Request-Id': requestId },
  });
  await assert.rejects(
    client().chat.completions.create(baseRequest, { idempotencyKey: key }),
    (error: unknown) => {
      assert.ok(error instanceof RateLimitError);
      assert.equal(error.requestId, requestId);
      assert.equal(error.retryClass, 'same_key_after_delay');
      return true;
    },
  );
});

test('same operation replays the stored response without a second dispatch', async () => {
  const sdk = client();
  const key = 'replay-key';
  const first = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  const second = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  assert.equal(second.id, first.id);
  assert.deepEqual(second.usage, first.usage);
  assert.equal(server.dispatchCount(key), 1);
  assert.equal(server.operation(key)?.requestCount, 2);
});

test('same key with a different canonical payload conflicts locally before network', async () => {
  const sdk = client();
  const key = 'local-conflict';
  await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  const requestsBefore = server.requests.length;
  await assert.rejects(
    async () =>
      sdk.chat.completions.create(
        { ...baseRequest, messages: [{ role: 'user', content: 'Different' }] },
        { idempotencyKey: key },
      ),
    (error: unknown) => {
      assert.ok(error instanceof IdempotencyConflictError);
      assert.equal(error.idempotencyKey, key);
      assert.match(error.existingPayloadDigest ?? '', /^[a-f0-9]{64}$/);
      return true;
    },
  );
  assert.equal(server.requests.length, requestsBefore);
  assert.equal(server.dispatchCount(key), 1);
});

test('server-side same-key/different-payload conflict is normalized', async () => {
  const key = 'server-conflict';
  await client().chat.completions.create(baseRequest, { idempotencyKey: key });
  const other = client();
  await assert.rejects(
    other.chat.completions.create(
      { ...baseRequest, messages: [{ role: 'user', content: 'Different' }] },
      { idempotencyKey: key },
    ),
    (error: unknown) => {
      assert.ok(error instanceof IdempotencyConflictError);
      assert.equal(error.status, 409);
      return true;
    },
  );
  assert.equal(server.dispatchCount(key), 1);
});

test('429 is retried with the same key and byte-identical body', async () => {
  const key = 'retry-429';
  server.setBehavior(key, {
    kind: 'rate-limit-then-normal',
    failures: 2,
    retryAfterSeconds: 0,
    content: 'After retry',
  });
  const sdk = client({
    retry: { maxRetries: 3, baseDelayMs: 1, jitter: false },
  });
  const result = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  assert.equal(result.choices[0]?.message.content, 'After retry');
  assert.equal(server.dispatchCount(key), 1);
  const posts = server.requests.filter((entry) => entry.path === '/v1/chat/completions');
  assert.equal(posts.length, 3);
  assert.ok(posts.every((entry) => entry.idempotencyKey === key));
  assert.ok(posts.every((entry) => entry.body === posts[0]?.body));
});

test('429 surfaces a typed RateLimitError when retries are disabled', async () => {
  const key = 'rate-limited';
  server.setBehavior(key, { kind: 'rate-limit-then-normal', failures: 1, retryAfterSeconds: 7 });
  await assert.rejects(client().chat.completions.create(baseRequest, { idempotencyKey: key }), (error: unknown) => {
    assert.ok(error instanceof RateLimitError);
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterMs, 7000);
    assert.equal(error.code, 'rate_limit_exceeded');
    return true;
  });
  assert.equal(server.dispatchCount(key), 0);
});

test('connection-before-dispatch failures are retried with the same identity', async () => {
  const key = 'connect-retry';
  const realFetch = globalThis.fetch;
  let attempts = 0;
  const flakyFetch: typeof fetch = async (input, init) => {
    attempts += 1;
    if (attempts <= 2) {
      const error = new TypeError('fetch failed');
      (error as Error & { cause?: unknown }).cause = { code: 'ECONNREFUSED' };
      throw error;
    }
    return realFetch(input, init);
  };
  const sdk = client({
    fetch: flakyFetch,
    retry: { maxRetries: 3, baseDelayMs: 1, jitter: false },
  });
  const result = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  assert.equal(result.choices[0]?.message.content, 'Hello from Zuv.');
  assert.equal(attempts, 3);
  assert.equal(server.dispatchCount(key), 1);
  const posts = server.requests.filter((entry) => entry.path === '/v1/chat/completions');
  assert.ok(posts.every((entry) => entry.body === posts[0]?.body));
});

test('timeout after dispatch recovers via status + same-key replay, not a new dispatch', async () => {
  const key = 'timeout-recovery';
  server.setBehavior(key, { kind: 'normal', delayMs: 120, content: 'Slow but settled' });
  const sdk = client({
    timeoutMs: 20,
    recovery: { mode: 'automatic', timeoutMs: 2_000, pollIntervalMs: 10 },
  });
  const result = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });
  assert.equal(result.choices[0]?.message.content, 'Slow but settled');
  assert.equal(server.dispatchCount(key), 1);
  const posts = server.requests.filter((entry) => entry.path === '/v1/chat/completions');
  assert.equal(posts.length, 3);
  assert.ok(posts.every((entry) => entry.body === posts[0]?.body));
});

test('ambiguous 503 outcome is recoverable and does not blind-retry dispatch', async () => {
  const key = 'outcome-unknown';
  server.setBehavior(key, {
    kind: 'http-error',
    status: 503,
    body: { error: { code: 'inference_outcome_unknown', message: 'Outcome requires reconciliation.' } },
    headers: { 'X-Request-Id': '11111111-1111-4111-8111-111111111111' },
  });
  const sdk = client({ recovery: { mode: 'manual' } });
  await assert.rejects(sdk.chat.completions.create(baseRequest, { idempotencyKey: key }), (error: unknown) => {
    assert.ok(error instanceof OutcomeUnknownError);
    assert.equal(error.requestId, '11111111-1111-4111-8111-111111111111');
    assert.equal(error.ambiguous, true);
    assert.ok(error.operation);
    return true;
  });
  assert.equal(server.dispatchCount(key), 0);
});

test('request and usage lookup expose server state', async () => {
  const sdk = client();
  const key = 'lookup';
  const result = await sdk.chat.completions.create(baseRequest, { idempotencyKey: key });

  const state = await sdk.requests.retrieve(result.id);
  assert.equal(state.status, 'completed');
  assert.equal(state.input_tokens, 11);
  assert.equal(state.output_tokens, 7);
  assert.equal(state.finish_reason, 'stop');

  const today = new Date().toISOString().slice(0, 10);
  const usage = await sdk.usage.list({ from: today, to: today });
  assert.equal(usage.object, 'list');
  assert.ok(usage.summary.requests >= 1);
  assert.equal(usage.data[0]?.usage.total_tokens, 18);
  assert.equal(usage.data[0]?.outcome, 'completed');

  await assert.rejects(sdk.usage.list({ from: 'not-a-date' }), TypeError);
  await assert.rejects(sdk.requests.retrieve('not-a-uuid'), TypeError);
});

test('local abort before dispatch never reaches the server', async () => {
  const sdk = client();
  const controller = new AbortController();
  controller.abort();
  const key = 'pre-aborted';
  await assert.rejects(
    sdk.chat.completions.create(baseRequest, { idempotencyKey: key, signal: controller.signal }),
    (error: unknown) => {
      assert.ok(error instanceof LocalAbortError);
      assert.equal(error.localAbort, true);
      assert.equal(error.serverMayHaveExecuted, false);
      return true;
    },
  );
  assert.equal(server.dispatchCount(key), 0);
});

test('local abort after dispatch does not claim server cancellation', async () => {
  const key = 'abort-after-dispatch';
  server.setBehavior(key, { kind: 'normal', delayMs: 200, content: 'Settled after abort' });
  const sdk = client({ recovery: { mode: 'manual' } });
  const controller = new AbortController();
  const promise = sdk.chat.completions.create(baseRequest, {
    idempotencyKey: key,
    signal: controller.signal,
  });
  await delay(30);
  controller.abort();
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof LocalAbortError);
    assert.equal(error.serverMayHaveExecuted, true);
    assert.ok(error.operation);
    return true;
  });
  await delay(250);
  assert.equal(server.operation(key)?.status, 'completed');
  const recovered = await sdk.operations.get(key)!.recover({ timeoutMs: 1_000, pollIntervalMs: 10 });
  assert.equal(recovered.choices[0]?.message.content, 'Settled after abort');
  assert.equal(server.dispatchCount(key), 1);
});

test('invalid key and typed HTTP errors are normalized', async () => {
  const sdk = client();
  const unauthenticated = new NinetwosClient({
    apiKey: 'not-a-valid-key',
    baseUrl: server.origin,
    retry: { maxRetries: 0 },
  });
  await assert.rejects(unauthenticated.models.list(), (error: unknown) => {
    assert.ok(error instanceof AuthenticationError);
    return true;
  });

  server.setBehavior('bad-request', {
    kind: 'http-error',
    status: 400,
    body: { error: { code: 'context_window_exceeded', message: 'Too large.' } },
  });
  await assert.rejects(
    sdk.chat.completions.create(baseRequest, { idempotencyKey: 'bad-request' }),
    (error: unknown) => {
      assert.ok(error instanceof InvalidRequestError);
      assert.equal(error.code, 'context_window_exceeded');
      return true;
    },
  );

  server.setBehavior('poor', {
    kind: 'http-error',
    status: 402,
    body: { error: { code: 'insufficient_funds', message: 'Insufficient funds.' } },
  });
  await assert.rejects(
    sdk.chat.completions.create(baseRequest, { idempotencyKey: 'poor' }),
    (error: unknown) => {
      assert.ok(error instanceof InsufficientFundsError);
      return true;
    },
  );
});