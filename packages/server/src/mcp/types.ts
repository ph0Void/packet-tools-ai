import type { JSONSchema7 } from "ai";
import type { McpTransport } from "@/prisma/generated/enums";

export type { McpTransport };

export type McpEstado = "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN";

export const ESTADOS_MCP: readonly McpEstado[] = [
  "ONLINE",
  "OFFLINE",
  "ERROR",
  "UNKNOWN",
];

export type CodigoErrorMcp =
  | "SIN_RESOLUTOR"
  | "NO_ENCONTRADO"
  | "CONFIG"
  | "TIMEOUT"
  | "CONEXION"
  | "DUPLICADO"
  | "TOOL_NO_ENCONTRADA";

/**
 * Error del módulo MCP. El código es lo que el router traduce a HTTP y lo que las
 * `AgentTool` dejan ver al modelo; el mensaje nunca incluye `env`, `headers` ni los
 * blobs cifrados.
 */
export class McpError extends Error {
  readonly codigo: CodigoErrorMcp;

  constructor(codigo: CodigoErrorMcp, mensaje: string) {
    super(mensaje);
    this.name = "McpError";
    this.codigo = codigo;
  }
}

/** Servidor ya interpretado desde el importador JSON, antes de tocar la base. */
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
}

/**
 * Conexión lista para el pool: `env` y `headers` ya descifrados. Solo existe en memoria;
 * no se serializa, no se devuelve por la API y no se loguea.
 */
export interface McpConexion {
  slug: string;
  transport: McpTransport;
  url?: string | null;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface McpServidorSnapshot {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  transport: McpTransport;
  autoLoad: boolean;
  autoApprove: boolean;
  enabled: boolean;
  status: string;
}

export interface McpToolSnapshot {
  id: string;
  mcpServerId: string;
  name: string;
  alias: string;
  description: string | null;
  inputSchema: JSONSchema7 | null;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  enabled: boolean;
}

/** Fila que consume el adapter: la tool con el servidor al que pertenece. */
export interface McpToolConServidor {
  tool: McpToolSnapshot;
  servidor: McpServidorSnapshot;
}

/** Tool tal como la anuncia el servidor MCP en `tools/list`. */
export interface McpToolRemoto {
  name: string;
  description: string | null;
  inputSchema: JSONSchema7 | null;
  annotations: Record<string, unknown> | null;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface McpListadoTools {
  tools: McpToolRemoto[];
  /** `false` si la paginación no terminó: en ese caso nunca se borran filas en `sync`. */
  completo: boolean;
}

/** Resultado normalizado de `tools/call`. */
export interface McpRespuestaTool {
  content: unknown[];
  structuredContent?: unknown;
  toolResult?: unknown;
  isError: boolean;
}
