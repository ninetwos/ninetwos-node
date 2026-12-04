import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertIdempotencyKey,
  canonicalize,
  canonicalChatRequest,
  isValidIdempotencyKey,
  payloadDigest,
} from '../src/index.js';

test('canonicalize sorts object keys and omits undefined', () => {
  const a = canonicalize({ b: 1, a: { d: undefined, c: 2 }, list: [3, { z: 1, y: 2 }] });
  const b = canonicalize({ list: [3, { y: 2, z: 1 }], a: { c: 2 }, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":{"c":2},"b":1,"list":[3,{"y":2,"z":1}]}');
});

test('canonicalChatRequest normalises max_tokens without adding model defaults', () => {
  const first = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_tokens: 25,
  });
  const second = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 25,
    stream: false,
  });
  assert.equal(first.canonicalPayload, second.canonicalPayload);
  assert.deepEqual(JSON.parse(first.canonicalPayload), {
    max_completion_tokens: 25,
    messages: [{ content: 'Hello', role: 'user' }],
    model: 'caller-selected-model',
    stream: false,
  });
  assert.equal(first.payloadDigest, payloadDigest(first.canonicalPayload));
  assert.match(first.payloadDigest, /^[a-f0-9]{64}$/);
});

test('canonicalChatRequest distinguishes payloads and preserves stream_options as supplied', () => {
  const base = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'A' }],
    max_completion_tokens: 10,
  });
  const changed = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'B' }],
    max_completion_tokens: 10,
  });
  assert.notEqual(base.payloadDigest, changed.payloadDigest);

  const stream = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'A' }],
    max_completion_tokens: 10,
    stream: true,
  });
  assert.equal(JSON.parse(stream.canonicalPayload).stream_options, undefined);

  const withUsage = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'A' }],
    max_completion_tokens: 10,
    stream: true,
    stream_options: { include_usage: true },
  });
  assert.deepEqual(JSON.parse(withUsage.canonicalPayload).stream_options, { include_usage: true });

  const withoutUsage = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'A' }],
    max_completion_tokens: 10,
    stream: true,
    stream_options: { include_usage: false },
  });
  assert.deepEqual(JSON.parse(withoutUsage.canonicalPayload).stream_options, {
    include_usage: false,
  });
});

test('strict stream_options validation rejects unknown or non-boolean fields', () => {
  const base = {
    model: 'caller-selected-model',
    messages: [{ role: 'user' as const, content: 'A' }],
    max_completion_tokens: 10,
  };
  for (const streamOptions of [
    { include_usage: 'yes' },
    { include_usage: true, extra: true },
    [],
    null,
    'yes',
  ]) {
    assert.throws(
      () => canonicalChatRequest({ ...base, stream_options: streamOptions } as never),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'invalid_stream_options');
        return true;
      },
    );
  }
});

test('idempotency keys are strict printable non-whitespace values', () => {
  assert.equal(isValidIdempotencyKey('order-123'), true);
  assert.equal(assertIdempotencyKey('order-123'), 'order-123');
  for (const key of ['', ' ', 'has space', 'has\ttab', 'line\nbreak', '\u0000', 'x'.repeat(201)]) {
    assert.equal(isValidIdempotencyKey(key), false);
    assert.throws(
      () => assertIdempotencyKey(key),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'idempotency_key_required');
        return true;
      },
    );
  }
});

test('canonicalChatRequest preserves the caller-selected model and injects no fallback', () => {
  const selected = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 8,
  });
  assert.equal(JSON.parse(selected.canonicalPayload).model, 'caller-selected-model');
  assert.equal(selected.canonicalPayload.includes('zuv-0.5'), false);

  const other = canonicalChatRequest({
    model: 'another-caller-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 8,
  });
  assert.notEqual(selected.payloadDigest, other.payloadDigest);

  // Runtime callers that bypass the type system must not get a hidden model.
  const withoutModel = canonicalChatRequest({
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 8,
  } as Parameters<typeof canonicalChatRequest>[0]);
  assert.equal('model' in JSON.parse(withoutModel.canonicalPayload), false);
});
