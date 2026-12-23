import type { Server } from "socket.io";

let server: Server | null = null;

export function setRealtimeServer(io: Server): void {
  server = io;
}

export function emitRealtimeEvent(
  event: string,
  payload: Record<string, unknown> = {},
): void {
  if (!server) return;
  try {
    for (const socket of server.sockets.sockets.values()) {
      const data = socket.data as { user?: unknown } | undefined;
      if (data?.user) socket.emit(event, payload);
    }
  } catch {
    /* nunca romper la mutación */
  }
}
