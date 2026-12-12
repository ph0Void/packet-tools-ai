"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  detectarAvisoCorte,
  esErrorDeAbort,
  textoDeSegmentos,
  type MotivoCorte,
} from "@/component/chat/turnoCorte";
import { desenlaceAprobacionDesdeSalida } from "@/component/chat/card/toolOutput";
import {
  opcionesCancelacionTurno,
  urlCancelarTurno,
} from "@/component/chat/cancelacionTurno";
import { useChatStore } from "@/store/chatStore";
import { interp } from "@/i18n/interp";
import { useT } from "@/hooks/useT";
import type { LineasTailTerminal } from "@/store/terminal.store";

export type ChatRole = "user" | "assistant";
export type ChatAttachmentType = "IMAGE" | "DOCUMENT";

export interface ChatAttachment {
  id?: string;
  fileName: string;
  fileType: ChatAttachmentType;
  mimeType?: string | null;
  fileUrl?: string | null;
}

export interface ChatUsage {
  contextTokens: number;
  contextWindow: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedInputTokens: number;
  totalTokens: number;
  updatedAt?: string | Date | null;
}

export interface ChatMessageRecord {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: string | Date;
  attachments?: ChatAttachment[];
  toolCalls?: ToolExecution[];
  reasoning?: string;
  segments?: PersistedSegment[];

  turnoCorte?: MotivoCorte;
}

export interface ChatSession {
  id: string;
  title: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;

  messages: ChatMessageRecord[];

  messageCount?: number;

  attachmentCount?: number;

  usage?: ChatUsage | null;

  /** Slugs de servidores MCP fijados a este chat (selector del composer). */
  mcpServerIds?: string[];
}

export interface ToolExecution {
  id: string;
  name: string;
  input: Record<string, unknown>;
  output?: string;
  status:
    | "running"
    | "waiting_approval"
    | "completed"
    | "rejected"
    | "expired"
    | "error";

  approvalId?: string;

  /** Solo en tools MCP: `server` es el slug y `tool` el nombre original. */
  mcp?: { server: string; tool: string };
}

/** Normaliza el campo opcional `mcp` de un evento SSE o de un segmento persistido. */
export function normalizarMcpRef(raw: unknown): { server: string; tool: string } | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  if (typeof m.server !== "string" || !m.server) return undefined;
  if (typeof m.tool !== "string" || !m.tool) return undefined;
  return { server: m.server, tool: m.tool };
}

export type ReporteFormato = "PDF" | "DOCX";

export interface Reporte {
  reportId: string;
  title: string;
  format: ReporteFormato;
  sizeBytes: number;
}

const LIMITE_TITULO_REPORTE = 120;

export type StreamSegment =
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: ToolExecution }
  | { kind: "plan"; todos: PlanTodo[] }
  | { kind: "opciones"; opciones: OpcionesPlan }
  | { kind: "report"; report: Reporte };

export type PersistedSegment =
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: ToolExecution }
  | { kind: "plan"; todos: PlanTodo[] }
  | { kind: "opciones"; opciones: OpcionesPlan }
  | { kind: "report"; report: Reporte };

const VALID_TOOL_STATUS: ToolExecution["status"][] = [
  "running",
  "waiting_approval",
  "completed",
  "rejected",
  "expired",
  "error",
];

function statusToolDesdeSalida(
  output: string | undefined,
  status: ToolExecution["status"],
): ToolExecution["status"] {
  if (status !== "completed" && status !== "rejected") return status;
  return desenlaceAprobacionDesdeSalida(output) ?? status;
}

export interface NormalizarOptions {
  finalizado?: boolean;
}

function cerrarToolPendiente(tool: ToolExecution): ToolExecution {
  if (tool.status !== "running" && tool.status !== "waiting_approval") {
    return tool;
  }
  const esperabaAprobacion = tool.status === "waiting_approval";
  const tieneSalida =
    typeof tool.output === "string" && tool.output.trim().length > 0;
  return {
    ...tool,
    status: "error",
    output: tieneSalida
      ? tool.output
      : esperabaAprobacion
        ? "[APROBACION_CANCELADA] Sin respuesta de aprobación registrada."
        : "[TURNO_INTERRUMPIDO] Sin resultado registrado.",
  };
}

export function normalizarTodosPlan(raw: unknown): PlanTodo[] {
  if (!Array.isArray(raw)) return [];
  const todos: PlanTodo[] = [];
  raw.forEach((item, index) => {
    if (typeof item !== "object" || item === null) return;
    const t = item as Record<string, unknown>;
    const content =
      typeof t.content === "string"
        ? t.content
        : typeof t === "string"
          ? t
          : "";
    if (!content) return;
    const status =
      t.status === "in_progress" || t.status === "completed"
        ? (t.status as PlanTodoStatus)
        : "pending";
    todos.push({
      id: typeof t.id === "string" && t.id ? t.id : `todo-${index}`,
      content,
      status,
    });
  });
  return todos;
}

const RIESGOS_OPCION: OpcionPlan["risk"][] = ["safe", "config", "danger"];

export function normalizarOpcionesPlan(raw: unknown): OpcionesPlan | null {
  if (typeof raw !== "object" || raw === null) return null;
  const d = raw as Record<string, unknown>;
  const planTitle = typeof d.planTitle === "string" ? d.planTitle : "";
  const opcionesRaw = Array.isArray(d.options) ? d.options : [];
  if (!planTitle || opcionesRaw.length === 0) return null;

  const options: OpcionPlan[] = [];
  opcionesRaw.forEach((item, index) => {
    if (typeof item !== "object" || item === null) return;
    const o = item as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    const title = typeof o.title === "string" ? o.title : "";
    if (!id || !title) return;
    options.push({
      id,
      title,
      description: typeof o.description === "string" ? o.description : "",
      risk: RIESGOS_OPCION.includes(o.risk as OpcionPlan["risk"])
        ? (o.risk as OpcionPlan["risk"])
        : "safe",
      ...(Array.isArray(o.commands)
        ? {
            commands: o.commands.filter(
              (c): c is string => typeof c === "string",
            ),
          }
        : {}),
      ...(typeof o.tradeoff === "string" && o.tradeoff
        ? { tradeoff: o.tradeoff }
        : {}),
      ...(index === -1 ? {} : {}),
    });
  });

  if (options.length === 0) return null;
  return {
    planTitle,
    planSummary: typeof d.planSummary === "string" ? d.planSummary : "",
    recommendedId: typeof d.recommendedId === "string" ? d.recommendedId : "",
    options,
  };
}

export function normalizarReporte(raw: unknown): Reporte | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;

  const reportId = typeof r.reportId === "string" ? r.reportId.trim() : "";
  if (!reportId) return null;

  const titleBruto = typeof r.title === "string" ? r.title.trim() : "";
  if (!titleBruto) return null;

  const formatBruto =
    typeof r.format === "string" ? r.format.trim().toUpperCase() : "";
  if (formatBruto !== "PDF" && formatBruto !== "DOCX") return null;

  if (
    typeof r.sizeBytes !== "number" ||
    !Number.isFinite(r.sizeBytes) ||
    r.sizeBytes < 0
  ) {
    return null;
  }

  return {
    reportId,
    title:
      titleBruto.length > LIMITE_TITULO_REPORTE
        ? `${titleBruto.slice(0, LIMITE_TITULO_REPORTE - 1).trimEnd()}…`
        : titleBruto,
    format: formatBruto,
    sizeBytes: r.sizeBytes,
  };
}

export function normalizarUsage(raw: unknown): ChatUsage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.round(value)
      : 0;
  const contextWindow =
    typeof r.contextWindow === "number" &&
    Number.isFinite(r.contextWindow) &&
    r.contextWindow > 0
      ? Math.round(r.contextWindow)
      : null;
  return {
    contextTokens: num(r.contextTokens),
    contextWindow,
    totalInputTokens: num(r.totalInputTokens),
    totalOutputTokens: num(r.totalOutputTokens),
    totalCachedInputTokens: num(r.totalCachedInputTokens),
    totalTokens: num(r.totalTokens),
    updatedAt:
      typeof r.updatedAt === "string" || r.updatedAt instanceof Date
        ? (r.updatedAt as string | Date)
        : null,
  };
}

export function normalizarSegmentos(
  raw: unknown,
  { finalizado = false }: NormalizarOptions = {},
): PersistedSegment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const segments: PersistedSegment[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const s = item as Record<string, unknown>;
    if (s.kind === "text") {
      if (typeof s.text === "string") {
        segments.push({ kind: "text", text: s.text });
      }
      continue;
    }
    if (s.kind === "plan") {
      const todos = normalizarTodosPlan(s.todos);
      if (todos.length > 0) segments.push({ kind: "plan", todos });
      continue;
    }

    if (s.kind === "opciones") {
      const opciones = normalizarOpcionesPlan({
        planTitle: s.planTitle,
        planSummary: s.planSummary,
        recommendedId: s.recommendedId,
        options: s.options,
      });
      if (opciones) segments.push({ kind: "opciones", opciones });
      continue;
    }

    if (s.kind === "report") {
      const report =
        normalizarReporte(s.report) ??
        normalizarReporte({
          reportId: s.reportId,
          title: s.title,
          format: s.format,
          sizeBytes: s.sizeBytes,
        });
      if (report) segments.push({ kind: "report", report });
      continue;
    }
    if (s.kind === "tool") {
      if (typeof s.id !== "string" || !s.id) continue;
      if (typeof s.name !== "string" || !s.name) continue;
      const salida =
        typeof s.output === "string"
          ? s.output
          : s.output != null
            ? JSON.stringify(s.output)
            : undefined;
      const mcp = normalizarMcpRef(s.mcp);
      const tool: ToolExecution = {
        id: s.id,
        name: s.name,
        input:
          s.input && typeof s.input === "object"
            ? (s.input as Record<string, unknown>)
            : {},
        output: salida,
        status: statusToolDesdeSalida(
          salida,
          typeof s.status === "string" &&
            VALID_TOOL_STATUS.includes(s.status as ToolExecution["status"])
            ? (s.status as ToolExecution["status"])
            : "completed",
        ),
        ...(mcp ? { mcp } : {}),
      };
      segments.push({
        kind: "tool",
        tool: finalizado ? cerrarToolPendiente(tool) : tool,
      });
    }
  }
  return segments.length > 0 ? segments : undefined;
}

function normalizeToolCalls(
  raw: unknown,
  { finalizado = false }: NormalizarOptions = {},
): ToolExecution[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tools: ToolExecution[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const t = item as Record<string, unknown>;
    if (typeof t.name !== "string" || !t.name) continue;
    const salida =
      typeof t.output === "string"
        ? t.output
        : t.output != null
          ? JSON.stringify(t.output)
          : undefined;
    const mcp = normalizarMcpRef(t.mcp);
    const tool: ToolExecution = {
      id: typeof t.id === "string" && t.id ? t.id : `tool-${tools.length}`,
      name: t.name,
      input:
        t.input && typeof t.input === "object"
          ? (t.input as Record<string, unknown>)
          : {},
      output: salida,
      status: statusToolDesdeSalida(
        salida,
        typeof t.status === "string" &&
          VALID_TOOL_STATUS.includes(t.status as ToolExecution["status"])
          ? (t.status as ToolExecution["status"])
          : "completed",
      ),
      ...(mcp ? { mcp } : {}),
    };
    tools.push(finalizado ? cerrarToolPendiente(tool) : tool);
  }
  return tools.length > 0 ? tools : undefined;
}

function motivoCorteDelMensaje(
  role: ChatRole,
  content: string,
  segments: PersistedSegment[] | undefined,
): MotivoCorte | null {
  if (role !== "assistant") return null;
  return (
    detectarAvisoCorte(content)?.motivo ??
    (segments
      ? detectarAvisoCorte(textoDeSegmentos(segments))?.motivo
      : null) ??
    null
  );
}

export function normalizeChatMessage(
  raw: unknown,
  options: NormalizarOptions = {},
): ChatMessageRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== "string") return null;
  const toolCalls = normalizeToolCalls(m.toolCalls, options);
  const reasoning =
    typeof m.reasoning === "string" && m.reasoning ? m.reasoning : undefined;
  const segments = normalizarSegmentos(m.segments, options);
  const role: ChatRole = m.role === "assistant" ? "assistant" : "user";
  const content = typeof m.content === "string" ? m.content : "";
  const turnoCorte = motivoCorteDelMensaje(role, content, segments);
  return {
    id: m.id,
    role,
    content,
    createdAt:
      typeof m.createdAt === "string" ? m.createdAt : new Date().toISOString(),
    attachments: Array.isArray(m.attachments)
      ? (m.attachments as ChatAttachment[])
      : [],
    ...(toolCalls ? { toolCalls } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(segments?.length ? { segments } : {}),
    ...(turnoCorte ? { turnoCorte } : {}),
  };
}

export function normalizeSessionMessages(
  raw: unknown,
  { finalizado = true }: NormalizarOptions = {},
): ChatMessageRecord[] {
  if (!Array.isArray(raw)) return [];
  const messages: ChatMessageRecord[] = [];
  for (const item of raw) {
    const message = normalizeChatMessage(item, { finalizado });
    if (message) messages.push(message);
  }
  return messages;
}

export interface ModelOption {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

export type AgentProgressPhase =
  | "reading"
  | "sending"
  | "waiting_prompt"
  | "terminal_required"
  | "connected"
  | "disconnected"
  | "configuring"
  | "verifying"
  | "unknown";

export interface AgentProgressEvent {
  phase: AgentProgressPhase;

  phaseRaw?: string;
  detail?: string;
  toolCallId?: string;
  name?: string;
}

const VALID_AGENT_PROGRESS_PHASES: AgentProgressPhase[] = [
  "reading",
  "sending",
  "waiting_prompt",
  "terminal_required",
  "connected",
  "disconnected",
  "configuring",
  "verifying",
];

export function esFaseConocida(phase: string): phase is AgentProgressPhase {
  return (VALID_AGENT_PROGRESS_PHASES as string[]).includes(phase);
}

export interface ToolStartEvent {
  id: string;
  name: string;
  input: Record<string, unknown>;
  mcp?: { server: string; tool: string };
}

export interface ToolEndEvent {
  id: string;
  name: string;
  input: Record<string, unknown>;
  output: string;
  status: "completed" | "error" | "rejected";
  mcp?: { server: string; tool: string };
}

export type ApprovalDecision = "approved" | "rejected" | "expired";

export interface ApprovalRequest {
  approvalId: string;
  toolCallId: string;
  name: string;
  toolLabel: string;
  level: "config";

  risk?: "config" | "dangerous";
  commands: string[];
  deviceName: string | null;
  providerId: string | null;
  summary: string;
  expiresAt: string;
  status: "pending" | ApprovalDecision;
  createdAt?: string;
}

export interface ToolApprovalResolvedEvent {
  approvalId: string;
  toolCallId: string;
  decision: ApprovalDecision;
}

export interface TerminalCommandEvent {
  toolCallId: string;
  name: string;
  deviceName: string | null;
  protocol: string | null;
  commands: string[];
  routed: boolean;
}

export type TerminalOpenPayload = {
  providerId?: string;
  type?: "SSH" | "TELNET" | "SERIAL";
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  serialPort?: string;
  baudRate?: number;
  deviceName?: string;
};

export type TerminalOpenRequest = {
  requestId: string;
  toolCallId?: string;
  toolName: string;
  summary: string;
  autoOpen: boolean;
  payload: TerminalOpenPayload;
};

export type TerminalOpenResolved = {
  requestId: string;
  accepted: boolean;
  sessionId?: string;
  error?: string;
};

function parseTerminalOpenPayload(raw: unknown): TerminalOpenPayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return null;
  const p = raw as Record<string, unknown>;
  return {
    ...(typeof p.providerId === "string" ? { providerId: p.providerId } : {}),
    ...(p.type === "SSH" || p.type === "TELNET" || p.type === "SERIAL"
      ? { type: p.type }
      : {}),
    ...(typeof p.host === "string" ? { host: p.host } : {}),
    ...(typeof p.port === "number" ? { port: p.port } : {}),
    ...(typeof p.username === "string" ? { username: p.username } : {}),
    ...(typeof p.password === "string" ? { password: p.password } : {}),
    ...(typeof p.serialPort === "string" ? { serialPort: p.serialPort } : {}),
    ...(typeof p.baudRate === "number" ? { baudRate: p.baudRate } : {}),
    ...(typeof p.deviceName === "string" ? { deviceName: p.deviceName } : {}),
  };
}

export interface ReasoningEvent {
  content: string;
}

export interface HandoffEvent {
  from: string;
  to: string;
}

export type CodigoErrorStream =
  | "budget_exhausted"
  | "cancelled"
  | "agent_error";

const VALID_CODIGOS_ERROR: CodigoErrorStream[] = [
  "budget_exhausted",
  "cancelled",
  "agent_error",
];

export function codigoErrorStream(code: string): CodigoErrorStream | undefined {
  return VALID_CODIGOS_ERROR.find((valido) => valido === code);
}

export type PlanTodoStatus = "pending" | "in_progress" | "completed";

export interface PlanTodo {
  id: string;
  content: string;
  status: PlanTodoStatus;
}

export interface PlanUpdateEvent {
  todos: PlanTodo[];
}

// Modo planificación (@plan): las opciones que el usuario puede elegir. El kind de los
// segmentos persistidos se llama "opciones" y el tipo live OpcionesPlan.
export interface OpcionPlan {
  id: string;
  title: string;
  description: string;
  risk: "safe" | "config" | "danger";
  commands?: string[];
  tradeoff?: string;
}

export interface OpcionesPlan {
  planTitle: string;
  planSummary: string;
  recommendedId: string;
  options: OpcionPlan[];
}

export interface OpcionesPlanEvent {
  planTitle: string;
  planSummary: string;
  recommendedId: string;
  options: OpcionPlan[];
}

export interface SkillLoadingEvent {
  skillName: string;
  description?: string;
}

export interface SkillLoadedEvent {
  skillName: string;
}

export interface SkillCreatedEvent {
  skillId: string;
  title: string;
}

export interface SubagentEvent {
  name: string;

  task?: string;
  summary?: string;
}

export interface RagRetrievedEvent {
  sources: string[];
  chunksUsed: number;
}

export interface AdminActionEvent {
  action: string;
  target: string;
  result: "ok" | "error";
}

export interface McpServerLoadingEvent {
  slug: string;
  name: string;
  tools: number;
}

export interface McpServerLoadedEvent {
  slug: string;
  name: string;
  tools: number;
  ms: number;
}

export interface McpServerErrorEvent {
  slug: string;
  name: string;
  message: string;
  code: string;
}

/** Estado acumulado de un servidor MCP dentro del turno en curso. */
export interface McpServerTurno {
  slug: string;
  name: string;
  estado: "cargando" | "listo" | "error";
  tools?: number;
  ms?: number;
  message?: string;
  code?: string;
}

export interface StreamChatPayload {
  content: string;
  provider?: string;

  clientMessageId?: string;

  connectionId?: string;
  modelProviderId?: string;

  autonomousMode?: boolean;

  /** Slugs MCP fijados por el selector para este turno; el backend les da prioridad sobre los del chat. */
  mcpServerIds?: string[];

  terminalSessionId?: string;

  terminalContextLines?: LineasTailTerminal;

  terminalTail?: string;

  origin?: "terminal" | "chat";
  attachments?: Array<{
    fileName: string;
    fileType: ChatAttachmentType;
    mimeType?: string;
    fileUrl?: string;
  }>;
}

export interface StreamChatHandlers {
  onUserMessage?(m: unknown): void;
  onToken(t: string): void;
  onToolStart?(t: ToolStartEvent): void;
  onToolEnd?(t: ToolEndEvent): void;
  onToolApprovalRequired?(t: ApprovalRequest): void;
  onToolApprovalResolved?(t: ToolApprovalResolvedEvent): void;
  onTerminalCommand?(t: TerminalCommandEvent): void;
  onTerminalOpenRequested?(t: TerminalOpenRequest): void;
  onTerminalOpenResolved?(t: TerminalOpenResolved): void;
  onAgentProgress?(e: AgentProgressEvent): void;
  onReasoning?(t: ReasoningEvent): void;
  onHandoff?(t: HandoffEvent): void;

  onPlanUpdate?(e: PlanUpdateEvent): void;
  onOpcionesSolicitadas?(e: OpcionesPlanEvent): void;
  onReporteListo?(e: Reporte): void;
  onSkillLoading?(e: SkillLoadingEvent): void;
  onSkillLoaded?(e: SkillLoadedEvent): void;
  onSkillCreated?(e: SkillCreatedEvent): void;
  onSubagentStarted?(e: SubagentEvent): void;
  onSubagentCompleted?(e: SubagentEvent): void;
  onRagRetrieved?(e: RagRetrievedEvent): void;
  onAdminAction?(e: AdminActionEvent): void;
  onMcpServerLoading?(e: McpServerLoadingEvent): void;
  onMcpServerLoaded?(e: McpServerLoadedEvent): void;
  onMcpServerError?(e: McpServerErrorEvent): void;
  onUsage?(u: ChatUsage): void;

  onError(msg: string, code?: string): void;
  onComplete(m: unknown): void;
}

export interface StreamChatOptions {
  signal?: AbortSignal;

  retry?: { mensajeUsuarioId: string };
}

interface CuerpoRechazo {
  message?: string;
  code?: string;
  data?: Record<string, unknown> | null;
}

function leerRechazo(
  body: CuerpoRechazo | null,
  t: ReturnType<typeof useT>,
): {
  message: string;
  code: CodigoRechazoEnvio;
  data: Record<string, unknown> | null;
} | null {
  const code = body?.code;
  if (
    code !== "DUPLICADO" &&
    code !== "TURNO_EN_CURSO" &&
    code !== "YA_REINTENTADO"
  ) {
    return null;
  }
  return {
    message: body?.message ?? t.chat.api.rejectedSend,
    code,
    data: body?.data ?? null,
  };
}

interface SseBlock {
  event: string;
  data: string;
}

function parseSseBlock(block: string): SseBlock | null {
  let event = "message";
  const dataLines: string[] = [];

  for (const raw of block.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function extractString(data: unknown, key: string): string {
  if (typeof data === "object" && data !== null && key in data) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  return "";
}

export type CodigoRechazoEnvio =
  | "DUPLICADO"
  | "TURNO_EN_CURSO"
  | "YA_REINTENTADO";

export function nuevoClientMessageId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (typeof uuid === "string" && uuid.length > 0) return uuid;
  return `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export class ErrorEnvioRechazado extends Error {
  readonly code: CodigoRechazoEnvio;

  readonly messageId: string | null;

  readonly mensajeExistente: unknown;

  readonly assistantMessageId: string | null;

  constructor(
    message: string,
    datos: {
      code: CodigoRechazoEnvio;
      messageId?: string | null;
      mensajeExistente?: unknown;
      assistantMessageId?: string | null;
    },
  ) {
    super(message);
    this.name = "ErrorEnvioRechazado";
    this.code = datos.code;
    this.messageId = datos.messageId ?? null;
    this.mensajeExistente = datos.mensajeExistente;
    this.assistantMessageId = datos.assistantMessageId ?? null;
  }
}

export class ErrorReintentoNoResoluble extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ErrorReintentoNoResoluble";
  }
}

export async function streamChatMessage(
  chatId: string,
  payload: StreamChatPayload,
  handlers: StreamChatHandlers,
  options: StreamChatOptions = {},
  t: ReturnType<typeof useT>,
): Promise<void> {
  const apiBase = (process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(
    /\/+$/,
    "",
  );
  const mensajeUsuarioId = options.retry?.mensajeUsuarioId;
  const ruta = mensajeUsuarioId
    ? `${apiBase}/api/chats/${chatId}/messages/${encodeURIComponent(mensajeUsuarioId)}/retry`
    : `${apiBase}/api/chats/${chatId}/messages`;
  let res: Response;
  try {
    res = await fetch(ruta, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ ...payload, stream: true }),
      signal: options.signal,
    });
  } catch (error) {
    if (esErrorDeAbort(error)) return;
    throw error;
  }

  if (!res.ok) {
    let message = interp(t.chat.api.sendFailed, { status: res.status });
    let cuerpo: CuerpoRechazo | null = null;
    try {
      cuerpo = (await res.json()) as CuerpoRechazo;
      if (cuerpo?.message) message = cuerpo.message;
    } catch {}

    const rechazo = res.status === 409 ? leerRechazo(cuerpo, t) : null;
    if (rechazo) {
      const data = rechazo.data;
      const messageId =
        typeof data?.messageId === "string" ? data.messageId : null;
      const assistantMessageId =
        typeof data?.assistantMessageId === "string"
          ? data.assistantMessageId
          : null;
      throw new ErrorEnvioRechazado(rechazo.message, {
        code: rechazo.code,
        messageId,
        mensajeExistente: data?.message,
        assistantMessageId,
      });
    }

    if (mensajeUsuarioId && res.status === 404) {
      throw new ErrorReintentoNoResoluble(message);
    }
    throw new Error(message);
  }

  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processBlock = (block: string): boolean => {
    const parsed = parseSseBlock(block);
    if (!parsed) return false;

    const data = safeJsonParse(parsed.data);

    switch (parsed.event) {
      case "user_message":
        handlers.onUserMessage?.(data);
        break;
      case "text_delta": {
        const content = extractString(data, "content");
        if (content) handlers.onToken(content);
        break;
      }
      case "reasoning": {
        const content = extractString(data, "content");
        if (content) handlers.onReasoning?.({ content });
        break;
      }
      case "tool_call_start": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        const mcpStart = normalizarMcpRef(d.mcp);
        handlers.onToolStart?.({
          id: typeof d.id === "string" ? d.id : `tool-${Date.now()}`,
          name: typeof d.name === "string" ? d.name : t.chat.api.toolFallback,
          input:
            d.input && typeof d.input === "object"
              ? (d.input as Record<string, unknown>)
              : {},
          ...(mcpStart ? { mcp: mcpStart } : {}),
        });
        break;
      }
      case "tool_call_result": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        const mcpEnd = normalizarMcpRef(d.mcp);
        handlers.onToolEnd?.({
          id: typeof d.id === "string" ? d.id : "",
          name: typeof d.name === "string" ? d.name : t.chat.api.toolFallback,
          input:
            d.input && typeof d.input === "object"
              ? (d.input as Record<string, unknown>)
              : {},
          output: typeof d.output === "string" ? d.output : "",
          status:
            d.status === "rejected"
              ? "rejected"
              : d.status === "error"
                ? "error"
                : "completed",
          ...(mcpEnd ? { mcp: mcpEnd } : {}),
        });
        break;
      }
      case "tool_approval_required": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.approvalId !== "string" || !d.approvalId) break;
        if (typeof d.toolCallId !== "string" || !d.toolCallId) break;
        const commands = Array.isArray(d.commands)
          ? d.commands.filter((c): c is string => typeof c === "string")
          : [];
        handlers.onToolApprovalRequired?.({
          approvalId: d.approvalId,
          toolCallId: d.toolCallId,
          name: typeof d.name === "string" ? d.name : t.chat.api.toolFallback,
          toolLabel:
            typeof d.toolLabel === "string"
              ? d.toolLabel
              : t.chat.api.defaultToolLabel,
          level: "config",
          ...(d.risk === "config" || d.risk === "dangerous"
            ? { risk: d.risk }
            : {}),
          commands,
          deviceName: typeof d.deviceName === "string" ? d.deviceName : null,
          providerId: typeof d.providerId === "string" ? d.providerId : null,
          summary: typeof d.summary === "string" ? d.summary : "",
          expiresAt: typeof d.expiresAt === "string" ? d.expiresAt : "",
          status: "pending",
        });
        break;
      }
      case "tool_approval_resolved": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.approvalId !== "string" || !d.approvalId) break;
        if (typeof d.toolCallId !== "string" || !d.toolCallId) break;
        const decision = d.decision;
        if (
          decision !== "approved" &&
          decision !== "rejected" &&
          decision !== "expired"
        ) {
          break;
        }
        handlers.onToolApprovalResolved?.({
          approvalId: d.approvalId,
          toolCallId: d.toolCallId,
          decision,
        });
        break;
      }
      case "terminal_command": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.toolCallId !== "string" || !d.toolCallId) break;
        const commands = Array.isArray(d.commands)
          ? d.commands.filter((c): c is string => typeof c === "string")
          : [];
        handlers.onTerminalCommand?.({
          toolCallId: d.toolCallId,
          name: typeof d.name === "string" ? d.name : t.chat.api.toolFallback,
          deviceName: typeof d.deviceName === "string" ? d.deviceName : null,
          protocol: typeof d.protocol === "string" ? d.protocol : null,
          commands,
          routed: d.routed === true,
        });
        break;
      }
      case "terminal_open_requested": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.requestId !== "string" || !d.requestId) break;
        const payload = parseTerminalOpenPayload(d.payload);
        if (!payload) break;
        handlers.onTerminalOpenRequested?.({
          requestId: d.requestId,
          ...(typeof d.toolCallId === "string" && d.toolCallId
            ? { toolCallId: d.toolCallId }
            : {}),
          toolName:
            typeof d.toolName === "string" && d.toolName
              ? d.toolName
              : "open_terminal_console",
          summary: typeof d.summary === "string" ? d.summary : "",
          autoOpen: d.autoOpen === true,
          payload,
        });
        break;
      }
      case "terminal_open_resolved": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.requestId !== "string" || !d.requestId) break;
        handlers.onTerminalOpenResolved?.({
          requestId: d.requestId,
          accepted: d.accepted === true,
          ...(typeof d.sessionId === "string"
            ? { sessionId: d.sessionId }
            : {}),
          ...(typeof d.error === "string" ? { error: d.error } : {}),
        });
        break;
      }
      case "agent_progress": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        const bruto = typeof d.phase === "string" ? d.phase.trim() : "";
        if (!bruto) break;

        const conocida = esFaseConocida(bruto);
        if (!conocida && process.env.NODE_ENV === "development") {
          console.warn(
            "[agent_progress] Fase no reconocida por este cliente:",
            bruto,
            "→ se muestra como fase genérica.",
          );
        }
        handlers.onAgentProgress?.({
          phase: conocida ? bruto : "unknown",
          ...(conocida ? {} : { phaseRaw: bruto }),
          ...(typeof d.detail === "string" ? { detail: d.detail } : {}),
          ...(typeof d.toolCallId === "string"
            ? { toolCallId: d.toolCallId }
            : {}),
          ...(typeof d.name === "string" ? { name: d.name } : {}),
        });
        break;
      }
      case "handoff": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.to === "string" && d.to) {
          handlers.onHandoff?.({
            from: typeof d.from === "string" ? d.from : "general",
            to: d.to,
          });
        }
        break;
      }

      case "plan_update": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        const todos = normalizarTodosPlan(d.todos);
        if (todos.length > 0) handlers.onPlanUpdate?.({ todos });
        break;
      }
      // Evento aditivo del modo planificación (@plan). La validación defensiva soltará
      // silenciosamente cualquier payload incompleto: un cliente viejo ni lo veía.
      case "options_requested": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        const opciones = normalizarOpcionesPlan(d);
        if (opciones) handlers.onOpcionesSolicitadas?.(opciones);
        break;
      }
      // Evento aditivo: un informe quedó generado y se puede descargar. Igual que el
      // anterior, un payload incompleto se descarta en silencio.
      case "report_ready": {
        if (typeof data !== "object" || data === null) break;
        const reporte = normalizarReporte(data);
        if (reporte) handlers.onReporteListo?.(reporte);
        break;
      }
      case "skill_loading": {
        const d = (data ?? {}) as Record<string, unknown>;
        const skillName =
          typeof d.skillName === "string"
            ? d.skillName
            : extractString(data, "name");
        if (!skillName) break;
        handlers.onSkillLoading?.({
          skillName,
          ...(typeof d.description === "string"
            ? { description: d.description }
            : {}),
        });
        break;
      }
      case "skill_loaded": {
        const d = (data ?? {}) as Record<string, unknown>;
        const skillName =
          typeof d.skillName === "string"
            ? d.skillName
            : extractString(data, "name");
        if (!skillName) break;
        handlers.onSkillLoaded?.({ skillName });
        break;
      }
      case "skill_created": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.skillId !== "string" || typeof d.title !== "string") break;
        handlers.onSkillCreated?.({ skillId: d.skillId, title: d.title });
        break;
      }
      case "subagent_started": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.name !== "string" || !d.name) break;
        handlers.onSubagentStarted?.({
          name: d.name,
          ...(typeof d.task === "string" ? { task: d.task } : {}),
        });
        break;
      }
      case "subagent_completed": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.name !== "string" || !d.name) break;
        handlers.onSubagentCompleted?.({
          name: d.name,
          ...(typeof d.summary === "string" ? { summary: d.summary } : {}),
        });
        break;
      }
      case "rag_retrieved": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        const sources = Array.isArray(d.sources)
          ? d.sources.filter((s): s is string => typeof s === "string")
          : [];
        handlers.onRagRetrieved?.({
          sources,
          chunksUsed:
            typeof d.chunksUsed === "number" && Number.isFinite(d.chunksUsed)
              ? d.chunksUsed
              : sources.length,
        });
        break;
      }
      case "admin_action": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.action !== "string") break;
        handlers.onAdminAction?.({
          action: d.action,
          target: typeof d.target === "string" ? d.target : "",
          result: d.result === "error" ? "error" : "ok",
        });
        break;
      }
      case "mcp_server_loading": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.slug !== "string" || !d.slug) break;
        handlers.onMcpServerLoading?.({
          slug: d.slug,
          name: typeof d.name === "string" && d.name ? d.name : d.slug,
          tools: typeof d.tools === "number" && Number.isFinite(d.tools) ? d.tools : 0,
        });
        break;
      }
      case "mcp_server_loaded": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.slug !== "string" || !d.slug) break;
        handlers.onMcpServerLoaded?.({
          slug: d.slug,
          name: typeof d.name === "string" && d.name ? d.name : d.slug,
          tools: typeof d.tools === "number" && Number.isFinite(d.tools) ? d.tools : 0,
          ms: typeof d.ms === "number" && Number.isFinite(d.ms) ? d.ms : 0,
        });
        break;
      }
      case "mcp_server_error": {
        if (typeof data !== "object" || data === null) break;
        const d = data as Record<string, unknown>;
        if (typeof d.slug !== "string" || !d.slug) break;
        handlers.onMcpServerError?.({
          slug: d.slug,
          name: typeof d.name === "string" && d.name ? d.name : d.slug,
          message: typeof d.message === "string" ? d.message : "",
          code: typeof d.code === "string" ? d.code : "",
        });
        break;
      }
      case "usage": {
        const usage = normalizarUsage(data);
        if (usage) handlers.onUsage?.(usage);
        break;
      }
      case "error": {
        const mensaje =
          extractString(data, "message") || t.chat.api.agentError;

        const codigo = extractString(data, "code");
        handlers.onError(mensaje, codigoErrorStream(codigo));
        break;
      }
      case "complete":
        handlers.onComplete(data);
        return true;
      default:
        break;
    }
    return false;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      let separatorIndex = buffer.indexOf("\n\n");
      while (separatorIndex !== -1) {
        const block = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        let finished = false;
        if (block.trim()) finished = processBlock(block);
        if (finished) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        separatorIndex = buffer.indexOf("\n\n");
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) processBlock(buffer);
  } catch (error) {
    if (esErrorDeAbort(error)) {
      return;
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export interface ResultadoTurno {
  texto: string;

  cancelado: boolean;
}

export function useAgentChat() {
  const t = useT();
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const canceladoRef = useRef(false);

  /**
   * `notifyServer=false` es solo para el limpieza interna de `send()`: abortar el
   * stream anterior no debe cancelar por HTTP el turno que se está por enviar.
   */
  const stop = useCallback((notifyServer = true) => {
    const controller = abortRef.current;
    if (!controller) return;

    if (notifyServer) {
      const chatId = useChatStore.getState().activeChatId;
      if (chatId) {
        void fetch(
          urlCancelarTurno(
            process.env.NEXT_PUBLIC_BACKEND_URL ?? "",
            chatId,
          ),
          opcionesCancelacionTurno(),
        ).catch(() => undefined);
      }
    }

    canceladoRef.current = true;
    controller.abort();
    abortRef.current = null;
  }, []);

  const send = useCallback(
    async (
      chatId: string,
      payload: StreamChatPayload,
      handlers: Partial<StreamChatHandlers> = {},
      options: StreamChatOptions = {},
    ): Promise<ResultadoTurno> => {
      stop(false);
      canceladoRef.current = false;

      const controller = new AbortController();
      abortRef.current = controller;
      setIsStreaming(true);
      setStreamingText("");

      let accumulated = "";

      try {
        await streamChatMessage(
          chatId,
          payload,
          {
            onUserMessage: (m) => handlers.onUserMessage?.(m),
            onToken: (t) => {
              accumulated += t;
              setStreamingText(accumulated);
              handlers.onToken?.(t);
            },
            onToolStart: (t) => handlers.onToolStart?.(t),
            onToolEnd: (t) => handlers.onToolEnd?.(t),
            onToolApprovalRequired: (t) => handlers.onToolApprovalRequired?.(t),
            onToolApprovalResolved: (t) => handlers.onToolApprovalResolved?.(t),
            onTerminalCommand: (t) => handlers.onTerminalCommand?.(t),
            onTerminalOpenRequested: (t) =>
              handlers.onTerminalOpenRequested?.(t),
            onTerminalOpenResolved: (t) => handlers.onTerminalOpenResolved?.(t),
            onAgentProgress: (e) => handlers.onAgentProgress?.(e),
            onReasoning: (t) => handlers.onReasoning?.(t),
            onHandoff: (t) => handlers.onHandoff?.(t),
            onPlanUpdate: (e) => handlers.onPlanUpdate?.(e),
            onOpcionesSolicitadas: (e) => handlers.onOpcionesSolicitadas?.(e),
            onReporteListo: (e) => handlers.onReporteListo?.(e),
            onSkillLoading: (e) => handlers.onSkillLoading?.(e),
            onSkillLoaded: (e) => handlers.onSkillLoaded?.(e),
            onSkillCreated: (e) => handlers.onSkillCreated?.(e),
            onSubagentStarted: (e) => handlers.onSubagentStarted?.(e),
            onSubagentCompleted: (e) => handlers.onSubagentCompleted?.(e),
            onRagRetrieved: (e) => handlers.onRagRetrieved?.(e),
            onAdminAction: (e) => handlers.onAdminAction?.(e),
            onMcpServerLoading: (e) => handlers.onMcpServerLoading?.(e),
            onMcpServerLoaded: (e) => handlers.onMcpServerLoaded?.(e),
            onMcpServerError: (e) => handlers.onMcpServerError?.(e),
            onError: (msg, code) => handlers.onError?.(msg, code),
            onComplete: (m) => handlers.onComplete?.(m),
          },

          { ...options, signal: controller.signal },
          t,
        );
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setIsStreaming(false);
      }

      return { texto: accumulated, cancelado: canceladoRef.current };
    },
    [stop, t],
  );

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [],
  );

  return { isStreaming, streamingText, send, stop };
}

export async function sendApprovalDecision(
  approvalId: string,
  decision: "approve" | "reject",
  t: ReturnType<typeof useT>,
): Promise<{ success: boolean; message: string; decision?: ApprovalDecision }> {
  try {
    const apiBase = (process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(
      /\/+$/,
      "",
    );
    const res = await fetch(`${apiBase}/api/chats/approvals/${approvalId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ decision }),
    });

    const body = (await res.json().catch(() => null)) as {
      message?: string;
      data?: { decision?: unknown } | null;
    } | null;

    if (!res.ok) {
      return {
        success: false,
        message:
          body?.message ||
          interp(t.chat.api.decisionFailed, { status: res.status }),
      };
    }

    const decisionRaw = body?.data?.decision;
    const decisionBackend =
      decisionRaw === "approved" ||
      decisionRaw === "rejected" ||
      decisionRaw === "expired"
        ? decisionRaw
        : undefined;

    return {
      success: true,
      message: body?.message ?? t.chat.api.decisionRegistered,
      ...(decisionBackend ? { decision: decisionBackend } : {}),
    };
  } catch {
    return {
      success: false,
      message: t.chat.api.connectionError,
    };
  }
}
