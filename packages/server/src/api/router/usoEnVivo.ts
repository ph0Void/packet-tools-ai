import type { AgentUsage } from "@/agent/deep/turn";

/** Totales históricos del chat que se envían con cada evento `usage` de mitad de turno. */
export interface TotalesUsoChat {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedInputTokens: number;
  totalTokens: number;
}

export interface PayloadUsoEnVivo {
  contextTokens: number;
  contextWindow: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedInputTokens: number;
  totalTokens: number;
  costUsd: number | null;
  updatedAt: Date;
}

function sumar(base: number, parcial: number): number {
  const total = (Number.isFinite(base) ? base : 0) + (Number.isFinite(parcial) ? parcial : 0);
  return Math.max(0, Math.round(total));
}

/**
 * Payload del evento `usage` a mitad de turno: los totales son del CHAT (histórico
 * persistido + lo acumulado en este turno), no solo del turno, para que el medidor no
 * retroceda al llegar el evento final. `contextTokens`/`contextWindow` son el contexto
 * actual (último paso), no una suma.
 */
export function payloadUsoEnVivo(
  chat: TotalesUsoChat,
  uso: AgentUsage,
  contextWindow: number | null,
): PayloadUsoEnVivo {
  return {
    contextTokens: uso.contextTokens,
    contextWindow,
    totalInputTokens: sumar(chat.totalInputTokens, uso.inputTokens),
    totalOutputTokens: sumar(chat.totalOutputTokens, uso.outputTokens),
    totalCachedInputTokens: sumar(chat.totalCachedInputTokens, uso.cachedInputTokens),
    totalTokens: sumar(chat.totalTokens, uso.totalTokens),
    costUsd: uso.costUsd,
    updatedAt: new Date(),
  };
}
