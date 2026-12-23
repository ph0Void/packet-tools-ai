import { prismaClient } from "@/prisma/lib/PrismaClient";
import { requestContext } from "@/utils/RequestContext";
import { Logger } from "@/utils/Logger";
import { envConfig } from "@/config/EnvConfig";

export const HERRAMIENTAS_DE_CRON = new Set([
  "createCronJob",
  "updateCronJob",
  "toggleCronJob",
  "deleteCronJob",
]);

export const HERRAMIENTAS_OCULTAS_EN_CRON = new Set([
  ...HERRAMIENTAS_DE_CRON,
  "listCronJobs",
]);

// Una automatización no administra la configuración de conexiones: podría repuntar el
// job o crear un equipo fuera de su alcance. La lectura/prueba sigue disponible.
export const HERRAMIENTAS_DE_CONEXION_BLOQUEADAS_EN_CRON = new Set([
  "createDeviceProvider",
  "updateDeviceProvider",
  "deleteDeviceProvider",
]);

export const HERRAMIENTAS_DE_MCP = new Set([
  "listMcpServers",
  "createMcpServer",
  "updateMcpServer",
  "deleteMcpServer",
  "testMcpServer",
  "syncMcpServer",
]);

export const HERRAMIENTAS_DE_MODELOS = new Set([
  "listModelProviders",
  "createModelProvider",
  "updateModelProvider",
  "deleteModelProvider",
]);

export const HERRAMIENTAS_DE_PACKET_TRACER = new Set([
  "createTopology",
  "addDevice",
  "addModule",
  "addLink",
  "removeDevice",
  "removeLink",
  "configurePcIp",
  "configureIosDevice",
  "getNetwork",
  "getDeviceInfo",
  "setSimulationMode",
  "getSimulationStatus",
  "stepSimulation",
  "sendPdu",
  "renameDevice",
  "moveDevice",
  "setPower",
  "getPduResults",
  "getCommandLog",
  "runDeviceCommand",
  "validateTopology",
  "listDeviceModels",
  "listDeviceModules",
  "subnetCalc",
  "getDeviceConfig",
  "generateNetworkReport",
  "qaTopologySuite",
  "pingTopology",
  "reachMatrix",
  "readDeviceConsole",
  "getRoutingTable",
  "getVlanConfiguration",
  "getDeviceMetrics",
  "validateSecurityConfig",
  "saveDeviceConfig",
  "restoreDeviceConfig",
  "exportTopologyFile",
  "importTopologyFile",
  "clearWorkspace",
  "simulateLinkFailure",
  "restoreLink",
  "getDeviceApi",
  "getIotState",
  "getCloudInfo",
  "mcuProject",
  "configureCloudConnection",
]);

export const HERRAMIENTAS_DE_GNS3 = new Set([
  "listGns3Projects",
  "findGns3Project",
  "getGns3Project",
  "openGns3Project",
  "closeGns3Project",
  "deleteGns3Project",
  "createGns3Project",
  "createGns3Node",
  "connectGns3Nodes",
  "controlGns3NodePower",
  "getGns3Templates",
  "listGns3Nodes",
  "listGns3Links",
  "testGns3Connectivity",
  "sendGns3ConsoleCommands",
  "openGns3Console",
  "listGns3Snapshots",
  "createGns3Snapshot",
  "restoreGns3Snapshot",
  "deleteGns3Snapshot",
  "getGns3ProjectStats",
  "listGns3NodeFiles",
  "readGns3NodeLog",
  "getGns3ServerResources",
  "getGns3Template",
  "createGns3Template",
  "updateGns3Template",
  "deleteGns3Template",
  "duplicateGns3Template",
  "startGns3LinkCapture",
  "stopGns3LinkCapture",
  "getGns3LinkCapture",
  "downloadGns3LinkPcap",
  "exportGns3Project",
  "importGns3Project",
  "autoLayoutGns3Project",
]);

// Fase 1: ninguna operación de laboratorio virtual desde una automatización. Encender o
// apagar nodos comparte host y credenciales con los servidores EVE-NG/PNetLab, así que la
// allowlist de equipos no basta para acotar el riesgo.
export const HERRAMIENTAS_DE_LABS = new Set([
  "lab_connections_list",
  "lab_health",
  "lab_list",
  "lab_nodes_list",
  "lab_node_start",
  "lab_node_stop",
  "lab_node_restart",
  "lab_deploy",
  "lab_destroy",
  "lab_console",
  "lab_console_commands",
  "lab_node_config_get",
  "lab_node_config_push",
  "lab_node_config_export",
  "lab_node_wipe",
  "lab_snapshots_list",
  "lab_snapshot_create",
  "lab_snapshot_restore",
  "lab_snapshot_clone",
  "lab_snapshot_delete",
  "lab_boot_configs_list",
  "lab_boot_config_select",
  "lab_images_list",
  "lab_template_options",
  "lab_running_list",
  "lab_node_add",
  "lab_node_delete",
  "lab_link_connect",
  "lab_link_disconnect",
  "lab_folder_create",
  "lab_folder_delete",
  "lab_clone",
  "lab_move",
  "lab_rename",
  "lab_backup_download",
  "lab_backup_upload",
  "lab_stop",
  "lab_console_send",
  "lab_console_read",
  "clab_capabilities",
  "clab_list",
  "clab_get",
  "clab_get_topology",
  "clab_validate",
  "clab_templates",
  "clab_generate_topology",
  "clab_layout",
  "clab_design_topology",
  "clab_edit_topology",
  "clab_save_topology",
  "clab_deploy",
  "clab_destroy",
  "clab_start",
  "clab_stop",
  "clab_restart",
  "clab_node_action",
  "clab_node_logs",
  "clab_exec",
  "clab_save_config",
  "clab_impairment_set",
  "clab_impairment_show",
  "clab_impairment_reset",
  "clab_link_state",
  "clab_inventory_sync",
  "clab_generate_clos",
  "clab_node_config_get",
  "clab_apply_config",
  "clab_set_startup_config",
  "clab_wait_ready",
  "clab_ping",
  "clab_list_images",
  "clab_pull_image",
  "clab_node_interfaces",
]);

const CLAVES_DE_EQUIPO = ["providerId", "deviceProviderId"] as const;

export function equiposPermitidos(): string[] | null {
  const lista = requestContext.getStore()?.deviceAllowlist;
  if (lista == null) return null;
  return [...lista];
}

export function esTurnoDeCron(): boolean {
  return requestContext.getStore()?.origin === "cron";
}

/**
 * Las tools de terceros nunca se ejecutan fuera del chat en v1: `MCP_ENABLED_IN_CRON` es
 * `false` por defecto y solo se habilita de forma explícita desde la configuración.
 */
export function mcpHabilitadoFueraDeChat(): boolean {
  return envConfig.MCP_ENABLED_IN_CRON;
}

export function bloquearToolMcp(toolName: string): string | null {
  if (!toolName.startsWith("mcp__")) return null;
  const origen = requestContext.getStore()?.origin ?? "chat";
  if (origen === "chat" || mcpHabilitadoFueraDeChat()) return null;
  Logger.warning({
    message: `[MCP] '${toolName}' bloqueada fuera del chat`,
    data: { herramienta: toolName, origen },
  });
  return (
    `[MCP_BLOQUEADO] La herramienta '${toolName}' pertenece a un servidor MCP externo y ` +
    "solo se puede ejecutar desde una conversación con el usuario delante. " +
    "No la reintentes: continúa la tarea con las herramientas nativas."
  );
}

export function providerIdDe(args: unknown): string | null {
  if (!args || typeof args !== "object") return null;
  const registro = args as Record<string, unknown>;
  for (const clave of CLAVES_DE_EQUIPO) {
    const valor = registro[clave];
    if (typeof valor === "string" && valor.trim()) return valor.trim();
  }
  return null;
}

async function haySimuladorPermitido(
  permitidos: string[],
  typeDevice: "PACKET_TRACER" | "GNS3",
): Promise<boolean> {
  if (permitidos.length === 0) return false;
  const proveedor = await prismaClient.deviceProviders.findFirst({
    where: {
      id: { in: permitidos },
      typeDevice,
      protocol: "SIMULATION",
    },
    select: { id: true },
  });
  return Boolean(proveedor);
}

export async function bloquearToolPorAlcance(
  toolName: string,
  input: Record<string, unknown>,
): Promise<string | null> {
  const permitidos = equiposPermitidos();
  if (!permitidos) return null;

  // Las tools de conexión tienen una superficie propia: `create` no tiene providerId y
  // `update`/`delete`/`test` usan `id`. Sin este bloque, un job restringido podía crear
  // una conexión nueva o repuntar el host de una permitida y salir del alcance.
  if (
    toolName === "createDeviceProvider" ||
    toolName === "updateDeviceProvider" ||
    toolName === "deleteDeviceProvider"
  ) {
    Logger.warning({
      message: `[ALLOWLIST] '${toolName}' bloqueada: un turno con alcance no puede gestionar conexiones.`,
      data: { herramienta: toolName, permitidos },
    });
    return (
      `[ALLOWLIST] '${toolName}' no está disponible en una automatización con equipos asignados: ` +
      "gestionar conexiones podría repuntar el job fuera de su alcance. Usa los equipos del job y sus ids."
    );
  }

  if (toolName === "testDeviceProviderConnection") {
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id || !permitidos.includes(id)) {
      return (
        `[ALLOWLIST] La conexión '${id || "(sin id)"}' no pertenece a esta automatización: ` +
        "solo puedes probar los equipos asignados al job."
      );
    }
    return null;
  }

  const providerId = providerIdDe(input);

  if (HERRAMIENTAS_DE_LABS.has(toolName)) {
    if (!providerId || !permitidos.includes(providerId)) {
      Logger.warning({
        message: `[ALLOWLIST] '${toolName}' bloqueada: el turno no indica una conexión EVE-NG/PNetLab permitida.`,
        data: { herramienta: toolName, providerId, permitidos },
      });
      return (
        `[ALLOWLIST] '${toolName}' necesita el 'providerId' de una conexión EVE-NG/PNetLab asignada al job. ` +
        "Las operaciones de laboratorio sin providerId no están permitidas en una automatización con alcance."
      );
    }
    const proveedor = await prismaClient.deviceProviders.findFirst({
      where: {
        id: providerId,
        typeDevice: { in: ["EVE_NG", "PNETLAB"] },
        protocol: "SIMULATION",
      },
      select: { id: true },
    });
    if (!proveedor) {
      Logger.warning({
        message: `[ALLOWLIST] '${toolName}' bloqueada: el providerId no es una conexión EVE-NG/PNetLab.`,
        data: { herramienta: toolName, providerId, permitidos },
      });
      return (
        `[ALLOWLIST] La conexión '${providerId}' no es un servidor EVE-NG/PNetLab asignado al job. ` +
        "Solo se permiten conexiones EVE_NG/PNETLAB con protocolo SIMULATION incluidas en el alcance."
      );
    }
    return null;
  }

  const simulador = !providerId
    ? HERRAMIENTAS_DE_PACKET_TRACER.has(toolName)
      ? "PACKET_TRACER"
      : HERRAMIENTAS_DE_GNS3.has(toolName)
        ? "GNS3"
        : null
    : null;

  if (simulador) {
    if (await haySimuladorPermitido(permitidos, simulador)) return null;
    Logger.warning({
      message: `[ALLOWLIST] '${toolName}' bloqueada: el job no tiene ningún equipo ${simulador}.`,
      data: { herramienta: toolName, permitidos },
    });
    const scope =
      simulador === "GNS3"
        ? "el servidor GNS3 y las consolas de sus nodos"
        : "el espacio de trabajo de Packet Tracer";
    return (
      `[ALLOWLIST] '${toolName}' opera ${scope}, que no forma parte de esta automatización. ` +
      "Este turno solo puede operar sobre los equipos asignados al job; usa las tools de conexión directa con sus ids."
    );
  }

  if (!providerId || permitidos.includes(providerId)) return null;

  Logger.warning({
    message: `[ALLOWLIST] '${toolName}' bloqueada: el equipo '${providerId}' no pertenece a la automatización.`,
    data: { herramienta: toolName, providerId, permitidos },
  });
  return (
    `[ALLOWLIST] El equipo '${providerId}' no pertenece a esta automatización: este turno ` +
    "solo puede operar sobre los equipos asignados al job. Usa uno de los ids del bloque " +
    "<equipos_del_job>; no busques ni pruebes otros dispositivos."
  );
}

export function bloquearToolDeCron(toolName: string): string | null {
  if (!esTurnoDeCron()) return null;
  if (HERRAMIENTAS_DE_CONEXION_BLOQUEADAS_EN_CRON.has(toolName)) {
    return (
      `[CRON_BLOQUEADO] La herramienta '${toolName}' no está disponible desde una automatización: ` +
      "un job no puede crear, repuntar ni borrar conexiones. Usa los equipos ya asignados al job."
    );
  }
  if (HERRAMIENTAS_DE_MCP.has(toolName) || HERRAMIENTAS_DE_MODELOS.has(toolName)) {
    Logger.warning({
      message: `[CRON] '${toolName}' bloqueada: una automatización no administra servidores MCP ni proveedores de modelos.`,
      data: { herramienta: toolName },
    });
    return (
      `[CRON_BLOQUEADO] La herramienta '${toolName}' no está disponible desde una automatización: ` +
      "un job no administra servidores MCP ni proveedores de modelos. Informa al usuario y continúa con la tarea del job."
    );
  }
  if (HERRAMIENTAS_DE_LABS.has(toolName)) {
    Logger.warning({
      message: `[CRON] '${toolName}' bloqueada: ninguna operación de laboratorio virtual desde una automatización.`,
      data: { herramienta: toolName },
    });
    return (
      `[CRON_BLOQUEADO] La herramienta '${toolName}' no está disponible desde una automatización: ` +
      "la fase 1 no permite operar laboratorios EVE-NG/PNetLab desde cron. Informa al usuario y continúa con la tarea del job."
    );
  }
  if (!HERRAMIENTAS_OCULTAS_EN_CRON.has(toolName)) return null;
  return (
    `[CRON_BLOQUEADO] La herramienta '${toolName}' no está disponible desde una automatización. ` +
    "Un job no puede gestionar ni listar la programación; informa al usuario y continúa con la tarea del job."
  );
}
