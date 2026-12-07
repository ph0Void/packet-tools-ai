import type { Server, Socket } from "socket.io";
import {
  containerlabLogHub,
  containerlabService,
  type ContainerlabActor,
} from "@/labs/containerlab/ContainerlabService";
import { containerlabWatcher } from "@/labs/containerlab/events";
import { validateLabName } from "@/labs/containerlab/topology";
import { ContainerlabError, mensajeDeError } from "@/labs/containerlab/types";
import { Logger } from "@/utils/Logger";

interface TerminalHandle {
  sessionId: string;
  container: string;
  command: string;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

function actorDelSocket(socket: Socket): ContainerlabActor | null {
  const user = (socket.data as { user?: { id?: string; role?: string } })?.user;
  if (!user?.id) return null;
  return { id: user.id, role: String(user.role ?? "") };
}

function esPrivilegiado(actor: ContainerlabActor | null): boolean {
  const rol = String(actor?.role ?? "").toUpperCase();
  return Boolean(actor?.id) && (rol === "ADMIN" || rol === "STAFF");
}

/** Conecta el hub de logs y el vigilante en vivo con Socket.IO. */
export function setContainerlabIo(io: Server): void {
  containerlabLogHub.setIo(io);
  containerlabWatcher.setIo(io);
}

export function registerContainerlabSocket(io: Server): void {
  setContainerlabIo(io);

  io.on("connection", (socket) => {
    const salas = new Set<string>();
    const terminales = new Map<string, TerminalHandle>();
    const cerrandoTerminales = new Set<string>();

    const responder = (ack: unknown, payload: unknown) => {
      if (typeof ack === "function") (ack as (data: unknown) => void)(payload);
    };

    socket.on("containerlab:subscribe", async (payload: unknown, ack?: unknown) => {
      try {
        const actor = actorDelSocket(socket);
        if (!actor?.id) {
          responder(ack, { ok: false, error: "Autenticación requerida." });
          return;
        }
        const bruto = (payload ?? {}) as { lab?: unknown };
        const lab = validateLabName(String(bruto.lab ?? ""));
        const sala = `containerlab:${lab}`;

        if (!salas.has(lab)) {
          salas.add(lab);
          socket.join(sala);
          containerlabWatcher.subscribe(lab);
        }

        for (const line of containerlabLogHub.buffered(lab, 300)) {
          socket.emit("containerlab:log", { lab, line });
        }
        const operation = containerlabService.operationOf(lab);
        if (operation) socket.emit("containerlab:operation", { lab, operation });
        try {
          const status = await containerlabService.inspect(actor, lab);
          socket.emit("containerlab:status", { lab, status });
        } catch (error) {
          if (!(error instanceof ContainerlabError)) {
            Logger.warning({
              message: `[CONTAINERLAB] No se pudo enviar el estado inicial de '${lab}'.`,
              data: mensajeDeError(error),
            });
          }
        }
        responder(ack, { ok: true, lab });
      } catch (error) {
        responder(ack, { ok: false, error: mensajeDeError(error) });
      }
    });

    socket.on("containerlab:unsubscribe", (payload: unknown, ack?: unknown) => {
      try {
        const bruto = (payload ?? {}) as { lab?: unknown };
        const lab = validateLabName(String(bruto.lab ?? ""));
        if (salas.delete(lab)) {
          socket.leave(`containerlab:${lab}`);
          containerlabWatcher.unsubscribe(lab);
        }
        responder(ack, { ok: true, lab });
      } catch (error) {
        responder(ack, { ok: false, error: mensajeDeError(error) });
      }
    });

    socket.on("containerlab:terminal:open", async (payload: unknown, ack?: unknown) => {
      try {
        const actor = actorDelSocket(socket);
        if (!esPrivilegiado(actor)) {
          responder(ack, {
            ok: false,
            error: "Solo ADMIN/STAFF pueden abrir una terminal de Containerlab.",
          });
          return;
        }
        const bruto = (payload ?? {}) as {
          lab?: unknown;
          node?: unknown;
          command?: unknown;
          cols?: unknown;
          rows?: unknown;
        };

        let sessionId = "";
        let salidaAntesDeId = false;
        const pendientes: string[] = [];
        const handle = await containerlabService.openTerminalSession({
          actor: actor as ContainerlabActor,
          lab: String(bruto.lab ?? ""),
          node: String(bruto.node ?? ""),
          command: typeof bruto.command === "string" ? bruto.command : undefined,
          cols: Number.isFinite(Number(bruto.cols)) ? Number(bruto.cols) : 120,
          rows: Number.isFinite(Number(bruto.rows)) ? Number(bruto.rows) : 30,
          callbacks: {
            onData: (chunk) => {
              if (!sessionId) {
                pendientes.push(chunk);
                return;
              }
              socket.emit("containerlab:terminal:data", { sessionId, data: chunk });
            },
            onExit: (code) => {
              // Ignorar una salida anterior a tener sessionId y no duplicar el exit que ya
              // emitió el cierre manual (ambos caminos terminan en el mismo proceso).
              if (!sessionId) {
                salidaAntesDeId = true;
                return;
              }
              if (cerrandoTerminales.delete(sessionId)) return;
              socket.emit("containerlab:terminal:exit", { sessionId, code });
              terminales.delete(sessionId);
            },
            onError: (error) =>
              socket.emit("containerlab:terminal:error", {
                sessionId,
                error: error.message,
              }),
          },
        });

        sessionId = handle.sessionId;
        if (salidaAntesDeId) {
          socket.emit("containerlab:terminal:exit", { sessionId, code: null });
          responder(ack, { ok: true, sessionId });
          return;
        }
        terminales.set(sessionId, handle);
        for (const chunk of pendientes.splice(0)) {
          socket.emit("containerlab:terminal:data", { sessionId, data: chunk });
        }
        socket.emit("containerlab:terminal:ready", {
          sessionId,
          container: handle.container,
          command: handle.command,
        });
        responder(ack, { ok: true, sessionId });
      } catch (error) {
        responder(ack, { ok: false, error: mensajeDeError(error) });
      }
    });

    socket.on("containerlab:terminal:input", (payload: unknown) => {
      const bruto = (payload ?? {}) as { sessionId?: unknown; data?: unknown };
      const terminal = terminales.get(String(bruto.sessionId ?? ""));
      if (!terminal) return;
      terminal.write(String(bruto.data ?? ""));
    });

    socket.on("containerlab:terminal:resize", (payload: unknown) => {
      const bruto = (payload ?? {}) as { sessionId?: unknown; cols?: unknown; rows?: unknown };
      const terminal = terminales.get(String(bruto.sessionId ?? ""));
      if (!terminal) return;
      const cols = Number(bruto.cols);
      const rows = Number(bruto.rows);
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
      terminal.resize(
        Math.max(20, Math.min(400, Math.floor(cols))),
        Math.max(5, Math.min(200, Math.floor(rows))),
      );
    });

    socket.on("containerlab:terminal:close", (payload: unknown) => {
      const bruto = (payload ?? {}) as { sessionId?: unknown };
      const sessionId = String(bruto.sessionId ?? "");
      const terminal = terminales.get(sessionId);
      if (!terminal) return;
      cerrandoTerminales.add(sessionId);
      terminal.close();
      terminales.delete(sessionId);
      socket.emit("containerlab:terminal:exit", { sessionId, code: null });
    });

    socket.on("disconnect", () => {
      for (const [sessionId, terminal] of terminales) {
        try {
          cerrandoTerminales.add(sessionId);
          terminal.close();
        } catch {
          // ya cerrado
        }
      }
      terminales.clear();
      cerrandoTerminales.clear();
      for (const lab of salas) containerlabWatcher.unsubscribe(lab);
      salas.clear();
    });
  });
}
