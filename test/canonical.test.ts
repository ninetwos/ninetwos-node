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
  assert.throws(
    () =>
      canonicalChatRequest({
        messages: [{ role: 'user', content: 'Hello' }],
        max_completion_tokens: 8,
      } as Parameters<typeof canonicalChatRequest>[0]),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_model');
      return true;
    },
  );
});

test('strict structural validation rejects malformed envelopes and stream types', () => {
  const valid = {
    model: 'caller-selected-model',
    messages: [{ role: 'user' as const, content: 'Hello' }],
    max_completion_tokens: 8,
  };
  const cases: Array<[unknown, string]> = [
    [null, 'invalid_request'],
    [[], 'invalid_request'],
    ['request', 'invalid_request'],
    [{ ...valid, messages: [] }, 'invalid_messages'],
    [{ ...valid, messages: [null] }, 'invalid_messages'],
    [{ ...valid, messages: [[valid.messages[0]]] }, 'invalid_messages'],
    [{ ...valid, messages: [{ role: 'tool', content: 'x' }] }, 'invalid_tool_calls'],
    [{ ...valid, messages: [{ role: 'invalid', content: 'x' }] }, 'invalid_message_role'],
    [{ ...valid, messages: [{ role: 'user', content: 3 }] }, 'invalid_message_content'],
    [{ ...valid, stream: 'true' }, 'invalid_stream'],
    [{ ...valid, stream: 123 }, 'invalid_stream'],
    [{ ...valid, max_completion_tokens: undefined, max_tokens: undefined }, 'invalid_max_completion_tokens'],
    [{ ...valid, max_completion_tokens: '8' }, 'invalid_max_completion_tokens'],
    [{ ...valid, max_completion_tokens: 0 }, 'invalid_max_completion_tokens'],
    [{ ...valid, temperature: 3 }, 'invalid_temperature'],
    [{ ...valid, top_p: -1 }, 'invalid_top_p'],
    [{ ...valid, stop: ['a', 'b', 'c', 'd', 'e'] }, 'invalid_stop'],
    [{ ...valid, reasoning_effort: '' }, 'invalid_reasoning_effort'],
    [{ ...valid, reasoning_effort: 'default' }, 'invalid_reasoning_effort'],
    [{ ...valid, reasoning_effort: 'Invalid Effort' }, 'invalid_reasoning_effort'],
    [{ ...valid, reasoning_effort: '1future' }, 'invalid_reasoning_effort'],
    [{ ...valid, reasoning_effort: 'a'.repeat(65) }, 'invalid_reasoning_effort'],
    [{ ...valid, context_profile: 'Invalid Profile' }, 'invalid_context_profile'],
  ];
  for (const [input, code] of cases) {
    assert.throws(
      () => canonicalChatRequest(input as Parameters<typeof canonicalChatRequest>[0]),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, code);
        return true;
      },
    );
  }
});

test('canonicalisation ignores unknown top-level fields and does not cap dynamic limits', () => {
  const canonical = canonicalChatRequest({
    model: 'caller-selected-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 999_999,
    unknown_field: 'ignored',
  } as Parameters<typeof canonicalChatRequest>[0]);
  const parsed = JSON.parse(canonical.canonicalPayload);
  assert.equal('unknown_field' in parsed, false);
  assert.equal(parsed.max_completion_tokens, 999_999);
});

test('one model identity carries independent context and reasoning settings', () => {
  for (const contextProfile of ['standard', 'extended']) {
    for (const reasoningEffort of ['low', 'medium', 'high'] as const) {
      const canonical = canonicalChatRequest({
        model: 'zuv-1',
        context_profile: contextProfile,
        reasoning_effort: reasoningEffort,
        messages: [{ role: 'user', content: 'Hello' }],
        max_completion_tokens: 256,
      });
      const parsed = JSON.parse(canonical.canonicalPayload);
      assert.equal(parsed.model, 'zuv-1');
      assert.equal(parsed.context_profile, contextProfile);
      assert.equal(parsed.reasoning_effort, reasoningEffort);
    }
  }
});

test('reasoning identifiers are model-defined strings and omission stays omitted', () => {
  for (const reasoningEffort of [
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
    'future_mode',
  ]) {
    const canonical = canonicalChatRequest({
      model: 'zuv-100',
      reasoning_effort: reasoningEffort,
      messages: [{ role: 'user', content: 'Hello' }],
      max_completion_tokens: 8,
    });
    const parsed = JSON.parse(canonical.canonicalPayload);
    assert.equal(parsed.model, 'zuv-100');
    assert.equal(parsed.reasoning_effort, reasoningEffort);
  }

  const omitted = canonicalChatRequest({
    model: 'future-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 8,
  });
  assert.equal('reasoning_effort' in JSON.parse(omitted.canonicalPayload), false);
});

test('model ids are structurally validated strings without generation fallbacks', () => {
  for (const model of ['model-a', 'test-model-a', 'zuv-100', 'future.model_1']) {
    const canonical = canonicalChatRequest({
      model,
      messages: [{ role: 'user', content: 'Hello' }],
      max_completion_tokens: 8,
    });
    assert.equal(JSON.parse(canonical.canonicalPayload).model, model);
  }

  for (const model of ['', 'Invalid Model', '-future', 'a'.repeat(101)]) {
    assert.throws(
      () =>
        canonicalChatRequest({
          model,
          messages: [{ role: 'user', content: 'Hello' }],
          max_completion_tokens: 8,
        }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'invalid_model');
        return true;
      },
    );
  }
});

test('default reasoning literal is UI-only and rejected on the wire', () => {
  assert.throws(
    () =>
      canonicalChatRequest({
        model: 'future-model',
        reasoning_effort: 'default',
        messages: [{ role: 'user', content: 'Hello' }],
        max_completion_tokens: 8,
      }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_reasoning_effort');
      return true;
    },
  );

  const omitted = canonicalChatRequest({
    model: 'future-model',
    messages: [{ role: 'user', content: 'Hello' }],
    max_completion_tokens: 8,
  });
  assert.equal('reasoning_effort' in JSON.parse(omitted.canonicalPayload), false);
});

test('canonicalChatRequest preserves tool calls, tool results and structured output', () => {
  const request = {
    model: 'test-model',
    messages: [
      { role: 'user', content: 'weather?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"Paris"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'sunny' },
    ],
    max_completion_tokens: 512,
    tools: [
      {
        type: 'function',
        function: {
          name: 'weather',
          description: 'Get weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
        },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'weather' } },
    parallel_tool_calls: false,
    response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: { type: 'object' } } },
  } as const;
  const canonical = canonicalChatRequest(request as never);
  assert.deepEqual(canonical.request.tools, request.tools);
  assert.deepEqual(canonical.request.messages[1], request.messages[1]);
  assert.deepEqual(canonical.request.messages[2], request.messages[2]);
  assert.deepEqual(canonical.request.tool_choice, request.tool_choice);
  assert.deepEqual(canonical.request.response_format, request.response_format);
  const changed = canonicalChatRequest({
    ...request,
    messages: [
      request.messages[0],
      {
        ...request.messages[1],
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'weather', arguments: '{"city":"London"}' },
          },
        ],
      },
      request.messages[2],
    ],
  } as never);
  assert.notEqual(changed.payloadDigest, canonical.payloadDigest);
});
