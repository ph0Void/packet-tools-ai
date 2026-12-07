import type { ChatMessageRecord } from "@/hooks/useCiscoChat";

/** Id sintético de la respuesta libre: viaja como `[plan:custom] <texto>`. */
export const RESPUESTA_PROPIA_PLAN = "custom";

const MARCADOR_PLAN = /^\s*\[plan:([^\]\s]+)\]/;

export interface ReferenciaTarjetaPlan {
  indice: number;
  createdAt: string | Date;
}

function instante(fecha: string | Date): number | null {
  const valor =
    fecha instanceof Date ? fecha.getTime() : Date.parse(fecha);
  return Number.isFinite(valor) ? valor : null;
}

export function idRespuestaPlan(contenido: string): string | null {
  const coincidencia = MARCADOR_PLAN.exec(contenido ?? "");
  return coincidencia ? coincidencia[1] : null;
}

/**
 * Opciones respondidas por una tarjeta concreta, no por todo el hilo.
 *
 * La referencia es el mensaje assistant que emitió la tarjeta (índice + createdAt).
 * Solo cuentan mensajes de usuario posteriores: una respuesta antigua no puede
 * cerrar una tarjeta nueva que reuse el mismo id de opción.
 */
export function respondidasPorTarjetaPlan(
  mensajes: readonly ChatMessageRecord[],
  referencia: ReferenciaTarjetaPlan | null,
): Set<string> {
  const respondidas = new Set<string>();
  if (!referencia || referencia.indice < 0) return respondidas;

  const fechaTarjeta = instante(referencia.createdAt);
  for (let i = referencia.indice + 1; i < mensajes.length; i += 1) {
    const mensaje = mensajes[i];
    if (mensaje.role !== "user") continue;
    const fechaRespuesta = instante(mensaje.createdAt);
    if (
      fechaTarjeta !== null &&
      fechaRespuesta !== null &&
      fechaRespuesta < fechaTarjeta
    ) {
      continue;
    }
    const id = idRespuestaPlan(mensaje.content);
    if (id) respondidas.add(id);
  }
  return respondidas;
}

/** Referencia de la tarjeta en vivo: el turno empieza tras el último mensaje del usuario. */
export function referenciaTurnoVivo(
  mensajes: readonly ChatMessageRecord[],
): ReferenciaTarjetaPlan | null {
  for (let i = mensajes.length - 1; i >= 0; i -= 1) {
    if (mensajes[i].role === "user") {
      return { indice: i, createdAt: mensajes[i].createdAt };
    }
  }
  return null;
}
