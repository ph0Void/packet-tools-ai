import { tool as aiTool, type Tool } from "ai";
import type { AgentTool } from "@/agent/tools/defineTool";
import { getToolPolicy, type ToolPolicyEntry } from "@/agent/security/ToolPolicy";
import {
  bloquearToolDeCron,
  bloquearToolMcp,
  bloquearToolPorAlcance,
} from "@/agent/security/TurnScope";
import { withApproval } from "./approval";
import { requestContext } from "@/utils/RequestContext";
import { Logger } from "@/utils/Logger";
import { envConfig } from "@/config/EnvConfig";

export interface ToolBuildOptions {
  role: string;
  withApproval?: boolean;
  readCache?: boolean;
  /** Override de AGENT_DUPLICATE_TOOL_GUARD; los tests lo usan para probar ambos modos. */
  duplicateGuard?: boolean;
  /**
   * Políticas que no viven en `TOOL_POLICIES` porque su nombre se conoce en tiempo de
   * ejecución (tools MCP: `mcp__<slug>__<tool>`). Se consultan antes del fail-closed.
   */
  policies?: Record<string, ToolPolicyEntry>;
  lazy?: {
    eager: ReadonlySet<string>;
    deferred: ReadonlySet<string>;
    activated: Set<string>;
  };
}

export interface ToolRuntime {
  seen: Map<string, number>;
  activated: Set<string>;
}

export interface BuiltTools {
  tools: Record<string, Tool>;
  runtime: ToolRuntime;
}

const DUPLICATE_LIMIT = 2;
const TOOL_ERROR_PREFIX = "[HERRAMIENTA_FALLIDA]";

function normalizarDescripcion(value: unknown): string {
  return typeof value === "string"
    ? value.trim().replace(/\s+/g, " ").toLowerCase()
    : "";
}

function claveDeDuplicado(
  name: string,
  input: unknown,
): { key: string; limit: number } {
  if (name === "task") {
    // La misma delegación (especialista + brief normalizado) se bloquea al tercer intento,
    // como el resto de tools: el segundo debe seguir permitido para reintentar tras un
    // fallo como [ALLOWLIST] o una herramienta caída.
    const args = (input ?? {}) as Record<string, unknown>;
    const subagent =
      typeof args.subagent_type === "string" ? args.subagent_type.trim() : "";
    return {
      key: `task:${subagent}:${normalizarDescripcion(args.description)}`,
      limit: DUPLICATE_LIMIT,
    };
  }
  return { key: `${name}:${JSON.stringify(input ?? {})}`, limit: DUPLICATE_LIMIT };
}

function truncateOutput(value: unknown): string {
  const text =
    typeof value === "string" ? value : JSON.stringify(value ?? null);
  const max = envConfig.AGENT_TOOL_OUTPUT_CHARS;
  if (!Number.isFinite(max) || max <= 0 || text.length <= max) return text;
  const head = Math.ceil(max * 0.6);
  const tail = Math.max(0, max - head);
  return `${text.slice(0, head)}\n…[tool output truncated: ${text.length - max} chars omitted]…\n${tail > 0 ? text.slice(-tail) : ""}`;
}

function isAbort(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    requestContext.getStore()?.abortSignal?.aborted === true
  );
}

export function buildTools(
  catalog: readonly AgentTool<any>[],
  options: ToolBuildOptions,
): BuiltTools {
  const runtime: ToolRuntime = {
    seen: new Map(),
    activated: new Set(options.lazy ? [...options.lazy.eager] : catalog.map((item) => item.name)),
  };

  const tools: Record<string, Tool> = {};

  for (const definition of catalog) {
    const name = definition.name;

    tools[name] = aiTool({
      description: definition.description,
      inputSchema: definition.schema,
      execute: async (input: unknown, execution) => {
        const state = runtime;

        if (options.lazy?.deferred.has(name) && !state.activated.has(name)) {
          return `[TOOL_NO_CARGADA] La herramienta '${name}' no está cargada en este turno. Usa 'load_tools' para activarla antes de llamarla.`;
        }

        const { key, limit } = claveDeDuplicado(name, input);
        const guardActivo =
          options.duplicateGuard ?? envConfig.AGENT_DUPLICATE_TOOL_GUARD;
        if (guardActivo) {
          const count = state.seen.get(key) ?? 0;
          if (count >= limit) {
            return `[LLAMADA_DUPLICADA] La herramienta '${name}' ya se ejecutó con los mismos argumentos. No la repitas: usa el resultado anterior o cambia de estrategia.`;
          }
          state.seen.set(key, count + 1);
        }

        const cronBlock = bloquearToolDeCron(name);
        if (cronBlock) return cronBlock;

        const mcpBlock = bloquearToolMcp(name);
        if (mcpBlock) return mcpBlock;

        const scopeBlock = await bloquearToolPorAlcance(
          name,
          (input ?? {}) as Record<string, unknown>,
        );
        if (scopeBlock) return scopeBlock;

        try {
          const run = async () => definition.execute(input as never, execution);
          const result =
            options.withApproval === false
              ? await run()
              : await withApproval(
                  name,
                  (input ?? {}) as Record<string, unknown>,
                  execution.toolCallId,
                  run,
                  options.policies,
                );
          return truncateOutput(result);
        } catch (error) {
          if (isAbort(error)) throw error;
          const policy = options.policies?.[name] ?? getToolPolicy(name);
          if (policy.access === "readonly" && name === "search_knowledge_base") {
            Logger.warning({
              message: `[TOOL] '${name}' falló; se devuelve el error al modelo.`,
              data: error instanceof Error ? error.message : String(error),
            });
          }
          const detail =
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : String(error ?? "error desconocido");
          return `${TOOL_ERROR_PREFIX} ${detail}\nNo es un error del turno: informa del resultado obtenido hasta aquí y de este fallo concreto, y termina el turno.`;
        }
      },
    });
  }

  return { tools, runtime };
}
