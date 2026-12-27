import { tool } from "@/agent/tools/defineTool";
import { z } from "zod";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { deviceProviderService } from "@/service/DeviceProviderService";
import { equiposPermitidos } from "@/agent/security/TurnScope";
import { Gns3Client } from "@/client/Gns3Client";
import { SshClient } from "@/client/SshClient";
import { TelnetClient } from "@/client/TelnetClient";
import { EveNgClient } from "@/labs/virtual/EveNgClient";
import { PnetLabClient } from "@/labs/virtual/PnetLabClient";
import { containerlabService } from "@/labs/containerlab/ContainerlabService";
import { parseContainerlabProfile } from "@/labs/containerlab/profile";
import { detectWslDistros } from "@/labs/containerlab/runner";
import { simulationBridge } from "@/sockets/SimulationBridge";
import { envConfig } from "@/config/EnvConfig";
import {
  AdminError,
  PROTOCOLOS_DE_CONEXION,
  TIPOS_DE_DISPOSITIVO,
  auditar,
  exigeAdmin,
  exigeStaff,
  responder,
} from "@/agent/systemAdmin/AdminSupport";

/**
 * Tools de conexiones/dispositivos compartidas por el especialista de sistema, el
 * supervisor y los especialistas SSH/Telnet/serie. Viven fuera de `systemAdmin/Tool.ts`
 * para poder importarlas desde `DeviceTools.ts` sin duplicarlas ni crear un ciclo.
 *
 * Nunca devuelven el campo `password`: crear/editar/listar/probar solo exponen metadatos.
 */

type ProviderLike = Record<string, unknown>;

function sinSecretos(provider: object): ProviderLike {
  const copia: ProviderLike = { ...provider };
  delete copia.password;
  return copia;
}

function validarConexion(params: {
  protocol: string;
  typeDevice?: string | null;
  host?: string | null;
  port?: number | null;
  serialPort?: string | null;
  containerlabMode?: string | null;
}): string | null {
  // Containerlab se resuelve por perfil: `host` es opcional salvo en modo SSH. El modo se
  // valida aquí para no guardar un perfil que el runner no sabría interpretar.
  if (params.protocol === "SIMULATION" && params.typeDevice === "CONTAINERLAB") {
    const modo = String(params.containerlabMode ?? "").trim().toLowerCase();
    if (modo && !["auto", "local", "wsl", "ssh"].includes(modo)) {
      return `Modo Containerlab no válido: '${modo}'. Usa auto, local, wsl o ssh.`;
    }
    if (modo === "ssh" && !params.host?.trim()) {
      return "El modo SSH de Containerlab necesita 'host' (IP o nombre del servidor remoto).";
    }
    return null;
  }
  if (
    params.protocol === "SIMULATION" &&
    (params.typeDevice === "EVE_NG" ||
      params.typeDevice === "PNETLAB" ||
      params.typeDevice === "GNS3")
  ) {
    if (!params.host?.trim()) {
      return `La conexión ${params.typeDevice} necesita 'host' (la URL del servidor, por ejemplo https://192.168.1.50).`;
    }
  }
  if (params.protocol === "SSH" || params.protocol === "TELNET") {
    if (!params.host?.trim()) {
      return `La conexión ${params.protocol} necesita 'host' (IP o nombre del equipo); sin él no se puede conectar.`;
    }
    if (!params.port) {
      return `La conexión ${params.protocol} necesita 'port' (por ejemplo 22 para SSH o 23 para Telnet); sin él no se puede conectar.`;
    }
  }
  if (params.protocol === "SERIAL" && !params.serialPort?.trim()) {
    return "La conexión SERIAL necesita 'serialPort' (por ejemplo 'COM3' o '/dev/ttyUSB0'); sin él no se puede abrir el puerto.";
  }
  return null;
}

export const listDeviceProvidersTool = tool(
  async ({ filter }) => {
    // Mismo filtro que `DeviceTools` (fail-closed): en un turno de automatización el
    // descubrimiento solo ve los equipos del job. Sin esto el agente podía enumerar todos
    // los providerId del sistema y luego chocar contra la allowlist al conectar.
    const permitidos = equiposPermitidos();
    const providers = await prismaClient.deviceProviders.findMany({
      where: {
        ...(permitidos ? { id: { in: permitidos } } : {}),
        ...(filter?.protocol ? { protocol: filter.protocol } : {}),
        ...(filter?.typeDevice ? { typeDevice: filter.typeDevice } : {}),
      },
      select: {
        id: true,
        name: true,
        typeDevice: true,
        protocol: true,
        host: true,
        port: true,
        serialPort: true,
        serialBaudrate: true,
        username: true,
        status: true,
        isTemporary: true,
        insecureTls: true,
        containerlabMode: true,
        wslDistro: true,
        containerlabBin: true,
        dockerBin: true,
        labsRoot: true,
        isDefault: true,
        topologyId: true,
      },
      orderBy: { name: "asc" },
      take: 100,
    });

    return JSON.stringify({ success: true, count: providers.length, providers });
  },
  {
    name: "listDeviceProviders",
    description:
      "Lista las conexiones/dispositivos registrados (SSH, Telnet, serie, Packet Tracer, GNS3, EVE-NG, PNetLab, Containerlab) con su id, nombre, protocolo, host, puerto y estado. Llamala antes de editar, probar o borrar una conexión para obtener un id real. No expone contraseñas.",
    schema: z.object({
      filter: z
        .object({
          protocol: z.enum(PROTOCOLOS_DE_CONEXION).optional(),
          typeDevice: z.enum(TIPOS_DE_DISPOSITIVO).optional(),
        })
        .optional(),
    }),
  },
);

const createDeviceProviderTool = tool(
  async (args) =>
    responder(async () => {
      exigeStaff("createDeviceProvider");
      const problema = validarConexion({
        protocol: args.protocol,
        typeDevice: args.typeDevice,
        host: args.host,
        port: args.port,
        serialPort: args.serialPort,
        containerlabMode: args.containerlabMode,
      });
      if (problema) throw new AdminError(problema);

      const existente = await prismaClient.deviceProviders.findFirst({
        where: { name: args.name },
        select: {
          id: true,
          name: true,
          typeDevice: true,
          protocol: true,
          host: true,
          port: true,
          serialPort: true,
          serialBaudrate: true,
          username: true,
          status: true,
        },
      });
      if (existente) {
        return {
          success: true,
          created: false,
          reason: "Ya existe una conexión con ese nombre; no se sobrescribe.",
          hint: `Usa updateDeviceProvider con id '${existente.id}' si quieres cambiar host, puerto o credenciales.`,
          provider: sinSecretos(existente),
        };
      }

      const resultado = await deviceProviderService.create({
        name: args.name,
        typeDevice: args.typeDevice ?? "GENERIC",
        protocol: args.protocol,
        host: args.host,
        port: args.port,
        serialPort: args.serialPort,
        serialBaudrate: args.serialBaudrate,
        username: args.username,
        password: args.password,
        insecureTls: args.insecureTls,
        containerlabMode: args.containerlabMode,
        wslDistro: args.wslDistro,
        containerlabBin: args.containerlabBin,
        dockerBin: args.dockerBin,
        labsRoot: args.labsRoot,
        isDefault: args.isDefault,
      } as never);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: "createDeviceProvider",
        objetivo: args.name,
        resultado: "ok",
        detalle: { id: resultado.data?.id, protocol: args.protocol },
      });
      return {
        success: true,
        created: true,
        provider: resultado.data ? sinSecretos(resultado.data) : null,
      };
    }),
  {
    name: "createDeviceProvider",
    description:
      "Registra una nueva conexión (SSH, Telnet, puerto serie o simulación de Packet Tracer/GNS3/EVE-NG/PNetLab/Containerlab). SSH y Telnet exigen 'host' y 'port'; SERIAL exige 'serialPort'; EVE-NG/PNetLab exigen 'host' con la URL del servidor y aceptan 'insecureTls'. Containerlab usa 'host' como distro WSL (por ejemplo 'wsl:Containerlab'); si se omite, la distro se autodetecta. Es idempotente por nombre: si ya existe, devuelve created:false con la conexión existente y un hint para usar updateDeviceProvider; nunca la sobrescribe. Requiere rol ADMIN o STAFF y confirmación del usuario (HITL).",
    schema: z.object({
      name: z.string().min(1).max(200).describe("Nombre único de la conexión"),
      protocol: z.enum(PROTOCOLOS_DE_CONEXION),
      typeDevice: z.enum(TIPOS_DE_DISPOSITIVO).optional(),
      host: z
        .string()
        .max(300)
        .optional()
        .describe(
          "IP o nombre del equipo (obligatorio en SSH y TELNET). En Containerlab: 'wsl:<distro>' o el nombre de una distro WSL; vacío = autodetectar",
        ),
      port: z
        .number()
        .int()
        .min(1)
        .max(65535)
        .optional()
        .describe("Puerto TCP (obligatorio en SSH y TELNET; 22 SSH, 23 Telnet)"),
      serialPort: z
        .string()
        .max(50)
        .optional()
        .describe("Puerto serie (obligatorio en SERIAL; por ejemplo COM3)"),
      serialBaudrate: z.number().int().min(300).optional(),
      username: z.string().max(200).optional(),
      password: z.string().max(200).optional(),
      insecureTls: z
        .boolean()
        .optional()
        .describe("EVE-NG/PNetLab: aceptar certificado TLS autofirmado"),
      containerlabMode: z
        .enum(["auto", "local", "wsl", "ssh"])
        .optional()
        .describe("Containerlab: modo de ejecución (auto, local, wsl o ssh)"),
      wslDistro: z
        .string()
        .max(200)
        .optional()
        .describe("Containerlab: distro WSL; vacío en modo wsl = autodetectar"),
      containerlabBin: z
        .string()
        .max(300)
        .optional()
        .describe("Containerlab: ruta o nombre del binario containerlab"),
      dockerBin: z
        .string()
        .max(300)
        .optional()
        .describe("Containerlab: ruta o nombre del binario docker"),
      labsRoot: z
        .string()
        .max(500)
        .optional()
        .describe("Containerlab: raíz de laboratorios (.clab.yml)"),
      isDefault: z
        .boolean()
        .optional()
        .describe("Containerlab: perfil predeterminado (solo uno por tipo)"),
    }),
  },
);

const updateDeviceProviderTool = tool(
  async (args) =>
    responder(async () => {
      exigeStaff("updateDeviceProvider");
      const actual = await prismaClient.deviceProviders.findUnique({
        where: { id: args.id },
        select: {
          id: true,
          protocol: true,
          typeDevice: true,
          host: true,
          port: true,
          serialPort: true,
          containerlabMode: true,
          wslDistro: true,
        },
      });
      if (!actual) throw new AdminError(`Conexión '${args.id}' no encontrada.`);

      const protocol = args.protocol ?? actual.protocol;
      const typeDevice = args.typeDevice ?? actual.typeDevice;
      const containerlabMode = args.containerlabMode ?? actual.containerlabMode;
      const problema = validarConexion({
        protocol,
        typeDevice,
        host: args.host ?? actual.host,
        port: args.port ?? actual.port,
        serialPort: args.serialPort ?? actual.serialPort,
        containerlabMode,
      });
      if (problema) throw new AdminError(problema);

      const resultado = await deviceProviderService.update(args.id, {
        name: args.name,
        protocol: args.protocol,
        typeDevice: args.typeDevice,
        host: args.host,
        port: args.port,
        serialPort: args.serialPort,
        serialBaudrate: args.serialBaudrate,
        username: args.username,
        password: args.password,
        insecureTls: args.insecureTls,
        containerlabMode: args.containerlabMode,
        wslDistro: args.wslDistro,
        containerlabBin: args.containerlabBin,
        dockerBin: args.dockerBin,
        labsRoot: args.labsRoot,
        isDefault: args.isDefault,
      } as never);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: "updateDeviceProvider",
        objetivo: args.id,
        resultado: "ok",
        detalle: { protocol },
      });
      return {
        success: true,
        provider: resultado.data ? sinSecretos(resultado.data) : null,
      };
    }),
  {
    name: "updateDeviceProvider",
    description:
      "Actualiza una conexión existente (nombre, host, puerto, credenciales, puerto serie y perfil Containerlab: modo, distro WSL, binarios, raíz de laboratorios y perfil predeterminado). Solo se modifican los campos indicados; el resto se conserva. Si el protocolo resultante es SSH/TELNET se valida que sigan existiendo host y puerto, y si es SERIAL que exista serialPort. Requiere rol ADMIN o STAFF y confirmación del usuario (HITL).",
    schema: z.object({
      id: z.string().min(1).describe("Id de la conexión a actualizar"),
      name: z.string().min(1).max(200).optional(),
      protocol: z.enum(PROTOCOLOS_DE_CONEXION).optional(),
      typeDevice: z.enum(TIPOS_DE_DISPOSITIVO).optional(),
      host: z.string().max(300).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      serialPort: z.string().max(50).optional(),
      serialBaudrate: z.number().int().min(300).optional(),
      username: z.string().max(200).optional(),
      password: z.string().max(200).optional(),
      insecureTls: z
        .boolean()
        .optional()
        .describe("EVE-NG/PNetLab: aceptar certificado TLS autofirmado"),
      containerlabMode: z.enum(["auto", "local", "wsl", "ssh"]).optional(),
      wslDistro: z.string().max(200).optional(),
      containerlabBin: z.string().max(300).optional(),
      dockerBin: z.string().max(300).optional(),
      labsRoot: z.string().max(500).optional(),
      isDefault: z.boolean().optional(),
    }),
  },
);

const deleteDeviceProviderTool = tool(
  async ({ id }) =>
    responder(async () => {
      exigeAdmin("deleteDeviceProvider");
      const actual = await prismaClient.deviceProviders.findUnique({
        where: { id },
        select: { id: true, name: true },
      });
      if (!actual) throw new AdminError(`Conexión '${id}' no encontrada.`);
      const resultado = await deviceProviderService.delete(id);
      if (!resultado.success) throw new AdminError(resultado.message);
      await auditar({
        accion: "deleteDeviceProvider",
        objetivo: actual.name,
        resultado: "ok",
      });
      return { success: true, deletedId: id };
    }),
  {
    name: "deleteDeviceProvider",
    description:
      "Elimina permanentemente una conexión/dispositivo registrado. Es destructivo e irreversible: requiere rol ADMIN y confirmación explícita del usuario (HITL dangerous).",
    schema: z.object({ id: z.string().min(1) }),
  },
);

export const testDeviceProviderConnectionTool = tool(
  async ({ id }) =>
    responder(async () => {
      exigeStaff("testDeviceProviderConnection");
      const provider = await prismaClient.deviceProviders.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          protocol: true,
          typeDevice: true,
          host: true,
          port: true,
          username: true,
          password: true,
          insecureTls: true,
          containerlabMode: true,
          wslDistro: true,
          containerlabBin: true,
          dockerBin: true,
          labsRoot: true,
          isDefault: true,
        },
      });
      if (!provider) throw new AdminError(`Conexión '${id}' no encontrada.`);

      if (provider.typeDevice === "EVE_NG" || provider.typeDevice === "PNETLAB") {
        const options = {
          baseUrl: provider.host ?? "",
          username: provider.username,
          password: provider.password,
          tlsVerify: !provider.insecureTls,
          timeoutMs: envConfig.LAB_HTTP_TIMEOUT_MS,
        };
        try {
          const cliente =
            provider.typeDevice === "EVE_NG" ? new EveNgClient(options) : new PnetLabClient(options);
          await cliente.login();
          const health = await cliente.health();
          await prismaClient.deviceProviders
            .update({
              where: { id },
              data: { status: health.ok ? "ONLINE" : "UNREACHABLE" },
            })
            .catch(() => undefined);
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: health.ok ? "ok" : "error",
            detalle: { mode: health.mode, version: health.version },
          });
          return {
            success: health.ok,
            protocol: "SIMULATION",
            typeDevice: provider.typeDevice,
            detail: health.message,
            mode: health.mode,
            version: health.version,
            latencyMs: health.latencyMs,
          };
        } catch (error) {
          const detalle = error instanceof Error ? error.message : "Error de conexión";
          await prismaClient.deviceProviders
            .update({ where: { id }, data: { status: "UNREACHABLE" } })
            .catch(() => undefined);
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: "error",
            detalle: { error: detalle },
          });
          return { success: false, protocol: "SIMULATION", typeDevice: provider.typeDevice, detail: detalle };
        }
      }

      if (provider.typeDevice === "CONTAINERLAB") {
        const perfil = parseContainerlabProfile(provider, await detectWslDistros());
        try {
          const caps = await containerlabService.capabilitiesFor(true, perfil ?? undefined);
          const online = caps.docker.available && caps.containerlab.available;
          await prismaClient.deviceProviders
            .update({
              where: { id },
              data: { status: online ? "ONLINE" : "UNREACHABLE" },
            })
            .catch(() => undefined);
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: online ? "ok" : "error",
            detalle: { mode: caps.mode, wsl: caps.wsl, requirements: caps.requirements },
          });
          return {
            success: online,
            protocol: "SIMULATION",
            typeDevice: "CONTAINERLAB",
            status: online ? "ONLINE" : "UNREACHABLE",
            mode: caps.mode,
            wsl: caps.wsl,
            version: caps.containerlab.version,
            requirements: caps.requirements,
            detail: online
              ? `Containerlab disponible en ${caps.mode}${caps.wsl.selected ? ` (${caps.wsl.selected})` : ""}.`
              : `Containerlab no está listo: ${caps.requirements.join(" ") || "revisa Docker y el binario containerlab"}`,
          };
        } catch (error) {
          const detalle = error instanceof Error ? error.message : "Error de conexión";
          await prismaClient.deviceProviders
            .update({ where: { id }, data: { status: "UNREACHABLE" } })
            .catch(() => undefined);
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: "error",
            detalle: { error: detalle },
          });
          return {
            success: false,
            protocol: "SIMULATION",
            typeDevice: "CONTAINERLAB",
            status: "UNREACHABLE",
            detail: detalle,
          };
        }
      }

      if (provider.typeDevice === "PACKET_TRACER") {
        // Packet Tracer no tiene servidor al que consultar: la prueba real es si la
        // extensión está enganchada al bridge del backend (mismo criterio que DevicesRouter).
        const connected = simulationBridge.isPacketTracerConnected;
        await prismaClient.deviceProviders
          .update({
            where: { id },
            data: { status: connected ? "ONLINE" : "UNREACHABLE" },
          })
          .catch(() => undefined);
        await auditar({
          accion: "testDeviceProviderConnection",
          objetivo: provider.name,
          resultado: connected ? "ok" : "error",
          detalle: { connected },
        });
        return {
          success: connected,
          protocol: "SIMULATION",
          typeDevice: "PACKET_TRACER",
          status: connected ? "ONLINE" : "UNREACHABLE",
          detail: connected
            ? "Extensión de Packet Tracer conectada y lista."
            : "No hay ninguna extensión Packet Tracer conectada al backend. Abre Packet Tracer con la extensión activa e inténtalo de nuevo.",
        };
      }

      if (provider.typeDevice === "GNS3") {
        const cliente = await Gns3Client.forRequest(id);
        const resultado = await cliente.testConnection();
        return {
          success: resultado.ok !== false,
          protocol: provider.protocol,
          typeDevice: provider.typeDevice,
          detail: resultado,
        };
      }

      if (provider.protocol === "SSH") {
        const cliente = await SshClient.fromProviderId(id);
        try {
          await cliente.connect();
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: "ok",
          });
          return { success: true, protocol: "SSH", detail: "Conectado correctamente" };
        } catch (error) {
          const detalle =
            error instanceof Error ? error.message : "Error de conexión SSH";
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: "error",
            detalle: { error: detalle },
          });
          return { success: false, protocol: "SSH", detail: detalle };
        } finally {
          await cliente.disconnect();
        }
      }

      if (provider.protocol === "TELNET") {
        const cliente = await TelnetClient.fromProviderId(id);
        try {
          await cliente.connect();
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: "ok",
          });
          return { success: true, protocol: "TELNET", detail: "Conectado correctamente" };
        } catch (error) {
          const detalle =
            error instanceof Error ? error.message : "Error de conexión Telnet";
          await auditar({
            accion: "testDeviceProviderConnection",
            objetivo: provider.name,
            resultado: "error",
            detalle: { error: detalle },
          });
          return { success: false, protocol: "TELNET", detail: detalle };
        } finally {
          await cliente.disconnect();
        }
      }

      return {
        success: true,
        protocol: provider.protocol,
        detail: `Dispositivo ${provider.typeDevice} registrado; sin prueba de conectividad automática para este tipo.`,
      };
    }),
  {
    name: "testDeviceProviderConnection",
    description:
      "Comprueba si una conexión registrada responde: GNS3 consulta el endpoint de estado, Packet Tracer comprueba si la extensión está conectada al backend, EVE-NG/PNetLab validan login y salud por su API, Containerlab comprueba Docker, el binario y la distro WSL seleccionada (nunca pide contraseña), SSH abre una conexión real de prueba y TELNET abre y cierra una conexión real. Para SERIAL solo confirma que el registro existe. Es de solo lectura: no pide aprobación.",
    schema: z.object({ id: z.string().min(1) }),
  },
);

export const CONNECTION_ADMIN_TOOLS = [
  listDeviceProvidersTool,
  createDeviceProviderTool,
  updateDeviceProviderTool,
  deleteDeviceProviderTool,
  testDeviceProviderConnectionTool,
] as const;

/** Catálogo para STAFF: sin el borrado destructivo (solo ADMIN). */
export const CONNECTION_ADMIN_TOOLS_STAFF = CONNECTION_ADMIN_TOOLS.filter(
  (t) => t.name !== "deleteDeviceProvider",
);
