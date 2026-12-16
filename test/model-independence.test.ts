import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidResponseError,
  NinetwosClient,
  NotFoundError,
  ServiceUnavailableError,
  canonicalChatRequest,
  modelDefaultReasoningEffort,
  modelHasReasoningControl,
  modelReasoningEfforts,
  modelSupportsReasoningEffort,
} from '../src/index.js';
import { TestServer } from './helpers/server.js';

const server = new TestServer();
const apiKey = 'ntw_test_model_independence_key';

before(async () => server.start());
after(async () => server.stop());
beforeEach(() => server.reset());

function client(): NinetwosClient {
  return new NinetwosClient({
    apiKey,
    baseUrl: server.origin,
    retry: { maxRetries: 0, baseDelayMs: 1, jitter: false },
    recovery: { mode: 'manual' },
  });
}

function capabilities(): Record<string, unknown> {
  return {
    version: '1',
    limits: {
      context_window: { profile: 1000, serving: 900, effective: 900 },
      max_output_tokens: { profile: 100, serving: 80, effective: 80, recommended: 80 },
    },
    features: {
      streaming: true,
      cancellation: true,
      execution_lookup: true,
      tool_calls: false,
      reasoning_effort: null,
    },
  };
}

function discoveredModel(
  id: string,
  reasoning?: { efforts?: string[]; fallback?: string | null },
): Record<string, unknown> {
  return {
    id,
    object: 'model',
    owned_by: "NineTwo's",
    capabilities: capabilities(),
    ...(reasoning?.efforts !== undefined ? { reasoning_efforts: reasoning.efforts } : {}),
    ...(reasoning && 'fallback' in reasoning
      ? { default_reasoning_effort: reasoning.fallback }
      : {}),
  };
}

const baseRequest = {
  model: 'future-model',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  max_completion_tokens: 16,
};

test('discovery preserves two models with different authoritative reasoning sets', async () => {
  server.modelsPayload = {
    object: 'list',
    data: [
      discoveredModel('model-none-minimal', {
        efforts: ['none', 'minimal'],
        fallback: null,
      }),
      discoveredModel('model-future-max', {
        efforts: ['xhigh', 'max', 'future_mode'],
        fallback: 'future_mode',
      }),
    ],
  };

  const sdk = client();
  const list = await sdk.models.list();
  assert.deepEqual(
    list.data.map((model) => model.id),
    ['model-none-minimal', 'model-future-max'],
  );

  const first = list.data[0]!;
  const second = list.data[1]!;
  assert.deepEqual(modelReasoningEfforts(first), ['none', 'minimal']);
  assert.deepEqual(modelReasoningEfforts(second), ['xhigh', 'max', 'future_mode']);
  assert.equal(modelDefaultReasoningEffort(first), null);
  assert.equal(modelDefaultReasoningEffort(second), 'future_mode');
  assert.equal(modelSupportsReasoningEffort(first, 'none'), true);
  assert.equal(modelSupportsReasoningEffort(first, 'max'), false);
  assert.equal(modelSupportsReasoningEffort(second, 'max'), true);

  const retrieved = await sdk.models.retrieve('model-future-max');
  assert.deepEqual(modelReasoningEfforts(retrieved), ['xhigh', 'max', 'future_mode']);
});

test('a model without reasoning capability exposes no control and no first-model fallback', async () => {
  server.modelsPayload = {
    object: 'list',
    data: [
      discoveredModel('plain-model'),
      discoveredModel('reasoning-model', { efforts: ['minimal'] }),
    ],
  };
  const sdk = client();

  const plain = await sdk.models.retrieve('plain-model');
  assert.equal('reasoning_efforts' in plain, false);
  assert.deepEqual(modelReasoningEfforts(plain), []);
  assert.equal(modelHasReasoningControl(plain), false);
  assert.equal(modelDefaultReasoningEffort(plain), null);
  assert.equal(modelSupportsReasoningEffort(plain, 'none'), false);
  assert.equal('pricing' in plain, false);

  // No bootstrap/first-model substitution when the requested id is absent.
  await assert.rejects(sdk.models.retrieve('missing-model'), NotFoundError);

  const canonical = canonicalChatRequest({
    model: 'plain-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 8,
  });
  assert.equal('reasoning_effort' in JSON.parse(canonical.canonicalPayload), false);
});

test('future reasoning identifiers pass through canonicalization and the wire unchanged', async () => {
  const sdk = client();
  for (const reasoningEffort of ['none', 'minimal', 'xhigh', 'max', 'future_mode']) {
    const key = `reasoning-${reasoningEffort}`;
    await sdk.chat.completions.create(
      { ...baseRequest, model: 'future-model', reasoning_effort: reasoningEffort },
      { idempotencyKey: key },
    );
    const sent = server.requests.find(
      (entry) => entry.path === '/v1/chat/completions' && entry.idempotencyKey === key,
    );
    const body = JSON.parse(sent?.body ?? '{}');
    assert.equal(body.model, 'future-model');
    assert.equal(body.reasoning_effort, reasoningEffort);
  }

  const omittedKey = 'reasoning-omitted';
  await sdk.chat.completions.create(
    { ...baseRequest, model: 'future-model' },
    { idempotencyKey: omittedKey },
  );
  const omitted = server.requests.find(
    (entry) => entry.path === '/v1/chat/completions' && entry.idempotencyKey === omittedKey,
  );
  assert.equal('reasoning_effort' in JSON.parse(omitted?.body ?? '{}'), false);
});

test('discovery HTTP failures are surfaced without fallback metadata', async () => {
  server.modelsFailure = {
    status: 503,
    body: { error: { code: 'model_unavailable', message: 'Discovery is unavailable.' } },
  };
  const sdk = client();

  await assert.rejects(sdk.models.list(), (error: unknown) => {
    assert.ok(error instanceof ServiceUnavailableError);
    assert.equal(error.code, 'model_unavailable');
    return true;
  });
  await assert.rejects(sdk.models.retrieve('any-model'), ServiceUnavailableError);
});

test('malformed discovery payloads are invalid responses, not fabricated models', async () => {
  const sdk = client();

  server.modelsPayload = { object: 'list' } as never;
  await assert.rejects(sdk.models.list(), InvalidResponseError);

  server.modelsPayload = {
    object: 'list',
    data: [{ id: 'incomplete-model', object: 'model', owned_by: "NineTwo's" }],
  };
  await assert.rejects(sdk.models.list(), InvalidResponseError);
});
test('nested capability reasoning data is used when top-level projection is absent', async () => {
  const nested = discoveredModel('nested-reasoning-model');
  (nested.capabilities as Record<string, unknown>).reasoning_efforts = ['none', 'max'];
  (nested.capabilities as Record<string, unknown>).default_reasoning_effort = null;
  server.modelsPayload = { object: 'list', data: [nested] };

  const model = await client().models.retrieve('nested-reasoning-model');
  assert.deepEqual(modelReasoningEfforts(model), ['none', 'max']);
  assert.equal(modelDefaultReasoningEffort(model), null);
});

test('context profiles retain independent authoritative pricing', async () => {
  const entry = discoveredModel('zuv-tiered');
  entry.context_profiles = [
    {
      id: 'standard', display_name: 'Standard (256K)', context_window: 262144,
      max_output_tokens: 16384, default: true, qualification: 'qualified',
      pricing: { currency: 'USD', input_per_million_tokens: '$1.50', output_per_million_tokens: '$5.50' },
    },
    {
      id: 'extended', display_name: 'Extended (1M)', context_window: 1048576,
      max_output_tokens: 16384, default: false, qualification: 'qualified',
      pricing: { currency: 'USD', input_per_million_tokens: '$3.00', output_per_million_tokens: '$8.00' },
    },
  ];
  server.modelsPayload = { object: 'list', data: [entry] };
  const model = await client().models.retrieve('zuv-tiered');
  assert.deepEqual(model.context_profiles?.map((profile) => profile.pricing), [
    { currency: 'USD', input_per_million_tokens: '$1.50', output_per_million_tokens: '$5.50' },
    { currency: 'USD', input_per_million_tokens: '$3.00', output_per_million_tokens: '$8.00' },
  ]);
});
