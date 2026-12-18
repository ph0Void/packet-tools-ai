import { jsonSchema, tool as aiTool, type JSONSchema7, type Tool } from "ai";
import type { AgentTool } from "@/agent/tools/defineTool";
import { mcpClientPool } from "./McpClientPool";
import { aliasDeTool } from "./jsonConfig";
import type { McpRespuestaTool, McpToolConServidor, McpToolSnapshot } from "./types";

const LIMITE_DESCRIPCION = 900;
const ESQUEMA_VACIO: JSONSchema7 = {
  type: "object",
  properties: {},
  additionalProperties: true,
};

function acotarDescripcion(texto: string | null | undefined): string {
  const limpio = String(texto ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (limpio.length <= LIMITE_DESCRIPCION) return limpio;
  return `${limpio.slice(0, LIMITE_DESCRIPCION - 1)}…`;
}

function esquemaDeTool(tool: McpToolSnapshot): JSONSchema7 {
  const crudo = tool.inputSchema;
  if (!crudo || typeof crudo !== "object" || Array.isArray(crudo)) {
    return ESQUEMA_VACIO;
  }
  return crudo;
}

function comoArgumentos(input: unknown): Record<string, unknown> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

/** Lo único que el adapter necesita del pool: así la prueba usa un doble sin red. */
export interface EjecutorToolsMcp {
  llamarTool(
    slug: string,
    nombre: string,
    argumentos: Record<string, unknown>,
  ): Promise<McpRespuestaTool>;
}

/**
 * Convierte el snapshot de `McpTool` en `AgentTool` del turno. El nombre es el alias
 * persistido (nunca se recalcula aquí) y el esquema viaja como `Schema` del SDK
 * (`jsonSchema`) para no perder las restricciones que declaró el servidor: un JSON Schema
 * crudo no es convertible y revienta en `asSchema` al preparar las tools del turno.
 */
export function agentToolsFromSnapshots(
  entradas: readonly McpToolConServidor[],
  opciones: { pool?: EjecutorToolsMcp } = {},
): AgentTool[] {
  const pool = opciones.pool ?? mcpClientPool;
  const herramientas: AgentTool[] = [];

  for (const { tool, servidor } of entradas) {
    if (!tool.enabled || !servidor.enabled) continue;

    const alias = tool.alias || aliasDeTool(servidor.slug, tool.name);
    const esquema = jsonSchema(esquemaDeTool(tool));
    const descripcion =
      acotarDescripcion(tool.description) ||
      `Herramienta '${tool.name}' del servidor MCP «${servidor.name}».`;

    const ejecutar = async (input: unknown): Promise<McpRespuestaTool> =>
      pool.llamarTool(servidor.slug, tool.name, comoArgumentos(input));

    herramientas.push({
      name: alias,
      description: descripcion,
      schema: esquema,
      execute: ejecutar,
      invoke: ejecutar,
      toAiSdk: () =>
        aiTool({
          description: descripcion,
          inputSchema: esquema,
          execute: ejecutar,
        }) as unknown as Tool,
    });
  }

  return herramientas;
}
