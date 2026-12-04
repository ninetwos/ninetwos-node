import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, canonicalChatRequest, payloadDigest } from '../src/index.js';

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

test('canonicalChatRequest distinguishes payloads and enables streaming usage by default', () => {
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
  assert.deepEqual(JSON.parse(stream.canonicalPayload).stream_options, { include_usage: true });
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
