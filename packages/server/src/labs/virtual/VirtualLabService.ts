import path from "node:path";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Logger } from "@/utils/Logger";
import { envConfig } from "@/config/EnvConfig";
import { LabError, mensajeDeError } from "./errors";
import { EveNgClient } from "./EveNgClient";
import { PnetLabClient } from "./PnetLabClient";
import {
  esClienteDeTopologia,
  type AddVirtualNodeInput,
  type LabCapabilities,
  type LabPowerStatus,
  type VirtualBootConfig,
  type VirtualLabClient,
  type VirtualLabDetail,
  type VirtualLabSummary,
  type VirtualLabTopologyClient,
  type VirtualNode,
  type VirtualNodeTemplate,
  type VirtualRunningLab,
  type VirtualSnapshot,
} from "./types";

export interface LabActor {
  id: string;
  role: string;
}

export type LabProviderKind = "EVE_NG" | "PNETLAB";

export interface LabConnectionDto {
  id: string;
  name: string;
  provider: LabProviderKind;
  baseUrl: string;
  username: string | null;
  hasPassword: boolean;
  tlsVerify: boolean;
  status: string;
}

export interface LabNodeDto {
  externalId: string;
  name: string;
  type: string;
  template: string | null;
  image: string | null;
  status: LabPowerStatus;
  statusCode: number | null;
  console: { protocol: string; host: string; port: number | null } | null;
  interfaces: Array<{ name: string; networkId: number | null }>;
}

export interface LabSummaryDto {
  path: string;
  name: string;
  description: string | null;
  provider: LabProviderKind;
  nodeCount: number | null;
  runningNodes: number | null;
  updatedAt: string | null;
}

export interface LabDetailDto {
  lab: LabSummaryDto;
  nodes: LabNodeDto[];
  capabilities: LabCapabilities;
}

export interface LabSnapshotDto {
  id: string;
  name: string;
  nodeExternalId: string | null;
  sizeBytes: string | null;
  createdAt: string | null;
}

export interface LabBootConfigDto {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface ConsolePrepared {
  providerId: string;
  protocol: "TELNET" | "SSH";
  host: string;
  port: number;
  deviceName: string;
}

export interface LabNodeAddedDto {
  lab: LabSummaryDto;
  nodeId: string;
  name: string;
  template: string | null;
  type: string;
  consolePort: number | null;
  interfaces: Record<string, string>;
}

export interface LabRunningDto {
  sessionId: string | null;
  labPath: string;
  labId: string | null;
  pod: string | null;
  runningNodes: number | null;
}

export interface LabBackupDto {
  lab: LabSummaryDto;
  fileName: string;
  filePath: string;
  sizeBytes: number;
}

export interface LabConsoleSendDto {
  lab: LabSummaryDto;
  node: LabNodeDto;
  linesSent: number;
  attempts: number;
}

export interface LabConsoleReadDto {
  lab: LabSummaryDto;
  node: LabNodeDto;
  png: Buffer | null;
  filePath: string | null;
  sizeBytes: number;
  message: string;
}

const MAX_COPIA_BYTES = 50 * 1024 * 1024;

function clienteTopologia(
  cliente: VirtualLabClient,
): VirtualLabClient & VirtualLabTopologyClient {
  if (!esClienteDeTopologia(cliente)) {
    throw new LabError(
      "UNSUPPORTED",
      "Este servidor no expone edición de topología, gestor de archivos ni consola Guacamole por API " +
        "(EVE-NG o PNetLab con la API clásica). Usa la interfaz web del servidor para esa operación.",
    );
  }
  return cliente;
}

function directorioCopias(): string {
  return path.resolve(process.cwd(), "uploads", "labs");
}

function confinarEnCopias(destino: string): string {
  const base = directorioCopias();
  const resuelto = path.resolve(destino);
  const relativo = path.relative(base, resuelto);
  if (!relativo || relativo.startsWith("..") || path.isAbsolute(relativo)) {
    throw new LabError(
      "INVALID",
      "La ruta del archivo de copia de seguridad debe quedar dentro de uploads/labs.",
    );
  }
  return resuelto;
}

function nombreArchivoSeguro(valor: unknown, base: string, extension: ".zip" | ".png"): string {
  const crudo = String(valor ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  const limpio = crudo.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  const raiz = limpio || base.replace(/[^A-Za-z0-9._-]+/g, "_");
  const conExtension = limpio.toLowerCase().endsWith(extension)
    ? limpio
    : `${raiz}${extension}`;
  return conExtension.slice(0, 120) || `copia${extension}`;
}

function validarComandosConsola(valor: unknown): string[] {
  const comandos = Array.isArray(valor)
    ? valor.map((comando) => String(comando ?? "").trim()).filter(Boolean)
    : [];
  if (comandos.length === 0) {
    throw new LabError("INVALID", "Indica al menos un comando para la consola.");
  }
  if (comandos.length > 40) {
    throw new LabError("INVALID", "El máximo es 40 comandos por llamada.");
  }
  if (comandos.some((comando) => comando.length > 240)) {
    throw new LabError("INVALID", "Cada comando puede tener como máximo 240 caracteres.");
  }
  return comandos;
}

interface LabProviderRow {
  id: string;
  name: string;
  typeDevice: string;
  protocol: string;
  host: string | null;
  port: number | null;
  username: string | null;
  password: string | null;
  insecureTls: boolean;
  status: string;
}

type ClientEntry = { client: VirtualLabClient; fingerprint: string };

const LAB_TYPES: LabProviderKind[] = ["EVE_NG", "PNETLAB"];

function esLab(valor: unknown): valor is LabProviderKind {
  return valor === "EVE_NG" || valor === "PNETLAB";
}

function etiqueta(provider: LabProviderKind): string {
  return provider === "EVE_NG" ? "EVE-NG" : "PNetLab";
}

function exigirGestion(actor: LabActor, accion: string): void {
  if (actor.role !== "ADMIN" && actor.role !== "STAFF") {
    throw new LabError(
      "FORBIDDEN",
      `El rol ${actor.role} no puede ${accion}. Solo ADMIN y STAFF pueden operar laboratorios EVE-NG/PNetLab.`,
    );
  }
}

function validarNombreLab(nombre: unknown): string {
  const valor = String(nombre ?? "").trim();
  if (valor.length < 1 || valor.length > 80) {
    throw new LabError("INVALID", "El nombre del laboratorio debe tener entre 1 y 80 caracteres.");
  }
  if (valor === "." || valor === ".." || /[\\/\0]/.test(valor)) {
    throw new LabError("INVALID", "El nombre del laboratorio no puede contener barras ni '..'.");
  }
  return valor;
}

function validarCarpeta(carpeta: unknown): string {
  const valor = String(carpeta ?? "/").trim() || "/";
  if (!valor.startsWith("/")) {
    throw new LabError("INVALID", "La carpeta del laboratorio debe empezar por '/'.");
  }
  if (valor.includes("..") || valor.includes("\\") || valor.includes("\0")) {
    throw new LabError("INVALID", "La carpeta del laboratorio no es válida.");
  }
  return valor.replace(/\/+$/, "") || "/";
}

function labDto(lab: VirtualLabSummary): LabSummaryDto {
  return {
    path: lab.externalId,
    name: lab.name,
    description: lab.description,
    provider: lab.provider === "EVE_NG" ? "EVE_NG" : "PNETLAB",
    nodeCount: lab.nodeCount,
    runningNodes: lab.runningNodes,
    updatedAt: lab.updatedAt,
  };
}

function nodoDto(nodo: VirtualNode): LabNodeDto {
  return {
    externalId: nodo.externalId,
    name: nodo.name,
    type: nodo.type,
    template: nodo.template,
    image: nodo.image,
    status: nodo.status,
    statusCode: nodo.statusCode,
    console: nodo.console
      ? {
          protocol: nodo.console.protocol,
          host: nodo.console.host,
          port: nodo.console.port,
        }
      : null,
    interfaces: nodo.interfaces,
  };
}

function snapshotDto(snapshot: VirtualSnapshot): LabSnapshotDto {
  return {
    id: snapshot.externalId,
    name: snapshot.name,
    nodeExternalId: snapshot.nodeExternalId,
    sizeBytes: snapshot.sizeBytes,
    createdAt: snapshot.createdAt,
  };
}

function bootConfigDto(config: VirtualBootConfig): LabBootConfigDto {
  return {
    id: config.externalId,
    name: config.name,
    isDefault: config.isDefault,
  };
}

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class VirtualLabService {
  private readonly clientes = new Map<string, ClientEntry>();
  private readonly slots = new Map<string, { active: number; queue: Array<() => void> }>();

  async listConnections(actor: LabActor): Promise<LabConnectionDto[]> {
    exigirGestion(actor, "listar conexiones de laboratorio");
    const filas = (await prismaClient.deviceProviders.findMany({
      where: {
        typeDevice: { in: LAB_TYPES },
        protocol: "SIMULATION",
      },
      orderBy: { name: "asc" },
    })) as unknown as LabProviderRow[];

    return filas.map((fila) => this.connectionDto(fila));
  }

  private connectionDto(fila: LabProviderRow): LabConnectionDto {
    const provider = esLab(fila.typeDevice) ? fila.typeDevice : "EVE_NG";
    return {
      id: fila.id,
      name: fila.name,
      provider,
      baseUrl: fila.host ?? "",
      username: fila.username,
      hasPassword: Boolean(fila.password),
      tlsVerify: !fila.insecureTls,
      status: fila.status,
    };
  }

  private async filaConexion(id: string): Promise<LabProviderRow> {
    const fila = await prismaClient.deviceProviders.findUnique({ where: { id: String(id) } });
    if (!fila) {
      throw new LabError("NOT_FOUND", "No existe la conexión EVE-NG/PNetLab indicada.");
    }
    if (!esLab(fila.typeDevice) || fila.protocol !== "SIMULATION") {
      throw new LabError(
        "INVALID",
        "La conexión indicada no es un servidor EVE-NG/PNetLab (tipo y protocolo SIMULATION).",
      );
    }
    return fila as unknown as LabProviderRow;
  }

  async resolveConnection(
    actor: LabActor,
    preferredId?: string | null,
  ): Promise<LabConnectionDto> {
    exigirGestion(actor, "usar conexiones de laboratorio");
    const id = String(preferredId ?? "").trim();
    if (id) {
      try {
        const fila = await this.filaConexion(id);
        return this.connectionDto(fila);
      } catch (error) {
        if (!(error instanceof LabError)) throw error;
        if (error.code === "NOT_FOUND") throw error;
        Logger.warning({
          message:
            "[Labs] La conexión seleccionada en el turno no es EVE-NG/PNetLab; se usa la conexión de laboratorio más reciente.",
          data: { providerId: id, motivo: error.message },
        });
      }
    }

    const fila = (await prismaClient.deviceProviders.findFirst({
      where: {
        typeDevice: { in: LAB_TYPES },
        protocol: "SIMULATION",
      },
      orderBy: { updatedAt: "desc" },
    })) as unknown as LabProviderRow | null;

    if (!fila) {
      throw new LabError(
        "NOT_FOUND",
        "No hay ninguna conexión EVE-NG/PNetLab configurada. Créala en /dashboard/connection (tipo EVE-NG o PNetLab, protocolo SIMULATION).",
      );
    }
    return this.connectionDto(fila);
  }

  async health(
    actor: LabActor,
    providerId?: string | null,
  ): Promise<{
    connection: LabConnectionDto;
    ok: boolean;
    provider: string;
    version: string | null;
    latencyMs: number;
    message: string;
    mode: string | null;
  }> {
    const conexion = await this.resolveConnection(actor, providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = await this.clientePara(fila);
    const health = await cliente.health();
    await this.marcarEstado(fila.id, health.ok);
    return {
      connection: { ...conexion, status: health.ok ? "ONLINE" : "UNREACHABLE" },
      ok: health.ok,
      provider: conexion.provider,
      version: health.version,
      latencyMs: health.latencyMs,
      message: health.message,
      mode: health.mode,
    };
  }

  private async marcarEstado(providerId: string, ok: boolean): Promise<void> {
    try {
      await prismaClient.deviceProviders.update({
        where: { id: providerId },
        data: { status: ok ? "ONLINE" : "UNREACHABLE" },
      });
    } catch {
      // El estado es informativo; no debe tumbar la operación.
    }
  }

  private construirCliente(fila: LabProviderRow): VirtualLabClient {
    const options = {
      baseUrl: fila.host ?? "",
      username: fila.username,
      password: fila.password,
      tlsVerify: !fila.insecureTls,
      timeoutMs: envConfig.LAB_HTTP_TIMEOUT_MS,
    };
    return fila.typeDevice === "EVE_NG"
      ? new EveNgClient(options)
      : new PnetLabClient(options);
  }

  private async clientePara(fila: LabProviderRow): Promise<VirtualLabClient> {
    const fingerprint = [
      fila.typeDevice,
      fila.host ?? "",
      fila.username ?? "",
      fila.password ?? "",
      fila.insecureTls ? "insecure" : "tls",
    ].join("|");
    const cacheado = this.clientes.get(fila.id);
    if (cacheado && cacheado.fingerprint === fingerprint) return cacheado.client;

    if (!fila.host) {
      throw new LabError(
        "INVALID",
        `La conexión '${fila.name}' no tiene URL. Edítala en /dashboard/connection.`,
      );
    }
    if (fila.insecureTls) {
      Logger.warning({
        message:
          "[Labs] Verificación TLS desactivada para una conexión de laboratorio. Solo debe usarse con un certificado autofirmado de confianza.",
        data: { providerId: fila.id, provider: fila.typeDevice, host: fila.host },
      });
    }
    const cliente = this.construirCliente(fila);
    this.clientes.set(fila.id, { client: cliente, fingerprint });
    return cliente;
  }

  async listLabs(
    actor: LabActor,
    providerId?: string | null,
  ): Promise<{ connection: LabConnectionDto; labs: LabSummaryDto[] }> {
    const conexion = await this.resolveConnection(actor, providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = await this.clientePara(fila);
    try {
      const labs = await cliente.listLabs();
      await this.marcarEstado(fila.id, true);
      return { connection: conexion, labs: labs.map(labDto) };
    } catch (error) {
      await this.marcarEstado(fila.id, false);
      throw error;
    }
  }

  async resolverLab(
    actor: LabActor,
    providerId: string | null | undefined,
    input: { labPath?: string | null; labName?: string | null },
  ): Promise<{ connection: LabConnectionDto; lab: LabSummaryDto }> {
    const path = String(input.labPath ?? "").trim();
    if (path) {
      const connection = await this.resolveConnection(actor, providerId);
      return {
        connection,
        lab: {
          path: path.startsWith("/") ? path : `/${path}`,
          name: path.split("/").pop()?.replace(/\.unl$/i, "") ?? path,
          description: null,
          provider: connection.provider,
          nodeCount: null,
          runningNodes: null,
          updatedAt: null,
        },
      };
    }

    const { connection, labs } = await this.listLabs(actor, providerId);
    const nombre = String(input.labName ?? "").trim().toLowerCase();
    if (!nombre) {
      throw new LabError("INVALID", "Indica 'labPath' o 'labName' para elegir el laboratorio.");
    }
    const exactos = labs.filter((lab) => lab.name.toLowerCase() === nombre);
    const candidatos = exactos.length > 0 ? exactos : labs.filter((lab) => lab.name.toLowerCase().includes(nombre));
    if (candidatos.length === 0) {
      throw new LabError(
        "NOT_FOUND",
        `No existe ningún laboratorio cuyo nombre coincida con '${input.labName}'. Usa lab_list para ver los disponibles.`,
      );
    }
    if (candidatos.length > 1) {
      throw new LabError(
        "CONFLICT",
        `Varios laboratorios coinciden con '${input.labName}': ${candidatos
          .slice(0, 8)
          .map((lab) => `"${lab.name}" (${lab.path})`)
          .join(", ")}. Repite la operación con 'labPath'.`,
      );
    }
    return { connection, lab: candidatos[0] };
  }

  async getLab(
    actor: LabActor,
    providerId: string | null | undefined,
    labPath: string,
  ): Promise<LabDetailDto> {
    const { connection, lab } = await this.resolverLab(actor, providerId, { labPath });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const detalle = await cliente.getLab(lab.path);
    const capabilities = await cliente.capabilities(lab.path);
    await this.marcarEstado(fila.id, true);
    return {
      lab: labDto(detalle),
      nodes: detalle.nodes.map(nodoDto),
      capabilities,
    };
  }

  async listNodes(
    actor: LabActor,
    providerId: string | null | undefined,
    labPath: string,
  ): Promise<LabNodeDto[]> {
    const { connection, lab } = await this.resolverLab(actor, providerId, { labPath });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    return nodos.map(nodoDto);
  }

  private async conSlot<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const limite = envConfig.LAB_MAX_CONCURRENT_OPERATIONS;
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { active: 0, queue: [] };
      this.slots.set(key, slot);
    }
    if (slot.active >= limite) {
      await new Promise<void>((resolve) => slot!.queue.push(resolve));
    }
    slot.active += 1;
    try {
      return await fn();
    } finally {
      slot.active -= 1;
      const siguiente = slot.queue.shift();
      if (siguiente) {
        // El waiter incrementa `active` en su propia continuación: no se borra la
        // entrada mientras haya un despertar pendiente o un nuevo llamante crearía
        // un segundo registro y se superaría el límite de concurrencia.
        siguiente();
      } else if (slot.active === 0) {
        const registro = slot;
        queueMicrotask(() => {
          if (registro.active === 0 && registro.queue.length === 0) {
            if (this.slots.get(key) === registro) this.slots.delete(key);
          }
        });
      }
    }
  }

  private async esperarEstado(
    cliente: VirtualLabClient,
    path: string,
    nodeId: string,
    objetivo: "RUNNING" | "STOPPED",
  ): Promise<{ nodos: VirtualNode[]; nodo: VirtualNode | null; confirmado: boolean }> {
    const limite = Date.now() + envConfig.LAB_POLL_TIMEOUT_MS;
    let nodos: VirtualNode[] = [];
    let nodo: VirtualNode | null = null;

    while (Date.now() < limite) {
      nodos = await cliente.listNodes(path);
      nodo = nodos.find((item) => item.externalId === nodeId) ?? null;
      if (nodo?.status === objetivo) return { nodos, nodo, confirmado: true };
      if (nodo?.status === "UNKNOWN" && Date.now() + 1_500 >= limite) break;
      await esperar(700);
    }

    return { nodos, nodo, confirmado: false };
  }

  async accionNodo(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      nodeId: string;
      action: "start" | "stop" | "restart";
    },
  ): Promise<{
    action: string;
    confirmed: boolean;
    node: LabNodeDto | null;
    nodes: LabNodeDto[];
    message: string;
  }> {
    exigirGestion(actor, `${input.action} nodos de un laboratorio`);
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);

    return this.conSlot(fila.id, async () => {
      const nodosAntes = await cliente.listNodes(lab.path);
      const nodoAntes = nodosAntes.find((nodo) => nodo.externalId === input.nodeId);
      if (!nodoAntes) {
        throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
      }
      if (nodoAntes.status === "STARTING" || nodoAntes.status === "STOPPING") {
        throw new LabError(
          "CONFLICT",
          `El nodo '${nodoAntes.name}' está en transición (${nodoAntes.status}); espera a que termine antes de otra operación.`,
        );
      }
      if (input.action === "start" && nodoAntes.status === "RUNNING") {
        return {
          action: input.action,
          confirmed: true,
          node: nodoDto(nodoAntes),
          nodes: nodosAntes.map(nodoDto),
          message: `El nodo '${nodoAntes.name}' ya estaba encendido.`,
        };
      }
      if (input.action === "stop" && nodoAntes.status === "STOPPED") {
        return {
          action: input.action,
          confirmed: true,
          node: nodoDto(nodoAntes),
          nodes: nodosAntes.map(nodoDto),
          message: `El nodo '${nodoAntes.name}' ya estaba apagado.`,
        };
      }

      if (input.action === "start") await cliente.startNode(lab.path, input.nodeId);
      else if (input.action === "stop") await cliente.stopNode(lab.path, input.nodeId);
      else {
        await cliente.stopNode(lab.path, input.nodeId);
        await this.esperarEstado(cliente, lab.path, input.nodeId, "STOPPED");
        await cliente.startNode(lab.path, input.nodeId);
      }

      const objetivo = input.action === "stop" ? "STOPPED" : "RUNNING";
      const espera = await this.esperarEstado(cliente, lab.path, input.nodeId, objetivo);
      await this.marcarEstado(fila.id, true);
      await this.auditar(actor, `lab_node_${input.action}`, `Nodo ${nodoAntes.name}: ${input.action}`, {
        providerId: fila.id,
        provider: fila.typeDevice,
        lab: lab.path,
        nodeId: input.nodeId,
        node: nodoAntes.name,
        confirmed: espera.confirmado,
        status: espera.nodo?.status ?? "UNKNOWN",
      });

      return {
        action: input.action,
        confirmed: espera.confirmado,
        node: espera.nodo ? nodoDto(espera.nodo) : null,
        nodes: espera.nodos.map(nodoDto),
        message: espera.confirmado
          ? `El nodo '${nodoAntes.name}' quedó ${objetivo === "RUNNING" ? "encendido" : "apagado"} (estado confirmado por la API).`
          : `La API aceptó la orden, pero el estado no se confirmó en ${envConfig.LAB_POLL_TIMEOUT_MS} ms. Último estado: ${espera.nodo?.status ?? "desconocido"}.`,
      };
    });
  }

  async crearLab(
    actor: LabActor,
    input: {
      providerId?: string | null;
      name: string;
      folder?: string | null;
      description?: string | null;
      author?: string | null;
    },
  ): Promise<LabSummaryDto> {
    exigirGestion(actor, "crear laboratorios");
    const conexion = await this.resolveConnection(actor, input.providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = await this.clientePara(fila);
    const name = validarNombreLab(input.name);
    const folder = validarCarpeta(input.folder);

    const creado = await cliente.createLab({
      name,
      folder,
      description: input.description?.trim() || null,
      author: input.author?.trim() || null,
    });
    await this.marcarEstado(fila.id, true);
    await this.auditar(actor, "lab_create", `Laboratorio ${creado.name} creado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: creado.externalId,
      folder,
    });
    return labDto(creado);
  }

  async eliminarLab(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      force?: boolean;
    },
  ): Promise<void> {
    exigirGestion(actor, "eliminar laboratorios");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);

    let running = 0;
    try {
      const nodos = await cliente.listNodes(lab.path);
      running = nodos.filter((nodo) => nodo.status === "RUNNING").length;
    } catch {
      running = 0;
    }
    if (running > 0 && !input.force) {
      throw new LabError(
        "CONFLICT",
        `El laboratorio tiene ${running} nodo(s) encendido(s). Confirma el borrado (danger) para continuar.`,
      );
    }

    await cliente.deleteLab(lab.path);
    await this.auditar(actor, "lab_delete", `Laboratorio ${lab.name} eliminado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      runningNodes: running,
      forced: input.force === true,
    });
  }

  async prepararConsola(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; labName?: string | null; nodeId: string },
  ): Promise<ConsolePrepared> {
    exigirGestion(actor, "abrir consolas de laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    if (nodo.status !== "RUNNING") {
      throw new LabError(
        "CONFLICT",
        `El nodo '${nodo.name}' no está encendido (${nodo.status}). Enciéndelo antes de abrir su consola.`,
      );
    }

    const target = await cliente.console(lab.path, input.nodeId);
    if (target.protocol !== "TELNET" && target.protocol !== "SSH") {
      throw new LabError(
        "UNSUPPORTED",
        `La consola del nodo '${nodo.name}' es de tipo ${target.protocol} y no se integra en la terminal web.`,
      );
    }
    if (!target.host || !target.port) {
      throw new LabError("UNSUPPORTED", `El nodo '${nodo.name}' no expone un puerto de consola accesible.`);
    }

    const nombre = `Lab ${fila.name} · ${lab.name} · ${nodo.name}`;
    const existente = await prismaClient.deviceProviders.findFirst({
      where: {
        isTemporary: true,
        name: nombre,
        protocol: target.protocol,
        host: target.host,
        port: target.port,
      },
    });
    const provider =
      existente ??
      (await prismaClient.deviceProviders.create({
        data: {
          name: nombre,
          typeDevice: "GENERIC",
          protocol: target.protocol,
          host: target.host,
          port: target.port,
          status: "ONLINE",
          isTemporary: true,
        },
      }));

    await this.auditar(actor, "lab_console", `Consola del nodo ${nodo.name} preparada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: input.nodeId,
      protocol: target.protocol,
      consoleProviderId: provider.id,
    });

    return {
      providerId: provider.id,
      protocol: target.protocol,
      host: target.host,
      port: target.port,
      deviceName: nombre,
    };
  }

  async obtenerConsola(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; labName?: string | null; nodeId: string },
  ): Promise<{
    lab: LabSummaryDto;
    node: LabNodeDto;
    target: { protocol: "TELNET" | "SSH"; host: string; port: number };
  }> {
    exigirGestion(actor, "operar consolas de laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    if (nodo.status !== "RUNNING") {
      throw new LabError(
        "CONFLICT",
        `El nodo '${nodo.name}' no está encendido (${nodo.status}). Enciéndelo antes de operar su consola.`,
      );
    }
    const target = await cliente.console(lab.path, input.nodeId);
    if (target.protocol !== "TELNET" && target.protocol !== "SSH") {
      throw new LabError(
        "UNSUPPORTED",
        `La consola del nodo '${nodo.name}' es de tipo ${target.protocol} y no se puede usar desde esta herramienta.`,
      );
    }
    if (!target.host || !target.port) {
      throw new LabError("UNSUPPORTED", `El nodo '${nodo.name}' no expone un puerto de consola accesible.`);
    }
    return {
      lab,
      node: nodoDto(nodo),
      target: { protocol: target.protocol, host: target.host, port: target.port },
    };
  }

  async obtenerConfigNodo(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; nodeId: string },
  ): Promise<{ lab: LabSummaryDto; node: LabNodeDto; config: string }> {
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    const config = await cliente.getNodeConfig(lab.path, input.nodeId);
    return { lab, node: nodoDto(nodo), config };
  }

  async guardarConfigNodo(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; nodeId: string; config: string },
  ): Promise<{ lab: LabSummaryDto; node: LabNodeDto; message: string }> {
    exigirGestion(actor, "guardar configuraciones de nodos de laboratorio");
    if (!input.config.trim()) throw new LabError("INVALID", "La configuración no puede estar vacía.");
    if (input.config.length > 500_000) {
      throw new LabError("INVALID", "La configuración supera el máximo de 500.000 caracteres.");
    }
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);

    await cliente.pushNodeConfig(lab.path, input.nodeId, input.config);
    await this.auditar(actor, "lab_node_config_push", `Configuración guardada en ${nodo.name}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: input.nodeId,
      chars: input.config.length,
    });
    return {
      lab,
      node: nodoDto(nodo),
      message:
        "Configuración de arranque guardada. Se aplicará en el próximo arranque del nodo; no cambia el equipo en ejecución.",
    };
  }

  async exportarConfigNodo(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; nodeId: string },
  ): Promise<{ lab: LabSummaryDto; node: LabNodeDto; message: string }> {
    exigirGestion(actor, "exportar configuraciones de nodos de laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    if (nodo.status !== "RUNNING") {
      throw new LabError(
        "CONFLICT",
        `El nodo '${nodo.name}' debe estar encendido para exportar su configuración en ejecución.`,
      );
    }
    await cliente.exportNodeConfig(lab.path, input.nodeId);
    await this.auditar(actor, "lab_node_config_export", `Configuración exportada de ${nodo.name}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: input.nodeId,
    });
    return {
      lab,
      node: nodoDto(nodo),
      message: "La configuración en ejecución se guardó como configuración de arranque del nodo.",
    };
  }

  async wipeNodo(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; nodeId: string },
  ): Promise<{ lab: LabSummaryDto; node: LabNodeDto; message: string }> {
    exigirGestion(actor, "borrar la configuración de un nodo de laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    if (nodo.status === "STARTING" || nodo.status === "STOPPING") {
      throw new LabError(
        "CONFLICT",
        `El nodo '${nodo.name}' está en transición (${nodo.status}); espera antes de hacer wipe.`,
      );
    }
    await cliente.wipeNode(lab.path, input.nodeId);
    await this.auditar(actor, "lab_node_wipe", `Wipe del nodo ${nodo.name}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: input.nodeId,
    });
    return {
      lab,
      node: nodoDto(nodo),
      message:
        "Nodo limpiado: se perdió la configuración de usuario y el próximo arranque usará la configuración de arranque guardada.",
    };
  }

  async listarSnapshots(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; nodeId?: string | null },
  ): Promise<{ supported: boolean; snapshots: LabSnapshotDto[]; message: string | null }> {
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const capacidades = await cliente.capabilities(lab.path);
    if (!capacidades.snapshots) {
      return {
        supported: false,
        snapshots: [],
        message:
          "Este proveedor o versión no expone snapshots de nodos por la API. EVE-NG no los soporta; en PNetLab depende de la versión.",
      };
    }
    const snapshots = await cliente.listSnapshots(lab.path, input.nodeId ?? null);
    return { supported: true, snapshots: snapshots.map(snapshotDto), message: null };
  }

  async crearSnapshot(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; nodeId?: string | null; name: string },
  ): Promise<LabSnapshotDto> {
    exigirGestion(actor, "crear snapshots");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const nombre = String(input.name ?? "").trim();
    if (!nombre) throw new LabError("INVALID", "El snapshot necesita un nombre.");
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const actuales = await cliente.listSnapshots(lab.path, input.nodeId ?? null);
    if (actuales.length >= envConfig.LAB_MAX_SNAPSHOTS) {
      throw new LabError(
        "CONFLICT",
        `El laboratorio alcanzó el límite de ${envConfig.LAB_MAX_SNAPSHOTS} snapshots. Elimina uno antes de crear otro.`,
      );
    }
    const creado = await cliente.createSnapshot(lab.path, {
      nodeExternalId: input.nodeId ?? null,
      name: nombre,
    });
    await this.auditar(actor, "lab_snapshot_create", `Snapshot ${nombre} creado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: input.nodeId ?? null,
      snapshotId: creado.externalId,
    });
    return snapshotDto(creado);
  }

  async restaurarSnapshot(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; snapshotId: string; nodeId?: string | null },
  ): Promise<void> {
    exigirGestion(actor, "restaurar snapshots");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    await cliente.restoreSnapshot(lab.path, input.snapshotId, input.nodeId ?? null);
    await this.auditar(actor, "lab_snapshot_restore", `Snapshot ${input.snapshotId} restaurado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      snapshotId: input.snapshotId,
    });
  }

  async eliminarSnapshot(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; snapshotId: string },
  ): Promise<void> {
    exigirGestion(actor, "eliminar snapshots");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    await cliente.deleteSnapshot(lab.path, input.snapshotId);
    await this.auditar(actor, "lab_snapshot_delete", `Snapshot ${input.snapshotId} eliminado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      snapshotId: input.snapshotId,
    });
  }

  async listarBootConfigs(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string },
  ): Promise<{ supported: boolean; configs: LabBootConfigDto[]; message: string | null }> {
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    const capacidades = await cliente.capabilities(lab.path);
    if (!capacidades.bootConfigs) {
      return {
        supported: false,
        configs: [],
        message: "Este servidor no expone configuraciones de arranque por la API en esta versión.",
      };
    }
    const configs = await cliente.listBootConfigs(lab.path);
    return { supported: configs.length > 0, configs: configs.map(bootConfigDto), message: null };
  }

  async seleccionarBootConfig(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; configId: string },
  ): Promise<void> {
    exigirGestion(actor, "seleccionar configuraciones de arranque");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = await this.clientePara(fila);
    await cliente.selectBootConfig(lab.path, input.configId);
    await this.auditar(actor, "lab_boot_config_select", `Configuración de arranque ${input.configId} seleccionada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      configId: input.configId,
    });
  }

  // --- Topología editable, plantillas y gestor de archivos -----------------

  async listarPlantillas(
    actor: LabActor,
    providerId?: string | null,
  ): Promise<{ connection: LabConnectionDto; templates: VirtualNodeTemplate[] }> {
    const conexion = await this.resolveConnection(actor, providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    try {
      const templates = await cliente.listarPlantillas();
      await this.marcarEstado(fila.id, true);
      return { connection: conexion, templates };
    } catch (error) {
      await this.marcarEstado(fila.id, false);
      throw error;
    }
  }

  async opcionesPlantilla(
    actor: LabActor,
    input: { providerId?: string | null; template: string },
  ): Promise<{ connection: LabConnectionDto; template: string; options: Record<string, unknown> }> {
    const template = String(input.template ?? "").trim();
    if (!template) {
      throw new LabError("INVALID", "Indica la plantilla (la clave devuelta por el listado de plantillas).");
    }
    const conexion = await this.resolveConnection(actor, input.providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    try {
      const options = await cliente.opcionesPlantilla(template);
      await this.marcarEstado(fila.id, true);
      return { connection: conexion, template, options };
    } catch (error) {
      await this.marcarEstado(fila.id, false);
      throw error;
    }
  }

  async listarLabsEnEjecucion(
    actor: LabActor,
    providerId?: string | null,
  ): Promise<{ connection: LabConnectionDto; labs: LabRunningDto[] }> {
    const conexion = await this.resolveConnection(actor, providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    try {
      const ejecucion = await cliente.listarLabsEnEjecucion();
      await this.marcarEstado(fila.id, true);
      return {
        connection: conexion,
        labs: ejecucion.map((lab) => ({
          sessionId: lab.sessionId,
          labPath: lab.labPath,
          labId: lab.labId,
          pod: lab.pod,
          runningNodes: lab.runningNodes,
        })),
      };
    } catch (error) {
      await this.marcarEstado(fila.id, false);
      throw error;
    }
  }

  async anadirNodo(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      node: AddVirtualNodeInput;
    },
  ): Promise<LabNodeAddedDto> {
    exigirGestion(actor, "añadir nodos a un laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));

    const resultado = await this.conSlot(fila.id, () => cliente.anadirNodo(lab.path, input.node));
    await this.marcarEstado(fila.id, true);
    await this.auditar(actor, "lab_node_add", `Nodo ${resultado.name} añadido`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: resultado.id,
      template: resultado.template,
      interfaces: resultado.interfaces,
    });
    return {
      lab,
      nodeId: resultado.id,
      name: resultado.name,
      template: resultado.template,
      type: resultado.type,
      consolePort: resultado.consolePort,
      interfaces: resultado.interfaces,
    };
  }

  async eliminarNodo(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; labName?: string | null; nodeId: string },
  ): Promise<{ lab: LabSummaryDto; node: LabNodeDto }> {
    exigirGestion(actor, "eliminar nodos de un laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) {
      throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    }

    await this.conSlot(fila.id, () => cliente.eliminarNodo(lab.path, input.nodeId));
    await this.marcarEstado(fila.id, true);
    await this.auditar(actor, "lab_node_delete", `Nodo ${nodo.name} eliminado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: nodo.externalId,
      node: nodo.name,
    });
    return { lab, node: nodoDto(nodo) };
  }

  async conectarNodos(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      sourceNodeId: string;
      sourceInterface: string;
      targetNodeId: string;
      targetInterface: string;
    },
  ): Promise<{ lab: LabSummaryDto; source: LabNodeDto; target: LabNodeDto }> {
    exigirGestion(actor, "conectar nodos de un laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nodos = await cliente.listNodes(lab.path);
    const origen = nodos.find((item) => item.externalId === input.sourceNodeId);
    const destino = nodos.find((item) => item.externalId === input.targetNodeId);
    if (!origen) {
      throw new LabError("NOT_FOUND", `El nodo origen '${input.sourceNodeId}' no existe en el laboratorio.`);
    }
    if (!destino) {
      throw new LabError("NOT_FOUND", `El nodo destino '${input.targetNodeId}' no existe en el laboratorio.`);
    }

    await this.conSlot(fila.id, () =>
      cliente.conectarNodos(lab.path, {
        sourceNodeId: input.sourceNodeId,
        sourceInterface: input.sourceInterface,
        targetNodeId: input.targetNodeId,
        targetInterface: input.targetInterface,
      }),
    );
    await this.marcarEstado(fila.id, true);
    await this.auditar(actor, "lab_link_connect", `Enlace ${origen.name} ↔ ${destino.name}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      sourceNodeId: origen.externalId,
      sourceInterface: input.sourceInterface,
      targetNodeId: destino.externalId,
      targetInterface: input.targetInterface,
    });
    return { lab, source: nodoDto(origen), target: nodoDto(destino) };
  }

  async desconectarNodo(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      nodeId: string;
      interface: string;
    },
  ): Promise<{ lab: LabSummaryDto; node: LabNodeDto; interfaceName: string }> {
    exigirGestion(actor, "desconectar interfaces de un laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nodos = await cliente.listNodes(lab.path);
    const nodo = nodos.find((item) => item.externalId === input.nodeId);
    if (!nodo) {
      throw new LabError("NOT_FOUND", `El nodo '${input.nodeId}' no existe en el laboratorio.`);
    }

    await this.conSlot(fila.id, () => cliente.desconectarNodo(lab.path, input.nodeId, input.interface));
    await this.marcarEstado(fila.id, true);
    await this.auditar(actor, "lab_link_disconnect", `Enlace retirado de ${nodo.name}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: nodo.externalId,
      interfaceName: input.interface,
    });
    return { lab, node: nodoDto(nodo), interfaceName: input.interface };
  }

  async crearCarpeta(
    actor: LabActor,
    input: { providerId?: string | null; path?: string | null; name: string },
  ): Promise<{ connection: LabConnectionDto; path: string; name: string }> {
    exigirGestion(actor, "crear carpetas de laboratorio");
    const conexion = await this.resolveConnection(actor, input.providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const carpeta = validarCarpeta(input.path);
    const nombre = validarNombreLab(input.name);

    await this.conSlot(fila.id, () => cliente.crearCarpeta(carpeta, nombre));
    await this.auditar(actor, "lab_folder_create", `Carpeta ${nombre} creada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      path: carpeta,
      name: nombre,
    });
    return { connection: conexion, path: carpeta, name: nombre };
  }

  async eliminarCarpeta(
    actor: LabActor,
    input: { providerId?: string | null; path: string },
  ): Promise<{ connection: LabConnectionDto; path: string }> {
    exigirGestion(actor, "eliminar carpetas de laboratorio");
    const carpeta = validarCarpeta(input.path);
    if (carpeta === "/") {
      throw new LabError("INVALID", "No se puede borrar la carpeta raíz del servidor de laboratorio.");
    }
    const conexion = await this.resolveConnection(actor, input.providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = clienteTopologia(await this.clientePara(fila));

    await this.conSlot(fila.id, () => cliente.eliminarCarpeta(carpeta));
    await this.auditar(actor, "lab_folder_delete", `Carpeta ${carpeta} eliminada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      path: carpeta,
    });
    return { connection: conexion, path: carpeta };
  }

  async clonarLab(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; labName?: string | null; name: string },
  ): Promise<{ lab: LabSummaryDto; name: string; newPath: string }> {
    exigirGestion(actor, "clonar laboratorios");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nombre = validarNombreLab(input.name);
    const corte = lab.path.lastIndexOf("/");
    const carpeta = corte <= 0 ? "/" : lab.path.slice(0, corte);
    const nuevoPath = `${carpeta === "/" ? "" : carpeta}/${nombre}.unl`;

    await this.conSlot(fila.id, () => cliente.clonarLab(lab.path, nombre));
    await this.auditar(actor, "lab_clone", `Laboratorio clonado como ${nombre}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      newPath: nuevoPath,
    });
    return { lab, name: nombre, newPath: nuevoPath };
  }

  async moverLab(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      folder: string;
    },
  ): Promise<{ lab: LabSummaryDto; folder: string }> {
    exigirGestion(actor, "mover laboratorios");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const carpeta = validarCarpeta(input.folder);

    await this.conSlot(fila.id, () => cliente.moverLab(lab.path, carpeta));
    await this.auditar(actor, "lab_move", `Laboratorio ${lab.name} movido`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      folder: carpeta,
    });
    return { lab, folder: carpeta };
  }

  async renombrarLab(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      newName: string;
    },
  ): Promise<{ lab: LabSummaryDto; newName: string }> {
    exigirGestion(actor, "renombrar laboratorios");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nombre = validarNombreLab(input.newName);

    await this.conSlot(fila.id, () => cliente.renombrarLab(lab.path, nombre));
    await this.auditar(actor, "lab_rename", `Laboratorio ${lab.name} renombrado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      newName: nombre,
    });
    return { lab, newName: nombre };
  }

  async pararLab(
    actor: LabActor,
    input: { providerId?: string | null; labPath: string; labName?: string | null },
  ): Promise<{ lab: LabSummaryDto; stoppedSessions: string[] }> {
    exigirGestion(actor, "parar laboratorios");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));

    const resultado = await this.conSlot(fila.id, () => cliente.pararLab(lab.path));
    await this.auditar(actor, "lab_stop", `Laboratorio ${lab.name} parado`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      stoppedSessions: resultado.stoppedSessions,
    });
    return { lab, stoppedSessions: resultado.stoppedSessions };
  }

  async descargarLab(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      fileName?: string | null;
    },
  ): Promise<LabBackupDto> {
    exigirGestion(actor, "descargar copias de laboratorio");
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));

    const copia = await this.conSlot(fila.id, () => cliente.descargarLab(lab.path));
    const directorio = directorioCopias();
    const nombre = nombreArchivoSeguro(input.fileName ?? copia.filename, lab.name, ".zip");
    const destino = confinarEnCopias(path.join(directorio, nombre));
    await mkdir(directorio, { recursive: true });
    await writeFile(destino, copia.bytes);
    await this.auditar(actor, "lab_backup_download", `Copia de ${lab.name} descargada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      fileName: nombre,
      sizeBytes: copia.bytes.length,
    });
    return { lab, fileName: nombre, filePath: destino, sizeBytes: copia.bytes.length };
  }

  async subirLab(
    actor: LabActor,
    input: {
      providerId?: string | null;
      folder?: string | null;
      fileName?: string | null;
      zipBase64?: string | null;
      sourcePath?: string | null;
    },
  ): Promise<{ connection: LabConnectionDto; folder: string; fileName: string; sizeBytes: number }> {
    exigirGestion(actor, "importar copias de laboratorio");
    const conexion = await this.resolveConnection(actor, input.providerId);
    const fila = await this.filaConexion(conexion.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const carpeta = validarCarpeta(input.folder);
    const nombre = nombreArchivoSeguro(input.fileName, "import", ".zip");
    const bytes = await this.bytesDeCopia(input);

    await this.conSlot(fila.id, () => cliente.subirLab(bytes, carpeta, nombre));
    await this.marcarEstado(fila.id, true);
    await this.auditar(actor, "lab_backup_upload", `Copia ${nombre} importada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      folder: carpeta,
      fileName: nombre,
      sizeBytes: bytes.length,
    });
    return { connection: conexion, folder: carpeta, fileName: nombre, sizeBytes: bytes.length };
  }

  private async bytesDeCopia(input: {
    zipBase64?: string | null;
    sourcePath?: string | null;
  }): Promise<Buffer> {
    const base64 = String(input.zipBase64 ?? "").trim();
    if (base64) {
      const limpio = base64
        .replace(/^data:[^;]+;base64,/i, "")
        .replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/=]+$/.test(limpio)) {
        throw new LabError("INVALID", "El contenido base64 del .zip no es válido.");
      }
      const bytes = Buffer.from(limpio, "base64");
      if (bytes.length === 0) {
        throw new LabError("INVALID", "El .zip decodificado está vacío.");
      }
      if (bytes.length > MAX_COPIA_BYTES) {
        throw new LabError("INVALID", "El .zip supera el máximo de 50 MB.");
      }
      return bytes;
    }

    const ruta = String(input.sourcePath ?? "").trim();
    if (!ruta) {
      throw new LabError(
        "INVALID",
        "Indica 'zipBase64' o 'sourcePath' (una ruta dentro de uploads/labs) para importar la copia.",
      );
    }
    const absoluta = path.isAbsolute(ruta) ? ruta : path.resolve(directorioCopias(), ruta);
    const confinada = confinarEnCopias(absoluta);
    const info = await stat(confinada).catch(() => null);
    if (!info || !info.isFile()) {
      throw new LabError("NOT_FOUND", `No existe el archivo de copia '${ruta}' dentro de uploads/labs.`);
    }
    if (info.size > MAX_COPIA_BYTES) {
      throw new LabError("INVALID", "El .zip supera el máximo de 50 MB.");
    }
    return readFile(confinada);
  }

  private async nodoEncendido(
    cliente: VirtualLabClient,
    labPath: string,
    nodeId: string,
  ): Promise<VirtualNode> {
    const nodos = await cliente.listNodes(labPath);
    const nodo = nodos.find((item) => item.externalId === nodeId);
    if (!nodo) {
      throw new LabError("NOT_FOUND", `El nodo '${nodeId}' no existe en el laboratorio.`);
    }
    if (nodo.status !== "RUNNING") {
      throw new LabError(
        "CONFLICT",
        `El nodo '${nodo.name}' no está encendido (${nodo.status}). Enciéndelo antes de operar su consola.`,
      );
    }
    return nodo;
  }

  async enviarConsolaGuacamole(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      nodeId: string;
      commands: string[];
    },
  ): Promise<LabConsoleSendDto> {
    exigirGestion(actor, "escribir en consolas de laboratorio");
    const comandos = validarComandosConsola(input.commands);
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nodo = await this.nodoEncendido(cliente, lab.path, input.nodeId);

    const resultado = await this.conSlot(fila.id, () =>
      cliente.enviarConsolaGuacamole(lab.path, input.nodeId, comandos),
    );
    await this.auditar(actor, "lab_console_send", `Comandos escritos en ${nodo.name}`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: nodo.externalId,
      commands: comandos.length,
      linesSent: resultado.linesSent,
      attempts: resultado.attempts,
    });
    return {
      lab,
      node: nodoDto(nodo),
      linesSent: resultado.linesSent,
      attempts: resultado.attempts,
    };
  }

  async leerConsolaGuacamole(
    actor: LabActor,
    input: {
      providerId?: string | null;
      labPath: string;
      labName?: string | null;
      nodeId: string;
      commands?: string[] | null;
    },
  ): Promise<LabConsoleReadDto> {
    exigirGestion(actor, "leer consolas de laboratorio");
    const comandos =
      Array.isArray(input.commands) && input.commands.length > 0
        ? validarComandosConsola(input.commands)
        : [];
    const { connection, lab } = await this.resolverLab(actor, input.providerId, {
      labPath: input.labPath,
      labName: input.labName,
    });
    const fila = await this.filaConexion(connection.id);
    const cliente = clienteTopologia(await this.clientePara(fila));
    const nodo = await this.nodoEncendido(cliente, lab.path, input.nodeId);

    const lectura = await this.conSlot(fila.id, () =>
      cliente.leerConsolaGuacamole(lab.path, input.nodeId, comandos),
    );

    let filePath: string | null = null;
    if (lectura.png && lectura.png.length > 0) {
      const directorio = path.join(directorioCopias(), "consola");
      const nombre = nombreArchivoSeguro(
        `${lab.name}-${input.nodeId}-${Date.now()}`,
        "consola",
        ".png",
      );
      filePath = confinarEnCopias(path.join(directorio, nombre));
      await mkdir(directorio, { recursive: true });
      await writeFile(filePath, lectura.png);
    }

    await this.auditar(actor, "lab_console_read", `Consola de ${nodo.name} capturada`, {
      providerId: fila.id,
      provider: fila.typeDevice,
      lab: lab.path,
      nodeId: nodo.externalId,
      commands: comandos.length,
      sizeBytes: lectura.png?.length ?? 0,
      filePath,
    });
    return {
      lab,
      node: nodoDto(nodo),
      png: lectura.png,
      filePath,
      sizeBytes: lectura.png?.length ?? 0,
      message: lectura.message,
    };
  }

  private async auditar(
    actor: LabActor,
    accion: string,
    titulo: string,
    detalle: Record<string, unknown>,
  ): Promise<void> {
    try {
      await prismaClient.log.create({
        data: {
          level: "LAB_ACTION",
          title: `[LAB] ${titulo}`,
          content: JSON.stringify({ accion, ...detalle }).slice(0, 4000),
          userId: actor.id,
        },
      });
    } catch (error) {
      Logger.warning({
        message: "[Labs] No se pudo auditar la operación de laboratorio.",
        data: { accion, error: mensajeDeError(error) },
      });
    }
  }
}

export const virtualLabService = new VirtualLabService();
