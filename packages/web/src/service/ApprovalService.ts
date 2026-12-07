import type { ApprovalDecision, ApprovalRequest } from "@/hooks/useCiscoChat";

interface EnvelopeAprobaciones {
  success?: boolean;
  data?: { approvals?: unknown } | null;
}

function cadena(valor: unknown): string | null {
  return typeof valor === "string" && valor.length > 0 ? valor : null;
}

/** Contrato de `GET /api/chats/:id/approvals`: solo pendientes. Silencioso ante forma inválida. */
export function normalizarAprobacionesPendientes(raw: unknown): ApprovalRequest[] {
  if (!Array.isArray(raw)) return [];
  const aprobaciones: ApprovalRequest[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    const approvalId = cadena(a.approvalId);
    const toolCallId = cadena(a.toolCallId);
    const name = cadena(a.name);
    if (!approvalId || !toolCallId || !name) continue;

    const createdAt = cadena(a.createdAt);
    aprobaciones.push({
      approvalId,
      toolCallId,
      name,
      toolLabel: cadena(a.toolLabel) ?? name,
      level: "config",
      ...(a.risk === "config" || a.risk === "dangerous"
        ? { risk: a.risk }
        : {}),
      commands: Array.isArray(a.commands)
        ? a.commands.filter((c): c is string => typeof c === "string")
        : [],
      deviceName: cadena(a.deviceName),
      providerId: cadena(a.providerId),
      summary: cadena(a.summary) ?? "",
      expiresAt: cadena(a.expiresAt) ?? "",
      status: "pending",
      ...(createdAt ? { createdAt } : {}),
    });
  }
  return aprobaciones;
}

/** El SSE `tool_approval_resolved` y el modo autónomo resuelven la misma entrada en ambos mapas. */
export function resolverAprobacionEnMapa(
  prev: Record<string, ApprovalRequest>,
  toolCallId: string,
  decision: ApprovalDecision,
): Record<string, ApprovalRequest> {
  const current = prev[toolCallId];
  if (!current || current.status !== "pending") return prev;
  return { ...prev, [toolCallId]: { ...current, status: decision } };
}

/**
 * `null` significa "no se pudo consultar" (404 incluido): el llamador lo ignora
 * sin tocar el estado del chat. Las aprobaciones HITL van directas al backend,
 * como el POST de decisión y el SSE, para no pasar por el rewrite.
 */
export async function fetchAprobacionesPendientes(
  chatId: string,
): Promise<ApprovalRequest[] | null> {
  try {
    const apiBase = (process.env.NEXT_PUBLIC_BACKEND_URL ?? "").replace(
      /\/+$/,
      "",
    );
    const res = await fetch(
      `${apiBase}/api/chats/${chatId}/approvals`,
      { credentials: "include", cache: "no-store" },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as EnvelopeAprobaciones;
    if (json?.success === false) return null;
    return normalizarAprobacionesPendientes(json?.data?.approvals);
  } catch {
    return null;
  }
}
