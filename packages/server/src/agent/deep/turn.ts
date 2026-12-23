import type { ModelMessage } from "ai";
import { createSupervisorAgent } from "./DeepSupervisor";
import { toDeepConnection, type DeepTurnContext } from "./context";
import {
  buildMcpBlock,
  cargarToolsMcp,
  emitirMcpError,
  esFalloDeToolMcp,
  mcpDeAlias,
} from "./mcpTurn";
import { envConfig } from "@/config/EnvConfig";
import { formatLlmErrorForUser, redactarSecretos } from "@/llm/errors";
import { estimateCostUsd, normalizeUsage } from "@/llm/usage";
import type { ModelRef } from "@/llm/types";
import { redactarEntradaTool } from "../ai/redact";
import type { ConnectionContext } from "../terminal/ConnectionResolver";

export interface TurnStreamArgs {
  messages: ModelMessage[];
  chatId: string;
  messageId: string;
  role: string;
  modelProviderId?: string;
  provider?: string;
  connectionType?: string;
  connection?: ConnectionContext | null;
  ragPrefetched: boolean;
  webRequired: boolean;
  planRequired?: boolean;
  skillRequested?: string | null;
  origin: string;
  signal?: AbortSignal;
  turnTimeoutMs?: number | null;
  deviceAllowlist?: string[] | null;
  mcpServers?: string[];
  emit?: (event: string, data: unknown) => void;
}

export type AgentUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  contextTokens: number;
  costUsd: number | null;
  /** Modelo que realmente atendió la petición (primario o respaldo). */
  model: string;
  /** `true` cuando el turno lo sirvió un respaldo y no el proveedor primario. */
  fallbackUsed: boolean;
};

export type AgentEvent =
  | { type: "text"; content: string }
  | { type: "reasoning"; content: string }
  | {
      type: "tool_start";
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      id: string;
      name: string;
      input: Record<string, unknown>;
      output: string;
      status: "completed" | "rejected" | "error";
    }
  | { type: "usage"; usage: AgentUsage }
  | { type: "error"; message: string; code?: string; cause?: unknown };

export interface TurnStream {
  stream: AsyncIterable<AgentEvent>;
  threadId: string;
  deep: boolean;
  contextWindow: number | null;
}

function combineSignals(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

function buildTurnContext(args: TurnStreamArgs): DeepTurnContext {
  return {
    role: args.role,
    provider: args.provider,
    connection: toDeepConnection(args.connection),
    ragPrefetched: args.ragPrefetched,
    webRequired: args.webRequired,
    planRequired: args.planRequired ?? false,
    skillRequested: args.skillRequested ?? null,
    chatId: args.chatId,
    origin: args.origin,
    deviceAllowlist: args.deviceAllowlist ?? null,
    mcpServers: args.mcpServers ?? [],
  };
}

export type ProviderUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  inputTokenDetails?: {
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  outputTokenDetails?: { reasoningTokens?: number };
};

function contextSize(usage: ProviderUsage | undefined): number {
  // `inputTokens`/`outputTokens` de AI SDK ya son totales (incluyen cache read/write
  // y reasoning respectivamente): sumar esos details los contaría dos veces.
  return tokenDeUso(usage?.inputTokens) + tokenDeUso(usage?.outputTokens);
}

/**
 * Suma el uso de un paso al acumulado del turno. Los pasos de AI SDK traen el uso de
 * ESE paso, así que el total del turno solo se obtiene sumando; `totalTokens` se deriva
 * de entrada+salida para que un paso que no lo declare no deje el acumulado corto.
 */
export function acumularUsoPaso(
  acumulado: ProviderUsage | undefined,
  paso: ProviderUsage | undefined,
): ProviderUsage {
  const sumar = (a: number | undefined, b: number | undefined): number =>
    tokenDeUso(a) + tokenDeUso(b);
  const inputTokens = sumar(acumulado?.inputTokens, paso?.inputTokens);
  const outputTokens = sumar(acumulado?.outputTokens, paso?.outputTokens);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    inputTokenDetails: {
      cacheReadTokens: sumar(
        acumulado?.inputTokenDetails?.cacheReadTokens,
        paso?.inputTokenDetails?.cacheReadTokens,
      ),
      cacheWriteTokens: sumar(
        acumulado?.inputTokenDetails?.cacheWriteTokens,
        paso?.inputTokenDetails?.cacheWriteTokens,
      ),
    },
    outputTokenDetails: {
      reasoningTokens: sumar(
        acumulado?.outputTokenDetails?.reasoningTokens,
        paso?.outputTokenDetails?.reasoningTokens,
      ),
    },
  };
}

function tokenDeUso(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

/**
 * Los contadores acumulados nunca pueden retroceder (un proveedor puede repetir el uso
 * del paso anterior). `contextTokens` sí es el del ÚLTIMO paso: es el tamaño actual del
 * contexto, no una suma.
 */
export function mantenerUsoMonotonico(
  previo: AgentUsage | null,
  actual: AgentUsage,
): AgentUsage {
  if (!previo) return actual;
  const mayor = (a: number, b: number): number => Math.max(a, b);
  const costePrevio = previo.costUsd;
  const costeActual = actual.costUsd;
  return {
    ...actual,
    inputTokens: mayor(previo.inputTokens, actual.inputTokens),
    outputTokens: mayor(previo.outputTokens, actual.outputTokens),
    totalTokens: mayor(previo.totalTokens, actual.totalTokens),
    cachedInputTokens: mayor(previo.cachedInputTokens, actual.cachedInputTokens),
    cacheWriteTokens: mayor(previo.cacheWriteTokens, actual.cacheWriteTokens),
    reasoningTokens: mayor(previo.reasoningTokens, actual.reasoningTokens),
    contextTokens: actual.contextTokens,
    costUsd:
      costePrevio === null
        ? costeActual
        : costeActual === null
          ? costePrevio
          : mayor(costePrevio, costeActual),
  };
}

/** Evita repetir un evento `usage` idéntico al último emitido (mismos contadores). */
export function mismoUso(previo: AgentUsage | null, actual: AgentUsage): boolean {
  if (!previo) return false;
  return (
    previo.inputTokens === actual.inputTokens &&
    previo.outputTokens === actual.outputTokens &&
    previo.totalTokens === actual.totalTokens &&
    previo.cachedInputTokens === actual.cachedInputTokens &&
    previo.cacheWriteTokens === actual.cacheWriteTokens &&
    previo.reasoningTokens === actual.reasoningTokens &&
    previo.contextTokens === actual.contextTokens &&
    previo.costUsd === actual.costUsd &&
    previo.model === actual.model &&
    previo.fallbackUsed === actual.fallbackUsed
  );
}

export function toUsage(
  total: ProviderUsage | undefined,
  lastStep: ProviderUsage | undefined = total,
  active?: ModelRef,
  primaryProviderId?: string,
): AgentUsage {
  const normalized = normalizeUsage({
    inputTokens: total?.inputTokens,
    outputTokens: total?.outputTokens,
    totalTokens: total?.totalTokens,
    cachedInputTokens: total?.inputTokenDetails?.cacheReadTokens ?? 0,
    reasoningTokens: total?.outputTokenDetails?.reasoningTokens ?? 0,
  });
  return {
    inputTokens: normalized.inputTokens,
    outputTokens: normalized.outputTokens,
    totalTokens: normalized.totalTokens,
    cachedInputTokens: normalized.cachedInputTokens,
    cacheWriteTokens: total?.inputTokenDetails?.cacheWriteTokens ?? 0,
    reasoningTokens: normalized.reasoningTokens,
    contextTokens: contextSize(lastStep),
    costUsd: active ? estimateCostUsd(normalized, active) : null,
    model: active?.modelId ?? "",
    fallbackUsed: Boolean(
      active && primaryProviderId && active.providerId !== primaryProviderId,
    ),
  };
}

function stringifyOutput(output: unknown): string {
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output ?? null);
  } catch {
    return String(output ?? "");
  }
}

export async function createTurnStream(
  args: TurnStreamArgs,
): Promise<TurnStream> {
  const threadId = `${args.chatId}:${args.messageId}`;
  const timeoutMs =
    args.turnTimeoutMs === null
      ? null
      : (args.turnTimeoutMs ?? envConfig.AGENT_TURN_TIMEOUT_MS);

  const timeoutController = new AbortController();
  const timer =
    timeoutMs && timeoutMs > 0
      ? setTimeout(() => timeoutController.abort(), timeoutMs)
      : null;

  const signal = combineSignals([
    ...(args.signal ? [args.signal] : []),
    timeoutController.signal,
  ]);

  const mcp = await cargarToolsMcp(args.mcpServers ?? [], { emit: args.emit });
  const bloqueMcp = buildMcpBlock(mcp.servidores);

  const supervisor = await createSupervisorAgent({
    modelProviderId: args.modelProviderId,
    role: args.role,
    context: buildTurnContext(args),
    ...(mcp.tools.length > 0 ? { mcpTools: mcp.tools } : {}),
    ...(Object.keys(mcp.policies).length > 0 ? { policies: mcp.policies } : {}),
    ...(bloqueMcp ? { mcpBlock: bloqueMcp } : {}),
  }).catch((error) => {
    if (timer) clearTimeout(timer);
    throw error;
  });

  const result = await supervisor.agent.stream({
    messages: args.messages,
    abortSignal: signal,
  }).catch((error) => {
    if (timer) clearTimeout(timer);
    throw error;
  });

  async function* streamEvents(): AsyncGenerator<AgentEvent> {
    let lastUsage: AgentUsage | null = null;
    let lastStepUsage: ProviderUsage | undefined;
    let acumuladoUso: ProviderUsage | undefined;
    let usoEmitido: AgentUsage | null = null;
    let pasos = 0;
    let ultimoFinishReason: string | undefined;
    let propusoOpciones = false;
    const usoDePaso = (paso: ProviderUsage | undefined): AgentUsage =>
      mantenerUsoMonotonico(
        usoEmitido,
        toUsage(
          acumuladoUso,
          paso,
          supervisor.activeRef.current,
          supervisor.modelRef.providerId,
        ),
      );

    // Un fallo de MCP nunca corta el turno, pero no puede quedar silencioso: se traduce a
    // `mcp_server_error` (incluye el rechazo de HITL y el bloqueo de cron).
    const emitirFalloMcp = (nombre: string, salida: string, status: string): void => {
      if (!nombre.startsWith("mcp__")) return;
      if (status !== "error" && !esFalloDeToolMcp(salida)) return;
      const info = mcp.porAlias[nombre];
      const alias = mcpDeAlias(nombre);
      emitirMcpError(args.emit, {
        slug: info?.slug ?? alias?.server ?? "",
        name: info?.name ?? alias?.server ?? nombre,
        code: "EJECUCION",
        message:
          String(salida ?? "").trim().slice(0, 300) || "La herramienta MCP falló.",
      });
    };
    try {
      for await (const part of result.stream) {
        switch (part.type) {
          case "text-delta":
            if (part.text) yield { type: "text", content: part.text };
            break;
          case "reasoning-delta":
            if (part.text) yield { type: "reasoning", content: part.text };
            break;
          case "tool-call":
            if (part.toolName === "propose_options") propusoOpciones = true;
            yield {
              type: "tool_start",
              id: part.toolCallId,
              name: part.toolName,
              input: redactarEntradaTool(part.input),
            };
            break;
          case "tool-result":
            yield {
              type: "tool_result",
              id: part.toolCallId,
              name: part.toolName,
              input: redactarEntradaTool(part.input),
              output: stringifyOutput(part.output),
              status: "completed",
            };
            emitirFalloMcp(part.toolName, stringifyOutput(part.output), "completed");
            break;
          case "tool-error":
            yield {
              type: "tool_result",
              id: part.toolCallId,
              name: part.toolName,
              input: redactarEntradaTool(part.input),
              output:
                part.error instanceof Error
                  ? part.error.message
                  : String(part.error ?? "Error ejecutando la herramienta"),
              status: "error",
            };
            emitirFalloMcp(
              part.toolName,
              part.error instanceof Error ? part.error.message : String(part.error ?? ""),
              "error",
            );
            break;
          case "finish-step": {
            pasos += 1;
            ultimoFinishReason =
              typeof part.finishReason === "string" ? part.finishReason : undefined;
            lastStepUsage = part.usage;
            acumuladoUso = acumularUsoPaso(acumuladoUso, part.usage);
            const uso = usoDePaso(part.usage);
            // Un paso sin datos de uso no se emite: publicaría ceros sobre el medidor.
            if (
              (uso.totalTokens > 0 || uso.contextTokens > 0) &&
              !mismoUso(usoEmitido, uso)
            ) {
              usoEmitido = uso;
              yield { type: "usage", usage: uso };
            }
            break;
          }
          case "finish":
            lastUsage = mantenerUsoMonotonico(
              usoEmitido,
              toUsage(
                part.totalUsage,
                lastStepUsage ?? part.totalUsage,
                supervisor.activeRef.current,
                supervisor.modelRef.providerId,
              ),
            );
            break;
          case "error": {
            if (part.error instanceof Error) {
              yield {
                type: "error",
                message: formatLlmErrorForUser(part.error),
                cause: part.error,
              };
            } else {
              yield {
                type: "error",
                message: redactarSecretos(String(part.error ?? "Error del proveedor")),
              };
            }
            break;
          }
          default:
            break;
        }
      }
      if (!lastUsage) {
        const base = acumuladoUso ?? lastStepUsage;
        if (base) {
          lastUsage = mantenerUsoMonotonico(
            usoEmitido,
            toUsage(
              base,
              lastStepUsage ?? base,
              supervisor.activeRef.current,
              supervisor.modelRef.providerId,
            ),
          );
        }
      }
      // El evento final es el total autoritativo del turno; si coincide con el último
      // emitido en un `finish-step` no se repite.
      if (lastUsage && !mismoUso(usoEmitido, lastUsage)) {
        yield { type: "usage", usage: lastUsage };
      }
      // `stopWhen: isStepCount(...)` de AI SDK cierra el stream sin lanzar error; si el
      // último paso terminó pidiendo tools y se agotó el presupuesto, se convierte en
      // error de presupuesto para que `turnoStream` persista el aviso y ofrezca continuar.
      if (
        ultimoFinishReason === "tool-calls" &&
        pasos >= envConfig.AGENT_SPECIALIST_MODEL_LIMIT &&
        !propusoOpciones
      ) {
        yield {
          type: "error",
          message:
            "Recursion limit reached: el agente agotó el presupuesto de pasos del turno.",
          code: "budget_exhausted",
        };
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    stream: streamEvents(),
    threadId,
    deep: true,
    contextWindow: supervisor.contextWindow,
  };
}

export async function invokeTurn(args: TurnStreamArgs): Promise<{
  text: string;
  usage: AgentUsage | null;
}> {
  const turn = await createTurnStream(args);
  let text = "";
  let usage: AgentUsage | null = null;
  for await (const event of turn.stream) {
    if (event.type === "text") text += event.content;
    if (event.type === "usage") usage = event.usage;
    if (event.type === "error") throw new Error(event.message, { cause: event.cause });
  }
  return { text, usage };
}
