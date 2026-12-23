import "dotenv/config";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { envConfig } from "./config/EnvConfig";
import { createServerApi } from "./api/ServerApi";
import { errorMiddleware } from "./middleware/error.middleware";
import { registerSimulationSocket } from "./sockets/simulation.socket";
import { registerTerminalSocket } from "./sockets/terminal.socket";
import { registerContainerlabSocket } from "./sockets/containerlab.socket";
import { registerSocketAuth } from "./sockets/socket.auth";
import { setRealtimeServer } from "./sockets/realtime";
import { Logger } from "./utils/Logger";
import { detenerProgramador, iniciarProgramador } from "./service/JobScheduler";
import { limpiarExpirados } from "./service/ReportService";
import { expirarAprobacionesDeArranque } from "./service/ApprovalRequestService";
import { mcpClientPool } from "./mcp/McpClientPool";

export const app = express();

function origenesPermitidos(): string[] {
  const puertoWeb = process.env.PORT || "3090";
  const puertoApi = process.env.SERVER_PORT || "7531";
  const crudo =
    process.env.CORS_ORIGINS ?? `http://localhost:${puertoWeb},http://localhost:${puertoApi}`;
  return crudo.split(",").map((o) => o.trim()).filter(Boolean);
}

/**
 * Detecta orígenes de bucle local (localhost, 127.0.0.1, ::1) en cualquier puerto y con
 * protocolo http/https. El frontend (Next standalone) puede arrancar en un puerto libre
 * distinto de 3090, así que el puerto no se restringe.
 */
function esOrigenLocal(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function origenPermitido(origin: string | undefined): boolean {
  if (!origin) return true;
  const permitidos = origenesPermitidos();
  if (permitidos.includes("*") || permitidos.includes(origin)) return true;
  return esOrigenLocal(origin);
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (origenPermitido(origin)) return callback(null, true);
      callback(null, false);
    },
    credentials: true,
  }),
);

app.use((req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.headers.origin && !origenPermitido(String(req.headers.origin))) {
    return res.status(403).json({ success: false, message: "Origen no permitido" });
  }
  next();
});
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));
app.use(cookieParser());
app.use("/api", createServerApi());
app.use(errorMiddleware);

const server = createServer(app);
const io = new Server(server, { cors: { origin: (origin, cb) => cb(null, origenPermitido(origin)), credentials: true } });
registerSocketAuth(io);
setRealtimeServer(io);
registerSimulationSocket(io);
registerTerminalSocket(io);
registerContainerlabSocket(io);

let apagadoIniciado = false;

const INTERVALO_LIMPIEZA_INFORMES_MS = 24 * 60 * 60 * 1000;

let intervaloInformes: NodeJS.Timeout | null = null;

/**
 * Limpieza de informes caducados. Es independiente de `JobScheduler` a propósito: esto es
 * mantenimiento del servidor, no una automatización del usuario. Corre una vez al arrancar
 * y luego cada 24 h, siempre sin bloquear y con `catch`.
 */
function limpiarInformes(motivo: "arranque" | "programada"): void {
  limpiarExpirados()
    .then(({ eliminados, bytes }) => {
      if (eliminados === 0) return;
      Logger.info({
        message: `[APP] Limpieza de informes (${motivo}): ${eliminados} eliminados.`,
        data: { eliminados, bytes },
      });
    })
    .catch((error) => {
      Logger.error({
        message: `[APP] Error en la limpieza de informes (${motivo}).`,
        data: error instanceof Error ? error.message : String(error),
      });
    });
}

function detenerLimpiezaInformes(): void {
  if (!intervaloInformes) return;
  clearInterval(intervaloInformes);
  intervaloInformes = null;
}

function detenerTareasProgramadas(): void {
  if (apagadoIniciado) return;
  apagadoIniciado = true;
  try {
    detenerProgramador();
  } catch (error) {
    Logger.error({
      message: "[APP] Error deteniendo el planificador de tareas programadas.",
      data: error instanceof Error ? error.message : String(error),
    });
  }
}

const SHUTDOWN_MCP_TIMEOUT_MS = 5000;

/**
 * Cierra los clientes MCP (los stdio tienen procesos hijos) con un plazo acotado: después
 * del `await` ya no corre nada más, así que si `closeAll()` no termina el proceso sale
 * igualmente y queda registrado. Nunca lanza.
 */
async function cerrarClientesMcp(motivo: string): Promise<void> {
  let temporizador: NodeJS.Timeout | null = null;
  const plazo = new Promise<"timeout">((resolve) => {
    temporizador = setTimeout(() => resolve("timeout"), SHUTDOWN_MCP_TIMEOUT_MS);
    temporizador.unref?.();
  });

  try {
    const resultado = await Promise.race([
      mcpClientPool.closeAll().then(() => "ok" as const),
      plazo,
    ]);
    if (resultado === "timeout") {
      Logger.warning({
        message: `[APP] closeAll() de MCP no terminó en ${SHUTDOWN_MCP_TIMEOUT_MS} ms; se sale igualmente (${motivo}).`,
        data: { motivo, timeoutMs: SHUTDOWN_MCP_TIMEOUT_MS },
      });
    }
  } catch (error) {
    Logger.error({
      message: `[APP] Error cerrando los clientes MCP (${motivo}).`,
      data: error instanceof Error ? error.message : String(error),
    });
  } finally {
    if (temporizador) clearTimeout(temporizador);
  }
}

// Red de seguridad del proceso. Las automatizaciones (sobre todo las INTELLIGENT, que
// ejecutan el supervisor del agente) corren FUERA de una petición HTTP: nadie espera su
// promesa salvo `JobScheduler`, y cualquier rechazo suelto en un `setImmediate`,
// `setTimeout` o en la cola de traza del agente sería, desde Node 15, un
// `unhandledRejection` FATAL: apagaría la API, los sockets y el planificador a la vez.
//
// No es un "permitido ignorar errores": se registra igual (`Logger.error` + consola) para
// que el fallo se vea en los logs y en la tabla `Log`, y sólo se evita que un trabajo en
// segundo plano tire el servidor entero.
function protegerProceso(): void {
  process.on("unhandledRejection", (motivo) => {
    Logger.error({
      message:
        "[APP] Promesa rechazada sin manejar: se registra y el servidor sigue en pie.",
      data: motivo instanceof Error ? `${motivo.message}${motivo.stack ? `\n${motivo.stack}` : ""}` : String(motivo),
    });
    console.error("[APP][unhandledRejection]", motivo);
  });

  process.on("uncaughtException", (error) => {
    Logger.error({
      message:
        "[APP] Excepción no capturada: se registra y el servidor sigue en pie.",
      data: `${error?.message ?? String(error)}${error?.stack ? `\n${error.stack}` : ""}`,
    });
    console.error("[APP][uncaughtException]", error);
  });
}

async function arrancar(): Promise<void> {
  if (process.env.NODE_ENV !== "test") {
    try {
      await iniciarProgramador();
    } catch (error) {
      Logger.error({
        message: "[APP] No se pudo iniciar el planificador de tareas programadas; el servidor sigue levantando.",
        data: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      const expiradas = await expirarAprobacionesDeArranque();
      if (expiradas > 0) {
        Logger.info({
          message:
            "[APP] Aprobaciones HITL pendientes cerradas al arrancar (no hay entry en memoria tras un reinicio)",
          data: { expiradas },
        });
      }
    } catch (error) {
      Logger.error({
        message:
          "[APP] No se pudieron cerrar las aprobaciones HITL pendientes al arrancar; el servidor sigue levantando.",
        data: error instanceof Error ? error.message : String(error),
      });
    }

    limpiarInformes("arranque");
    intervaloInformes = setInterval(
      () => limpiarInformes("programada"),
      INTERVALO_LIMPIEZA_INFORMES_MS,
    );
    intervaloInformes.unref();
  }

  if (!process.env.VITEST && process.env.NODE_ENV !== "test") server.listen(envConfig.SERVER_PORT, () => console.log(`BACKEND corriendo en http://localhost:${envConfig.SERVER_PORT}`));
}

if (process.env.NODE_ENV !== "test") {
  protegerProceso();

  for (const señal of ["SIGINT", "SIGTERM"] as const) {
    process.on(señal, async () => {
      try {
        detenerTareasProgramadas();
        detenerLimpiezaInformes();
        // Los clientes MCP pueden tener procesos hijos (stdio): `await` acotado antes de
        // salir, si no el `process.exit(0)` mataría el cierre y los dejaría huérfanos.
        await cerrarClientesMcp(señal);
      } finally {
        process.exit(0);
      }
    });
  }
  server.on("close", () => {
    detenerTareasProgramadas();
    detenerLimpiezaInformes();
    void cerrarClientesMcp("server-close");
  });
}

void arrancar();
export { server, io };
