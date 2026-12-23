export interface PasoPlan {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface SegmentoPlan {
  kind: "plan";
  todos: PasoPlan[];
}

export interface OpcionPlan {
  id: string;
  title: string;
  description: string;
  risk: "safe" | "config" | "danger";
  commands?: string[];
  tradeoff?: string;
}

export interface SegmentoOpciones {
  kind: "opciones";
  planTitle: string;
  planSummary: string;
  recommendedId: string;
  options: OpcionPlan[];
}

export type CodigoErrorStream = "budget_exhausted" | "cancelled" | "agent_error";

const PROFUNDIDAD_CAUSA = 5;

export function esPresupuestoAgotado(error: unknown): boolean {
  let actual: unknown = error;
  for (let nivel = 0; actual != null && nivel < PROFUNDIDAD_CAUSA; nivel += 1) {
    if (typeof actual === "string") {
      if (actual.toLowerCase().includes("recursion limit")) return true;
      break;
    }
    if (typeof actual !== "object") break;
    const objeto = actual as { lc_error_code?: unknown; message?: unknown; cause?: unknown };
    if (objeto.lc_error_code === "GRAPH_RECURSION_LIMIT") return true;
    if (typeof objeto.message === "string" && objeto.message.toLowerCase().includes("recursion limit")) {
      return true;
    }
    actual = objeto.cause;
  }
  return false;
}

const MENSAJES_ABORTO_EXACTOS = new Set([
  "abort",
  "aborted",
  "canceled",
  "cancelled",
  "this operation was aborted",
  "the operation was aborted",
]);

const FRASES_ABORTO = [
  "operation was aborted",
  "aborted by the user",
  "user aborted",
  "request aborted",
  "aborted by signal",
];

const CODIGOS_ABORTO = new Set(["ABORT_ERR", "ERR_ABORTED", "ABORT"]);

function esMensajeDeAborto(mensaje: string): boolean {
  const limpio = mensaje.trim().toLowerCase();
  if (MENSAJES_ABORTO_EXACTOS.has(limpio)) return true;
  return FRASES_ABORTO.some((frase) => limpio.includes(frase));
}

function esMarcaDeAborto(valor: unknown): boolean {
  if (typeof valor === "string") return esMensajeDeAborto(valor);
  if (typeof valor !== "object" || valor === null) return false;
  const objeto = valor as { name?: unknown; code?: unknown; message?: unknown };
  if (typeof objeto.name === "string" && /abort/i.test(objeto.name)) return true;
  if (typeof objeto.code === "string" && CODIGOS_ABORTO.has(objeto.code)) return true;

  if (objeto.code === 20) return true;
  return typeof objeto.message === "string" && esMensajeDeAborto(objeto.message);
}

function esBubbleUpDeGrafo(error: unknown): boolean {
  let actual: unknown = error;
  for (let nivel = 0; actual != null && nivel < PROFUNDIDAD_CAUSA; nivel += 1) {
    if (typeof actual !== "object") break;
    const objeto = actual as { is_bubble_up?: unknown; name?: unknown };
    if (objeto.is_bubble_up === true || objeto.name === "GraphBubbleUp") return true;
    actual = (objeto as { cause?: unknown }).cause;
  }
  return false;
}

export function esCancelacionDelCliente(error: unknown, signal?: AbortSignal | null): boolean {
  const abortado = signal?.aborted === true;
  if (error == null) return abortado;
  let actual: unknown = error;
  for (let nivel = 0; actual != null && nivel < PROFUNDIDAD_CAUSA; nivel += 1) {
    if (esMarcaDeAborto(actual)) return true;
    if (typeof actual !== "object") break;
    actual = (actual as { cause?: unknown }).cause;
  }
  return abortado && esBubbleUpDeGrafo(error);
}

export function codigoDeErrorStream(error: unknown, signal?: AbortSignal | null): CodigoErrorStream {
  if (esPresupuestoAgotado(error)) return "budget_exhausted";
  if (esCancelacionDelCliente(error, signal)) return "cancelled";
  return "agent_error";
}

export const MENSAJE_CANCELACION =
  "Turno cancelado: se cortó la generación. Lo generado hasta aquí se ha guardado; puedes reintentarlo cuando quieras.";

export const AVISO_PRESUPUESTO =
  '> Presupuesto de pasos del turno agotado. El trabajo queda guardado aquí; pulsa "Continuar tarea" para seguir desde donde se quedó.';

export const AVISO_TURNO_CANCELADO =
  '> Turno cancelado: la respuesta quedó incompleta. Pulsa "Reintentar" para volver a lanzar tu petición.';

export const AVISO_TURNO_ERROR =
  '> El turno terminó con un error: la respuesta quedó incompleta. Pulsa "Reintentar" para volver a lanzar tu petición.';

export type MotivoTurnoIncompleto = "cancelado" | "error";

export function avisoDeTurnoIncompleto(motivo: MotivoTurnoIncompleto): string {
  return motivo === "cancelado" ? AVISO_TURNO_CANCELADO : AVISO_TURNO_ERROR;
}

const AVISOS_DE_CORTE: readonly string[] = [
  AVISO_PRESUPUESTO,
  AVISO_TURNO_CANCELADO,
  AVISO_TURNO_ERROR,
];

export function anexarAviso(contenido: string, aviso: string): string {
  const base = typeof contenido === "string" ? contenido : "";
  if (base.includes(aviso)) return base;
  return `${base.replace(/\s+$/, "")}\n\n${aviso}`;
}

export function anexarAvisoPresupuesto(contenido: string): string {
  return anexarAviso(contenido, AVISO_PRESUPUESTO);
}

export function anexarAvisoTurnoIncompleto(
  contenido: string,
  motivo: MotivoTurnoIncompleto,
): string {
  const base = typeof contenido === "string" ? contenido : "";
  if (AVISOS_DE_CORTE.some((aviso) => base.includes(aviso))) return base;
  return anexarAviso(base, avisoDeTurnoIncompleto(motivo));
}

export function anexarAvisoSegmento(
  segmentos: Array<{ kind: string; text?: string }>,
  aviso: string,
  yaPresentes: readonly string[] = [aviso],
): void {
  if (!Array.isArray(segmentos)) return;
  const contiene = (texto: string | undefined): boolean =>
    typeof texto === "string" && yaPresentes.some((marcador) => texto.includes(marcador));
  const ultimo = segmentos[segmentos.length - 1];
  if (ultimo && ultimo.kind === "text" && typeof ultimo.text === "string") {
    if (contiene(ultimo.text)) return;
    ultimo.text = anexarAviso(ultimo.text, aviso);
    return;
  }
  if (segmentos.some((segmento) => segmento.kind === "text" && contiene(segmento.text))) {
    return;
  }
  const nuevo: { kind: string; text: string } = { kind: "text", text: aviso };
  segmentos.push(nuevo);
}

export function anexarAvisoPresupuestoSegmento(
  segmentos: Array<{ kind: string; text?: string }>,
): void {
  anexarAvisoSegmento(segmentos, AVISO_PRESUPUESTO);
}

export function anexarAvisoTurnoIncompletoSegmento(
  segmentos: Array<{ kind: string; text?: string }>,
  motivo: MotivoTurnoIncompleto,
): void {
  anexarAvisoSegmento(segmentos, avisoDeTurnoIncompleto(motivo), AVISOS_DE_CORTE);
}

export function insertarSegmentoPlan(
  segmentos: Array<{ kind: string }>,
  plan: readonly PasoPlan[],
): void {
  if (!Array.isArray(segmentos) || plan.length === 0) return;
  const todos: PasoPlan[] = plan.map((paso) => ({ ...paso }));
  const existente = segmentos.find((segmento) => segmento.kind === "plan");
  if (existente) {
    (existente as SegmentoPlan).todos = todos;
    return;
  }
  const nuevo: SegmentoPlan = { kind: "plan", todos };
  segmentos.push(nuevo);
}

/** Misma forma que `insertarSegmentoPlan`: el turno de plan persiste sus opciones. */
export function insertarSegmentoOpciones(
  segmentos: Array<{ kind: string }>,
  opciones: SegmentoOpciones,
): void {
  if (!Array.isArray(segmentos)) return;
  const normalizadas: SegmentoOpciones = {
    kind: "opciones",
    planTitle: String(opciones.planTitle ?? "").slice(0, 120),
    planSummary: String(opciones.planSummary ?? "").slice(0, 2000),
    recommendedId: String(opciones.recommendedId ?? ""),
    options: (Array.isArray(opciones.options) ? opciones.options : [])
      .slice(0, 6)
      .map((o): OpcionPlan => ({
        id: String(o?.id ?? ""),
        title: String(o?.title ?? "").slice(0, 120),
        description: String(o?.description ?? "").slice(0, 1000),
        risk: o?.risk === "danger" || o?.risk === "config" ? o.risk : "safe",
        ...(Array.isArray(o?.commands) && o.commands.length > 0
          ? { commands: o.commands.slice(0, 20).map((c) => String(c).slice(0, 400)) }
          : {}),
        ...(typeof o?.tradeoff === "string" && o.tradeoff
          ? { tradeoff: o.tradeoff.slice(0, 500) }
          : {}),
      }))
      .filter((o) => o.id && o.title),
  };
  if (normalizadas.options.length === 0) return;

  const existente = segmentos.find((segmento) => segmento.kind === "opciones");
  if (existente) {
    Object.assign(existente as SegmentoOpciones, normalizadas);
    return;
  }
  segmentos.push(normalizadas);
}

export interface SegmentoReporte {
  kind: "report";
  reportId: string;
  title: string;
  format: "PDF" | "DOCX";
  sizeBytes: number;
}

const MAX_SEGMENTOS_REPORTE = 5;

function normalizarSegmentoReporte(reporte: SegmentoReporte): SegmentoReporte | null {
  const reportId = String(reporte?.reportId ?? "").trim();
  if (!reportId) return null;
  return {
    kind: "report",
    reportId: reportId.slice(0, 200),
    title: String(reporte?.title ?? "").slice(0, 120),
    format: reporte?.format === "DOCX" ? "DOCX" : "PDF",
    sizeBytes: Math.max(0, Math.floor(Number(reporte?.sizeBytes) || 0)),
  };
}

/**
 * Acumula los `report_ready` de un turno: upsert por `reportId` (si el mismo id
 * llega dos veces se actualiza en su posición), orden de llegada y como máximo
 * `MAX_SEGMENTOS_REPORTE`, descartando los más antiguos. Devuelve una lista nueva.
 */
export function acumularReporte(
  lista: readonly SegmentoReporte[],
  reporte: SegmentoReporte,
): SegmentoReporte[] {
  const normalizado = normalizarSegmentoReporte(reporte);
  if (!normalizado) return lista.slice();

  const siguiente = lista.slice();
  const indice = siguiente.findIndex((item) => item.reportId === normalizado.reportId);
  if (indice >= 0) siguiente[indice] = normalizado;
  else siguiente.push(normalizado);

  while (siguiente.length > MAX_SEGMENTOS_REPORTE) siguiente.shift();
  return siguiente;
}

/**
 * Un turno puede generar varios informes: cada `reportId` es un segmento propio.
 * Se indexa por `reportId` (upsert), se conserva el orden de llegada y se retienen
 * como máximo `MAX_SEGMENTOS_REPORTE`, descartando los más antiguos.
 */
export function insertarSegmentoReporte(
  segmentos: Array<{ kind: string }>,
  reporte: SegmentoReporte,
): void {
  if (!Array.isArray(segmentos)) return;
  const normalizado = normalizarSegmentoReporte(reporte);
  if (!normalizado) return;

  const existente = segmentos.find(
    (segmento) =>
      segmento.kind === "report" &&
      (segmento as SegmentoReporte).reportId === normalizado.reportId,
  );
  if (existente) Object.assign(existente as SegmentoReporte, normalizado);
  else segmentos.push(normalizado);

  const total = segmentos.filter((segmento) => segmento.kind === "report").length;
  let sobrantes = total - MAX_SEGMENTOS_REPORTE;
  for (let indice = 0; indice < segmentos.length && sobrantes > 0; ) {
    if (segmentos[indice].kind === "report") {
      segmentos.splice(indice, 1);
      sobrantes -= 1;
      continue;
    }
    indice += 1;
  }
}

export const LIMITE_RESUMEN_CONTINUACION = 600;

export interface PendienteContinuacion {

  resumen?: string | null;

  pendientes?: readonly string[];

  summary?: string | null;

  pending?: readonly string[];
}

export function construirMensajeContinuacion(pendiente: PendienteContinuacion): string {
  const partes: string[] = ["Continua la tarea anterior."];

  const resumen = truncarResumen(pendiente.resumen ?? pendiente.summary ?? "");
  if (resumen) partes.push(`Ya hecho:\n- ${resumen}`);

  const pendientes = (pendiente.pendientes ?? pendiente.pending ?? [])
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
  if (pendientes.length > 0) {
    partes.push(`Pendiente:\n${pendientes.map((item) => `- ${item}`).join("\n")}`);
  }

  return partes.join("\n\n");
}

function truncarResumen(resumen: string): string {
  const limpio = resumen.trim();
  if (limpio.length <= LIMITE_RESUMEN_CONTINUACION) return limpio;
  return `${limpio.slice(0, LIMITE_RESUMEN_CONTINUACION)}…`;
}
