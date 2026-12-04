import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { NinetwosClient, canonicalize, SDK_VERSION } from '../dist/index.js';

test('built ESM artifact exposes the SDK and talks to a real HTTP server', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'zuv-0.5', object: 'model', owned_by: "NINETWO's" }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        assert.equal(parsed.stream, false);
        assert.equal(req.headers['idempotency-key'], 'built-smoke');
        res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': '33333333-3333-4333-8333-333333333333' });
        res.end(JSON.stringify({
          id: '33333333-3333-4333-8333-333333333333',
          object: 'chat.completion',
          created: 1,
          model: 'zuv-0.5',
          choices: [{ index: 0, message: { role: 'assistant', content: 'built' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }));
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const client = new NinetwosClient({
      apiKey: 'ntw_built_smoke',
      baseUrl: `http://127.0.0.1:${port}`,
      retry: { maxRetries: 0 },
    });
    assert.equal(SDK_VERSION, '0.1.0-pre.0');
    assert.equal(canonicalize({ b: 1, a: 2 }), '{"a":2,"b":1}');
    const models = await client.models.list();
    assert.equal(models.data[0].id, 'zuv-0.5');
    const completion = await client.chat.completions.create(
      { model: 'caller-selected-model', messages: [{ role: 'user', content: 'built test' }], max_completion_tokens: 4 },
      { idempotencyKey: 'built-smoke' },
    );
    assert.equal(completion.choices[0].message.content, 'built');
    assert.deepEqual(completion.usage, { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});