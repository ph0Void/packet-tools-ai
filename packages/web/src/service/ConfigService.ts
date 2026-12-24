import { api, type ApiResponse } from "@/service/client/ApiClient";

export interface SystemConfig {
  id: string;
  systemPrompt: string;

  agentLogsEnabled?: boolean;
}

export interface AgentLogsConfig {
  agentLogsEnabled: boolean;
}

export interface ModelProvider {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  typeModel: string | null;
  baseUrl: string | null;
  apiKey: string | null;
  contextWindow: number | null;
  temperature: number | null;
  isActive: boolean;
  userPermission: string | null;
}

export interface ModelProviderInput {
  id?: string;
  name: string;
  provider?: string;
  modelName: string;
  typeModel?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
  contextWindow?: number | null;
  temperature?: number;
  isActive?: boolean;
  userPermission?: string;
}

export function getConfig(): Promise<ApiResponse<SystemConfig>> {
  return api<SystemConfig>("/api/config");
}

export function updateSystemPrompt(
  systemPrompt: string,
): Promise<ApiResponse<SystemConfig>> {
  return api<SystemConfig>("/api/config", {
    method: "PUT",
    body: JSON.stringify({ systemPrompt }),
  });
}

export function getModelProviders(): Promise<ApiResponse<ModelProvider[]>> {
  return api<ModelProvider[]>("/api/config/models");
}

export function updateAgentLogsEnabled(
  agentLogsEnabled: boolean,
): Promise<ApiResponse<AgentLogsConfig>> {
  return api<AgentLogsConfig>("/api/config/logs", {
    method: "PUT",
    body: JSON.stringify({ agentLogsEnabled }),
  });
}

export function getAvailableModels(): Promise<ApiResponse<ModelProvider[]>> {
  return api<ModelProvider[]>("/api/config/available-models");
}

export async function saveModelProvider(
  input: ModelProviderInput,
): Promise<ApiResponse<ModelProvider>> {
  const { id, ...payload } = input;

  if (id) {
    return api<ModelProvider>(`/api/config/models/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  }

  return api<ModelProvider>("/api/config/models", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deleteModelProvider(id: string): Promise<ApiResponse<null>> {
  return api<null>(`/api/config/models/${id}`, { method: "DELETE" });
}

export interface TestModelProviderInput {
  id?: string;
  provider: string;
  modelName: string;
  typeModel?: string | null;
  baseUrl?: string;
  apiKey?: string;
  temperature?: number;
}

export interface TestModelProviderData {
  ok: boolean;
  latencyMs: number;
  provider: string;
  model: string;
}

export function testModelProvider(
  payload: TestModelProviderInput,
): Promise<ApiResponse<TestModelProviderData>> {
  return api<TestModelProviderData>("/api/config/models/test", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ── Conexiones de proveedor (`/api/ai-providers`): credenciales centralizadas ──

export interface ProviderConnectionModel extends ModelProvider {
  connectionId?: string | null;
  connectionName?: string | null;
  hasApiKey?: boolean;
  maxOutputTokens?: number | null;
  protocol?: string | null;
  capabilities?: Record<string, unknown> | null;
  isDefault?: boolean;
  fallbackGroup?: string | null;
  priority?: number;
}

export interface ProviderConnection {
  id: string;
  name: string;
  provider: string;
  baseUrl: string | null;
  apiKey: string | null;
  headers: Record<string, string> | null;
  modelCount: number;
  models: ProviderConnectionModel[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ProviderConnectionsData {
  connections: ProviderConnection[];
  orphanModels: ProviderConnectionModel[];
}

export type DiscoveryInputModality =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "pdf";

export interface DiscoveredModel {
  id: string;
  name: string;
  type: "CHAT" | "EMBEDDING";
  alreadyAdded: boolean;
  contextWindow?: number | null;
  inputModalities?: DiscoveryInputModality[];
}

export interface DiscoverModelsInput {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
  connectionId?: string;
}

export interface DiscoveryResult {
  models: DiscoveredModel[];
  provider: string;
  baseUrl: string;
}

export interface ConnectionModelInput {
  modelName: string;
  name?: string;
  typeModel?: "CHAT" | "EMBEDDING";
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  temperature?: number;
  isActive?: boolean;
  userPermission?: string;
}

export interface ProviderConnectionInput {
  name: string;
  provider: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
  models?: ConnectionModelInput[];
}

export interface ProviderConnectionUpdateInput {
  name?: string;
  provider?: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
}

export interface ModelProviderPatchInput {
  name?: string;
  typeModel?: "CHAT" | "EMBEDDING";
  temperature?: number;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  protocol?: string | null;
  capabilities?: Record<string, unknown> | null;
  isDefault?: boolean;
  fallbackGroup?: string | null;
  priority?: number;
  userPermission?: string;
  isActive?: boolean;
}

export function getProviderConnections(): Promise<
  ApiResponse<ProviderConnectionsData>
> {
  return api<ProviderConnectionsData>("/api/ai-providers/connections");
}

export function discoverModels(
  input: DiscoverModelsInput,
): Promise<ApiResponse<DiscoveryResult>> {
  return api<DiscoveryResult>("/api/ai-providers/discover-models", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * El backend devuelve `data: { connection }`; se tipa la unión defensiva para
 * aceptar también la conexión directamente sin romper la UI.
 */
export type ProviderConnectionResult =
  | ProviderConnection
  | { connection: ProviderConnection };

export function createProviderConnection(
  input: ProviderConnectionInput,
): Promise<ApiResponse<ProviderConnectionResult>> {
  return api<ProviderConnectionResult>("/api/ai-providers/connections", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateProviderConnection(
  id: string,
  input: ProviderConnectionUpdateInput,
): Promise<ApiResponse<ProviderConnectionResult>> {
  return api<ProviderConnectionResult>(`/api/ai-providers/connections/${id}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteProviderConnection(
  id: string,
): Promise<ApiResponse<{ id: string; deletedModels: number }>> {
  return api<{ id: string; deletedModels: number }>(
    `/api/ai-providers/connections/${id}`,
    { method: "DELETE" },
  );
}

export interface AddConnectionModelsResult {
  connection?: ProviderConnection;
  added?: number;
  addedModels?: unknown[];
  skipped?: string[];
}

export function addConnectionModels(
  id: string,
  models: ConnectionModelInput[],
): Promise<ApiResponse<AddConnectionModelsResult>> {
  return api<AddConnectionModelsResult>(
    `/api/ai-providers/connections/${id}/models`,
    {
      method: "POST",
      body: JSON.stringify({ models }),
    },
  );
}

export type ModelProviderPatchResult =
  | ProviderConnectionModel
  | { model: ProviderConnectionModel };

export function updateModelProviderPartial(
  id: string,
  input: ModelProviderPatchInput,
): Promise<ApiResponse<ModelProviderPatchResult>> {
  return api<ModelProviderPatchResult>(`/api/ai-providers/models/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteModelProviderById(
  id: string,
): Promise<ApiResponse<{ id: string }>> {
  return api<{ id: string }>(`/api/ai-providers/models/${id}`, {
    method: "DELETE",
  });
}
