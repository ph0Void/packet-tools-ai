import { z } from "zod";
import { tool } from "@/agent/tools/defineTool";
import { solicitarApertura } from "@/agent/tools/OpenConsoleTools";
import { TelnetClient } from "@/client/TelnetClient";
import {
  virtualLabService,
  type LabActor,
  type LabBootConfigDto,
  type LabConnectionDto,
  type LabNodeDto,
  type LabSnapshotDto,
  type LabSummaryDto,
} from "@/labs/virtual/VirtualLabService";
import { LabError } from "@/labs/virtual/errors";
import { requestContext } from "@/utils/RequestContext";
import { envConfig } from "@/config/EnvConfig";
import { CONTAINERLAB_TOOLS } from "./ContainerlabTool";

const MAX_NODOS_POR_LOTE = envConfig.LAB_MAX_NODES_PER_OPERATION;

const connectionRefSchema = {
  providerId: z
    .string()
    .optional()
    .describe(
      "Id of the EVE-NG/PNetLab connection saved in /dashboard/connection. Omit it to use the turn's connection or the most recent lab connection.",
    ),
};

const labRefSchema = {
  labPath: z
    .string()
    .optional()
    .describe("Lab path returned by lab_list (for example /User/lab.unl)"),
  labName: z
    .string()
    .optional()
    .describe("Lab name (exact first, then partial); alternative to labPath"),
};

const nodeRefSchema = {
  nodeId: z.string().optional().describe("Node id returned by lab_nodes_list"),
  nodeName: z
    .string()
    .optional()
    .describe("Node name (exact first, then partial); alternative to nodeId"),
};

function actorActual(): LabActor {
  const ctx = requestContext.getStore();
  if (!ctx?.id) {
    throw new Error("No hay un usuario autenticado en este turno.");
  }
  return { id: ctx.id, role: String(ctx.role ?? "USER") };
}

function providerDelTurno(explicito?: string | null): string | null {
  if (explicito?.trim()) return explicito.trim();
  const ctx = requestContext.getStore();
  return ctx?.connectionProviderId ?? ctx?.mentionedProviderId ?? null;
}

function resumenConexion(connection: LabConnectionDto) {
  return {
    providerId: connection.id,
    name: connection.name,
    provider: connection.provider,
    url: connection.baseUrl,
    username: connection.username,
    hasPassword: connection.hasPassword,
    tlsVerify: connection.tlsVerify,
    status: connection.status,
  };
}

function resumenLab(lab: LabSummaryDto) {
  return {
    path: lab.path,
    name: lab.name,
    provider: lab.provider,
    nodes: lab.nodeCount,
    runningNodes: lab.runningNodes,
    modified: lab.updatedAt,
  };
}

function resumenNodo(nodo: LabNodeDto) {
  return {
    nodeId: nodo.externalId,
    name: nodo.name,
    type: nodo.type,
    template: nodo.template,
    status: nodo.status,
    console: nodo.console
      ? `${nodo.console.protocol} ${nodo.console.host}:${nodo.console.port ?? "?"}`
      : null,
  };
}

async function resolverLab(
  providerId: string | null | undefined,
  input: { labPath?: string; labName?: string },
): Promise<{ connection: LabConnectionDto; lab: LabSummaryDto }> {
  return virtualLabService.resolverLab(actorActual(), providerId, {
    labPath: input.labPath ?? null,
    labName: input.labName ?? null,
  });
}

function validarNodeId(valor: string | undefined | null, campo = "nodeId"): string | null {
  if (valor === undefined || valor === null) return null;
  const texto = valor.trim();
  if (!texto) return null;
  if (!/^\d+$/.test(texto)) {
    throw new Error(
      `El ${campo} '${texto}' no es válido: usa el id numérico devuelto por lab_nodes_list / lab_node_add.`,
    );
  }
  return texto;
}

async function resolverNodo(
  providerId: string | null | undefined,
  labPath: string,
  input: { nodeId?: string; nodeName?: string },
): Promise<LabNodeDto> {
  const nodos = await virtualLabService.listNodes(actorActual(), providerId, labPath);
  const idValidado = validarNodeId(input.nodeId);
  const idBuscado = idValidado;
  if (idBuscado) {
    const encontrado = nodos.find((nodo) => nodo.externalId === idBuscado);
    if (!encontrado) {
      throw new Error(
        `No se encontró el nodo con id '${idBuscado}'. Usa lab_nodes_list para ver los nodos reales.`,
      );
    }
    return encontrado;
  }

  const nombreBuscado = input.nodeName?.trim().toLowerCase();
  if (!nombreBuscado) {
    throw new Error("Indica 'nodeId' o 'nodeName' para elegir el nodo.");
  }

  const exactos = nodos.filter((nodo) => nodo.name.toLowerCase() === nombreBuscado);
  const candidatos =
    exactos.length > 0
      ? exactos
      : nodos.filter((nodo) => nodo.name.toLowerCase().includes(nombreBuscado));

  if (candidatos.length === 0) {
    throw new Error(
      `No se encontró ningún nodo cuyo nombre coincida con '${input.nodeName}'. Usa lab_nodes_list para ver los nombres reales.`,
    );
  }
  if (candidatos.length > 1) {
    const nombres = candidatos.map((nodo) => `"${nodo.name}" (${nodo.externalId})`).join(", ");
    throw new Error(
      `Ambigüedad: varios nodos coinciden con '${input.nodeName}': ${nombres}. Repite la operación con 'nodeId'.`,
    );
  }
  return candidatos[0];
}

async function resolverSnapshot(
  providerId: string | null | undefined,
  labPath: string,
  input: { snapshotId?: string; snapshotName?: string },
): Promise<LabSnapshotDto> {
  const resultado = await virtualLabService.listarSnapshots(actorActual(), {
    providerId,
    labPath,
  });
  const snapshots = resultado.snapshots;
  const idBuscado = input.snapshotId?.trim();
  if (idBuscado) {
    const encontrado = snapshots.find((snapshot) => snapshot.id === idBuscado);
    if (!encontrado) throw new Error(`No se encontró el snapshot '${idBuscado}'.`);
    return encontrado;
  }
  const nombreBuscado = input.snapshotName?.trim().toLowerCase();
  if (!nombreBuscado) throw new Error("Indica 'snapshotId' o 'snapshotName'.");
  const exactos = snapshots.filter((snapshot) => snapshot.name.toLowerCase() === nombreBuscado);
  const candidatos =
    exactos.length > 0
      ? exactos
      : snapshots.filter((snapshot) => snapshot.name.toLowerCase().includes(nombreBuscado));
  if (candidatos.length === 0) throw new Error(`No se encontró el snapshot '${input.snapshotName}'.`);
  if (candidatos.length > 1) {
    throw new Error(
      `Ambigüedad: varios snapshots coinciden. Usa 'snapshotId': ${candidatos
        .map((snapshot) => `"${snapshot.name}" (${snapshot.id})`)
        .join(", ")}`,
    );
  }
  return candidatos[0];
}

async function resolverBootConfig(
  providerId: string | null | undefined,
  labPath: string,
  input: { configId?: string; configName?: string },
): Promise<LabBootConfigDto> {
  const resultado = await virtualLabService.listarBootConfigs(actorActual(), {
    providerId,
    labPath,
  });
  const configs = resultado.configs;
  const idBuscado = input.configId?.trim();
  if (idBuscado) {
    const encontrado = configs.find((config) => config.id === idBuscado);
    if (!encontrado) throw new Error(`No se encontró la configuración '${idBuscado}'.`);
    return encontrado;
  }
  const nombreBuscado = input.configName?.trim().toLowerCase();
  if (!nombreBuscado) throw new Error("Indica 'configId' o 'configName'.");
  const encontrado = configs.find((config) => config.name.toLowerCase() === nombreBuscado);
  if (!encontrado) throw new Error(`No se encontró la configuración '${input.configName}'.`);
  return encontrado;
}

async function resolverNodoReferencia(
  providerId: string | null | undefined,
  labPath: string,
  referencia: string,
  etiqueta: string,
): Promise<LabNodeDto> {
  const buscado = String(referencia ?? "").trim();
  if (!buscado) throw new Error(`Indica el nodo ${etiqueta} por id o por nombre.`);
  const nodos = await virtualLabService.listNodes(actorActual(), providerId, labPath);
  const porId = nodos.find((nodo) => nodo.externalId === buscado);
  if (porId) return porId;
  const nombreBuscado = buscado.toLowerCase();
  const exactos = nodos.filter((nodo) => nodo.name.toLowerCase() === nombreBuscado);
  const candidatos =
    exactos.length > 0
      ? exactos
      : nodos.filter((nodo) => nodo.name.toLowerCase().includes(nombreBuscado));
  if (candidatos.length === 1) return candidatos[0];
  if (candidatos.length === 0) {
    throw new Error(
      `No se encontró el nodo ${etiqueta} '${buscado}'. Usa lab_nodes_list para ver los nodos reales.`,
    );
  }
  throw new Error(
    `Ambigüedad al elegir el nodo ${etiqueta} '${buscado}': ${candidatos
      .map((nodo) => `"${nodo.name}" (${nodo.externalId})`)
      .join(", ")}. Repite con el id del nodo.`,
  );
}

function json(valor: unknown): string {
  return JSON.stringify(valor);
}

export const labConnectionsListTool = tool(
  async () => {
    const actor = actorActual();
    const connections = await virtualLabService.listConnections(actor);
    return json({
      success: true,
      connections: connections.map(resumenConexion),
      message:
        connections.length === 0
          ? "No hay conexiones EVE-NG/PNetLab. Un ADMIN debe crearlas en /dashboard/connection con tipo EVE-NG o PNetLab y protocolo SIMULATION."
          : "Usa 'providerId' para dirigir las operaciones a una conexión concreta.",
    });
  },
  {
    name: "lab_connections_list",
    description:
      "Lists the EVE-NG/PNetLab connections saved in the app's Connections module (id, name, provider, URL, user, TLS policy). Never returns passwords. Use it when several lab servers exist.",
    schema: z.object({}),
  },
);

export const labHealthTool = tool(
  async ({ providerId }) => {
    const actor = actorActual();
    const health = await virtualLabService.health(actor, providerDelTurno(providerId));
    return json({
      success: health.ok,
      connection: resumenConexion(health.connection),
      ok: health.ok,
      version: health.version,
      latencyMs: health.latencyMs,
      mode: health.mode,
      message: health.message,
    });
  },
  {
    name: "lab_health",
    description:
      "Checks login and latency against an EVE-NG/PNetLab connection and returns the detected API mode/version. Use it when a lab operation fails with authentication, TLS or connection errors.",
    schema: z.object({ ...connectionRefSchema }),
  },
);

export const labListTool = tool(
  async ({ providerId }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.listLabs(actor, providerDelTurno(providerId));
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      labs: resultado.labs.map(resumenLab),
      message:
        resultado.labs.length === 0
          ? "No se encontraron laboratorios. Comprueba que la conexión esté accesible y que el servidor tenga labs creados."
          : undefined,
    });
  },
  {
    name: "lab_list",
    description:
      "Lists the EVE-NG/PNetLab labs of a saved connection with their real path, name and status counters. Use the returned 'labPath' with the rest of the lab_* tools.",
    schema: z.object({ ...connectionRefSchema }),
  },
);

export const labNodesListTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(
      providerDelTurno(input.providerId),
      input,
    );
    const nodos = await virtualLabService.listNodes(actor, connection.id, lab.path);
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      nodes: nodos.map((nodo) => ({
        ...resumenNodo(nodo),
        image: nodo.image,
        interfaces: nodo.interfaces,
      })),
    });
  },
  {
    name: "lab_nodes_list",
    description:
      "Lists the nodes of one EVE-NG/PNetLab lab with id, name, type, power status and console target. Use it to get the node IDs before start/stop/restart/console operations.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema }),
  },
);

async function accionNodos(
  input: {
    providerId?: string;
    labPath?: string;
    labName?: string;
    nodes: string[];
  },
  accion: "start" | "stop" | "restart",
) {
  const actor = actorActual();
  const providerId = providerDelTurno(input.providerId);
  const { connection, lab } = await resolverLab(providerId, input);
  const nodos = await virtualLabService.listNodes(actor, connection.id, lab.path);
  const referencias = (input.nodes ?? []).slice(0, MAX_NODOS_POR_LOTE);
  if (referencias.length === 0) throw new Error("Indica al menos un nodo en 'nodes'.");

  const elegidos: LabNodeDto[] = [];
  const noEncontrados: string[] = [];
  for (const referencia of referencias) {
    const texto = String(referencia ?? "").trim();
    if (!texto) continue;
    const porId = nodos.find((nodo) => nodo.externalId === texto);
    if (porId) {
      elegidos.push(porId);
      continue;
    }
    const buscado = texto.toLowerCase();
    const exactos = nodos.filter((nodo) => nodo.name.toLowerCase() === buscado);
    const candidatos =
      exactos.length > 0
        ? exactos
        : nodos.filter((nodo) => nodo.name.toLowerCase().includes(buscado));
    if (candidatos.length === 1) elegidos.push(candidatos[0]);
    else if (candidatos.length === 0) noEncontrados.push(texto);
    else {
      throw new Error(
        `Ambigüedad al elegir '${texto}': ${candidatos
          .map((nodo) => `"${nodo.name}" (${nodo.externalId})`)
          .join(", ")}. Usa el id del nodo.`,
      );
    }
  }

  const resultados: Array<Record<string, unknown>> = noEncontrados.map((texto) => ({
    nodeId: texto,
    name: texto,
    ok: false,
    error: `No se encontró el nodo '${texto}' en el laboratorio.`,
  }));

  for (const nodo of elegidos) {
    try {
      const resultado = await virtualLabService.accionNodo(actor, {
        providerId: connection.id,
        labPath: lab.path,
        nodeId: nodo.externalId,
        action: accion,
      });
      resultados.push({
        nodeId: nodo.externalId,
        name: nodo.name,
        ok: true,
        confirmed: resultado.confirmed,
        status: resultado.node?.status ?? "UNKNOWN",
        message: resultado.message,
      });
    } catch (error) {
      resultados.push({
        nodeId: nodo.externalId,
        name: nodo.name,
        ok: false,
        error: error instanceof LabError || error instanceof Error ? error.message : String(error),
      });
    }
  }

  return json({
    success: resultados.every((resultado) => resultado.ok === true),
    partial: resultados.some((resultado) => resultado.ok === true) && resultados.some((resultado) => resultado.ok === false),
    action: accion,
    connection: resumenConexion(connection),
    lab: resumenLab(lab),
    results: resultados,
  });
}

export const labNodeStartTool = tool(
  async (input) => accionNodos(input, "start"),
  {
    name: "lab_node_start",
    description:
      `Powers on up to ${MAX_NODOS_POR_LOTE} nodes of an EVE-NG/PNetLab lab. Accepts node ids or names in 'nodes'. It verifies the real power state with the API after the action and reports per-node partial failures.`,
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      nodes: z.array(z.string()).min(1).max(MAX_NODOS_POR_LOTE).describe(`Node ids or names (1-${MAX_NODOS_POR_LOTE})`),
    }),
  },
);

export const labNodeStopTool = tool(
  async (input) => accionNodos(input, "stop"),
  {
    name: "lab_node_stop",
    description:
      `Powers off up to ${MAX_NODOS_POR_LOTE} nodes of an EVE-NG/PNetLab lab. Accepts node ids or names in 'nodes'. It verifies the real power state and reports per-node partial failures. Closing a running node can lose unsaved configuration.`,
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      nodes: z.array(z.string()).min(1).max(MAX_NODOS_POR_LOTE).describe(`Node ids or names (1-${MAX_NODOS_POR_LOTE})`),
    }),
  },
);

export const labNodeRestartTool = tool(
  async (input) => accionNodos(input, "restart"),
  {
    name: "lab_node_restart",
    description:
      `Restarts up to ${MAX_NODOS_POR_LOTE} nodes of an EVE-NG/PNetLab lab (stop + start) and confirms the real state. Closing a running node can lose unsaved configuration.`,
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      nodes: z.array(z.string()).min(1).max(MAX_NODOS_POR_LOTE).describe(`Node ids or names (1-${MAX_NODOS_POR_LOTE})`),
    }),
  },
);

export const labDeployTool = tool(
  async ({ providerId, name, folder, description }) => {
    const actor = actorActual();
    const conexion = await virtualLabService.resolveConnection(
      actor,
      providerDelTurno(providerId),
    );
    const lab = await virtualLabService.crearLab(actor, {
      providerId: conexion.id,
      name,
      folder: folder ?? "/",
      description: description ?? null,
    });
    return json({
      success: true,
      connection: resumenConexion(conexion),
      lab: resumenLab(lab),
      message: `Laboratorio '${lab.name}' creado en ${conexion.name}.`,
    });
  },
  {
    name: "lab_deploy",
    description:
      "Creates a new empty EVE-NG/PNetLab lab on a saved connection. Requires explicit HITL approval. Confirm the connection and lab name with the user first; this does not add nodes or topology.",
    schema: z.object({
      ...connectionRefSchema,
      name: z.string().describe("New lab name (1-80 chars, no slashes)"),
      folder: z.string().optional().describe("Destination folder, e.g. /User or /; default /"),
      description: z.string().optional().describe("Optional lab description"),
    }),
  },
);

export const labDestroyTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const confirmacion = String(input.confirmName ?? "").trim();
    if (confirmacion.toLowerCase() !== lab.name.toLowerCase()) {
      throw new Error(
        `Confirmación incorrecta: para borrar '${lab.name}' repite ese nombre exacto en 'confirmName'.`,
      );
    }
    await virtualLabService.eliminarLab(actor, {
      providerId: connection.id,
      labPath: lab.path,
      force: true,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      message: `Laboratorio '${lab.name}' eliminado del servidor.`,
    });
  },
  {
    name: "lab_destroy",
    description:
      "Permanently deletes an EVE-NG/PNetLab lab and its running nodes. Requires HITL approval (danger) and 'confirmName' equal to the lab name. Never use it from an automation.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      confirmName: z.string().describe("Exact lab name, as a destructive-action confirmation"),
    }),
  },
);

export const labConsoleTool = tool(
  async (input, runtime) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const preparado = await virtualLabService.prepararConsola(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
    });
    const resultado = await solicitarApertura({
      toolName: "lab_console",
      summary: `Abrir consola ${preparado.protocol} del nodo ${nodo.name} (${lab.name}) en ${preparado.host}:${preparado.port}`,
      payload: {
        type: preparado.protocol,
        host: preparado.host,
        port: preparado.port,
        deviceName: preparado.deviceName,
      },
      toolCallId:
        (runtime as { toolCallId?: string } | undefined)?.toolCallId ?? "",
    });
    return json({
      success: resultado.accepted,
      accepted: resultado.accepted,
      sessionId: resultado.sessionId ?? null,
      error: resultado.error ?? null,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: resumenNodo(nodo),
      message: resultado.accepted
        ? "Consola preparada. La terminal web la abrirá en el dashboard."
        : "El usuario rechazó o no pudo abrir la consola.",
    });
  },
  {
    name: "lab_console",
    description:
      "Asks the user to open the Telnet/SSH console of a RUNNING node of an EVE-NG/PNetLab lab in the dashboard terminal and waits for confirmation. Then operate it with the terminal tools (send_command/read_terminal). Never returns credentials.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema, ...nodeRefSchema }),
  },
);

export const labConsoleCommandsTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const preparado = await virtualLabService.obtenerConsola(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
    });

    if (preparado.target.protocol !== "TELNET") {
      throw new Error(
        `La consola del nodo '${nodo.name}' es ${preparado.target.protocol}. Esta herramienta solo opera consolas Telnet; abre la consola interactiva con lab_console.`,
      );
    }

    const comandos = (input.commands ?? []).map((comando) => String(comando ?? "").trim()).filter(Boolean);
    if (comandos.length === 0) throw new Error("Indica al menos un comando.");
    if (comandos.length > 30) throw new Error("El máximo es 30 comandos por llamada.");

    const telnet = new TelnetClient(preparado.target.host, preparado.target.port);
    let salida = "";
    try {
      salida = await telnet.executeCommands(comandos);
    } finally {
      await telnet.disconnect().catch(() => undefined);
    }

    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: resumenNodo(nodo),
      console: {
        protocol: preparado.target.protocol,
        host: preparado.target.host,
        port: preparado.target.port,
      },
      commands: comandos,
      output: salida.slice(0, 8000),
      message: "Lee la salida devuelta: no des por aplicado un comando que no aparezca en ella.",
    });
  },
  {
    name: "lab_console_commands",
    description:
      "Sends 1-30 commands to the TELNET console of a RUNNING EVE-NG/PNetLab node and returns the output (on-demand connection; does not open the dashboard terminal). Never closes the console. If the console is held by the browser, close that tab or use lab_console.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      ...nodeRefSchema,
      commands: z.array(z.string()).min(1).max(30).describe("Console commands to send in order (1-30)"),
    }),
  },
);

export const labNodeConfigGetTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.obtenerConfigNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: resumenNodo(nodo),
      config: resultado.config.slice(0, 12000),
      truncated: resultado.config.length > 12000,
    });
  },
  {
    name: "lab_node_config_get",
    description:
      "Returns the stored startup-config of an EVE-NG/PNetLab node (not its live running-config). Use it before editing a lab config.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema, ...nodeRefSchema }),
  },
);

export const labNodeConfigPushTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.guardarConfigNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
      config: input.config,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: resumenNodo(nodo),
      message: resultado.message,
    });
  },
  {
    name: "lab_node_config_push",
    description:
      "Stores a startup-config for an EVE-NG/PNetLab node; it loads on the NEXT boot and does not change the running device. Requires HITL approval. For PNetLab IOL L2 include 'vtp mode transparent' before VLANs; VPCS ignores startup-config.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      ...nodeRefSchema,
      config: z.string().min(1).max(500_000).describe("Startup configuration text"),
    }),
  },
);

export const labNodeConfigExportTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.exportarConfigNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: resumenNodo(nodo),
      message: resultado.message,
    });
  },
  {
    name: "lab_node_config_export",
    description:
      "Exports a RUNNING node's live configuration into its stored startup-config (EVE-NG/PNetLab 'Export CFG') so runtime changes survive a wipe/reopen. The node must be running.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema, ...nodeRefSchema }),
  },
);

export const labNodeWipeTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.wipeNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: resumenNodo(nodo),
      message: resultado.message,
    });
  },
  {
    name: "lab_node_wipe",
    description:
      "Wipes an EVE-NG/PNetLab node: clears its user/NVRAM configuration so the next boot uses the stored startup-config. Irreversible for unsaved changes; requires HITL approval (danger).",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema, ...nodeRefSchema }),
  },
);

export const labSnapshotsListTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const resultado = await virtualLabService.listarSnapshots(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: input.nodeId?.trim() || null,
    });
    return json({
      success: true,
      supported: resultado.supported,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      snapshots: resultado.snapshots.map((snapshot) => ({
        snapshotId: snapshot.id,
        name: snapshot.name,
        nodeId: snapshot.nodeExternalId,
        sizeBytes: snapshot.sizeBytes,
        createdAt: snapshot.createdAt,
      })),
      message: resultado.message,
    });
  },
  {
    name: "lab_snapshots_list",
    description:
      "Lists node snapshots of an EVE-NG/PNetLab lab (PNetLab QEMU/Docker snapshots; EVE-NG may not support them). If 'supported' is false, explain that the provider/version does not expose the API and do not retry.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema, ...nodeRefSchema }),
  },
);

export const labSnapshotCreateTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const nodo = input.nodeId || input.nodeName ? await resolverNodo(connection.id, lab.path, input) : null;
    const snapshot = await virtualLabService.crearSnapshot(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo?.externalId ?? null,
      name: input.name,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      node: nodo ? resumenNodo(nodo) : null,
      snapshot: {
        snapshotId: snapshot.id,
        name: snapshot.name,
        nodeId: snapshot.nodeExternalId,
        sizeBytes: snapshot.sizeBytes,
      },
      message: `Snapshot '${snapshot.name}' creado.`,
    });
  },
  {
    name: "lab_snapshot_create",
    description:
      "Creates a snapshot of an EVE-NG/PNetLab QEMU/Docker node (slow, consumes disk). Requires HITL approval. If the provider does not support snapshots, it returns a clear error; do not retry.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      ...nodeRefSchema,
      name: z.string().min(1).max(80).describe("Snapshot name"),
    }),
  },
);

export const labSnapshotRestoreTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const snapshot = await resolverSnapshot(connection.id, lab.path, input);
    await virtualLabService.restaurarSnapshot(actor, {
      providerId: connection.id,
      labPath: lab.path,
      snapshotId: snapshot.id,
      nodeId: snapshot.nodeExternalId,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      snapshot: { snapshotId: snapshot.id, name: snapshot.name },
      message:
        "Snapshot restaurado: el nodo vuelve al estado guardado y los cambios posteriores se pierden. Verifica el estado real con lab_nodes_list.",
    });
  },
  {
    name: "lab_snapshot_restore",
    description:
      "Restores a node snapshot of an EVE-NG/PNetLab lab, overwriting the node's current state. Requires HITL approval and, when possible, a stopped node. Verify the result with lab_nodes_list.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      snapshotId: z.string().optional().describe("Snapshot id from lab_snapshots_list"),
      snapshotName: z.string().optional().describe("Snapshot name; alternative to snapshotId"),
    }),
  },
);

export const labSnapshotCloneTool = tool(
  async () => {
    throw new Error(
      "Crear un nodo o plantilla desde un snapshot todavía no está verificado en la API de PNetLab. Usa la interfaz web del servidor para esa operación.",
    );
  },
  {
    name: "lab_snapshot_clone",
    description:
      "Clones a snapshot as a new device/template. Currently returns a clear 'not supported yet' error on PNetLab because the API endpoint is not verified; do not retry.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      snapshotId: z.string().optional().describe("Snapshot id from lab_snapshots_list"),
      snapshotName: z.string().optional().describe("Snapshot name; alternative to snapshotId"),
    }),
  },
);

export const labSnapshotDeleteTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const snapshot = await resolverSnapshot(connection.id, lab.path, input);
    await virtualLabService.eliminarSnapshot(actor, {
      providerId: connection.id,
      labPath: lab.path,
      snapshotId: snapshot.id,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      snapshot: { snapshotId: snapshot.id, name: snapshot.name },
      message: `Snapshot '${snapshot.name}' eliminado.`,
    });
  },
  {
    name: "lab_snapshot_delete",
    description:
      "Permanently deletes a node snapshot from an EVE-NG/PNetLab lab. Requires HITL approval (danger); it cannot be undone.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      snapshotId: z.string().optional().describe("Snapshot id from lab_snapshots_list"),
      snapshotName: z.string().optional().describe("Snapshot name; alternative to snapshotId"),
    }),
  },
);

export const labBootConfigsListTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const resultado = await virtualLabService.listarBootConfigs(actor, {
      providerId: connection.id,
      labPath: lab.path,
    });
    return json({
      success: true,
      supported: resultado.supported,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      configs: resultado.configs.map((config) => ({
        configId: config.id,
        name: config.name,
        isDefault: config.isDefault,
      })),
      message: resultado.message,
    });
  },
  {
    name: "lab_boot_configs_list",
    description:
      "Lists the boot/startup configuration sets available for a lab (PNetLab multi-config, EVE-NG Pro config sets). If 'supported' is false, the server/version does not expose them.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema }),
  },
);

export const labBootConfigSelectTool = tool(
  async (input) => {
    const actor = actorActual();
    const providerId = providerDelTurno(input.providerId);
    const { connection, lab } = await resolverLab(providerId, input);
    const config = await resolverBootConfig(connection.id, lab.path, input);
    await virtualLabService.seleccionarBootConfig(actor, {
      providerId: connection.id,
      labPath: lab.path,
      configId: config.id,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(lab),
      config: { configId: config.id, name: config.name },
      message:
        "Configuración de arranque seleccionada. Afecta al próximo arranque; no cambia los nodos en ejecución.",
    });
  },
  {
    name: "lab_boot_config_select",
    description:
      "Selects the boot/startup configuration set that the lab will use on its NEXT boot. It does not change running nodes. Identify it by configId or configName.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      configId: z.string().optional().describe("Config id from lab_boot_configs_list"),
      configName: z.string().optional().describe("Config name; alternative to configId"),
    }),
  },
);

export const labImagesListTool = tool(
  async ({ providerId }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.listarPlantillas(actor, providerDelTurno(providerId));
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      templates: resultado.templates.map((plantilla) => ({
        template: plantilla.template,
        name: plantilla.name,
      })),
      message:
        resultado.templates.length === 0
          ? "El servidor no devolvió plantillas instaladas (o usa la API clásica). No inventes nombres de imagen."
          : "Usa 'template' en lab_template_options para ver sus campos y luego en lab_node_add.",
    });
  },
  {
    name: "lab_images_list",
    description:
      "Lista las plantillas/imágenes de nodo instaladas en PNetLab (las entradas *.missing se filtran). Úsala ANTES de lab_node_add para elegir una plantilla real; nunca inventes nombres de imagen.",
    schema: z.object({ ...connectionRefSchema }),
  },
);

export const labTemplateOptionsTool = tool(
  async ({ providerId, template }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.opcionesPlantilla(actor, {
      providerId: providerDelTurno(providerId),
      template,
    });
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      template: resultado.template,
      options: resultado.options,
      message:
        "Son los valores por defecto/válidos de esa plantilla (ram, ethernet, image, nvram...). Pásalos a lab_node_add.",
    });
  },
  {
    name: "lab_template_options",
    description:
      "Devuelve el esquema de opciones de una plantilla de PNetLab (valores por defecto de ram, cpu, ethernet, image, nvram...). Obtén la clave con lab_images_list y pásala a lab_node_add.",
    schema: z.object({
      ...connectionRefSchema,
      template: z.string().describe("Clave de plantilla, por ejemplo vpcs, i86bi_linux_l3 o c3725"),
    }),
  },
);

export const labRunningListTool = tool(
  async ({ providerId }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.listarLabsEnEjecucion(
      actor,
      providerDelTurno(providerId),
    );
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      labs: resultado.labs.map((lab) => ({
        sessionId: lab.sessionId,
        labPath: lab.labPath,
        pod: lab.pod,
        runningNodes: lab.runningNodes,
      })),
      message:
        "Un laboratorio aparece aquí mientras tenga una sesión/pod abierta, aunque tenga 0 nodos encendidos. lab_stop lo cierra por completo.",
    });
  },
  {
    name: "lab_running_list",
    description:
      "Lista las sesiones de laboratorio en ejecución en PNetLab (labPath, session_id, pod y nodos encendidos). Úsala antes de lab_stop o cuando el servidor diga que un laboratorio está en ejecución.",
    schema: z.object({ ...connectionRefSchema }),
  },
);

export const labNodeAddTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const resultado = await virtualLabService.anadirNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      node: {
        template: input.template,
        name: input.name ?? null,
        nodeType: input.nodeType ?? null,
        ram: input.ram ?? null,
        cpu: input.cpu ?? null,
        ethernet: input.ethernet ?? null,
        serial: input.serial ?? null,
        image: input.image ?? null,
        icon: input.icon ?? null,
        nvram: input.nvram ?? null,
        left: input.left ?? null,
        top: input.top ?? null,
        delay: input.delay ?? null,
      },
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      node: {
        nodeId: resultado.nodeId,
        name: resultado.name,
        type: resultado.type,
        template: resultado.template,
        consolePort: resultado.consolePort,
        interfaces: resultado.interfaces,
      },
      interfaces: resultado.interfaces,
      message:
        "Nodo creado con startup-config activada. Cablea ahora con lab_link_connect y NO edites el nodo después (nodes/edit rompe los enlaces). VPCS ignora la startup-config: su IP se pone en la consola.",
    });
  },
  {
    name: "lab_node_add",
    description:
      "Añade un nodo a un laboratorio PNetLab. Antes consulta lab_images_list y lab_template_options. IOL usa nvram y sus interfaces se indexan 0/16/32/48. El nodo se crea con config=1 y config_script=embedded; cablea después y no uses nodes/edit tras conectar. VPCS ignora la startup-config.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      template: z.string().describe("Clave de plantilla instalada (lab_images_list)"),
      name: z.string().optional().describe("Nombre visible del nodo; por defecto la plantilla en mayúsculas"),
      nodeType: z
        .enum(["iol", "vpcs", "qemu", "dynamips", "docker"])
        .optional()
        .describe("Tipo de virtualización; por defecto iol"),
      ram: z.number().int().positive().optional().describe("RAM en MB (por defecto 1024)"),
      cpu: z.number().int().positive().optional().describe("vCPU (por defecto 1)"),
      ethernet: z.number().int().min(0).optional().describe("Grupos Ethernet; en IOL 1 grupo = e0/0..e0/3"),
      serial: z.number().int().min(0).optional().describe("Interfaces serie"),
      image: z.string().optional().describe("Imagen concreta; si se omite se usa la de la plantilla"),
      icon: z.string().optional().describe("Icono del lienzo (Router.png, Switch.png, Desktop.png...)"),
      nvram: z.number().int().positive().optional().describe("NVRAM en KB para IOL/dynamips"),
      left: z.number().int().min(0).optional().describe("Posición X del lienzo"),
      top: z.number().int().min(0).optional().describe("Posición Y del lienzo"),
      delay: z.number().int().min(0).optional().describe("Retardo de arranque en segundos"),
    }),
  },
);

export const labNodeDeleteTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.eliminarNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      node: resumenNodo(resultado.node),
      message:
        "Nodo y sus enlaces eliminados. Si vas a reconectar sus vecinos, hazlo ahora; no edites nodos ya cableados.",
    });
  },
  {
    name: "lab_node_delete",
    description:
      "Elimina un nodo y sus enlaces de un laboratorio PNetLab (irreversible). Identifícalo con nodeId o nodeName de lab_nodes_list. Prefiere borrar antes de recablear vecinos: editar nodos ya cableados puede perder sus interfaces.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema, ...nodeRefSchema }),
  },
);

export const labLinkConnectTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const origen = await resolverNodoReferencia(
      connection.id,
      lab.path,
      input.sourceNode,
      "origen",
    );
    const destino = await resolverNodoReferencia(
      connection.id,
      lab.path,
      input.targetNode,
      "destino",
    );
    const resultado = await virtualLabService.conectarNodos(actor, {
      providerId: connection.id,
      labPath: lab.path,
      sourceNodeId: origen.externalId,
      sourceInterface: input.sourceInterface,
      targetNodeId: destino.externalId,
      targetInterface: input.targetInterface,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      link: {
        source: `${resultado.source.name} (${input.sourceInterface})`,
        target: `${resultado.target.name} (${input.targetInterface})`,
      },
      message:
        "Enlace punto a punto creado (red bridge automática). No edites los nodos después de cablear y arranca el laboratorio para probar.",
    });
  },
  {
    name: "lab_link_connect",
    description:
      "Crea un enlace punto a punto entre dos nodos PNetLab. Acepta el id o un nombre único de nodo en 'sourceNode'/'targetNode' y la interfaz por nombre o índice. IOL se indexa 0/16/32/48 (e0/0=0, e0/1=16, e0/2=32, e0/3=48); VPCS usa 0. Cablea después de crear los nodos y no los edites después.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      sourceNode: z.string().describe("Id o nombre único del nodo origen"),
      sourceInterface: z.string().describe("Interfaz origen: 'e0/1' o su índice IOL (16)"),
      targetNode: z.string().describe("Id o nombre único del nodo destino"),
      targetInterface: z.string().describe("Interfaz destino: 'e0/0' o su índice IOL (0)"),
    }),
  },
);

export const labLinkDisconnectTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.desconectarNodo(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
      interface: input.interface,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      node: resumenNodo(resultado.node),
      interface: resultado.interfaceName,
      message:
        "Red del enlace eliminada: un enlace punto a punto desconecta AMBOS extremos. Verifica la topología con lab_nodes_list.",
    });
  },
  {
    name: "lab_link_disconnect",
    description:
      "Quita el enlace de una interfaz de un nodo PNetLab borrando su red (un p2p libera los dos extremos, por eso solo se indica un lado). Interfaz por nombre 'e0/1' o índice IOL 0/16/32/48. Si no está conectada devuelve un error claro; revisa lab_nodes_list.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      ...nodeRefSchema,
      interface: z.string().describe("Interfaz conectada: 'e0/1' o su índice IOL (16)"),
    }),
  },
);

export const labFolderCreateTool = tool(
  async ({ providerId, path, name }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.crearCarpeta(actor, {
      providerId: providerDelTurno(providerId),
      path,
      name,
    });
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      folder: { path: resultado.path, name: resultado.name },
      message: "Carpeta creada. Muévelos laboratorios con lab_move.",
    });
  },
  {
    name: "lab_folder_create",
    description:
      "Crea una carpeta de trabajo en PNetLab para organizar laboratorios. 'path' es la carpeta padre (por defecto '/') y debe existir.",
    schema: z.object({
      ...connectionRefSchema,
      path: z.string().optional().describe("Carpeta padre, por defecto /"),
      name: z.string().describe("Nombre de la carpeta nueva (sin barras ni '..')"),
    }),
  },
);

export const labFolderDeleteTool = tool(
  async ({ providerId, path }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.eliminarCarpeta(actor, {
      providerId: providerDelTurno(providerId),
      path,
    });
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      folder: resultado.path,
      message:
        "Carpeta eliminada con todo su contenido. PNetLab la bloquea si algún laboratorio dentro está en ejecución: páralo antes con lab_stop.",
    });
  },
  {
    name: "lab_folder_delete",
    description:
      "Elimina una carpeta de PNetLab y TODO su contenido (irreversible). No permite la raíz. Si hay un laboratorio en ejecución dentro, PNetLab lo bloquea: usa antes lab_running_list + lab_stop.",
    schema: z.object({
      ...connectionRefSchema,
      path: z.string().describe("Ruta de la carpeta, por ejemplo /User/labs"),
    }),
  },
);

export const labCloneTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const resultado = await virtualLabService.clonarLab(actor, {
      providerId: connection.id,
      labPath: lab.path,
      name: input.name,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      clone: { name: resultado.name, path: resultado.newPath },
      message:
        "Laboratorio clonado con topología y configuraciones. Si el origen estaba abierto en la sesión, se cerró: vuelve a elegirlo con lab_list.",
    });
  },
  {
    name: "lab_clone",
    description:
      "Clona un laboratorio PNetLab completo (topología y configuraciones) en la misma carpeta con un nombre nuevo (sin .unl). Ideal para plantillas base.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      name: z.string().describe("Nombre del clon (sin .unl, sin barras)"),
    }),
  },
);

export const labMoveTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const resultado = await virtualLabService.moverLab(actor, {
      providerId: connection.id,
      labPath: lab.path,
      folder: input.folder,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      folder: resultado.folder,
      message:
        "Laboratorio movido. La carpeta destino debe existir (lab_folder_create). Si estaba abierto en la sesión, se cerró.",
    });
  },
  {
    name: "lab_move",
    description:
      "Mueve un laboratorio PNetLab a otra carpeta de trabajo que ya debe existir. Usa '/' para la raíz. Cierra el laboratorio abierto en la sesión.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      folder: z.string().describe("Carpeta destino existente, por ejemplo /User/ofertas"),
    }),
  },
);

export const labRenameTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const resultado = await virtualLabService.renombrarLab(actor, {
      providerId: connection.id,
      labPath: lab.path,
      newName: input.newName,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      newName: resultado.newName,
      message:
        "Laboratorio renombrado (cambia el nombre del archivo .unl). PNetLab limpia los caracteres especiales; confirma después con lab_list.",
    });
  },
  {
    name: "lab_rename",
    description:
      "Renombra un laboratorio PNetLab (cambia el .unl). Pasa el nombre nuevo sin extensión y sin barras. Cierra el laboratorio abierto en la sesión.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      newName: z.string().describe("Nombre nuevo sin .unl"),
    }),
  },
);

export const labBackupDownloadTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const resultado = await virtualLabService.descargarLab(actor, {
      providerId: connection.id,
      labPath: lab.path,
      fileName: input.fileName ?? null,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      backup: {
        fileName: resultado.fileName,
        filePath: resultado.filePath,
        sizeBytes: resultado.sizeBytes,
      },
      message:
        "Copia .zip exportada y guardada en uploads/labs del servidor (ruta confinada). Se puede reimportar con lab_backup_upload.",
    });
  },
  {
    name: "lab_backup_download",
    description:
      "Exporta un laboratorio PNetLab a .zip y lo guarda en uploads/labs del servidor (nombre saneado, nunca sale de esa carpeta). Round-trip con lab_backup_upload.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      fileName: z.string().optional().describe("Nombre del .zip; por defecto el que devuelve PNetLab"),
    }),
  },
);

export const labBackupUploadTool = tool(
  async ({ providerId, folder, fileName, zipBase64, sourcePath }) => {
    const actor = actorActual();
    const resultado = await virtualLabService.subirLab(actor, {
      providerId: providerDelTurno(providerId),
      folder,
      fileName,
      zipBase64,
      sourcePath,
    });
    return json({
      success: true,
      connection: resumenConexion(resultado.connection),
      folder: resultado.folder,
      fileName: resultado.fileName,
      sizeBytes: resultado.sizeBytes,
      message:
        "Copia importada. PNetLab la descomprime como laboratorio; confírmalo con lab_list. La carpeta destino debe existir.",
    });
  },
  {
    name: "lab_backup_upload",
    description:
      "Importa en PNetLab un .zip exportado antes. Acepta el contenido en 'zipBase64' (data URL o base64) o 'sourcePath' dentro de uploads/labs; nunca rutas arbitrarias. La carpeta destino debe existir.",
    schema: z.object({
      ...connectionRefSchema,
      folder: z.string().optional().describe("Carpeta destino existente, por defecto /"),
      fileName: z.string().optional().describe("Nombre del .zip al importar"),
      zipBase64: z.string().optional().describe("Contenido del .zip en base64 (o data URL)"),
      sourcePath: z
        .string()
        .optional()
        .describe("Ruta del .zip dentro de uploads/labs (relativa o absoluta confinada)"),
    }),
  },
);

export const labStopTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const resultado = await virtualLabService.pararLab(actor, {
      providerId: connection.id,
      labPath: lab.path,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      stoppedSessions: resultado.stoppedSessions,
      message:
        resultado.stoppedSessions.length === 0
          ? "El laboratorio no tenía sesiones en ejecución: no había nada que parar."
          : "Sesiones/pods parados y destruidos en todas las cuentas que lo tenían abierto. Ahora el .unl se puede borrar sin error_lab_running.",
    });
  },
  {
    name: "lab_stop",
    description:
      "Para por completo un laboratorio PNetLab en TODAS sus sesiones abiertas (stopNodes + destroy del pod), incluso las de otras cuentas. Úsalo para liberar error_lab_running antes de borrar el laboratorio. Irreversible para lo que estuviera en ejecución.",
    schema: z.object({ ...connectionRefSchema, ...labRefSchema }),
  },
);

export const labConsoleSendTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.enviarConsolaGuacamole(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
      commands: input.commands,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      node: resumenNodo(resultado.node),
      linesSent: resultado.linesSent,
      attempts: resultado.attempts,
      message:
        "Comandos escritos en la consola Guacamole del nodo. La escritura no devuelve texto: verifica el efecto con lab_console_read, lab_node_config_export o lab_node_config_get.",
    });
  },
  {
    name: "lab_console_send",
    description:
      "Escribe 1-40 líneas (cada una con Enter) en la consola viva de un nodo PNetLab en ejecución mediante el túnel Guacamole. No devuelve la salida: verifica con lab_console_read o exportando la configuración. Una consola admite un solo cliente: cierra la pestaña del navegador o la llamada reintentará. Requiere aprobación.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      ...nodeRefSchema,
      commands: z
        .array(z.string().min(1).max(240))
        .min(1)
        .max(40)
        .describe("Líneas a escribir en orden (1-40)"),
    }),
  },
);

export const labConsoleReadTool = tool(
  async (input) => {
    const actor = actorActual();
    const { connection, lab } = await resolverLab(providerDelTurno(input.providerId), input);
    const nodo = await resolverNodo(connection.id, lab.path, input);
    const resultado = await virtualLabService.leerConsolaGuacamole(actor, {
      providerId: connection.id,
      labPath: lab.path,
      nodeId: nodo.externalId,
      commands: input.commands ?? null,
    });
    return json({
      success: true,
      connection: resumenConexion(connection),
      lab: resumenLab(resultado.lab),
      node: resumenNodo(resultado.node),
      format: resultado.png ? "png" : null,
      bytes: resultado.sizeBytes,
      screenshotPath: resultado.filePath,
      message:
        resultado.message +
        (resultado.png
          ? " El PNG queda en screenshotPath del servidor; este canal no transporta imágenes al modelo, así que no prometas haber leído la pantalla: usa lab_console_send + lab_node_config_export para verificar por texto."
          : ""),
    });
  },
  {
    name: "lab_console_read",
    description:
      "Captura la consola viva de un nodo PNetLab en ejecución como PNG reconstruido (teselas Guacamole) y deja el archivo en uploads/labs/consola. Puede escribir antes 0-40 líneas (type-then-read) para provocar la salida; por eso requiere aprobación. La respuesta trae la ruta y el tamaño, NO la imagen: este canal no entrega PNG al modelo, así que verifica por texto con lab_node_config_export/lab_node_config_get. El scroll (opcode copy) no se reconstruye: la imagen puede quedar desfasada en terminales con mucho desplazamiento.",
    schema: z.object({
      ...connectionRefSchema,
      ...labRefSchema,
      ...nodeRefSchema,
      commands: z
        .array(z.string().min(1).max(240))
        .max(40)
        .optional()
        .describe("Líneas opcionales a escribir antes de capturar"),
    }),
  },
);

export const LABS_TOOLS = [
  labConnectionsListTool,
  labHealthTool,
  labListTool,
  labNodesListTool,
  labNodeStartTool,
  labNodeStopTool,
  labNodeRestartTool,
  labDeployTool,
  labDestroyTool,
  labConsoleTool,
  labConsoleCommandsTool,
  labNodeConfigGetTool,
  labNodeConfigPushTool,
  labNodeConfigExportTool,
  labNodeWipeTool,
  labSnapshotsListTool,
  labSnapshotCreateTool,
  labSnapshotRestoreTool,
  labSnapshotCloneTool,
  labSnapshotDeleteTool,
  labBootConfigsListTool,
  labBootConfigSelectTool,
  labImagesListTool,
  labTemplateOptionsTool,
  labRunningListTool,
  labNodeAddTool,
  labNodeDeleteTool,
  labLinkConnectTool,
  labLinkDisconnectTool,
  labFolderCreateTool,
  labFolderDeleteTool,
  labCloneTool,
  labMoveTool,
  labRenameTool,
  labBackupDownloadTool,
  labBackupUploadTool,
  labStopTool,
  labConsoleSendTool,
  labConsoleReadTool,
  ...CONTAINERLAB_TOOLS,
];
