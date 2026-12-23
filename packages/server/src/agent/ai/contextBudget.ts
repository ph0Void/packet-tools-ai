import { pruneMessages, type Instructions, type ModelMessage } from "ai";
import { estimarTokens, estimarTokensMensajes } from "@/agent/deep/metrics";

export const LIMITE_CONTEXTO_DESCONOCIDO = 20_000;

const FACTOR_SEGURIDAD = 0.7;

function estimarInstructions(instructions: Instructions | undefined): number {
  if (!instructions) return 0;
  if (typeof instructions === "string") return estimarTokens(instructions);
  try {
    const serializado = JSON.stringify(instructions);
    return serializado ? estimarTokens(serializado) : 0;
  } catch {
    return 0;
  }
}

export function limiteDeContexto(contextWindow?: number | null): number {
  if (
    typeof contextWindow === "number" &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0
  ) {
    return Math.max(4000, Math.floor(contextWindow * FACTOR_SEGURIDAD));
  }
  return LIMITE_CONTEXTO_DESCONOCIDO;
}

export function estimarContextoDePaso(params: {
  messages: readonly ModelMessage[];
  instructions?: Instructions;
  tokensUltimoPaso?: number | null;
}): number {
  const estimado =
    estimarTokensMensajes([...params.messages]) +
    estimarInstructions(params.instructions);
  const ultimo =
    typeof params.tokensUltimoPaso === "number" &&
    Number.isFinite(params.tokensUltimoPaso) &&
    params.tokensUltimoPaso > 0
      ? params.tokensUltimoPaso
      : 0;
  // `usage.inputTokens` real del último paso incluye instructions+tools y es la
  // señal más fiable cuando existe; se toma el máximo con la estimación local.
  return Math.max(estimado, ultimo);
}

/**
 * En turnos largos con muchas tool calls, los resultados se acumulan en
 * `messages` y pueden superar la ventana del modelo. Solo cuando el contexto
 * estimado supera el límite se podan tool calls/resultados antiguos (se
 * conserva el último mensaje) con `pruneMessages`; si cabe, no se toca.
 */
export function podarContextoDePaso(params: {
  messages: ModelMessage[];
  instructions?: Instructions;
  contextWindow?: number | null;
  tokensUltimoPaso?: number | null;
}): ModelMessage[] | undefined {
  const antes = estimarContextoDePaso(params);
  const limite = limiteDeContexto(params.contextWindow);
  if (antes <= limite) return undefined;
  const pruned = pruneMessages({
    messages: params.messages,
    reasoning: "all",
    toolCalls: "before-last-message",
    emptyMessages: "remove",
  });
  // Si la poda no reduce la estimación local, no se envía un override inútil.
  const despues = estimarContextoDePaso({
    messages: pruned,
    instructions: params.instructions,
    tokensUltimoPaso: null,
  });
  if (despues >= antes) return undefined;
  return pruned;
}
