import { randomUUID } from "node:crypto";
import {
  asentarAprobacion,
  crearAprobacion,
  expirarAprobacionesVencidas,
} from "@/service/ApprovalRequestService";
import { Logger } from "@/utils/Logger";

export type ApprovalDecision = "approved" | "rejected" | "expired";

export type ApprovalRisk = "config" | "dangerous";

export interface PendingApproval {
  approvalId: string;
  chatId: string;
  userId: string;
  toolCallId: string;
  toolName: string;
  toolLabel: string;
  risk: ApprovalRisk;
  commands: string[];
  deviceName: string | null;
  providerId: string | null;
  summary: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | ApprovalDecision;
  resolve: (decision: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
}

export type ApprovalSnapshot = Omit<PendingApproval, "resolve" | "timer">;

export interface ApprovalRequestMeta {
  chatId: string;
  userId: string;
  toolCallId: string;
  toolName: string;
  toolLabel: string;
  risk?: ApprovalRisk;
  commands?: string[];
  deviceName?: string | null;
  providerId?: string | null;
  summary?: string;
  timeoutMs?: number;
}

export interface ApprovalRequestOptions {

  onPending?: (snapshot: ApprovalSnapshot) => void;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

const SETTLED_RETENTION_MS = 60 * 1000;

// El modo autónomo en vivo se recuerda por chat para que afecte a las aprobaciones YA
// pendientes del turno en curso, no solo al siguiente. Caduca a las 8 h.
const AUTONOMOUS_RETENTION_MS = 8 * 60 * 60 * 1000;

interface AutonomousState {
  enabled: boolean;
  updatedAt: number;
}

export class ApprovalBroker {
  private readonly entries = new Map<string, PendingApproval>();

  private readonly autonomousChats = new Map<string, AutonomousState>();

  // Cola por chat para que dos llamadas concurrentes a `approvePendingChat` no aprueben la
  // misma aprobación dos veces ni devuelvan un conteo inflado.
  private readonly approveLocks = new Map<string, Promise<number>>();

  async request(
    meta: ApprovalRequestMeta,
    options: ApprovalRequestOptions = {},
  ): Promise<ApprovalDecision> {
    this.pruneSettled();
    void expirarAprobacionesVencidas().catch((error) => {
      Logger.warning({
        message: "[APPROVAL] No se pudieron expurgar las aprobaciones vencidas",
        data: { error: error instanceof Error ? error.message : String(error) },
      });
    });

    for (const [id, entry] of this.entries) {

      if (
        entry.toolCallId === meta.toolCallId &&
        entry.status === "pending" &&
        entry.chatId === meta.chatId &&
        entry.userId === meta.userId
      ) {
        this.settle(id, "expired");
      }
    }

    const approvalId = randomUUID();
    const now = Date.now();
    const timeoutMs =
      typeof meta.timeoutMs === "number" && meta.timeoutMs > 0
        ? meta.timeoutMs
        : DEFAULT_TIMEOUT_MS;

    let resolveFn: (decision: ApprovalDecision) => void = () => {};
    const promise = new Promise<ApprovalDecision>((resolve) => {
      resolveFn = resolve;
    });

    const entry: PendingApproval = {
      approvalId,
      chatId: meta.chatId,
      userId: meta.userId,
      toolCallId: meta.toolCallId,
      toolName: meta.toolName,
      toolLabel: meta.toolLabel,
      risk: meta.risk === "dangerous" ? "dangerous" : "config",
      commands: Array.isArray(meta.commands) ? [...meta.commands] : [],
      deviceName: meta.deviceName ?? null,
      providerId: meta.providerId ?? null,
      summary: meta.summary ?? "",
      createdAt: now,
      expiresAt: now + timeoutMs,
      status: "pending",
      resolve: (decision: ApprovalDecision) => resolveFn(decision),
      timer: setTimeout(() => {
        this.settle(approvalId, "expired");
      }, timeoutMs),
    };

    entry.timer.unref?.();

    this.entries.set(approvalId, entry);

    // Persistir antes de anunciar: el frontend puede pedir GET /:id/approvals en cuanto
    // recibe `tool_approval_required`. Si falla, la aprobación sigue viva en memoria.
    try {
      await crearAprobacion({
        approvalId,
        chatId: entry.chatId,
        userId: entry.userId,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        toolLabel: entry.toolLabel,
        risk: entry.risk,
        summary: entry.summary,
        commands: entry.commands,
        deviceName: entry.deviceName,
        providerId: entry.providerId,
        expiresAt: new Date(entry.expiresAt),
      });
    } catch (error) {
      Logger.warning({
        message:
          "[APPROVAL] No se pudo persistir la solicitud HITL; se continúa en memoria",
        data: {
          chatId: meta.chatId,
          toolCallId: meta.toolCallId,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }

    options.onPending?.(this.toSnapshot(entry));

    return promise;
  }

  async resolve(
    approvalId: string,
    decision: "approved" | "rejected",
    actor?: { id: string },
  ): Promise<PendingApproval | null> {
    const entry = this.entries.get(approvalId);
    if (!entry) return null;
    if (actor && actor.id !== entry.userId) return null;
    if (entry.status !== "pending") return entry;
    const settled = this.settle(approvalId, decision, false);
    if (settled) await this.persistirDecision(approvalId, decision);
    return settled;
  }

  get(approvalId: string): ApprovalSnapshot | null {
    const entry = this.entries.get(approvalId);
    return entry ? this.toSnapshot(entry) : null;
  }

  listByChat(chatId: string): ApprovalSnapshot[] {
    return [...this.entries.values()]
      .filter((entry) => entry.chatId === chatId)
      .map((entry) => this.toSnapshot(entry));
  }

  cancelChat(chatId: string, _reason?: string): number {
    let cancelled = 0;
    for (const [id, entry] of this.entries) {
      if (entry.chatId === chatId && entry.status === "pending") {
        this.settle(id, "rejected");
        cancelled += 1;
      }
    }
    return cancelled;
  }

  /** Activa o desactiva el modo autónomo EN VIVO de un chat (afecta al turno en curso). */
  setAutonomous(chatId: string, enabled: boolean): void {
    this.pruneAutonomous();
    this.autonomousChats.set(chatId, { enabled, updatedAt: Date.now() });
  }

  isAutonomous(chatId: string): boolean {
    this.pruneAutonomous();
    return this.autonomousChats.get(chatId)?.enabled === true;
  }

  /**
   * Resuelve como `approved` todas las aprobaciones pendientes del chat salvo las
   * `dangerous`, que SIEMPRE esperan la decisión humana. Devuelve cuántas aprobó.
   * Serializado por chat: el conteo es veraz aunque la UI llame dos veces seguidas.
   */
  async approvePendingChat(chatId: string): Promise<number> {
    const anterior = this.approveLocks.get(chatId) ?? Promise.resolve(0);
    const actual = anterior
      .catch(() => 0)
      .then(() => this.aprobarPendientesDelChat(chatId));
    this.approveLocks.set(chatId, actual);
    try {
      return await actual;
    } finally {
      if (this.approveLocks.get(chatId) === actual) {
        this.approveLocks.delete(chatId);
      }
    }
  }

  private async aprobarPendientesDelChat(chatId: string): Promise<number> {
    this.pruneAutonomous();
    const pendientes = [...this.entries.values()].filter(
      (entry) =>
        entry.chatId === chatId &&
        entry.status === "pending" &&
        entry.risk !== "dangerous",
    );
    let approved = 0;
    for (const entry of pendientes) {
      // Otra decisión pudo ganar mientras se esperaba el turno de la cola.
      if (entry.status !== "pending") continue;
      const settled = await this.resolve(entry.approvalId, "approved");
      if (settled?.status === "approved") approved += 1;
    }
    return approved;
  }

  clear(): void {
    for (const [id, entry] of this.entries) {
      if (entry.status === "pending") this.settle(id, "expired");
    }
    this.entries.clear();
    this.autonomousChats.clear();
    this.approveLocks.clear();
  }

  private settle(
    approvalId: string,
    decision: ApprovalDecision,
    persist = true,
  ): PendingApproval | null {
    const entry = this.entries.get(approvalId);
    if (!entry) return null;
    if (entry.status !== "pending") return entry;
    entry.status = decision;
    clearTimeout(entry.timer);
    entry.resolve(decision);
    if (persist) void this.persistirDecision(approvalId, decision);
    return entry;
  }

  private async persistirDecision(
    approvalId: string,
    decision: ApprovalDecision,
  ): Promise<void> {
    try {
      await asentarAprobacion(approvalId, decision);
    } catch (error) {
      Logger.warning({
        message: "[APPROVAL] No se pudo actualizar la solicitud HITL persistida",
        data: {
          approvalId,
          decision,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private toSnapshot(entry: PendingApproval): ApprovalSnapshot {
    const { resolve: _resolve, timer: _timer, ...snapshot } = entry;
    return snapshot;
  }

  private pruneSettled(): void {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (
        entry.status !== "pending" &&
        now - entry.expiresAt > SETTLED_RETENTION_MS
      ) {
        this.entries.delete(id);
      }
    }
  }

  private pruneAutonomous(): void {
    const now = Date.now();
    for (const [chatId, state] of this.autonomousChats) {
      if (now - state.updatedAt > AUTONOMOUS_RETENTION_MS) {
        this.autonomousChats.delete(chatId);
      }
    }
  }
}

export const approvalBroker = new ApprovalBroker();
