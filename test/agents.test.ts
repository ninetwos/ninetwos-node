import test from 'node:test';
import assert from 'node:assert/strict';
import { NinetwosClient, type AgentDefinition } from '../src/index.js';

const config: AgentDefinition = {
  schema: 'ninetwos.agent/v1',
  identity: { slug: 'review', name: 'Review', description: '' },
  instructions: { system: 'Inspect.', objective: '', skills: [], promptTemplates: [], output: '' },
  model: { provider: 'ninetwos', modelId: 'zuv-1' },
  tools: { native: ['read'], custom: [], mcp: [], extensions: [], codeMode: false, integrations: [] },
  execution: {
    location: 'local',
    repositoryScope: [],
    permissions: { read: true, write: false, shell: false, network: false, externalWrite: false },
    toolApproval: 'allow-authorized',
    toolExecution: 'parallel',
    limits: {},
    persistence: 'session',
  },
  triggers: { manual: true, events: [] },
  artifacts: [],
  completion: { criteria: [] },
  recovery: { mode: 'session', maxAttempts: 1 },
};
const agent = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', slug: 'review', name: 'Review', description: '',
  lifecycle: 'active', version: 1, config, createdBy: 'user',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', archivedAt: null,
};
const execution = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', agentId: agent.id, agentVersion: 1,
  libraryId: null, config, input: 'Review this', status: 'queued', executionLocation: 'local',
  workerRef: null, modelProvider: 'ninetwos', modelId: 'zuv-1', output: '', error: null,
  events: [], artifacts: [], usage: {}, costUsd: null, requestedBy: 'user', missionId: null,
  monitorId: null, cancelRequestedAt: null, createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z', startedAt: null, completedAt: null,
};

function harness(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ method: string; path: string; headers: Headers; body: unknown }> = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    calls.push({
      method: init?.method ?? 'GET',
      path: url.pathname + url.search,
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const next = responses.shift();
    assert.ok(next, `unexpected request ${url.pathname}`);
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { 'content-type': 'application/json', 'x-request-id': 'req-agents' },
    });
  };
  return { calls, fetch };
}

function client(fetch: typeof globalThis.fetch) {
  return new NinetwosClient({
    apiKey: 'ntwd_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
    baseUrl: 'https://api.example.test',
    fetch,
    retry: { maxRetries: 0 },
  });
}

test('agent configurations and executions use authoritative account endpoints', async () => {
  const mock = harness([
    { body: { agents: [agent], executions: [execution], library: [] } },
    { body: { agent, versions: [{ version: 1, createdBy: 'user', createdAt: agent.createdAt }] } },
    { status: 201, body: { agent } },
    { body: { agent } },
    { body: { agent } },
    { body: { agent } },
    { status: 201, body: { execution } },
    { body: { execution } },
    { body: { execution } },
  ]);
  const sdk = client(mock.fetch);

  const list = await sdk.agents.list();
  assert.equal(list.agents[0]?.slug, 'review');
  const detail = await sdk.agents.retrieve(agent.id);
  assert.equal(detail.versions[0]?.version, 1);
  const created = await sdk.agents.create({ config });
  assert.equal(created.id, agent.id);
  const updated = await sdk.agents.update(agent.id, { expectedVersion: 1, config });
  assert.equal(updated.version, 1);
  const lifecycle = await sdk.agents.setLifecycle(agent.id, 'disabled');
  assert.equal(lifecycle.lifecycle, 'active');
  const instantiated = await sdk.agents.instantiate({ libraryId: 'security-review', slug: 'review-copy' });
  assert.equal(instantiated.id, agent.id);
  const queued = await sdk.agents.executions.create({
    agentId: agent.id,
    input: 'Review this',
    model: { provider: 'ninetwos', modelId: 'zuv-1', reasoningEffort: 'high' },
    idempotencyKey: 'execution-key',
  });
  assert.equal(queued.status, 'queued');
  const fetched = await sdk.agents.executions.retrieve(execution.id);
  assert.equal(fetched.id, execution.id);
  const cancelled = await sdk.agents.executions.cancel(execution.id);
  assert.equal(cancelled.id, execution.id);

  assert.deepEqual(mock.calls.map((call) => [call.method, call.path]), [
    ['GET', '/api/account/agents'],
    ['GET', `/api/account/agents/${agent.id}`],
    ['POST', '/api/account/agents'],
    ['POST', `/api/account/agents/${agent.id}`],
    ['POST', `/api/account/agents/${agent.id}`],
    ['POST', '/api/account/agents/library'],
    ['POST', '/api/account/agents/executions'],
    ['GET', `/api/account/agents/executions/${execution.id}`],
    ['POST', '/api/account/agents/executions/cancel'],
  ]);
  assert.equal(mock.calls[0]?.headers.get('authorization'), `Bearer ntwd_11111111-1111-4111-8111-111111111111_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ`);
  assert.equal(mock.calls[6]?.headers.get('idempotency-key'), 'execution-key');
  assert.deepEqual(mock.calls[6]?.body, {
    agentId: agent.id,
    input: 'Review this',
    model: { provider: 'ninetwos', modelId: 'zuv-1', reasoningEffort: 'high' },
  });
  assert.deepEqual(mock.calls[5]?.body, { libraryId: 'security-review', slug: 'review-copy' });
});