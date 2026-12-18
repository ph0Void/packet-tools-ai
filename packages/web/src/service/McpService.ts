import { api, type ApiResponse } from "@/service/client/ApiClient";

export type McpTransport = "STDIO" | "HTTP" | "SSE";

export type McpStatus = "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN";

export interface McpTool {
  id: string;
  mcpServerId?: string;
  name: string;
  alias: string;
  description: string | null;
  inputSchema?: unknown;
  annotations?: Record<string, unknown> | null;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  enabled: boolean;
  syncedAt?: string | null;
}

export interface McpServer {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[] | null;
  autoLoad: boolean;
  autoApprove: boolean;
  enabled: boolean;
  status: McpStatus | string;
  lastError: string | null;
  lastCheckedAt: string | null;
  syncedAt: string | null;
  toolCount: number;
  tools?: McpTool[];
  env?: Record<string, string> | null;
  headers?: Record<string, string> | null;
  createdAt?: string;
  updatedAt?: string;
}

/** Borrador ya interpretado desde el formulario o desde el JSON pegado. */
export interface McpServerDraft {
  name: string;
  description?: string | null;
  transport: McpTransport;
  url?: string | null;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  autoLoad?: boolean;
  autoApprove?: boolean;
  enabled?: boolean;
}

/** Draft de la vista previa: el backend siempre devuelve el `slug` que se asignará. */
export interface McpPreviewDraft extends McpServerDraft {
  slug: string;
}

export interface McpServerInput {
  name: string;
  description?: string | null;
  transport: McpTransport;
  /** Omitir la clave conserva el valor guardado (p. ej. una `url` enmascarada no editada). */
  url?: string | null;
  /** Omitir la clave conserva el valor guardado. */
  command?: string | null;
  args?: string[];
  /**
   * Semántica del backend: un mapa se FUSIONA con lo guardado, `"[configured]"`
   * conserva el secreto de esa clave y `null` borra el mapa entero. Omitir la
   * clave no toca nada.
   */
  env?: Record<string, string> | null;
  headers?: Record<string, string> | null;
  /** Claves concretas a borrar del mapa guardado al fusionar. */
  removeEnvKeys?: string[];
  removeHeaderKeys?: string[];
  autoLoad?: boolean;
  autoApprove?: boolean;
  enabled?: boolean;
}

export interface McpToolPreview {
  name: string;
  description: string | null;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface ResultadoPrueba {
  ok: boolean;
  tools: McpToolPreview[];
  ms: number;
  message: string;
  sync?: ResultadoSync | null;
}

export interface ResultadoSync {
  ok: boolean;
  tools: number;
  ms: number;
  message: string;
}

export interface ResultadoImportacion {
  creados: number;
  conflictos: string[];
  errores: string[];
}

export interface PreviewResultado {
  servidores: McpPreviewDraft[];
  errores: string[];
}

export function getMcpServers(resumidas = true): Promise<ApiResponse<McpServer[]>> {
  return api<McpServer[]>(`/api/mcp${resumidas ? "?resumidas=1" : ""}`);
}

export function getMcpServer(id: string): Promise<ApiResponse<McpServer>> {
  return api<McpServer>(`/api/mcp/${encodeURIComponent(id)}`);
}

export function createMcpServer(
  input: McpServerInput,
): Promise<ApiResponse<McpServer>> {
  return api<McpServer>("/api/mcp", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * Crea UN servidor desde el JSON pegado (`POST /api/mcp` con `{ json }`).
 * Con varios servidores el backend responde 400 y remite a `/import`:
 * el lote va siempre por {@link importMcp}.
 */
export function createMcpServerFromJson(
  json: string,
): Promise<ApiResponse<McpServer>> {
  return api<McpServer>("/api/mcp", {
    method: "POST",
    body: JSON.stringify({ json }),
  });
}

export function updateMcpServer(
  id: string,
  input: Partial<McpServerInput>,
): Promise<ApiResponse<McpServer>> {
  return api<McpServer>(`/api/mcp/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteMcpServer(id: string): Promise<ApiResponse<null>> {
  return api<null>(`/api/mcp/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function previewMcp(json: string): Promise<ApiResponse<PreviewResultado>> {
  return api<PreviewResultado>("/api/mcp/preview", {
    method: "POST",
    body: JSON.stringify({ json }),
  });
}

export function importMcp(
  json: string,
): Promise<ApiResponse<ResultadoImportacion>> {
  return api<ResultadoImportacion>("/api/mcp/import", {
    method: "POST",
    body: JSON.stringify({ json }),
  });
}

export function testMcpServer(
  id: string,
  sync = false,
): Promise<ApiResponse<ResultadoPrueba>> {
  return api<ResultadoPrueba>(
    `/api/mcp/${encodeURIComponent(id)}/test${sync ? "?sync=1" : ""}`,
    { method: "POST" },
  );
}

export function syncMcpServer(
  id: string,
): Promise<ApiResponse<ResultadoSync>> {
  return api<ResultadoSync>(`/api/mcp/${encodeURIComponent(id)}/sync`, {
    method: "POST",
  });
}

export function setMcpToolEnabled(
  toolId: string,
  enabled: boolean,
): Promise<ApiResponse<McpTool>> {
  return api<McpTool>(`/api/mcp/tools/${encodeURIComponent(toolId)}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
}
