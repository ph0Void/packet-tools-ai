import type { ModelMessage } from "ai";
import { limiteDeContexto } from "@/agent/ai/contextBudget";
import { compactText } from "@/utils/MessageContext";
import { estimarTokens } from "./metrics";

export interface MensajeDeHistorial {
  role: "user" | "assistant";
  content: string;
}

export interface LimitesHistorial {
  maxTokens: number;
  maxUserChars: number;
  maxAssistantChars: number;
}

/**
 * Presupuesto de tokens del historial acotado a la ventana del modelo: nunca
 * consume más de la mitad del límite efectivo ni más que `AGENT_CONTEXT_TOKENS`.
 * Si la ventana es desconocida se usa el límite conservador de `contextBudget`.
 */
export function presupuestoHistorial(
  maxTokens: number,
  contextWindow?: number | null,
): number {
  const modelo = Math.floor(limiteDeContexto(contextWindow) * 0.5);
  if (Number.isFinite(maxTokens)) {
    if (maxTokens <= 0) return 0;
    return Math.max(0, Math.min(maxTokens, modelo));
  }
  return Math.max(0, modelo);
}

/**
 * Prepara el historial de la conversación que se envía al modelo.
 *
 * `AGENT_CONTEXT_TOKENS` es el presupuesto del historial: evita que mensajes
 * antiguos enormes (usuarios guardados sin recortar o respuestas largas)
 * desborden la ventana del modelo. Primero se recorta cada mensaje según su rol
 * y después se acumula desde el más reciente hacia atrás hasta agotar el
 * presupuesto; si un mensaje más antiguo no cabe, se descarta el resto.
 */
export function prepararHistorial(
  mensajes: readonly MensajeDeHistorial[],
  limites: LimitesHistorial,
): ModelMessage[] {
  const presupuesto =
    Number.isFinite(limites.maxTokens) && limites.maxTokens > 0
      ? limites.maxTokens
      : 0;
  if (presupuesto <= 100) return [];

  const recortados: MensajeDeHistorial[] = mensajes.map((mensaje) => {
    const maxChars =
      mensaje.role === "user" ? limites.maxUserChars : limites.maxAssistantChars;
    const content =
      Number.isFinite(maxChars) && maxChars > 0
        ? compactText(mensaje.content, maxChars, "history")
        : mensaje.content;
    return { role: mensaje.role, content };
  });

  const seleccion: MensajeDeHistorial[] = [];
  let acumulado = 0;
  for (let i = recortados.length - 1; i >= 0; i -= 1) {
    const mensaje = recortados[i];
    const tokens = estimarTokens(mensaje.content);
    if (acumulado + tokens <= presupuesto) {
      seleccion.push(mensaje);
      acumulado += tokens;
      continue;
    }
    if (seleccion.length === 0) {
      // El mensaje más reciente por sí solo excede el presupuesto: se recorta
      // de forma proporcional reservando espacio para el marcador de compactText.
      const maxChars = Math.max(200, Math.floor(presupuesto * 4) - 120);
      seleccion.push({
        role: mensaje.role,
        content: compactText(mensaje.content, maxChars, "history"),
      });
    }
    break;
  }

  const cronologico = seleccion.reverse();
  let inicio = 0;
  while (
    inicio < cronologico.length &&
    cronologico[inicio].role === "assistant"
  ) {
    inicio += 1;
  }

  const resultado: ModelMessage[] = [];
  for (const mensaje of cronologico.slice(inicio)) {
    resultado.push(
      mensaje.role === "user"
        ? { role: "user", content: mensaje.content }
        : { role: "assistant", content: mensaje.content },
    );
  }
  return resultado;
}
