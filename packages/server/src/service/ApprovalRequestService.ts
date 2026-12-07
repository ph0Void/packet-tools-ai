import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Prisma } from "@/prisma/generated/client";
import type { ApprovalRequest } from "@/prisma/generated/client";
import type { ApprovalDecision } from "@/agent/approval/ApprovalBroker";

/**
 * Copia durable de las aprobaciones HITL. El `ApprovalBroker` sigue siendo la fuente
 * de verdad en memoria; esta tabla solo permite rehidratar las pendientes cuando el
 * cliente recarga y el stream SSE ya se cerró.
 */
export interface CrearAprobacionEntrada {
  approvalId: string;
  chatId: string;
  userId: string;
  toolCallId: string;
  toolName: string;
  toolLabel: string;
  risk: "config" | "dangerous";
  summary: string;
  commands: string[];
  deviceName: string | null;
  providerId: string | null;
  expiresAt: Date;
}

export type EstadoAprobacion = "pending" | ApprovalDecision;

export async function crearAprobacion(
  entrada: CrearAprobacionEntrada,
): Promise<ApprovalRequest> {
  return prismaClient.approvalRequest.create({
    data: {
      approvalId: entrada.approvalId,
      chatId: entrada.chatId,
      userId: entrada.userId,
      toolCallId: entrada.toolCallId,
      toolName: entrada.toolName,
      toolLabel: entrada.toolLabel,
      status: "pending",
      risk: entrada.risk,
      summary: entrada.summary,
      commands:
        entrada.commands.length > 0
          ? (entrada.commands as Prisma.InputJsonValue)
          : undefined,
      deviceName: entrada.deviceName,
      providerId: entrada.providerId,
      expiresAt: entrada.expiresAt,
    },
  });
}

/** No pisa un estado ya resuelto: solo actualiza filas que siguen pendientes. */
export async function asentarAprobacion(
  approvalId: string,
  status: Exclude<EstadoAprobacion, "pending">,
): Promise<number> {
  const { count } = await prismaClient.approvalRequest.updateMany({
    where: { approvalId, status: "pending" },
    data: { status, resolvedAt: new Date() },
  });
  return count;
}

/** Marca como `expired` las pendientes cuyo TTL venció. Devuelve cuántas se cerraron. */
export async function expirarAprobacionesVencidas(): Promise<number> {
  const { count } = await prismaClient.approvalRequest.updateMany({
    where: { status: "pending", expiresAt: { lte: new Date() } },
    data: { status: "expired", resolvedAt: new Date() },
  });
  return count;
}

/**
 * Limpieza de arranque: tras un reinicio no hay entries en el `ApprovalBroker`, así que
 * una fila `pending` nunca podría resolverse por `POST /approvals/:id` (404). Se cierran
 * todas para que no se muestren como pendientes. Los tests no la llaman (no arrancan
 * `app.ts`), por lo que sus filas no se ven afectadas.
 */
export async function expirarAprobacionesDeArranque(): Promise<number> {
  const { count } = await prismaClient.approvalRequest.updateMany({
    where: { status: "pending" },
    data: { status: "expired", resolvedAt: new Date() },
  });
  return count;
}

/**
 * Pendientes de un chat, ya expurgando las vencidas. Nunca devuelve filas de otro chat.
 */
export async function listarPendientesPorChat(
  chatId: string,
): Promise<ApprovalRequest[]> {
  await expirarAprobacionesVencidas();
  return prismaClient.approvalRequest.findMany({
    where: { chatId, status: "pending" },
    orderBy: { createdAt: "asc" },
  });
}

/** Normaliza el Json de `commands` a un array de strings (defensivo ante filas viejas). */
export function comandosDeFila(value: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}
