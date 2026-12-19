"use client";

import { useEffect } from "react";
import { io, type Socket } from "socket.io-client";
import { notifyError } from "@/lib/notify";
import { useContainerlabStore } from "@/store/containerlabStore";
import { normalizarLineaLog } from "@/component/containerlab/contract";
import { backendUrl } from "@/service/client/BackendUrl";

let socket: Socket | null = null;

function getSocket(): Socket {
  if (!socket) {
    socket = io(backendUrl(), {
      withCredentials: true,
      autoConnect: true,
    });
  }
  return socket;
}

function objeto(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
}

function sessionIdDe(payload: unknown): string | null {
  if (typeof payload === "string") return payload;
  const datos = objeto(payload);
  const directo = datos.sessionId ?? datos.id ?? datos.session;
  if (typeof directo === "string" && directo.length > 0) return directo;
  const anidado = objeto(datos.data);
  const otro = anidado.sessionId ?? anidado.id ?? anidado.session;
  return typeof otro === "string" && otro.length > 0 ? otro : null;
}

function textoDe(payload: unknown, claves: string[]): string {
  const datos = objeto(payload);
  for (const clave of claves) {
    const valor = datos[clave];
    if (typeof valor === "string") return valor;
  }
  return "";
}

export function openTerminal(input: {
  lab: string;
  node: string;
  command?: string;
  cols?: number;
  rows?: number;
}): void {
  getSocket().emit("containerlab:terminal:open", input, (ack: unknown) => {
    const datos = objeto(ack);
    if (datos.success === false || datos.ok === false) {
      notifyError(textoDe(ack, ["error", "message"]) || "No se pudo abrir la consola.");
      return;
    }
    const sessionId = sessionIdDe(ack);
    if (!sessionId) {
      notifyError(textoDe(ack, ["error", "message"]) || "El servidor no devolvió una sesión de consola.");
      return;
    }
    useContainerlabStore.getState().addTerminalSession({
      sessionId,
      lab: input.lab,
      node: input.node,
      command: input.command,
      estado: "opening",
      createdAt: Date.now(),
    });
  });
}

export function sendTerminalInput(sessionId: string, data: string): void {
  getSocket().emit("containerlab:terminal:input", { sessionId, data });
}

export function resizeTerminal(sessionId: string, cols: number, rows: number): void {
  getSocket().emit("containerlab:terminal:resize", { sessionId, cols, rows });
}

export function closeTerminal(sessionId: string): void {
  getSocket().emit("containerlab:terminal:close", { sessionId });
  useContainerlabStore.getState().removeTerminalSession(sessionId);
}

export function useContainerlabSocket(lab: string | null): void {
  useEffect(() => {
    if (!lab) return;
    const cliente = getSocket();

    const alLog = (payload: unknown) => {
      const datos = objeto(payload);
      if (datos.lab !== lab) return;
      const linea = datos.line ?? payload;
      const normalizada = normalizarLineaLog(linea);
      if (!normalizada.text) return;
      useContainerlabStore.getState().applySocketLog(lab, normalizada);
    };

    const alEstado = (payload: unknown) => {
      const datos = objeto(payload);
      if (datos.lab !== lab) return;
      const status = datos.status ?? (Array.isArray(datos.nodes) || typeof datos.state === "string" ? datos : undefined);
      useContainerlabStore.getState().applySocketStatus(lab, status);
    };

    const aLaOperacion = (payload: unknown) => {
      const datos = objeto(payload);
      if (datos.lab !== lab) return;
      useContainerlabStore.getState().applyOperation(lab, datos.operation);
    };

    const alReady = (payload: unknown) => {
      const id = sessionIdDe(payload);
      if (id) useContainerlabStore.getState().terminalReady(id);
    };

    const alData = (payload: unknown) => {
      const id = sessionIdDe(payload);
      if (!id) return;
      const texto =
        typeof payload === "string"
          ? payload
          : textoDe(payload, ["data", "text", "chunk", "output", "stdout"]);
      if (texto) {
        useContainerlabStore.getState().appendTerminalEvent(id, { tipo: "data", data: texto });
      }
    };

    const alExit = (payload: unknown) => {
      const id = sessionIdDe(payload);
      if (!id) return;
      const datos = objeto(payload);
      const codigo = typeof datos.code === "number" ? datos.code : null;
      useContainerlabStore
        .getState()
        .terminalEnd(id, "exit", textoDe(payload, ["message", "reason"]), codigo);
    };

    const alError = (payload: unknown) => {
      const id = sessionIdDe(payload);
      const mensaje = textoDe(payload, ["error", "message"]) || "Error de la terminal.";
      if (id) useContainerlabStore.getState().terminalEnd(id, "error", mensaje);
      else notifyError(mensaje);
    };

    const alConectar = () => {
      const activo = useContainerlabStore.getState().activeLab;
      if (activo) cliente.emit("containerlab:subscribe", { lab: activo });
    };

    const alDesconectar = () => {
      useContainerlabStore.getState().markTerminalsDisconnected();
    };

    cliente.on("containerlab:log", alLog);
    cliente.on("containerlab:status", alEstado);
    cliente.on("containerlab:operation", aLaOperacion);
    cliente.on("containerlab:terminal:ready", alReady);
    cliente.on("containerlab:terminal:data", alData);
    cliente.on("containerlab:terminal:exit", alExit);
    cliente.on("containerlab:terminal:error", alError);
    cliente.on("connect", alConectar);
    cliente.on("disconnect", alDesconectar);
    cliente.emit("containerlab:subscribe", { lab });

    return () => {
      cliente.emit("containerlab:unsubscribe", { lab });
      cliente.off("containerlab:log", alLog);
      cliente.off("containerlab:status", alEstado);
      cliente.off("containerlab:operation", aLaOperacion);
      cliente.off("containerlab:terminal:ready", alReady);
      cliente.off("containerlab:terminal:data", alData);
      cliente.off("containerlab:terminal:exit", alExit);
      cliente.off("containerlab:terminal:error", alError);
      cliente.off("connect", alConectar);
      cliente.off("disconnect", alDesconectar);
      const sesiones = useContainerlabStore.getState().terminalSessions.filter((s) => s.lab === lab);
      for (const sesion of sesiones) {
        cliente.emit("containerlab:terminal:close", { sessionId: sesion.sessionId });
      }
      useContainerlabStore.getState().clearTerminalSessions();
    };
  }, [lab]);
}
