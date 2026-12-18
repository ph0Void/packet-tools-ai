import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { Role } from "@/prisma/generated/enums";
import { EveNgClient } from "@/labs/virtual/EveNgClient";
import { PnetLabClient } from "@/labs/virtual/PnetLabClient";
import { containerlabService } from "@/labs/containerlab/ContainerlabService";
import {
  invalidateContainerlabProfile,
  parseContainerlabProfile,
} from "@/labs/containerlab/profile";
import { detectWslDistros, type RunnerProfileHint } from "@/labs/containerlab/runner";
import { Gns3Client } from "@/client/Gns3Client";
import { SerialPortClient } from "@/client/SerialPortClient";
import { SshClient } from "@/client/SshClient";
import { TelnetClient } from "@/client/TelnetClient";
import { envConfig } from "@/config/EnvConfig";
import { authMiddleware } from "@/middleware/auth.middleware";
import { requireRoles } from "@/middleware/role.middleware";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { deviceProviderService } from "@/service/DeviceProviderService";
import { simulationBridge } from "@/sockets/SimulationBridge";
import {
  buildTerminalFingerprint,
  terminalSessionHub,
} from "@/sockets/TerminalSessionHub";
import { resourceRouter } from "./ResourceRouter";

const router = Router();

const MASKED_PASSWORD = "[configured]";

// Lista cerrada para la prueba de conexión del panel. Estaba sin JUNIPER y sin las cinco
// marcas nuevas, así que el formulario devolvía 400 al probar un FortiGate o un H3C.
const SUPPORTED_TYPES = new Set([
  "GNS3",
  "EVE_NG",
  "PNETLAB",
  "CONTAINERLAB",
  "PACKET_TRACER",
  "CISCO",
  "HUAWEI",
  "JUNIPER",
  "ARUBA",
  "MIKROTIK",
  "FORTIGATE",
  "H3C",
  "PALO_ALTO",
  "ARISTA",
  "VYOS",
  "GENERIC",
]);

const DEFAULT_PORTS: Record<string, number> = { SSH: 22, TELNET: 23 };
const DEFAULT_SERIAL_BAUDRATE = 9600;
const SSH_TIMEOUT_MS = 10_000;
const TELNET_TIMEOUT_MS = 8_000;
const SERIAL_TIMEOUT_MS = 8_000;

const testInput = z.object({
  providerId: z.string().optional(),
  typeDevice: z.string().optional(),
  protocol: z.string().optional(),
  host: z.string().nullish(),
  port: z.number().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  serialPort: z.string().optional(),
  serialBaudrate: z.number().optional(),
  insecureTls: z.union([z.boolean(), z.string()]).optional(),
  containerlabMode: z.string().nullish(),
  wslDistro: z.string().nullish(),
  containerlabBin: z.string().nullish(),
  dockerBin: z.string().nullish(),
  labsRoot: z.string().nullish(),
});

interface ProviderRow {
  id: string;
  name: string;
  typeDevice: string;
  protocol: string;
  host: string | null;
  port: number | null;
  serialPort: string | null;
  serialBaudrate: number | null;
  username: string | null;
  password: string | null;
  insecureTls: boolean;
  containerlabMode: string | null;
  wslDistro: string | null;
  containerlabBin: string | null;
  dockerBin: string | null;
  labsRoot: string | null;
  isDefault: boolean;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Tiempo de espera agotado (${ms} ms)`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : "error desconocido";
}

function isValidPort(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535
  );
}

function normalizeBaudrate(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

router.use(authMiddleware);

// EVE-NG/PNetLab/Containerlab solo existen como conexiones SIMULATION: se normaliza en el
// único punto de escritura HTTP para que un POST/PUT directo no deje una conexión inválida.
router.use(async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const typeDevice = String(body.typeDevice ?? "").trim().toUpperCase();
    let esContainerlab = typeDevice === "CONTAINERLAB";
    let esLab = typeDevice === "EVE_NG" || typeDevice === "PNETLAB" || esContainerlab;

    const idRuta = String(
      req.params.id ?? req.path.split("/").filter(Boolean).pop() ?? "",
    ).trim();
    if (!esLab && req.method === "PUT" && idRuta) {
      const actual = await prismaClient.deviceProviders.findUnique({
        where: { id: idRuta },
        select: { typeDevice: true },
      });
      esLab =
        actual?.typeDevice === "EVE_NG" ||
        actual?.typeDevice === "PNETLAB" ||
        actual?.typeDevice === "CONTAINERLAB";
      esContainerlab = actual?.typeDevice === "CONTAINERLAB";
    }

    if (esLab && (req.method === "POST" || req.method === "PUT")) {
      if (typeDevice) body.typeDevice = typeDevice;
      body.protocol = "SIMULATION";
      // Containerlab no exige host: vacío/ausente significa "autodetectar la distro". Se
      // guarda NULL para no heredar el default del esquema (http://localhost:7531).
      if (
        esContainerlab &&
        (req.method === "POST" || Object.prototype.hasOwnProperty.call(body, "host")) &&
        !String(body.host ?? "").trim()
      ) {
        body.host = null;
      }
      req.body = body;
      if (
        req.method === "POST" &&
        !esContainerlab &&
        !String(body.providerId ?? "").trim() &&
        !String(body.host ?? "").trim()
      ) {
        return res.status(400).json({
          success: false,
          message: "La conexión EVE-NG/PNetLab necesita 'host' con la URL del servidor.",
          data: null,
        });
      }
    }
    return next();
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/test",
  requireRoles(Role.ADMIN, Role.STAFF),
  async (req, res, next) => {
    try {
      const body = testInput.parse(req.body ?? {});
      const providerId = body.providerId?.trim();

      let provider: ProviderRow | null = null;

      if (providerId) {
        provider = await prismaClient.deviceProviders.findUnique({
          where: { id: providerId },
        });
        if (!provider) {
          return res.status(404).json({
            success: false,
            message: "No se encontró el dispositivo indicado.",
            data: null,
          });
        }
      }

      if (provider) {
        const tipoSolicitado = body.typeDevice?.trim().toUpperCase();
        const protocoloSolicitado = body.protocol?.trim().toUpperCase();
        const hostSolicitado = body.host?.trim();
        if (tipoSolicitado && tipoSolicitado !== provider.typeDevice.toUpperCase()) {
          return res.status(400).json({
            success: false,
            message:
              "No se puede probar una conexión guardada con otro tipo de dispositivo. Cambia el tipo o crea una conexión nueva.",
            data: null,
          });
        }
        if (protocoloSolicitado && protocoloSolicitado !== provider.protocol.toUpperCase()) {
          return res.status(400).json({
            success: false,
            message:
              "No se puede probar una conexión guardada con otro protocolo. Cambia el protocolo o crea una conexión nueva.",
            data: null,
          });
        }
        if (hostSolicitado && hostSolicitado !== (provider.host ?? "").trim()) {
          return res.status(400).json({
            success: false,
            message:
              "No se puede reutilizar la contraseña de una conexión guardada contra otro host. Edita la conexión o crea una nueva.",
            data: null,
          });
        }
      }

      const typeDevice = (
        body.typeDevice?.trim() ||
        provider?.typeDevice ||
        ""
      ).toUpperCase();
      if (!SUPPORTED_TYPES.has(typeDevice)) {
        return res.status(400).json({
          success: false,
          message: `Tipo de dispositivo no soportado para prueba de conexión: ${typeDevice}`,
          data: null,
        });
      }

      const protocol = (
        body.protocol?.trim() ||
        provider?.protocol ||
        ""
      ).toUpperCase();
      const host = body.host?.trim() || provider?.host?.trim() || "";
      const username = body.username?.trim() || provider?.username?.trim() || null;
      const password =
        body.password && body.password !== MASKED_PASSWORD
          ? body.password
          : (provider?.password ?? null);

      if (typeDevice === "GNS3") {
        if (!host) {
          return res.status(400).json({
            success: false,
            message: "Falta el host del servidor GNS3.",
            data: null,
          });
        }

        const client = new Gns3Client(host, username, password);
        const startedAt = Date.now();
        const result = await client.testConnection();
        const latencyMs = Date.now() - startedAt;

        const message = result.ok
          ? `Conexión GNS3 correcta (versión ${result.version ?? "desconocida"}).`
          : result.status === 401
            ? "Credenciales GNS3 inválidas (401). Revisa usuario y contraseña."
            : `No se pudo conectar con GNS3: ${result.error ?? "error desconocido"}`;

        return res.json({
          success: result.ok,
          message,
          data: {
            typeDevice,
            protocol,
            status: result.status ?? null,
            version: result.version ?? null,
            latencyMs,
          },
        });
      }

      if (typeDevice === "EVE_NG" || typeDevice === "PNETLAB") {
        if (!host) {
          return res.status(400).json({
            success: false,
            message: `Falta la URL del servidor ${typeDevice === "EVE_NG" ? "EVE-NG" : "PNetLab"} (http:// o https://).`,
            data: null,
          });
        }

        const insecureTls =
          body.insecureTls === true ||
          body.insecureTls === "true" ||
          body.insecureTls === "on"
            ? true
            : body.insecureTls === false || body.insecureTls === "false" || body.insecureTls === "off"
              ? false
              : provider?.insecureTls === true;

        const options = {
          baseUrl: host,
          username,
          password,
          tlsVerify: !insecureTls,
          timeoutMs: envConfig.LAB_HTTP_TIMEOUT_MS,
        };
        const startedAt = Date.now();
        try {
          const client =
            typeDevice === "EVE_NG" ? new EveNgClient(options) : new PnetLabClient(options);
          await client.login();
          const health = await client.health();
          const latencyMs = Date.now() - startedAt;
          if (providerId) {
            await prismaClient.deviceProviders
              .update({
                where: { id: providerId },
                data: { status: health.ok ? "ONLINE" : "UNREACHABLE" },
              })
              .catch(() => undefined);
          }
          return res.json({
            success: health.ok,
            message: health.ok
              ? `Conexión ${typeDevice === "EVE_NG" ? "EVE-NG" : "PNetLab"} correcta${health.version ? ` (versión ${health.version})` : ""}.`
              : `No se pudo conectar con ${typeDevice === "EVE_NG" ? "EVE-NG" : "PNetLab"}: ${health.message}`,
            data: {
              typeDevice,
              protocol: "SIMULATION",
              status: null,
              version: health.version,
              latencyMs,
              mode: health.mode,
            },
          });
        } catch (error) {
          const latencyMs = Date.now() - startedAt;
          if (providerId) {
            await prismaClient.deviceProviders
              .update({ where: { id: providerId }, data: { status: "UNREACHABLE" } })
              .catch(() => undefined);
          }
          return res.json({
            success: false,
            message: `No se pudo conectar con ${typeDevice === "EVE_NG" ? "EVE-NG" : "PNetLab"}: ${errorDetail(error)}`,
            data: {
              typeDevice,
              protocol: "SIMULATION",
              status: null,
              version: null,
              latencyMs,
            },
          });
        }
      }

      if (typeDevice === "CONTAINERLAB") {
        // El perfil completo se puede probar antes de guardarlo (modo, distro, binarios,
        // raíz de laboratorios y credenciales SSH). Si hay providerId, se parte de su fila.
        const modoSolicitado = String(
          body.containerlabMode ?? provider?.containerlabMode ?? "",
        )
          .trim()
          .toLowerCase();
        const distros =
          modoSolicitado === "local" || modoSolicitado === "ssh"
            ? []
            : await detectWslDistros();
        const perfil = parseContainerlabProfile(
          {
            id: provider?.id ?? "override",
            name: provider?.name ?? "Containerlab",
            host: body.host?.trim() || provider?.host?.trim() || null,
            port: body.port ?? provider?.port ?? null,
            username: body.username?.trim() || provider?.username || null,
            password: password ?? null,
            containerlabMode:
              body.containerlabMode?.trim() || provider?.containerlabMode || null,
            wslDistro: body.wslDistro?.trim() || provider?.wslDistro || null,
            containerlabBin: body.containerlabBin?.trim() || provider?.containerlabBin || null,
            dockerBin: body.dockerBin?.trim() || provider?.dockerBin || null,
            labsRoot: body.labsRoot?.trim() || provider?.labsRoot || null,
            isDefault: provider?.isDefault ?? false,
          },
          distros,
        );
        if (perfil?.mode === "ssh" && !perfil.sshHost) {
          return res.status(400).json({
            success: false,
            message:
              "El modo SSH de Containerlab necesita 'host' (IP o nombre del servidor remoto).",
            data: null,
          });
        }
        const override = (perfil ?? undefined) as RunnerProfileHint | undefined;
        const startedAt = Date.now();
        try {
          const caps = await containerlabService.capabilitiesFor(true, override);
          const latencyMs = Date.now() - startedAt;
          const online = caps.docker.available && caps.containerlab.available;
          if (providerId) {
            await prismaClient.deviceProviders
              .update({
                where: { id: providerId },
                data: { status: online ? "ONLINE" : "UNREACHABLE" },
              })
              .catch(() => undefined);
          }
          return res.json({
            success: online,
            message: online
              ? `Containerlab disponible (${caps.mode}${caps.wsl.selected ? ` · ${caps.wsl.selected}` : ""}${caps.containerlab.version ? `, versión ${caps.containerlab.version}` : ""}).`
              : `Containerlab no está listo: ${caps.requirements.join(" ") || "revisa Docker y el binario containerlab"}`,
            data: {
              typeDevice,
              protocol: "SIMULATION",
              status: online ? "ONLINE" : "UNREACHABLE",
              version: caps.containerlab.version,
              latencyMs,
              mode: caps.mode,
              wsl: { selected: caps.wsl.selected, distros: caps.wsl.distros },
              requirements: caps.requirements,
            },
          });
        } catch (error) {
          const latencyMs = Date.now() - startedAt;
          if (providerId) {
            await prismaClient.deviceProviders
              .update({ where: { id: providerId }, data: { status: "UNREACHABLE" } })
              .catch(() => undefined);
          }
          return res.json({
            success: false,
            message: `No se pudo comprobar Containerlab: ${errorDetail(error)}`,
            data: {
              typeDevice,
              protocol: "SIMULATION",
              status: "UNREACHABLE",
              version: null,
              latencyMs,
              mode: null,
              wsl: { selected: null, distros: [] },
              requirements: [],
            },
          });
        }
      }

      if (typeDevice === "PACKET_TRACER") {
        const connected = simulationBridge.isPacketTracerConnected;
        return res.json({
          success: connected,
          message: connected
            ? "Extensión de Packet Tracer conectada y lista."
            : "No hay ninguna extensión Packet Tracer conectada al backend. Abre Packet Tracer con la extensión activa e inténtalo de nuevo.",
          data: {
            typeDevice,
            protocol,
            status: null,
            version: null,
            latencyMs: null,
          },
        });
      }

      const rawPort = body.port ?? provider?.port ?? null;

      if (protocol === "SSH") {
        if (!host) {
          return res.status(400).json({
            success: false,
            message: "Falta el host para la conexión SSH.",
            data: null,
          });
        }
        if (rawPort !== null && !isValidPort(rawPort)) {
          return res.status(400).json({
            success: false,
            message:
              "El puerto SSH no es válido: debe ser un número entre 1 y 65535.",
            data: null,
          });
        }

        const port = rawPort ?? DEFAULT_PORTS.SSH;
        const client = new SshClient(
          host,
          port,
          username ?? "admin",
          password ?? undefined,
        );
        const startedAt = Date.now();

        try {
          await withTimeout(client.connect(), SSH_TIMEOUT_MS);
          const latencyMs = Date.now() - startedAt;
          return res.json({
            success: true,
            message: `Conexión SSH correcta a ${host}:${port} (${latencyMs} ms).`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs,
            },
          });
        } catch (error) {
          const latencyMs = Date.now() - startedAt;
          return res.json({
            success: false,
            message: `No se pudo conectar por SSH a ${host}:${port}: ${errorDetail(error)}`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs,
            },
          });
        } finally {
          await client.disconnect().catch(() => undefined);
        }
      }

      if (protocol === "TELNET") {
        if (!host) {
          return res.status(400).json({
            success: false,
            message: "Falta el host para la conexión Telnet.",
            data: null,
          });
        }
        if (rawPort !== null && !isValidPort(rawPort)) {
          return res.status(400).json({
            success: false,
            message:
              "El puerto Telnet no es válido: debe ser un número entre 1 y 65535.",
            data: null,
          });
        }

        const port = rawPort ?? DEFAULT_PORTS.TELNET;
        const client = new TelnetClient(
          host,
          port,
          username ?? undefined,
          password ?? undefined,
        );
        const startedAt = Date.now();

        try {
          await withTimeout(client.connect(), TELNET_TIMEOUT_MS);
          const latencyMs = Date.now() - startedAt;
          return res.json({
            success: true,
            message: `Conexión Telnet correcta a ${host}:${port} (${latencyMs} ms).`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs,
            },
          });
        } catch (error) {
          const latencyMs = Date.now() - startedAt;
          const detalle = errorDetail(error).replace(
            `Error Telnet (${host}:${port}): `,
            "",
          );
          return res.json({
            success: false,
            message: `No se pudo conectar por Telnet a ${host}:${port}: ${detalle}`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs,
            },
          });
        } finally {
          await client.disconnect().catch(() => undefined);
        }
      }

      if (protocol === "SERIAL") {
        const serialPort =
          body.serialPort?.trim() || provider?.serialPort?.trim() || "";
        if (!serialPort) {
          return res.status(400).json({
            success: false,
            message: "Falta el puerto serial del dispositivo.",
            data: null,
          });
        }

        const baudrate =
          normalizeBaudrate(body.serialBaudrate) ??
          normalizeBaudrate(provider?.serialBaudrate) ??
          DEFAULT_SERIAL_BAUDRATE;

        const activeSession = terminalSessionHub.findMatch(
          req.user?.id ?? "",
          provider?.id ?? null,
          buildTerminalFingerprint({
            protocol: "SERIAL",
            serialPort,
            baudRate: baudrate,
          }),
        );
        if (activeSession) {
          return res.json({
            success: true,
            message: `El puerto serial ${serialPort} ya tiene una consola activa en la aplicación.`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs: null,
            },
          });
        }

        const client = new SerialPortClient(serialPort, baudrate);
        const startedAt = Date.now();

        try {
          await withTimeout(client.connect(), SERIAL_TIMEOUT_MS);
          const latencyMs = Date.now() - startedAt;
          return res.json({
            success: true,
            message: `Puerto serial ${serialPort} abierto correctamente (${latencyMs} ms).`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs,
            },
          });
        } catch (error) {
          const latencyMs = Date.now() - startedAt;
          const detalle = errorDetail(error).replace(
            `Error al abrir puerto serial ${serialPort}: `,
            "",
          );
          return res.json({
            success: false,
            message: `No se pudo abrir el puerto serial ${serialPort} (${baudrate} baudios): ${detalle}. Verifica que exista y que no esté en uso.`,
            data: {
              typeDevice,
              protocol,
              status: null,
              version: null,
              latencyMs,
            },
          });
        } finally {
          await client.disconnect().catch(() => undefined);
        }
      }

      return res.status(400).json({
        success: false,
        message: `Protocolo no soportado para prueba de conexión: ${protocol || "(vacío)"}`,
        data: null,
      });
    } catch (error) {
      return next(error);
    }
  },
);

// POST/PUT propios de `deviceProviders`: pasan por `DeviceProviderService` para normalizar
// Containerlab (protocolo SIMULATION, perfil completo) y para que solo un perfil sea el
// predeterminado. El resourceRouter sigue sirviendo GET y DELETE.
const providerBody = () => z.record(z.string(), z.any());

function sinSecretosProvider(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const copia = { ...(value as Record<string, unknown>) };
  delete copia.password;
  return copia;
}

router.post("/", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const body = providerBody().parse(req.body ?? {});
    const creado = await deviceProviderService.create(body as never);
    if (!creado.success) {
      return res.status(400).json({ success: false, message: creado.message, data: null });
    }
    return res.status(201).json({
      success: true,
      message: creado.message,
      data: sinSecretosProvider(creado.data),
    });
  } catch (error) {
    return next(error);
  }
});

const actualizarProvider = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = providerBody().parse(req.body ?? {});
    const actualizado = await deviceProviderService.update(String(req.params.id), body as never);
    if (!actualizado.success) {
      return res.status(400).json({ success: false, message: actualizado.message, data: null });
    }
    return res.json({
      success: true,
      message: actualizado.message,
      data: sinSecretosProvider(actualizado.data),
    });
  } catch (error) {
    return next(error);
  }
};

router.put("/:id", requireRoles(Role.ADMIN, Role.STAFF), actualizarProvider);
router.patch("/:id", requireRoles(Role.ADMIN, Role.STAFF), actualizarProvider);

// Crear/editar/borrar una conexión puede cambiar la distro de Containerlab: se invalida el
// perfil para que la siguiente operación resuelva el runner con la fila nueva.
router.use(
  resourceRouter("deviceProviders", {
    roles: [Role.ADMIN, Role.STAFF],
    afterWrite: async () => invalidateContainerlabProfile(),
  }),
);

export default router;
