import { prismaClient } from "@/prisma/lib/PrismaClient";
import { requestContext } from "@/utils/RequestContext";
import { Logger } from "@/utils/Logger";
import { terminalSessionHub, buildTerminalFingerprint } from "@/sockets/TerminalSessionHub";
import { classifyCommands } from "@/agent/security/CommandClassifier";
import { resolveVendorForConsole } from "@/agent/terminal/vendorResolver";
import { getToolPolicy, type ToolPolicyEntry } from "@/agent/security/ToolPolicy";
import { approvalBroker, type ApprovalDecision } from "@/agent/approval/ApprovalBroker";
import { redactarEntradaTool } from "./redact";

export const APPROVAL_MESSAGE_PREFIXES = {
  rejected: "[APROBACION_RECHAZADA]",
  expired: "[APROBACION_EXPIRADA]",
  roleBlocked: "[BLOQUEADO_ROL]",
  sessionProtected: "[SESION_PROTEGIDA]",
} as const;

const CLI_DIRECT_CONNECTION_TOOLS = new Set(["send_command", "configure_device"]);

const rejectionsByTool = new Map<string, number>();

export function resetApprovalAttempts(chatId?: string): void {
  if (!chatId) {
    rejectionsByTool.clear();
    return;
  }
  const prefix = `${chatId}:`;
  for (const key of rejectionsByTool.keys()) {
    if (key.startsWith(prefix)) rejectionsByTool.delete(key);
  }
}

interface DeviceInfo {
  deviceName: string | null;
  protocol: string | null;
  fingerprint: string | null;
}

async function resolveDeviceInfo(providerId: string | null): Promise<DeviceInfo> {
  if (!providerId) return { deviceName: null, protocol: null, fingerprint: null };
  try {
    const device = await prismaClient.deviceProviders.findUnique({
      where: { id: providerId },
      select: {
        name: true,
        protocol: true,
        host: true,
        port: true,
        serialPort: true,
        serialBaudrate: true,
      },
    });
    return {
      deviceName: device?.name ?? null,
      protocol: device?.protocol ?? null,
      fingerprint: buildTerminalFingerprint({
        protocol: device?.protocol ?? null,
        host: device?.host || "localhost",
        port: device?.port ?? null,
        serialPort: device?.serialPort ?? null,
        baudRate: device?.serialBaudrate ?? null,
      }),
    };
  } catch (error) {
    Logger.warning({
      message: "[APPROVAL] No se pudo resolver el proveedor del dispositivo",
      data: { providerId, error },
    });
    return { deviceName: null, protocol: null, fingerprint: null };
  }
}

function splitCommandLines(value: string): string[] {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function extractCommands(
  policy: ToolPolicyEntry,
  args: Record<string, unknown>,
): string[] {
  if (!policy.commandsField) return [];
  const raw = args[policy.commandsField];
  if (typeof raw === "string") return splitCommandLines(raw);
  if (Array.isArray(raw)) {
    return raw
      .filter((value): value is string => typeof value === "string")
      .flatMap((value) => splitCommandLines(value));
  }
  return [];
}

function describeArgs(args?: Record<string, unknown>): string {
  if (!args) return "";
  const keys = [
    "name",
    "id",
    "title",
    "protocol",
    "typeDevice",
    "host",
    "port",
    "serialPort",
    "systemPrompt",
    "deviceName",
    "deviceModel",
    "model",
    "module",
    "type",
    "algorithm",
  ];
  const parts: string[] = [];
  for (const key of keys) {
    const value = args[key];
    if (value === undefined || value === null || value === "") continue;
    const text = String(value);
    parts.push(`${key}=«${text.length > 60 ? `${text.slice(0, 60)}…` : text}»`);
  }
  return parts.length > 0 ? `: ${parts.join(", ")}` : "";
}

function textoDeArg(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key];
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

/**
 * Resumen legible de la tarjeta de aprobación. Los tools de simulación/topología llevan
 * argumentos concretos (deviceName, deviceModel, module…) para que dos llamadas distintas
 * no generen tarjetas idénticas. Exportado para probar el contrato sin abrir un turno.
 */
export function buildSummary(
  toolName: string,
  policy: ToolPolicyEntry,
  commands: string[],
  deviceName: string | null,
  args?: Record<string, unknown>,
): string {
  const target = deviceName ? `«${deviceName}»` : "el dispositivo seleccionado";
  if (policy.kind === "mcp") {
    // Una tool de terceros no tiene objetivo de red que mostrar: el resumen útil son sus
    // propios argumentos, acotados para que la tarjeta no se llene de JSON.
    const crudo = JSON.stringify(redactarEntradaTool(args ?? {}));
    const detalle = crudo === "{}" ? "" : `: ${crudo.length > 120 ? `${crudo.slice(0, 120)}…` : crudo}`;
    return `${policy.label}${detalle}`;
  }
  if (policy.kind === "cli") {
    const preview = commands.slice(0, 3).join(" ; ");
    const suffix = commands.length > 3 ? " …" : "";
    return `${policy.label}: ejecutar ${commands.length} comando(s) de configuración en ${target} → ${preview}${suffix}`;
  }
  if (policy.kind === "internal") return `${policy.label}${describeArgs(args)}`;
  if (policy.commandsField && commands.length > 0) {
    // El usuario debe ver el objetivo y un preview antes de aprobar: los comandos crudos
    // llegan en `commands`, pero el resumen necesita el lab/nodo y no 40 líneas de texto.
    const laboratorio = textoDeArg(args, "name");
    const nodo = textoDeArg(args, "node");
    const objetivo =
      [laboratorio, nodo].filter(Boolean).join("/") || (deviceName ?? "el dispositivo seleccionado");
    const preview = commands.slice(0, 3).join(" ; ");
    const suffix = commands.length > 3 ? ` … (+${commands.length - 3})` : "";
    return `${policy.label}: ${commands.length} comando(s) en «${objetivo}» → ${preview}${suffix}`;
  }

  const nombreArg = textoDeArg(args, "deviceName") || textoDeArg(args, "name");
  if (toolName === "addDevice") {
    const modelo = textoDeArg(args, "deviceModel") || textoDeArg(args, "model");
    if (nombreArg) return modelo ? `${policy.label}: ${nombreArg} (${modelo})` : `${policy.label}: ${nombreArg}`;
  }
  if (toolName === "addModule") {
    const modulo = textoDeArg(args, "module") || textoDeArg(args, "model");
    const piezas = [nombreArg, modulo].filter(Boolean);
    if (piezas.length > 0) return `${policy.label}: ${piezas.join(" · ")}`;
  }

  const detalle = describeArgs(args);
  return detalle ? `${policy.label} en ${target}${detalle}` : `${policy.label} en ${target}`;
}

function emitTerminalCommand(
  toolCallId: string,
  toolName: string,
  commands: string[],
  device: DeviceInfo,
  providerId: string | null,
): void {
  const ctx = requestContext.getStore();
  if (!ctx?.approvalChannel || commands.length === 0) return;
  const routed = providerId
    ? terminalSessionHub.hasMatch(ctx.id, providerId, device.fingerprint)
    : (() => {
        const snapshot = ctx.terminalSessionId
          ? terminalSessionHub.getSnapshotForUser(ctx.id, ctx.terminalSessionId)
          : terminalSessionHub.getActiveSnapshot(ctx.id);
        return Boolean(snapshot?.alive);
      })();
  ctx.approvalChannel.emit("terminal_command", {
    toolCallId,
    name: toolName,
    deviceName: device.deviceName,
    protocol: device.protocol,
    commands,
    routed,
  });
}

function emitAgentProgress(
  toolCallId: string,
  toolName: string,
  commands: string[],
): void {
  const ctx = requestContext.getStore();
  if (!ctx?.approvalChannel || commands.length === 0) return;
  ctx.approvalChannel.emit("agent_progress", {
    phase: "sending",
    toolCallId,
    name: toolName,
    detail: commands.slice(0, 2).join(" ; "),
  });
}

function blockedText(prefix: string, policy: ToolPolicyEntry, attempts: number): string {
  const action = `«${policy.label}»`;
  if (prefix === APPROVAL_MESSAGE_PREFIXES.roleBlocked) {
    return `${prefix} Tu rol (USER) no puede ejecutar acciones de configuración (${action}). Explica al usuario que necesita rol STAFF o ADMIN y no intentes ejecutarla por otra vía.`;
  }
  if (prefix === APPROVAL_MESSAGE_PREFIXES.expired) {
    const base = `${prefix} La solicitud de aprobación de ${action} expiró sin respuesta del usuario.`;
    return attempts >= 2
      ? `${base} Se acumulan ${attempts} intentos bloqueados: DETENTE, no vuelvas a llamar esta herramienta y pide al usuario que confirme manualmente si desea ejecutarla.`
      : `${base} No reintentes automáticamente: informa al usuario y espera su confirmación.`;
  }
  const base = `${prefix} El usuario rechazó la ejecución de ${action}.`;
  return attempts >= 2
    ? `${base} Se acumulan ${attempts} rechazos: DETENTE por completo, no vuelvas a intentar esta acción ni variantes. Responde al usuario con el motivo del bloqueo.`
    : `${base} No insistas ni busques alternativas: informa al usuario que la acción fue cancelada y espera nuevas instrucciones.`;
}

export async function withApproval(
  toolName: string,
  input: Record<string, unknown>,
  toolCallId: string,
  run: () => Promise<unknown>,
  policies?: Record<string, ToolPolicyEntry>,
): Promise<unknown> {
  const ctx = requestContext.getStore();
  const policy = policies?.[toolName] ?? getToolPolicy(toolName);
  const commands = extractCommands(policy, input);
  const providerId = typeof input.providerId === "string" ? input.providerId : null;
  const isMutating = policy.access !== "readonly" && policy.kind !== "internal";

  const snapshot = ctx?.id
    ? ctx.terminalSessionId
      ? terminalSessionHub.getSnapshotForUser(ctx.id, ctx.terminalSessionId)
      : terminalSessionHub.getActiveSnapshot(ctx.id)
    : null;
  const prompt = snapshot?.prompt ?? null;
  const profile =
    commands.length > 0
      ? await resolveVendorForConsole({
          providerId: snapshot?.providerId ?? ctx?.connectionProviderId ?? null,
          prompt,
        })
      : undefined;
  const classification =
    commands.length > 0 ? classifyCommands(commands, prompt, profile) : null;
  const dangerous = Boolean(classification?.dangerousCommands.length);
  // `risk: dangerous` en la policy cubre las tools destructivas SIN comandos que
  // clasificar (borrados internos: conexión, cronjob, skill, workspace...).
  const riesgoPeligroso = dangerous || policy.risk === "dangerous";

  // Modo autónomo EN VIVO: el flag del turno (compatibilidad) o el estado del broker del
  // chat, que el endpoint POST /:id/autonomous actualiza en tiempo real. Solo ADMIN/STAFF:
  // un USER nunca auto-aprueba, aunque el broker tenga el chat marcado como autónomo.
  const rolConAcciones = ctx?.role === "ADMIN" || ctx?.role === "STAFF";
  const autonomo =
    rolConAcciones &&
    (ctx?.autonomous === true ||
      (ctx?.approvalChannel
        ? approvalBroker.isAutonomous(ctx.approvalChannel.chatId)
        : false));

  if (!toolCallId && isMutating) {
    return `${APPROVAL_MESSAGE_PREFIXES.rejected} No se pudo identificar la llamada a la herramienta; vuelve a intentarlo.`;
  }

  if (ctx?.connectionProviderId && CLI_DIRECT_CONNECTION_TOOLS.has(toolName)) {
    const match = terminalSessionHub.findMatch(
      ctx.id,
      ctx.connectionProviderId,
      ctx.connectionFingerprint ?? null,
    );
    if (!match) {
      const message = `La conexión seleccionada «${ctx.connectionName ?? ctx.connectionProviderId}» no tiene una consola abierta. Para ejecutar comandos usa la tool de conexión directa del protocolo (executeSshCommands / executeTelnetCommands / sendSerialCommand) con su providerId; pide al usuario abrir la consola solo para trabajo interactivo (send_command/configure_device/diálogos).`;
      ctx.approvalChannel?.emit("agent_progress", {
        phase: "terminal_required",
        detail: message,
      });
      return JSON.stringify({
        success: false,
        code: "TERMINAL_REQUIRED",
        message,
        suggestedProviderId: ctx.connectionProviderId,
      });
    }
  }

  if (ctx?.role === "USER" && policy.access === "mutating") {
    return blockedText(APPROVAL_MESSAGE_PREFIXES.roleBlocked, policy, 0);
  }

  if (
    policy.kind === "cli" &&
    classification !== null &&
    commands.length > 0 &&
    !dangerous &&
    classification.sessionCommands.length === commands.length
  ) {
    return `${APPROVAL_MESSAGE_PREFIXES.sessionProtected} Los comandos de cierre de sesión (exit/logout/quit/disconnect/close) están bloqueados en el prompt raíz: cerrarían la consola interactiva del usuario. Usa exit/quit solo dentro de un sub-modo de configuración (prompt de configuración anidado del equipo; en Cisco termina en ')#').`;
  }

  // El riesgo `dangerous` sin canal se evalúa **antes** del atajo de `readonly`/`autoApprove`:
  // si no, una tool destructiva con `readOnlyHint` (o `autoApprove`) se ejecutaría sin
  // usuario delante. Es el bloqueo de cron y no puede quedar detrás de ningún atajo.
  if (riesgoPeligroso && !ctx?.approvalChannel) {
    Logger.warning({
      message: "[APPROVAL] Comando destructivo bloqueado sin canal de aprobación",
      data: { toolName, toolCallId, userId: ctx?.id ?? null, providerId, commands },
    });
    return `${APPROVAL_MESSAGE_PREFIXES.rejected} Comando destructivo bloqueado fuera de una sesión interactiva: no hay un usuario que pueda aprobarlo. No reintentes esta acción; informa del bloqueo.`;
  }

  if (
    policy.access === "readonly" ||
    policy.autoApprove === true ||
    (policy.kind === "internal" && policy.access !== "mutating")
  ) {
    if (policy.kind === "cli") {
      const device = await resolveDeviceInfo(providerId);
      emitTerminalCommand(toolCallId, toolName, commands, device, providerId);
      emitAgentProgress(toolCallId, toolName, commands);
    }
    return run();
  }

  if (policy.kind === "cli" && classification?.level === "readonly") {
    const device = await resolveDeviceInfo(providerId);
    emitTerminalCommand(toolCallId, toolName, commands, device, providerId);
    emitAgentProgress(toolCallId, toolName, commands);
    return run();
  }

  if (autonomo && !riesgoPeligroso) {
    const device = await resolveDeviceInfo(providerId);
    emitTerminalCommand(toolCallId, toolName, commands, device, providerId);
    if (policy.kind === "cli") emitAgentProgress(toolCallId, toolName, commands);
    Logger.info({
      message: "[APPROVAL] Acción mutante auto-aprobada (modo autónomo)",
      data: { toolName, toolCallId, providerId, commands },
    });
    return run();
  }

  if (!ctx?.approvalChannel) {
    const device = await resolveDeviceInfo(providerId);
    emitTerminalCommand(toolCallId, toolName, commands, device, providerId);
    Logger.warning({
      message: "[APPROVAL] Herramienta mutante auto-aprobada sin canal de aprobación",
      data: { toolName, toolCallId, userId: ctx?.id ?? null, providerId, commands },
    });
    return run();
  }

  const device = await resolveDeviceInfo(providerId);
  const summary = buildSummary(toolName, policy, commands, device.deviceName, input);
  const rejectionKey = `${ctx.approvalChannel.chatId}:${toolName}`;

  if ((rejectionsByTool.get(rejectionKey) ?? 0) >= 2) {
    return `${APPROVAL_MESSAGE_PREFIXES.rejected} Se alcanzó el límite de intentos bloqueados para esta acción; no insistas y explica al usuario.`;
  }

  let approvalId = "";
  const abortSignal = ctx.abortSignal;
  const cancelarPorAborto = () => {
    if (approvalId) {
      void approvalBroker.resolve(approvalId, "rejected", { id: ctx.id });
    }
  };
  if (abortSignal) {
    if (!abortSignal.aborted) {
      abortSignal.addEventListener("abort", cancelarPorAborto, { once: true });
    }
  }

  const decision: ApprovalDecision = await approvalBroker.request(
    {
      chatId: ctx.approvalChannel.chatId,
      userId: ctx.id,
      toolCallId,
      toolName,
      toolLabel: policy.label,
      risk: riesgoPeligroso ? "dangerous" : "config",
      commands,
      deviceName: device.deviceName,
      providerId,
      summary,
    },
    {
      onPending: (pending) => {
        approvalId = pending.approvalId;
        if (abortSignal?.aborted) {
          cancelarPorAborto();
          return;
        }
        ctx.approvalChannel?.emit("tool_approval_required", {
          approvalId: pending.approvalId,
          toolCallId,
          name: toolName,
          toolLabel: policy.label,
          level: "config",
          commands: pending.commands,
          deviceName: pending.deviceName,
          providerId,
          summary: pending.summary,
          expiresAt: new Date(pending.expiresAt).toISOString(),
          risk: riesgoPeligroso ? "dangerous" : "config",
        });
      },
    },
  );

  abortSignal?.removeEventListener("abort", cancelarPorAborto);

  if (decision !== "approved") {
    const attempts = (rejectionsByTool.get(rejectionKey) ?? 0) + 1;
    rejectionsByTool.set(rejectionKey, attempts);
    ctx.approvalChannel.emit("tool_approval_resolved", {
      approvalId,
      toolCallId,
      decision,
    });
    const prefix =
      decision === "rejected"
        ? APPROVAL_MESSAGE_PREFIXES.rejected
        : APPROVAL_MESSAGE_PREFIXES.expired;
    return blockedText(prefix, policy, attempts);
  }

  rejectionsByTool.delete(rejectionKey);
  ctx.approvalChannel.emit("tool_approval_resolved", {
    approvalId,
    toolCallId,
    decision,
  });
  emitTerminalCommand(toolCallId, toolName, commands, device, providerId);
  if (policy.kind === "cli") emitAgentProgress(toolCallId, toolName, commands);
  return run();
}
