import type { NinetwosClient } from '../client.js';
import type {
  Agent,
  AgentDefinition,
  AgentDetail,
  AgentExecution,
  AgentLibraryEntry,
  AgentLifecycle,
  AgentList,
  AgentScope,
  CreateAgentInput,
  ExecuteAgentInput,
  InstantiateAgentInput,
  UpdateAgentInput,
} from '../types/agents.js';
import type { RequestOptions } from './options.js';
import { InvalidRequestError } from '../errors.js';

function scopeBody(scope: AgentScope): Record<string, string> {
  if ((scope.organizationId === undefined) !== (scope.projectId === undefined)) {
    throw new InvalidRequestError('organizationId and projectId must be supplied together.', {
      code: 'invalid_scope',
      status: 400,
    });
  }
  return {
    ...(scope.organizationId ? { organizationId: scope.organizationId } : {}),
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
  };
}

function scopeQuery(scope: AgentScope): Record<string, string> {
  return scopeBody(scope);
}

export class AgentExecutionsResource {
  constructor(private readonly client: NinetwosClient) {}

  async list(agentId?: string, scope: AgentScope = {}, options?: RequestOptions): Promise<AgentExecution[]> {
    const payload = await this.client._request<{ executions: AgentExecution[] }>({
      method: 'GET',
      path: '/api/account/agents/executions',
      query: { ...scopeQuery(scope), ...(agentId ? { agentId } : {}) },
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.executions;
  }

  async retrieve(id: string, scope: AgentScope = {}, options?: RequestOptions): Promise<AgentExecution> {
    const payload = await this.client._request<{ execution: AgentExecution }>({
      method: 'GET',
      path: `/api/account/agents/executions/${encodeURIComponent(id)}`,
      query: scopeQuery(scope),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.execution;
  }

  async create(input: ExecuteAgentInput, options?: RequestOptions): Promise<AgentExecution> {
    const { idempotencyKey, organizationId: _org, projectId: _project, ...body } = input;
    const payload = await this.client._request<{ execution: AgentExecution }>({
      method: 'POST',
      path: '/api/account/agents/executions',
      body: JSON.stringify({ ...scopeBody(input), ...body }),
      idempotencyKey,
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.execution;
  }

  async cancel(id: string, scope: AgentScope = {}, options?: RequestOptions): Promise<AgentExecution> {
    const payload = await this.client._request<{ execution: AgentExecution }>({
      method: 'POST',
      path: '/api/account/agents/executions/cancel',
      body: JSON.stringify({ ...scopeBody(scope), executionId: id }),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.execution;
  }
}

/**
 * Shared Agent Core configurations and their durable executions.
 *
 * Account endpoints authenticate with an `ntwd_` device credential. Pass that
 * credential as `apiKey` to the client; it is sent only to the configured API
 * origin using the same Bearer transport as inference credentials.
 */
export class AgentsResource {
  readonly executions: AgentExecutionsResource;

  constructor(private readonly client: NinetwosClient) {
    this.executions = new AgentExecutionsResource(client);
  }

  async list(scope: AgentScope = {}, options?: RequestOptions): Promise<AgentList> {
    return this.client._request<AgentList>({
      method: 'GET',
      path: '/api/account/agents',
      query: scopeQuery(scope),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
  }

  async retrieve(id: string, scope: AgentScope = {}, options?: RequestOptions): Promise<AgentDetail> {
    return this.client._request<AgentDetail>({
      method: 'GET',
      path: `/api/account/agents/${encodeURIComponent(id)}`,
      query: scopeQuery(scope),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
  }

  async create(input: CreateAgentInput, options?: RequestOptions): Promise<Agent> {
    const payload = await this.client._request<{ agent: Agent }>({
      method: 'POST',
      path: '/api/account/agents',
      body: JSON.stringify({ ...scopeBody(input), config: input.config }),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.agent;
  }

  async update(id: string, input: UpdateAgentInput, options?: RequestOptions): Promise<Agent> {
    const payload = await this.client._request<{ agent: Agent }>({
      method: 'POST',
      path: `/api/account/agents/${encodeURIComponent(id)}`,
      body: JSON.stringify({
        ...scopeBody(input),
        action: 'update',
        expectedVersion: input.expectedVersion,
        config: input.config,
      }),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.agent;
  }

  async setLifecycle(id: string, lifecycle: AgentLifecycle, scope: AgentScope = {}, options?: RequestOptions): Promise<Agent> {
    const payload = await this.client._request<{ agent: Agent }>({
      method: 'POST',
      path: `/api/account/agents/${encodeURIComponent(id)}`,
      body: JSON.stringify({ ...scopeBody(scope), action: 'lifecycle', lifecycle }),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.agent;
  }

  async instantiate(input: InstantiateAgentInput, options?: RequestOptions): Promise<Agent> {
    const payload = await this.client._request<{ agent: Agent }>({
      method: 'POST',
      path: '/api/account/agents/library',
      body: JSON.stringify({
        ...scopeBody(input),
        libraryId: input.libraryId,
        ...(input.slug ? { slug: input.slug } : {}),
      }),
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return payload.agent;
  }

  async library(scope: AgentScope = {}, options?: RequestOptions): Promise<AgentLibraryEntry[]> {
    const payload = await this.list(scope, options);
    return payload.library;
  }

  /** Convenience helper for the common custom-agent execution path. */
  execute(input: ExecuteAgentInput, options?: RequestOptions): Promise<AgentExecution> {
    return this.executions.create(input, options);
  }
}

export type { AgentDefinition };
