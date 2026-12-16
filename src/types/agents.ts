export type AgentLifecycle = 'active' | 'disabled' | 'archived';
export type AgentExecutionLocation = 'local' | 'github' | 'embedded';

export interface AgentDefinition {
  schema: 'ninetwos.agent/v1';
  identity: { slug: string; name: string; description: string };
  instructions: {
    system: string;
    objective: string;
    skills: string[];
    promptTemplates: string[];
    output: string;
  };
  model: {
    provider?: string;
    modelId?: string;
    contextProfile?: string;
    reasoningEffort?: string;
    parameters?: Record<string, number>;
    maxOutputTokens?: number;
  };
  tools: {
    native: string[];
    custom: string[];
    mcp: { server: string; tools: string[] }[];
    extensions: string[];
    codeMode: boolean;
    integrations: string[];
  };
  execution: {
    location: AgentExecutionLocation;
    workingDirectory?: string;
    repositoryScope: string[];
    permissions: {
      read: boolean;
      write: boolean;
      shell: boolean;
      network: boolean;
      externalWrite: boolean;
    };
    toolApproval: 'inherit' | 'ask' | 'allow-authorized';
    toolExecution: 'parallel' | 'sequential';
    limits: { maxTurns?: number; timeoutSeconds?: number; maxCostUsd?: number };
    persistence: 'session' | 'durable';
  };
  triggers: { manual: boolean; schedule?: string; events: string[] };
  artifacts: string[];
  completion: { criteria: string[] };
  recovery: { mode: 'none' | 'session' | 'durable'; maxAttempts: number };
}

export interface Agent {
  id: string;
  slug: string;
  name: string;
  description: string;
  lifecycle: AgentLifecycle;
  version: number;
  config: AgentDefinition;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface AgentVersion {
  version: number;
  createdBy: string;
  createdAt: string;
}

export interface AgentLibraryEntry {
  id: string;
  version: number;
  category: string;
  purpose: string;
  requiredTools: string[];
  inputs: string[];
  outputs: string[];
  documentation: string;
  config: AgentDefinition;
}

export interface AgentExecution {
  id: string;
  agentId: string | null;
  agentVersion: number | null;
  libraryId: string | null;
  config: AgentDefinition;
  input: string;
  status: string;
  executionLocation: string;
  workerRef: string | null;
  modelProvider: string | null;
  modelId: string | null;
  output: string;
  error: string | null;
  events: unknown[];
  artifacts: unknown[];
  usage: Record<string, unknown>;
  costUsd: number | null;
  requestedBy: string;
  missionId: string | null;
  monitorId: string | null;
  cancelRequestedAt: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface AgentList {
  agents: Agent[];
  executions: AgentExecution[];
  library: AgentLibraryEntry[];
}

export interface AgentDetail {
  agent: Agent;
  versions: AgentVersion[];
}

export interface AgentScope {
  organizationId?: string;
  projectId?: string;
}

export interface CreateAgentInput extends AgentScope {
  config: AgentDefinition;
}

export interface UpdateAgentInput extends AgentScope {
  expectedVersion: number;
  config: AgentDefinition;
}

export interface ExecuteAgentInput extends AgentScope {
  agentId?: string;
  libraryId?: string;
  input: string;
  executionLocation?: AgentExecutionLocation;
  model?: {
    provider: string;
    modelId: string;
    contextProfile?: string;
    reasoningEffort?: string;
  };
  idempotencyKey?: string;
}

export interface InstantiateAgentInput extends AgentScope {
  libraryId: string;
  slug?: string;
}