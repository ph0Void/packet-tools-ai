"use client";

import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useChatContext } from "@/context/ChatContext";
import type {
  AgentProgressEvent,
  ApprovalRequest,
  ChatAttachment,
  ChatMessageRecord,
  ToolExecution,
} from "@/hooks/useCiscoChat";
import type { DeviceProvider } from "@/service/DeviceProviderService";
import {
  getActiveSessions,
  getConnectionDevices,
  type TerminalActiveSession,
} from "@/service/TerminalSessionService";
import { useChatStore } from "@/store/chatStore";
import { useTerminalStore } from "@/store/terminal.store";
import SidebarChatHistory from "./history/SidebarChatHistory";
import { ChatInputComponent } from "./ChatInputComponent";
import AttachedImagePreviews from "./items/AttachedImagePreviews";
import ChatContextMeter from "./items/ChatContextMeter";
import ToolCardInline, { type ContextoChat } from "./card/ToolCard";
import { ParsedContentComponent } from "./items/ParsedContentComponent";
import { PlanTodos } from "./items/PlanTodos";
import { PlanOpciones } from "./items/PlanOpciones";
import { ReportCard } from "./items/ReportCard";
import { SkillBadge } from "./items/SkillBadge";
import { McpBadge, servidoresMcpDeMensaje } from "./items/McpBadge";
import { SubagentChip } from "./items/SubagentChip";
import { RagSourcesCard } from "./items/RagSourcesCard";
import { AdminActionCard } from "./items/AdminActionCard";
import { TurnoCorteBar } from "./items/TurnoCorteBar";
import { StandaloneApprovalCard } from "./items/StandaloneApprovalCard";
import {
  RESPUESTA_PROPIA_PLAN,
  referenciaTurnoVivo,
  respondidasPorTarjetaPlan,
} from "./planRespondidas";
import {
  esReintentable,
  quitarAvisoCorte,
  type MotivoCorte,
} from "./turnoCorte";
import { resolverModoAutonomo } from "./modoAutonomo";

import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageResponse } from "@/components/ai-elements/message";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import { Shimmer } from "@/components/ai-elements/shimmer";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import {
  AlertTriangle,
  Bot,
  Network,
  Sparkles,
  User,
  PanelLeftClose,
  PanelLeftOpen,
  History,
  ArrowRightLeft,
  Loader2,
  PlugZap,
  Zap,
  Lock,
  Check,
  Copy,
  RotateCcw,
  FileText,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { interp } from "@/i18n/interp";
import { useT, useLocale } from "@/hooks/useT";

const HANDOFF_LABELS: Record<string, string> = {
  packet_tracer: "Packet Tracer",
  gns3: "GNS3",
  ssh: "SSH",
  telnet: "Telnet",
  serial: "Serial",
};

interface Sugerencia {
  icon: LucideIcon;
  title: string;
  desc: string;
  prompt: string;
}

const PROTOCOL_GROUPS = ["SSH", "TELNET", "SERIAL"] as const;

const AGENT_PROGRESS_META: Record<
  AgentProgressEvent["phase"],
  { icon: LucideIcon; spinner: boolean; tone: string }
> = {
  reading: {
    icon: Loader2,
    spinner: true,
    tone: "border-primary/30 bg-primary/5 text-primary",
  },
  sending: {
    icon: Loader2,
    spinner: true,
    tone: "border-primary/30 bg-primary/5 text-primary",
  },
  configuring: {
    icon: Loader2,
    spinner: true,
    tone: "border-primary/30 bg-primary/5 text-primary",
  },
  verifying: {
    icon: Loader2,
    spinner: true,
    tone: "border-primary/30 bg-primary/5 text-primary",
  },
  waiting_prompt: {
    icon: Loader2,
    spinner: true,
    tone: "border-primary/30 bg-primary/5 text-primary",
  },
  terminal_required: {
    icon: AlertTriangle,
    spinner: false,
    tone: "border-warning/40 bg-warning/10 text-warning",
  },
  connected: {
    icon: PlugZap,
    spinner: false,
    tone: "border-success/40 bg-success/10 text-success",
  },
  disconnected: {
    icon: PlugZap,
    spinner: false,
    tone: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  unknown: {
    icon: Loader2,
    spinner: true,
    tone: "border-border/50 bg-muted/40 text-muted-foreground",
  },
};

type ContentSegment =
  | { kind: "text"; text: string }
  | { kind: "tool"; tool: ToolExecution };

const TOOL_FENCE_RE = /```tool\s*\n([\s\S]*?)```/g;
const VALID_TOOL_STATUS: ToolExecution["status"][] = [
  "running",
  "waiting_approval",
  "completed",
  "rejected",
  "expired",
  "error",
];

function parseAssistantContent(content: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  let lastIndex = 0;
  TOOL_FENCE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOOL_FENCE_RE.exec(content)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        kind: "text",
        text: content.slice(lastIndex, match.index),
      });
    }

    try {
      const parsed = JSON.parse(match[1]) as Partial<ToolExecution>;
      if (typeof parsed.name === "string") {
        segments.push({
          kind: "tool",
          tool: {
            id: parsed.id ?? `tool-${match.index}`,
            name: parsed.name,
            input: (parsed.input ?? {}) as Record<string, unknown>,
            output:
              typeof parsed.output === "string"
                ? parsed.output
                : JSON.stringify(parsed.output ?? ""),
            status:
              parsed.status && VALID_TOOL_STATUS.includes(parsed.status)
                ? parsed.status
                : "completed",
          },
        });
      } else {
        segments.push({ kind: "text", text: match[0] });
      }
    } catch {
      segments.push({ kind: "text", text: match[0] });
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < content.length || segments.length === 0) {
    segments.push({ kind: "text", text: content.slice(lastIndex) });
  }
  return segments;
}

type AprobacionesChat = ContextoChat;

const ToolCardBound = memo(function ToolCardBound({
  tool,
  chat,
}: {
  tool: ToolExecution;
  chat: AprobacionesChat;
}) {
  return <ToolCardInline tool={tool} chat={chat} />;
});

function textoVisibleDelMensaje(message: ChatMessageRecord): string {
  if (message.segments?.length) {
    return message.segments
      .map((segment) =>
        segment.kind === "text"
          ? sinAvisoCorte(segment.text, message.turnoCorte)
          : "",
      )
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }
  return parseAssistantContent(message.content)
    .map((segment) =>
      segment.kind === "text"
        ? sinAvisoCorte(segment.text, message.turnoCorte)
        : "",
    )
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function sinAvisoCorte(texto: string, corte?: MotivoCorte): string {
  return corte ? quitarAvisoCorte(texto) : texto;
}

function textoVisibleDelStream(
  segmentos: ReadonlyArray<{ kind: string; text?: string }>,
  streamingText: string,
): string {
  const deSegmentos = segmentos
    .filter((segment) => segment.kind === "text" && segment.text)
    .map((segment) => segment.text as string)
    .join("\n\n")
    .trim();
  return deSegmentos || streamingText.trim();
}

function formatoHora(fecha: string | Date, locale: string): string {
  try {
    return new Date(fecha).toLocaleTimeString(
      locale === "en" ? "en-US" : "es-ES",
      {
        hour: "2-digit",
        minute: "2-digit",
      },
    );
  } catch {
    return "";
  }
}

function BotonCopiarRespuesta({
  copied,
  onCopy,
}: {
  copied: boolean;
  onCopy: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={copied ? t.chat.main.copiedAria : t.chat.main.copyAria}
      title={copied ? t.chat.main.copiedAria : t.chat.main.copyAria}
      className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-transparent px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground cursor-pointer"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      <span>{copied ? t.chat.main.copied : t.chat.main.copy}</span>
    </button>
  );
}

function BotonCopiarPregunta({
  copied,
  onCopy,
}: {
  copied: boolean;
  onCopy: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={
        copied ? t.chat.main.copiedQuestionAria : t.chat.main.copyQuestionAria
      }
      title={
        copied ? t.chat.main.copiedQuestionAria : t.chat.main.copyQuestionAria
      }
      className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-transparent px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground cursor-pointer"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      <span>
        {copied ? t.chat.main.copiedQuestion : t.chat.main.copyQuestion}
      </span>
    </button>
  );
}

function BotonReintentarRespuesta({
  disabled,
  onRetry,
}: {
  disabled: boolean;
  onRetry: () => Promise<void>;
}) {
  const t = useT();
  const [pendiente, setPendiente] = useState(false);
  const ocupado = disabled || pendiente;

  const reintentar = () => {
    if (ocupado) return;
    setPendiente(true);
    void onRetry().then(
      () => setPendiente(false),
      () => setPendiente(false),
    );
  };

  return (
    <button
      type="button"
      onClick={reintentar}
      disabled={ocupado}
      aria-label={t.chat.turno.retryAria}
      title={t.chat.turno.retryAria}
      className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-transparent px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
    >
      <RotateCcw
        className={cn("size-3", ocupado && "animate-spin")}
        aria-hidden="true"
      />
      <span>{ocupado ? t.chat.turno.retrying : t.chat.turno.retry}</span>
    </button>
  );
}

function Avatar({ role }: { role: "user" | "assistant" }) {
  return (
    <div
      className={cn(
        "shrink-0 rounded-full flex items-center justify-center bg-muted",
        role === "user" ? "size-5" : "size-7 mt-0.5",
      )}
    >
      {role === "user" ? (
        <User className="size-3 text-muted-foreground" />
      ) : (
        <Bot size={18} className="text-muted-foreground" />
      )}
    </div>
  );
}

function imagenesDelContexto(messages: ChatMessageRecord[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    return (message.attachments ?? []).filter(
      (attachment) => attachment.fileType === "IMAGE",
    ).length;
  }
  return 0;
}

function AttachmentsRow({
  attachments,
  role,
}: {
  attachments?: ChatAttachment[];
  role: "user" | "assistant";
}) {
  if (!attachments || attachments.length === 0) return null;
  const images = attachments.filter(
    (attachment) => attachment.fileType === "IMAGE",
  );
  return (
    <div
      className={cn(
        "flex flex-col gap-1",
        role === "user" ? "items-end" : "items-start",
      )}
    >
      {images.length > 0 && (
        <div className="flex flex-wrap gap-1 font-mono text-[10px] text-muted-foreground">
          {images.map((attachment, index) => (
            <span
              key={attachment.id ?? `${attachment.fileName}-${index}`}
              className="rounded border border-border bg-muted/40 px-1.5 py-0.5"
            >
              [Image {index + 1}]
            </span>
          ))}
        </div>
      )}
      <AttachedImagePreviews
        attachments={attachments}
        align={role === "user" ? "end" : "start"}
      />
    </div>
  );
}

function AssistantSegments({
  message,
  copiedId,
  onCopy,
  chat,
  respondidas,
  showStreaming,
  elegirOpcionPlan,
  escribirRespuestaPropia,
}: {
  message: ChatMessageRecord;
  copiedId: string | null;
  onCopy: (msgId: string, text: string) => void;
  chat: AprobacionesChat;
  respondidas?: Set<string>;
  showStreaming: boolean;
  elegirOpcionPlan: (opcionId: string, titulo: string) => Promise<boolean>;
  escribirRespuestaPropia: (texto: string) => Promise<boolean>;
}) {
  const t = useT();

  const segments = useMemo(() => {
    if (message.segments?.length) return null;
    const parsed = parseAssistantContent(message.content);

    return message.toolCalls?.length
      ? parsed.filter((s) => s.kind !== "tool")
      : parsed;
  }, [message.content, message.toolCalls, message.segments]);

  const servidoresMcp = useMemo(
    () => servidoresMcpDeMensaje(message),
    [message],
  );

  return (
    <>
      <McpBadge servers={servidoresMcp} />

      {message.reasoning && (
        <Reasoning
          isStreaming={false}
          defaultOpen={false}
          className="mb-0 w-full"
        >
          <ReasoningTrigger
            className="w-auto text-[12.5px] text-muted-foreground hover:text-foreground"
            getThinkingMessage={() => <span>{t.chat.main.reasoningTitle}</span>}
          />
          <ReasoningContent className="mt-2">
            {message.reasoning}
          </ReasoningContent>
        </Reasoning>
      )}

      {message.segments?.length ? (
        message.segments.map((segment, idx) =>
          segment.kind === "tool" ? (
            segment.tool ? (
              <div
                key={`tool-${segment.tool.id}`}
                className="my-2 w-full"
              >
                <ToolCardBound tool={segment.tool} chat={chat} />
              </div>
            ) : null
          ) : segment.kind === "plan" ? (
            <PlanTodos
              key={`plan-${message.id}-${idx}`}
              todos={segment.todos}
              isStreaming={false}
            />
          ) : segment.kind === "opciones" ? (
            <PlanOpciones
              key={`opciones-${message.id}-${idx}`}
              opciones={segment.opciones}
              respondidas={respondidas}
              disabled={showStreaming}
              onElegir={elegirOpcionPlan}
              onEscribirPropia={escribirRespuestaPropia}
            />
          ) : segment.kind === "report" ? (
            <div
              key={`report-${message.id}-${idx}`}
              className="my-2 w-full"
            >
              <ReportCard report={segment.report} />
            </div>
          ) : sinAvisoCorte(segment.text, message.turnoCorte).trim() ? (
            <ParsedContentComponent
              key={`text-${idx}`}
              text={sinAvisoCorte(segment.text, message.turnoCorte)}
              msgId={`${message.id}-${idx}`}
              onCopy={(text) => onCopy(message.id, text)}
              copied={copiedId === `${message.id}-${idx}`}
            />
          ) : null,
        )
      ) : (
        <>
          {segments?.map((segment, idx) =>
            segment.kind === "text" &&
            sinAvisoCorte(segment.text, message.turnoCorte).trim() ? (
              <ParsedContentComponent
                key={`text-${idx}`}
                text={sinAvisoCorte(segment.text, message.turnoCorte)}
                msgId={`${message.id}-${idx}`}
                onCopy={(text) => onCopy(message.id, text)}
                copied={copiedId === `${message.id}-${idx}`}
              />
            ) : null,
          )}

          {message.toolCalls?.length ? (
            <div className="flex w-full flex-col gap-2">
              {message.toolCalls.map((tool) => (
                <ToolCardBound key={tool.id} tool={tool} chat={chat} />
              ))}
            </div>
          ) : (
            segments?.map((segment) =>
              segment.kind === "tool" ? (
                <div
                  key={`tool-${segment.tool.id}`}
                  className="my-2 w-full"
                >
                  <ToolCardBound tool={segment.tool} chat={chat} />
                </div>
              ) : null,
            )
          )}
        </>
      )}
    </>
  );
}

export type ChatPrincipalVariant = "page" | "panel";

interface ChatPrincipalWraperProps {
  variant?: ChatPrincipalVariant;
}

export default function ChatPrincipalWraper({
  variant = "page",
}: ChatPrincipalWraperProps) {
  const {
    mounted,
    chats,
    activeChatId,
    activeChat,
    messages,
    usage,
    isStreaming,
    streamingText,
    streamingChatId,
    toolsInFlight,
    streamSegments,
    reasoningText,
    handoff,
    agentProgress,
    selectedConnectionId,
    setSelectedConnectionId,
    modelProviderId,
    setModelProviderId,
    models,
    defaultModelId,
    sendMessage,
    reintentarTurno,
    reintentarTras,
    approvals,
    standaloneApprovals,
    resolvingApprovals,
    approveTool,
    rejectTool,
    terminalOpenRequests,
    openTerminalRequest,
    resolveTerminalOpenLocal,
    autonomousMode,
    seleccionarModoAutonomo,
    canApprove,

    planTodos,
    opcionesPlan,
    elegirOpcionPlan,
    skillLoading,
    mcpServers,
    subagents,
    ragSources,
    adminActions,
  } = useChatContext();

  const t = useT();
  const { locale } = useLocale();
  const suggestions: Sugerencia[] = [
    {
      icon: ShieldCheck,
      title: t.chat.main.suggestions.ospf.title,
      desc: t.chat.main.suggestions.ospf.desc,
      prompt: t.chat.main.suggestions.ospf.prompt,
    },
    {
      icon: Network,
      title: t.chat.main.suggestions.topology.title,
      desc: t.chat.main.suggestions.topology.desc,
      prompt: t.chat.main.suggestions.topology.prompt,
    },
    {
      icon: Search,
      title: t.chat.main.suggestions.audit.title,
      desc: t.chat.main.suggestions.audit.desc,
      prompt: t.chat.main.suggestions.audit.prompt,
    },
    {
      icon: FileText,
      title: t.chat.main.suggestions.docs.title,
      desc: t.chat.main.suggestions.docs.desc,
      prompt: t.chat.main.suggestions.docs.prompt,
    },
  ];
  const moreIdeas = [
    t.chat.main.ideas.gns3,
    t.chat.main.ideas.ios,
    t.chat.main.ideas.daily,
    t.chat.main.ideas.alerts,
  ];
  const progressLabels: Record<AgentProgressEvent["phase"], string> = {
    reading: t.chat.main.progress.reading,
    sending: t.chat.main.progress.sending,
    configuring: t.chat.main.progress.configuring,
    verifying: t.chat.main.progress.verifying,
    waiting_prompt: t.chat.main.progress.waitingPrompt,
    terminal_required: t.chat.main.progress.terminalRequired,
    connected: t.chat.main.progress.connected,
    disconnected: t.chat.main.progress.disconnected,
    unknown: t.chat.main.progress.unknown,
  };

  /**
   * Respondidas por tarjeta, DERIVADO del array de mensajes y sin estado nuevo:
   * `[plan:<id>] <texto>` solo cuenta si el mensaje de usuario es posterior a la
   * tarjeta que lo emitió (índice + createdAt). Una respuesta vieja no cierra
   * tarjetas nuevas que reutilicen el mismo id.
   */
  const respondidasPlanVivo = useMemo(
    () => respondidasPorTarjetaPlan(messages, referenciaTurnoVivo(messages)),
    [messages],
  );

  // Una sola pasada por render: el cálculo por tarjeta es cuadrático si se hace dentro
  // del map de mensajes, y el wrapper se re-renderiza con cada token del stream.
  const respondidasPorMensaje = useMemo(() => {
    const mapa = new Map<string, Set<string>>();
    for (let indice = 0; indice < messages.length; indice += 1) {
      const mensaje = messages[indice];
      if (mensaje.role !== "assistant") continue;
      mapa.set(
        mensaje.id,
        respondidasPorTarjetaPlan(messages, {
          indice,
          createdAt: mensaje.createdAt,
        }),
      );
    }
    return mapa;
  }, [messages]);

  // La respuesta libre viaja con el id sintético estable `custom`.
  const escribirRespuestaPropia = useCallback(
    (texto: string) => elegirOpcionPlan(RESPUESTA_PROPIA_PLAN, texto),
    [elegirOpcionPlan],
  );

  const activeSessionDevice = useTerminalStore((s) => s.activeSessionDevice);
  const activeSessionProviderId = useTerminalStore(
    (s) => s.activeSessionProviderId,
  );

  const chatModels = useChatStore((s) => s.chatModels);
  const chatConnections = useChatStore((s) => s.chatConnections);
  const chatAutonomous = useChatStore((s) => s.chatAutonomous);

  const modoAutonomoVisible = resolverModoAutonomo(
    chatAutonomous,
    activeChatId,
    autonomousMode,
  );

  const modeloVisible =
    activeChatId && chatModels[activeChatId] !== undefined
      ? chatModels[activeChatId]
      : modelProviderId;
  const conexionVisible =
    activeChatId && chatConnections[activeChatId] !== undefined
      ? chatConnections[activeChatId]
      : selectedConnectionId;

  const [devices, setDevices] = useState<DeviceProvider[]>([]);
  const [activeSessions, setActiveSessions] = useState<TerminalActiveSession[]>(
    [],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const list = await getConnectionDevices();
        if (active) {
          setDevices(list);

          if (list.length > 0) {
            useChatStore.getState().pruneChatConnections(list.map((d) => d.id));
          }
        }
      } catch {}
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadSessions = async () => {
      try {
        const sessions = await getActiveSessions();
        if (active) setActiveSessions(sessions);
      } catch {}
    };
    void loadSessions();
    const interval = setInterval(() => void loadSessions(), 15000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [activeSessionProviderId]);

  useEffect(() => {
    if (!mounted) return;
    const store = useChatStore.getState();
    const activeProviderId =
      useTerminalStore.getState().activeSessionProviderId;
    const porId = activeProviderId
      ? devices.find((d) => d.id === activeProviderId)
      : undefined;
    const porNombre = activeSessionDevice
      ? devices.find((d) => d.name === activeSessionDevice)
      : undefined;
    const consolaActiva = porId ?? porNombre ?? null;
    if (consolaActiva) {
      store.setSelectedConnectionId(consolaActiva.id);
      if (store.activeChatId) {
        store.setChatConnection(store.activeChatId, consolaActiva.id);
      }
      return;
    }

    const chatId = store.activeChatId;

    if (devices.length === 0) return;

    const guardada = chatId ? store.chatConnections[chatId] : undefined;
    if (guardada !== undefined && guardada !== null) {
      if (!devices.some((d) => d.id === guardada)) {
        if (chatId) store.setChatConnection(chatId, null);
        store.setSelectedConnectionId(null);
      }
      return;
    }

    const global = store.selectedConnectionId;
    if (global && !devices.some((d) => d.id === global)) {
      store.setSelectedConnectionId(null);
    }
  }, [
    mounted,
    devices,
    activeChatId,
    activeSessionDevice,
    activeSessionProviderId,
  ]);

  const grouped = useMemo<
    Array<{ protocol: string; items: DeviceProvider[] }>
  >(() => {
    const known = new Set<string>(PROTOCOL_GROUPS);
    const groups: Array<{ protocol: string; items: DeviceProvider[] }> =
      PROTOCOL_GROUPS.map((protocol) => ({
        protocol,
        items: devices.filter(
          (d) => (d.protocol ?? "").toUpperCase() === protocol,
        ),
      })).filter((g) => g.items.length > 0);
    const others = devices.filter(
      (d) => !known.has((d.protocol ?? "").toUpperCase()),
    );
    if (others.length > 0) groups.push({ protocol: "OTROS", items: others });
    return groups;
  }, [devices]);

  const liveProviderIds = useMemo(
    () =>
      new Set(
        activeSessions
          .map((s) => s.providerId)
          .filter((id): id is string => Boolean(id)),
      ),
    [activeSessions],
  );
  const liveDeviceNames = useMemo(
    () =>
      new Set(
        activeSessions
          .map((s) => s.deviceName)
          .filter((name): name is string => Boolean(name)),
      ),
    [activeSessions],
  );

  const selectedDevice = useMemo(
    () => devices.find((d) => d.id === conexionVisible) ?? null,
    [devices, conexionVisible],
  );
  const selectedDeviceLive = selectedDevice
    ? liveProviderIds.has(selectedDevice.id) ||
      liveDeviceNames.has(selectedDevice.name)
    : false;

  const aprobacionesVisibles = useMemo<Record<string, ApprovalRequest>>(
    () => ({ ...standaloneApprovals, ...approvals }),
    [standaloneApprovals, approvals],
  );

  const aprobaciones = useMemo<AprobacionesChat>(
    () => ({
      approvals: aprobacionesVisibles,
      resolvingApprovals,
      canApprove,
      approveTool,
      rejectTool,
      terminalOpenRequests,
      openTerminalRequest,
      resolveTerminalOpenLocal,
    }),
    [
      aprobacionesVisibles,
      resolvingApprovals,
      canApprove,
      approveTool,
      rejectTool,
      terminalOpenRequests,
      openTerminalRequest,
      resolveTerminalOpenLocal,
    ],
  );

  // Una aprobación ya pintada en un ToolCard no se pinta también como tarjeta suelta.
  const idsToolEnHilo = useMemo(() => {
    const ids = new Set<string>();
    for (const tool of toolsInFlight) ids.add(tool.id);
    for (const segment of streamSegments) {
      if (segment.kind === "tool") ids.add(segment.tool.id);
    }
    for (const mensaje of messages) {
      for (const tool of mensaje.toolCalls ?? []) ids.add(tool.id);
      for (const segment of mensaje.segments ?? []) {
        if (segment.kind === "tool") ids.add(segment.tool.id);
      }
    }
    return ids;
  }, [toolsInFlight, streamSegments, messages]);

  const aprobacionesSueltas = useMemo(
    () =>
      Object.values(standaloneApprovals)
        .filter(
          (approval) =>
            approval.status === "pending" &&
            !idsToolEnHilo.has(approval.toolCallId),
        )
        .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "")),
    [standaloneApprovals, idsToolEnHilo],
  );

  const defaultName = models.find((m) => m.id === defaultModelId)?.name;
  const modeloEtiqueta = modeloVisible
    ? (models.find((m) => m.id === modeloVisible)?.name ??
      t.chat.main.modelFallback)
    : (defaultName ?? t.chat.main.modelDefault);
  const conexionEtiqueta = selectedDevice
    ? `${selectedDeviceLive ? "● " : ""}${selectedDevice.name}`
    : t.chat.main.general;

  const isPanel = variant === "panel";

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const showStreaming = isStreaming && streamingChatId === activeChatId;

  const progressMeta = agentProgress
    ? (AGENT_PROGRESS_META[agentProgress.phase] ?? null)
    : null;
  const ProgressIcon = progressMeta?.icon;

  const progressLabel = agentProgress
    ? agentProgress.phase === "unknown" && agentProgress.phaseRaw
      ? interp(t.chat.main.phase, { phase: agentProgress.phaseRaw })
      : progressLabels[agentProgress.phase]
    : undefined;

  const handleCopy = useCallback((msgId: string, text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedId(msgId);
        setTimeout(() => setCopiedId(null), 1500);
      })
      .catch(() => undefined);
  }, []);

  const showEmptyState =
    mounted && messages.length === 0 && !showStreaming;

  const aprobacionesSueltasSection =
    aprobacionesSueltas.length > 0 ? (
      <section
        aria-label={interp(t.chat.standaloneApprovals.title, {
          count: aprobacionesSueltas.length,
        })}
        className="flex w-full flex-col items-start gap-2"
      >
        <h2 className="eyebrow text-warning">
          {interp(t.chat.standaloneApprovals.title, {
            count: aprobacionesSueltas.length,
          })}
        </h2>
        {aprobacionesSueltas.map((approval) => (
          <StandaloneApprovalCard
            key={approval.approvalId}
            approval={approval}
            canApprove={canApprove}
            resolving={resolvingApprovals[approval.toolCallId] === true}
            onApprove={() => void approveTool(approval.toolCallId)}
            onReject={() => void rejectTool(approval.toolCallId)}
          />
        ))}
      </section>
    ) : null;

  const estadoVacio = (
    <div className="@container flex flex-1 flex-col items-center justify-center gap-6 text-center">
      <div className="flex w-full flex-col items-center gap-3 text-center">
        <span className="grid size-11 place-items-center rounded-xl border border-info/20 bg-info/10 text-info">
          <Network className="size-5" />
        </span>
        <h1 className="text-[20px] font-semibold text-foreground">
          {t.chat.main.emptyTitle}
        </h1>
        <p className="max-w-[34rem] text-[15px] leading-relaxed text-muted-foreground">
          {t.chat.main.emptyDescription}
        </p>
      </div>
      <div className="flex w-full max-w-2xl flex-col gap-3">
        <div className="grid grid-cols-1 gap-2 @min-[384px]:grid-cols-2">
          {suggestions.map(({ icon: Icon, title, desc, prompt }) => (
            <button
              key={title}
              type="button"
              onClick={() => void sendMessage(prompt)}
              className="group flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors duration-150 hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="mt-0.5 flex shrink-0 items-center justify-center text-muted-foreground transition-colors group-hover:text-primary">
                <Icon className="size-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-[12.5px] font-medium text-foreground">
                  {title}
                </span>
                <span className="mt-0.5 block text-[11.5px] text-muted-foreground">
                  {desc}
                </span>
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
          <span className="eyebrow">{t.chat.main.moreIdeas}</span>
          {moreIdeas.map(({ label, prompt }) => (
            <button
              key={label}
              type="button"
              onClick={() => void sendMessage(prompt)}
              className="inline-flex h-8 cursor-pointer items-center rounded-full border border-border px-3 text-xs text-muted-foreground transition-colors duration-150 hover:border-border hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <TooltipProvider>
      <div
        className={cn(
          "flex h-full w-full min-h-0 overflow-hidden bg-background",
          !isPanel && "panel",
        )}
      >
        {!isPanel && (
          <aside
            className={cn(
              "hidden shrink-0 flex-col overflow-hidden border-r border-border bg-card transition-all duration-300 ease-in-out md:flex",
              isCollapsed
                ? "w-0 opacity-0 border-r-0"
                : "w-[272px] opacity-100",
            )}
          >
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
              <span className="eyebrow">
                {interp(t.chat.main.history, { count: chats.length })}
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    id="btn-collapse-sidebar"
                    variant="ghost"
                    size="icon"
                    aria-label={t.chat.main.collapseHistory}
                    className="size-8 text-muted-foreground hover:text-foreground"
                    onClick={() => setIsCollapsed(true)}
                  >
                    <PanelLeftClose className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.chat.main.collapseHistory}</TooltipContent>
              </Tooltip>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              <SidebarChatHistory mostrarCabecera={false} />
            </div>
          </aside>
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-background/80 px-2 backdrop-blur-md sm:gap-1.5 sm:px-3">
            {!isPanel && isCollapsed && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    id="btn-expand-sidebar"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t.chat.main.showHistory}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={() => setIsCollapsed(false)}
                  >
                    <PanelLeftOpen className="size-[1.125rem]" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t.chat.main.showHistory}</TooltipContent>
              </Tooltip>
            )}

            <Button
              id="btn-mobile-history"
              variant="ghost"
              size="icon-sm"
              aria-label={t.chat.main.conversationHistory}
              className={cn(
                "shrink-0 text-muted-foreground hover:text-foreground",
                !isPanel && "md:hidden",
              )}
              onClick={() => setMobileHistoryOpen(true)}
            >
              <History className="size-[1.125rem]" />
            </Button>

            <p
              className={cn(
                "min-w-0 flex-1 truncate font-semibold tracking-[-0.005em] text-foreground",
                isPanel ? "text-[13.5px]" : "text-[15px]",
              )}
            >
              {activeChat?.title ?? t.chat.main.newConversation}
            </p>

            <ChatContextMeter
              usage={usage}
              images={imagenesDelContexto(messages)}
              isStreaming={showStreaming}
              compact={isPanel}
              className="shrink-0"
            />

            <Tooltip>
              <TooltipTrigger asChild>
                <label
                  className={cn(
                    "flex h-8 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-full border px-2 pl-2.5 transition-colors",
                    modoAutonomoVisible
                      ? // ? "border-warning/40 bg-warning/10 text-warning"
                        "border-border text-muted-foreground"
                      : "border-border bg-transparent text-muted-foreground hover:bg-muted/60",
                  )}
                >
                  {!isPanel &&
                    (modoAutonomoVisible ? (
                      <Zap className="size-3.5 shrink-0" />
                    ) : (
                      <Lock className="size-3.5 shrink-0" />
                    ))}
                  <span
                    className={cn(
                      "font-mono text-[10.5px] font-semibold uppercase tracking-[0.09em]",
                      isPanel ? "hidden" : "hidden sm:inline",
                    )}
                  >
                    {t.chat.main.autonomousMode}
                  </span>
                  <span className="flex items-center">
                    <Switch
                      checked={modoAutonomoVisible}
                      onCheckedChange={(enabled) => {
                        void seleccionarModoAutonomo(enabled);
                      }}
                      disabled={!canApprove}
                      aria-label={`${t.chat.main.autonomousAria}. ${t.chat.main.autonomousLiveHint}`}
                      className="h-8 w-14 [&>span]:h-6 [&>span]:w-6 [&[aria-checked=true]>span]:translate-x-6"
                    />
                  </span>
                </label>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-64 text-center">
                {canApprove ? (
                  <>
                    <span className="block">{t.chat.main.autonomousOn}</span>
                    <span className="block text-muted-foreground">
                      {t.chat.main.autonomousLiveHint}
                    </span>
                  </>
                ) : (
                  t.chat.main.autonomousOff
                )}
              </TooltipContent>
            </Tooltip>

            {!isPanel && (
              <span className="hidden size-6 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10.5px] font-semibold text-muted-foreground sm:flex">
                <User className="size-3.5" />
              </span>
            )}
          </header>

          {showEmptyState ? (
            <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto flex min-h-full w-full max-w-[52rem] flex-col gap-6 px-4 py-6 sm:px-6">
                {aprobacionesSueltasSection}
                {estadoVacio}
              </div>
            </div>
          ) : (
            <Conversation className="flex-1 min-h-0 custom-scrollbar">
              <ConversationContent
                className={cn(
                  "mx-auto w-full max-w-[96rem] gap-6",
                  isPanel ? "px-4 py-6" : "px-4 py-6 sm:px-6 xl:px-8",
                )}
              >
                {aprobacionesSueltasSection}
                {!mounted ? null : (
                  <>
                    {messages.map((m) =>
                    m.role === "user" ? (
                      <Message
                        key={m.id}
                        from="user"
                        className="ml-auto items-end"
                      >
                        <div className="flex w-full flex-col items-end gap-1.5">
                          <AttachmentsRow
                            attachments={m.attachments}
                            role="user"
                          />
                          <div className="max-w-[min(80%,56rem)] rounded-2xl rounded-br-sm border border-border bg-card px-3.5 py-2.5 text-[14px] leading-[1.6] break-words whitespace-pre-wrap text-foreground">
                            {m.content}
                          </div>
                          <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                            <BotonCopiarPregunta
                              copied={copiedId === m.id}
                              onCopy={() => handleCopy(m.id, m.content)}
                            />
                            <span>{formatoHora(m.createdAt, locale)}</span>
                            <Avatar role="user" />
                          </div>
                        </div>
                      </Message>
                    ) : (
                      <Message
                        key={m.id}
                        from="assistant"
                        className="max-w-full"
                      >
                        <div className="flex items-start gap-3">
                          <Avatar role="assistant" />
                          <div className="min-w-0 flex-1 flex flex-col items-start gap-3">
                            <AttachmentsRow
                              attachments={m.attachments}
                              role="assistant"
                            />
                            <div className="w-full min-w-0 text-[14px] leading-[1.72] text-foreground">
                              <AssistantSegments
                                message={m}
                                copiedId={copiedId}
                                onCopy={handleCopy}
                                chat={aprobaciones}
                                respondidas={respondidasPorMensaje.get(m.id)}
                                showStreaming={showStreaming}
                                elegirOpcionPlan={elegirOpcionPlan}
                                escribirRespuestaPropia={
                                  escribirRespuestaPropia
                                }
                              />
                            </div>
                            {(textoVisibleDelMensaje(m) || !m.turnoCorte) && (
                              <div className="flex flex-wrap items-center gap-2">
                                {textoVisibleDelMensaje(m) && (
                                  <BotonCopiarRespuesta
                                    copied={copiedId === m.id}
                                    onCopy={() =>
                                      handleCopy(
                                        m.id,
                                        textoVisibleDelMensaje(m),
                                      )
                                    }
                                  />
                                )}
                                {!m.turnoCorte && (
                                  <BotonReintentarRespuesta
                                    disabled={isStreaming}
                                    onRetry={() => reintentarTras(m.id)}
                                  />
                                )}
                              </div>
                            )}
                            {m.turnoCorte && (
                              <TurnoCorteBar
                                motivo={m.turnoCorte}
                                reintentando={isStreaming}
                                {...(esReintentable(m.turnoCorte)
                                  ? {
                                      onReintentar: () => reintentarTurno(m.id),
                                    }
                                  : {})}
                              />
                            )}
                          </div>
                        </div>
                      </Message>
                    ),
                  )}

                  {showStreaming && (
                    <Message from="assistant" className="max-w-full text-xs">
                      <div className="flex items-start gap-3">
                        <Avatar role="assistant" />
                        <div className="min-w-0 flex-1 flex flex-col items-start gap-3">
                          {handoff && (
                            <Badge
                              variant="outline"
                              className="gap-1.5 border-primary/30 bg-primary/5 text-[10px] font-mono uppercase tracking-wider text-primary animate-pulse"
                            >
                              <ArrowRightLeft className="size-3 shrink-0" />
                              {interp(t.chat.main.delegating, {
                                agent:
                                  handoff.to === "general"
                                    ? t.chat.main.handoff.general
                                    : (HANDOFF_LABELS[handoff.to] ??
                                      handoff.to),
                              })}
                            </Badge>
                          )}

                          {reasoningText && (
                            <Reasoning
                              isStreaming={showStreaming && !streamingText}
                              defaultOpen={false}
                              className="mb-0 w-full"
                            >
                              <ReasoningTrigger
                                className="w-auto text-[12.5px] text-muted-foreground hover:text-foreground"
                                getThinkingMessage={(streaming) =>
                                  streaming ? (
                                    <Shimmer duration={1}>
                                      {t.chat.main.reasoning}
                                    </Shimmer>
                                  ) : (
                                    <span>{t.chat.main.reasoning}</span>
                                  )
                                }
                              />
                              <ReasoningContent className="mt-2">
                                {reasoningText}
                              </ReasoningContent>
                            </Reasoning>
                          )}

                          <PlanTodos
                            todos={planTodos}
                            isStreaming={showStreaming}
                            className="border-border bg-card"
                          />

                          {opcionesPlan && (
                            <PlanOpciones
                              opciones={opcionesPlan}
                              respondidas={respondidasPlanVivo}
                              disabled={showStreaming}
                              onElegir={elegirOpcionPlan}
                              onEscribirPropia={escribirRespuestaPropia}
                            />
                          )}

                          <SkillBadge skill={skillLoading} />

                          <McpBadge servers={mcpServers} />

                          <SubagentChip subagents={subagents} />

                          <RagSourcesCard rag={ragSources} />

                          <AdminActionCard actions={adminActions} />

                          {ProgressIcon && progressMeta && agentProgress && (
                            <Badge
                              variant="outline"
                              className={cn(
                                "gap-1.5 text-[10px] font-mono uppercase tracking-wider",
                                progressMeta.tone,
                              )}
                            >
                              <ProgressIcon
                                className={cn(
                                  "size-3 shrink-0",
                                  progressMeta.spinner && "animate-spin",
                                )}
                              />
                              {progressLabel}
                              {agentProgress.detail
                                ? ` · ${agentProgress.detail}`
                                : ""}
                            </Badge>
                          )}

                          {streamSegments.length > 0 ? (
                            streamSegments.map((segment, idx) =>
                              segment.kind === "tool" ? (
                                <div
                                  key={`seg-tool-${segment.tool.id}`}
                                  className="my-1 w-full"
                                >
                                  <ToolCardBound
                                    tool={segment.tool}
                                    chat={aprobaciones}
                                  />
                                </div>
                              ) : segment.kind === "plan" ? (
                                <PlanTodos
                                  key={`seg-plan-${idx}`}
                                  todos={segment.todos}
                                  isStreaming={showStreaming}
                                  className="border-border bg-card"
                                />
                              ) : segment.kind === "opciones" ? (
                                <PlanOpciones
                                  key={`seg-opciones-${idx}`}
                                  opciones={segment.opciones}
                                  respondidas={respondidasPlanVivo}
                                  disabled={showStreaming}
                                  onElegir={elegirOpcionPlan}
                                  onEscribirPropia={escribirRespuestaPropia}
                                />
                              ) : segment.kind === "report" ? (
                                <div
                                  key={`seg-report-${idx}`}
                                  className="my-1 w-full"
                                >
                                  <ReportCard report={segment.report} />
                                </div>
                              ) : segment.text.trim() ? (
                                <div
                                  key={`seg-text-${idx}`}
                                  className="w-full min-w-0 text-[14px] leading-[1.72] text-foreground"
                                >
                                  <div className="prose-cisco relative">
                                    <MessageResponse>
                                      {segment.text}
                                    </MessageResponse>

                                    {idx === streamSegments.length - 1 && (
                                      <span className="ml-0.5 inline-block h-4 w-[2px] animate-pulse rounded bg-primary align-middle" />
                                    )}
                                  </div>
                                </div>
                              ) : null,
                            )
                          ) : (
                            <div className="w-full min-w-0 text-[14px] leading-[1.72]">
                              <Shimmer as="span" className="text-sm">
                                {toolsInFlight.some(
                                  (t) => t.status === "running",
                                )
                                  ? t.chat.main.executingTools
                                  : t.chat.main.thinking}
                              </Shimmer>
                            </div>
                          )}

                          {textoVisibleDelStream(
                            streamSegments,
                            streamingText,
                          ) && (
                            <BotonCopiarRespuesta
                              copied={copiedId === `stream-${activeChatId}`}
                              onCopy={() =>
                                handleCopy(
                                  `stream-${activeChatId}`,
                                  textoVisibleDelStream(
                                    streamSegments,
                                    streamingText,
                                  ),
                                )
                              }
                            />
                          )}
                        </div>
                      </div>
                    </Message>
                  )}
                  </>
                )}
              </ConversationContent>
              <ConversationScrollButton />
            </Conversation>
          )}

          <footer id="chat-composer" className="shrink-0">
            <ChatInputComponent compact={isPanel}>
              <Select
                value={modeloVisible ?? "default"}
                onValueChange={(v) =>
                  setModelProviderId(v === "default" ? null : v)
                }
              >
                <SelectTrigger
                  id="select-model"
                  aria-label={t.chat.main.modelLabel}
                  title={modeloEtiqueta}
                  className="h-8 w-auto min-w-0 flex-1 basis-[104px] max-w-[190px] justify-between gap-1.5 text-[11px] font-mono cursor-pointer focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Sparkles className="size-3 text-primary shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    <SelectValue>{modeloEtiqueta}</SelectValue>
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem
                    value="default"
                    className="font-mono text-xs cursor-pointer"
                  >
                    {t.chat.main.modelDefault}
                    {defaultName ? ` · ${defaultName}` : ""}
                  </SelectItem>
                  {models.map((m) => (
                    <SelectItem
                      key={m.id}
                      value={m.id}
                      className="font-mono text-xs cursor-pointer"
                    >
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={conexionVisible ?? "none"}
                onValueChange={(v) =>
                  setSelectedConnectionId(v === "none" ? null : v)
                }
              >
                <SelectTrigger
                  id="select-connection"
                  aria-label={t.chat.main.connectionLabel}
                  title={conexionEtiqueta}
                  className="h-8 w-auto min-w-0 flex-1 basis-[104px] max-w-[190px] justify-between gap-1.5 text-[11px] font-mono cursor-pointer focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <PlugZap className="size-3 text-muted-foreground shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left">
                    <SelectValue>{conexionEtiqueta}</SelectValue>
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem
                    value="none"
                    className="font-mono text-xs cursor-pointer"
                  >
                    {t.chat.main.general}
                  </SelectItem>
                  {grouped.map((group) => (
                    <SelectGroup key={group.protocol}>
                      <SelectLabel>{group.protocol}</SelectLabel>
                      {group.items.map((device) => (
                        <SelectItem
                          key={device.id}
                          value={device.id}
                          className="font-mono text-xs cursor-pointer"
                        >
                          {liveProviderIds.has(device.id) ||
                          liveDeviceNames.has(device.name)
                            ? "● "
                            : ""}
                          {device.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </ChatInputComponent>
          </footer>
        </main>

        <Dialog open={mobileHistoryOpen} onOpenChange={setMobileHistoryOpen}>
          <DialogContent className="p-0 h-[78dvh] max-w-sm w-[calc(100vw-2rem)] overflow-hidden flex flex-col">
            <DialogTitle className="sr-only">
              {t.chat.main.conversationHistory}
            </DialogTitle>
            <div className="flex-1 min-h-0 overflow-hidden">
              <SidebarChatHistory
                onNavegar={() => setMobileHistoryOpen(false)}
              />
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
