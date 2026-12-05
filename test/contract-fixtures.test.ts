import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { errorFromResponse } from '../src/errors.js';
import { canonicalChatRequest } from '../src/index.js';
import { parseSSE } from '../src/streaming/sse.js';

function fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`../openapi/fixtures/${name}.json`, import.meta.url), 'utf8'),
  ) as T;
}

type ErrorCatalog = {
  schema_version: string;
  errors: Array<{ code: string; http: number; retry: string; description: string }>;
};

type IdempotencyCases = {
  schema_version: string;
  cases: Array<{ id: string }>;
};

type ModelCapabilitiesFixture = {
  schema_version: string;
  discovery_examples: Record<
    string,
    {
      version: string;
      limits: {
        context_window: { profile: number; serving: number; effective: number };
        max_output_tokens: {
          profile: number;
          serving: number;
          effective: number;
          recommended: number;
        };
      };
      features: Record<string, boolean | null>;
    }
  >;
};

type SseFixture = {
  schema_version: string;
  terminal_marker: string;
  events: Array<{ name: string; frame: string }>;
};

test('vendored public-contract fixtures are the qualified contract version', () => {
  assert.equal(fixture<ErrorCatalog>('error-catalog').schema_version, 'de-00a.v1');
  assert.equal(fixture<IdempotencyCases>('idempotency-cases').schema_version, 'de-00a.v1');
  assert.equal(fixture<ModelCapabilitiesFixture>('model-capabilities').schema_version, 'de-00a.v1');
  assert.equal(fixture<SseFixture>('sse-events').schema_version, 'de-00a.v1');
});

test('every catalogued error maps to a coded SDK error and retry class', () => {
  const catalog = fixture<ErrorCatalog>('error-catalog');
  const codes = new Set(catalog.errors.map((entry) => entry.code));
  assert.ok(codes.has('invalid_request'));
  assert.ok(codes.has('invalid_stream'));
  for (const entry of catalog.errors) {
    const error = errorFromResponse({
      status: entry.http,
      statusText: '',
      headers: new Headers(),
      body: { error: { code: entry.code, message: entry.description } },
    });
    assert.equal(error.code, entry.code, entry.code);
    assert.equal(error.retryClass, entry.retry, entry.code);
  }
});

test('capability fixtures expose profile/serving/effective/recommended values', () => {
  const fixtureData = fixture<ModelCapabilitiesFixture>('model-capabilities');
  for (const [name, capabilities] of Object.entries(fixtureData.discovery_examples)) {
    assert.equal(capabilities.version, '1', name);
    const context = capabilities.limits.context_window;
    const output = capabilities.limits.max_output_tokens;
    assert.equal(context.effective, Math.min(context.profile, context.serving), name);
    assert.equal(output.effective, Math.min(output.profile, output.serving), name);
    assert.equal(output.recommended, output.effective, name);
    assert.ok('streaming' in capabilities.features, name);
    assert.ok('reasoning_effort' in capabilities.features, name);
  }
});

test('idempotency fixtures cover conflict, in-flight, alias and recovery cases', () => {
  const cases = fixture<IdempotencyCases>('idempotency-cases');
  const ids = new Set(cases.cases.map((entry) => entry.id));
  for (const required of [
    'same-key-same-payload-settled',
    'same-key-same-payload-in-flight',
    'same-key-different-payload',
    'alias-normalization',
    'concurrent-duplicate-race',
    'interrupted-stream-no-blind-restart',
    'recovery-without-server-request-id',
    'completed-replay-during-serving-outage',
    'streaming-request-replay-is-json',
    'historical-row-without-durable-digest',
    'same-key-different-credential',
    'strict-validation-before-replay',
    'terminal-release-retry',
  ]) {
    assert.ok(ids.has(required), required);
  }

  const aliased = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_tokens: 42,
  });
  const canonical = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 42,
  });
  assert.equal(aliased.canonicalPayload, canonical.canonicalPayload);
});

test('SSE fixture framing parses as data events with a terminal marker', async () => {
  const sse = fixture<SseFixture>('sse-events');
  assert.equal(sse.terminal_marker, 'data: [DONE]\n\n');
  const body = new Response(sse.events.map((event) => event.frame).join('')).body;
  assert.ok(body);
  const events = [];
  for await (const event of parseSSE(body)) events.push(event.data);
  assert.equal(events.length, sse.events.length);
  assert.ok(events.some((data) => data.includes('reasoning_content')));
  assert.ok(events.some((data) => data.includes('"usage"')));
  assert.equal(events.at(-1), '[DONE]');
});