import crypto from "node:crypto";
import path from "node:path";
import type { Server } from "socket.io";
import { envConfig } from "@/config/EnvConfig";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Logger } from "@/utils/Logger";
import { ContainerlabClient, nombreContenedor } from "./ContainerlabClient";
import {
  resolveRunner,
  rutaLabsEfectiva,
  unirRuta,
  validarComandoTerminal,
  validarNombreContenedor,
  type ContainerlabRunner,
  type RunnerProfileHint,
} from "./runner";
import { getContainerlabProfile } from "./profile";
import {
  applyPositionsToYaml,
  editTopologyYaml,
  inspectRowsToStatus,
  kindCatalog,
  layoutTopology,
  parseContainerlabTopology,
  resolveLabFile,
  setNodeStartupConfig,
  topologyTemplates,
  validateLabName,
  withLabName,
  type TopologyChanges,
  type TopologyEditSpec,
} from "./topology";
import {
  construirPlanConfig,
  construirPlanLectura,
  construirPlanLecturaComando,
  resolverModoCli,
  validarComandosConfig,
  type NodeCliMode,
  type NodeCommandPlan,
} from "./nodeCommands";
import {
  ContainerlabError,
  mensajeDeError,
  type ClabPosition,
  type ContainerlabCapabilities,
  type LabDetail,
  type LabRuntimeStatus,
  type LabStatus,
  type LabSummary,
  type LifecycleAction,
  type LogLine,
  type LogStream,
  type NodeAction,
  type OperationAction,
  type OperationState,
  type ParsedTopology,
  type RuntimeInterface,
  type RuntimeNode,
  type TopologyTemplateInfo,
} from "./types";

const MAX_YAML_BYTES = 1024 * 1024;
const PREFIJO_INVENTARIO = "CLAB · ";
const ARCHIVO_HASHES = ".deployed-hashes.json";
const PATRON_ERROR_CONTENEDOR_OBSOLETO =
  /container "[^"]+" exited|network namespace is not available|cannot be reconciled|cannot exec a command/i;

function esErrorDeContenedorObsoleto(error: unknown): boolean {
  if (!(error instanceof ContainerlabError)) return false;
  if (error.code !== "RUNNER") return false;
  return PATRON_ERROR_CONTENEDOR_OBSOLETO.test(`${error.message}\n${error.detail ?? ""}`);
}

function prefijoInventario(lab: string): string {
  return `${PREFIJO_INVENTARIO}${lab} · `;
}

export interface ContainerlabActor {
  id: string;
  role: string;
}

export interface SaveLabInput {
  name?: string | null;
  yaml: string;
  overwrite?: boolean;
}

export interface DeployLabOptions {
  reconfigure?: boolean;
}

export interface DestroyLabOptions {
  confirmation: string;
  cleanup?: boolean;
  deleteFile?: boolean;
}

export interface LinkEndpointInput {
  node: string;
  interface: string;
}

export interface LinkStateResult {
  node: string;
  interface: string;
  container: string;
  up: boolean;
  ok: boolean;
  error: string | null;
}

type HubEvent =
  | { type: "log"; lab: string; line: LogLine }
  | { type: "operation"; lab: string; operation: OperationState };

type HubListener = (event: HubEvent) => void;

/**
 * Hub en memoria de logs y operaciones. No persiste nada: los laboratorios son archivos y el
 * estado real lo manda `containerlab inspect`. El socket se suscribe a una sala por laboratorio.
 */
class ContainerlabLogHub {
  private readonly buffers = new Map<string, LogLine[]>();

  private readonly listeners = new Set<{ lab: string | null; cb: HubListener }>();

  private io: Server | null = null;

  setIo(io: Server | null): void {
    this.io = io;
  }

  subscribe(lab: string | null, cb: HubListener): () => void {
    const entrada = { lab, cb };
    this.listeners.add(entrada);
    return () => {
      this.listeners.delete(entrada);
    };
  }

  buffered(lab: string, limit = 300): LogLine[] {
    const lineas = this.buffers.get(lab) ?? [];
    return lineas.slice(Math.max(0, lineas.length - Math.max(1, limit)));
  }

  clear(lab: string): void {
    this.buffers.delete(lab);
  }

  private guardar(lab: string, line: LogLine): void {
    const lista = this.buffers.get(lab) ?? [];
    lista.push(line);
    if (lista.length > 2_000) lista.splice(0, lista.length - 2_000);
    this.buffers.set(lab, lista);
  }

  emit(lab: string, line: LogLine): void {
    this.guardar(lab, line);
    const evento: HubEvent = { type: "log", lab, line };
    for (const entrada of this.listeners) {
      if (entrada.lab !== null && entrada.lab !== lab) continue;
      try {
        entrada.cb(evento);
      } catch {
        // un suscriptor roto no puede tumbar el hub
      }
    }
    this.io?.to(`containerlab:${lab}`).emit("containerlab:log", { lab, line });
  }

  emitOperation(lab: string, operation: OperationState): void {
    const evento: HubEvent = { type: "operation", lab, operation };
    for (const entrada of this.listeners) {
      if (entrada.lab !== null && entrada.lab !== lab) continue;
      try {
        entrada.cb(evento);
      } catch {
        // idem
      }
    }
    this.io?.to(`containerlab:${lab}`).emit("containerlab:operation", { lab, operation });
  }
}

export const containerlabLogHub = new ContainerlabLogHub();

function sha256(texto: string): string {
  return crypto.createHash("sha256").update(texto, "utf8").digest("hex");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function contarIssues(topology: ParsedTopology) {
  let errors = 0;
  let warnings = 0;
  for (const issue of topology.issues) {
    if (issue.severity === "error") errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

function contarKinds(topology: ParsedTopology): Record<string, number> {
  const conteo: Record<string, number> = {};
  for (const nodo of topology.nodes) {
    const kind = nodo.kind?.trim() || "unknown";
    conteo[kind] = (conteo[kind] ?? 0) + 1;
  }
  return conteo;
}

function derivarEstadoLab(input: {
  deployed: boolean;
  runningNodes: number;
  totalNodes: number;
  error: string | null;
  operation: OperationState | null;
}): LabStatus {
  const enCurso =
    input.operation?.status === "running" || input.operation?.status === "pending";
  if (enCurso && input.operation?.action === "deploy") return "DEPLOYING";
  if (enCurso && input.operation?.action === "destroy") return "DESTROYING";
  if (input.error || input.operation?.status === "failed" || input.operation?.error) return "ERROR";
  if (!input.deployed) return "UNDEFINED";
  if (input.runningNodes === 0) return "STOPPED";
  if (input.runningNodes < input.totalNodes) return "PARTIAL";
  return "RUNNING";
}

/**
 * Único constructor de `LabSummary`. Lo usan `listLabs`, `getLab` y `saveLab` para que la
 * lista y el detalle no puedan divergir (estado, kindCounts, needsRedeploy, issues).
 */
function resumenDeLab(input: {
  name: string;
  file: string;
  topology: ParsedTopology;
  deployed: boolean;
  runningNodes: number;
  totalNodes: number;
  updatedAt: string | null;
  needsRedeploy: boolean;
  error: string | null;
  operation: OperationState | null;
}): LabSummary {
  return {
    name: input.name,
    file: input.file,
    status: derivarEstadoLab(input),
    kindCounts: contarKinds(input.topology),
    nodeCount: input.topology.nodes.length,
    linkCount: input.topology.links.length,
    deployed: input.deployed,
    runningNodes: input.runningNodes,
    totalNodes: input.totalNodes,
    updatedAt: input.updatedAt,
    needsRedeploy: input.needsRedeploy,
    issues: contarIssues(input.topology),
    error: input.error,
  };
}

function primerError(topology: ParsedTopology): string | null {
  return topology.issues.find((issue) => issue.severity === "error")?.message ?? null;
}

function esNoExiste(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOENT" || code === 2 || code === "2") return true;
  return /no such file|not found|no existe/i.test(mensajeDeError(error));
}

const IMAGEN_REF_RE =
  /^(?:[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[0-9]+)?\/)?(?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)*[a-z0-9]+(?:[._-][a-z0-9]+)*(?::[A-Za-z0-9][A-Za-z0-9._-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
const DESTINO_PING_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,252}$/;

/** Referencia de imagen Docker conservadora: sin espacios, flags ni rutas raras. */
function validarImagen(image: string): string {
  const limpio = String(image ?? "").trim();
  if (
    !limpio ||
    limpio.length > 255 ||
    limpio.startsWith("-") ||
    limpio.includes("..") ||
    !IMAGEN_REF_RE.test(limpio)
  ) {
    throw new ContainerlabError(
      "INVALID",
      `Referencia de imagen no válida: '${limpio}'. Usa 'repo/imagen:tag' o 'imagen@sha256:...'.`,
    );
  }
  return limpio;
}

/** Hostname o IP sin espacios ni metacaracteres de shell. */
function validarDestinoPing(target: string): string {
  const limpio = String(target ?? "").trim();
  if (!limpio || limpio.startsWith("-") || limpio.includes("..") || !DESTINO_PING_RE.test(limpio)) {
    throw new ContainerlabError(
      "INVALID",
      `Destino de ping no válido: '${limpio}'. Usa un hostname o una IP sin espacios.`,
    );
  }
  return limpio;
}

export interface ApplyNodeConfigInput {
  commands: string[];
  mode?: NodeCliMode;
  verify?: string[];
  save?: boolean;
  dryRun?: boolean;
}

export interface NodeCommandOutput {
  command: string;
  output: string;
}

export type ApplyNodeConfigResult =
  | { dryRun: true; node: string; kind: string; mode: NodeCliMode; plan: NodeCommandPlan }
  | {
      dryRun: false;
      node: string;
      kind: string;
      mode: NodeCliMode;
      results: NodeCommandOutput[];
      verify: NodeCommandOutput[];
      saved: boolean;
      saveError: string | null;
    };

export interface NodeConfigReadResult {
  node: string;
  kind: string;
  mode: NodeCliMode;
  command: string;
  output: string;
}

export interface NodeInterfacesEntry {
  node: string;
  container: string;
  state: string;
  ipv4: string | null;
  ipv6: string | null;
  interfaces: RuntimeInterface[];
}

export interface WaitReadyResult {
  ready: boolean;
  waitedMs: number;
  status: LabRuntimeStatus;
}

export interface ImpairmentInterfaceData {
  interface: string;
  alias: string | null;
  delay: string;
  jitter: string;
  loss: number;
  rate: number;
  corruption: number;
}

export interface ImpairmentEntry {
  node: string;
  container: string;
  output: string;
  error: string | null;
  interfaces: ImpairmentInterfaceData[];
}

function numeroDe(valor: unknown): number {
  const encontrado = String(valor ?? "").match(/-?\d+(?:\.\d+)?/);
  if (!encontrado) return 0;
  const numero = Number(encontrado[0]);
  return Number.isFinite(numero) ? numero : 0;
}

function datosDeInterfaz(iface: RuntimeInterface, linea: string): ImpairmentInterfaceData | null {
  const netem = iface.netem ?? {};
  const tiempos = [...linea.matchAll(/(\d+(?:\.\d+)?)\s*((?:ms|us|µs|ns|s))\b/gi)].map(
    (match) => `${match[1]}${match[2]}`,
  );
  const porcentajes = [...linea.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((match) =>
    Number(match[1]),
  );
  const delay = String(netem.delay ?? netem.latency ?? tiempos[0] ?? "");
  const jitter = String(netem.jitter ?? tiempos[1] ?? "");
  const loss = numeroDe(netem.loss ?? (porcentajes[0] !== undefined ? porcentajes[0] : 0));
  const corruption = numeroDe(
    netem.corruption ?? (porcentajes[1] !== undefined ? porcentajes[1] : 0),
  );
  const rateTexto = String(netem.rate ?? "");
  const rateMatch =
    /(\d+(?:\.\d+)?)/.exec(rateTexto) ?? /(\d+(?:\.\d+)?)\s*[kmg]?bit/i.exec(linea);
  const rate = numeroDe(rateMatch?.[1] ?? 0);
  const tieneDatos =
    Object.keys(netem).length > 0 || Boolean(delay || jitter || loss || rate || corruption);
  if (!tieneDatos) return null;
  return {
    interface: iface.name,
    alias: iface.alias,
    delay,
    jitter,
    loss,
    rate,
    corruption,
  };
}

/**
 * Traduce la salida textual de `containerlab tools netem show` (y los `netem` que ya trae
 * `inspect interfaces`) a datos estructurados. Si no hay forma de identificar interfaces se
 * devuelve `[]`: el llamador conserva siempre el `output` crudo.
 */
export function parsearImpairments(
  interfaces: RuntimeInterface[],
  output: string,
): ImpairmentInterfaceData[] {
  const lineas = String(output ?? "").split(/\r?\n/);
  const resultado: ImpairmentInterfaceData[] = [];

  for (const iface of interfaces) {
    const linea =
      lineas.find(
        (candidata) =>
          candidata.includes(iface.name) || (iface.alias ? candidata.includes(iface.alias) : false),
      ) ?? "";
    const datos = datosDeInterfaz(iface, linea);
    if (datos) resultado.push(datos);
  }

  if (resultado.length > 0) return resultado;

  // Fallback: tabla genérica `| nodo | interfaz | delay | ... |` cuando inspect no devolvió
  // interfaces con netem. Se ignoran cabeceras y separadores.
  for (const linea of lineas) {
    if (!linea.includes("|")) continue;
    const celdas = linea
      .split("|")
      .map((celda) => celda.trim())
      .filter(Boolean);
    if (celdas.length < 3) continue;
    const iface = celdas[1];
    if (!iface || /interface|interfaz|container|node|nodo/i.test(iface)) continue;
    if (/^[+\-=]+$/.test(iface)) continue;
    const datos = datosDeInterfaz(
      { name: iface, alias: null, mac: null, mtu: null, state: null, ipv4: null, ipv6: null, netem: null },
      linea,
    );
    if (datos) resultado.push(datos);
  }

  return resultado;
}

function nombreDesdeArchivo(archivo: string): string {
  return archivo.replace(/\.clab\.ya?ml$/i, "");
}

function normalizarPosiciones(
  positions: Record<string, ClabPosition>,
): Record<string, ClabPosition> {
  const salida: Record<string, ClabPosition> = {};
  for (const [nombre, posicion] of Object.entries(positions ?? {})) {
    if (!posicion || !Number.isFinite(posicion.x) || !Number.isFinite(posicion.y)) continue;
    salida[nombre] = { x: posicion.x, y: posicion.y };
  }
  return salida;
}

interface CredencialesNodo {
  username: string;
  password: string | null;
}

function credencialesPorKind(kind: string | null): CredencialesNodo {
  const id = String(kind ?? "").toLowerCase();
  if (id.includes("nokia_srlinux") || id.includes("nokia_srsim")) {
    return { username: "admin", password: "NokiaSrl1!" };
  }
  if (id.includes("arista_ceos")) return { username: "admin", password: "admin" };
  if (id.includes("juniper_crpd")) return { username: "root", password: null };
  // Las imágenes IOL y RouterOS CHR de las plantillas arrancan con admin/admin.
  if (id.includes("cisco_iol")) return { username: "admin", password: "admin" };
  if (id.includes("mikrotik")) return { username: "admin", password: "admin" };
  if (id.includes("cisco")) return { username: "clab", password: null };
  if (id.includes("linux") || id.includes("frr")) return { username: "root", password: null };
  return { username: "admin", password: null };
}

export class ContainerlabService {
  private readonly operations = new Map<string, OperationState>();

  private readonly locks = new Set<string>();

  private readonly deployedHashes = new Map<string, string>();

  private hashesCargados = false;

  private hashesRoot: string | null = null;

  private clienteCache: ContainerlabClient | null = null;

  private runnerCache: ContainerlabRunner | null = null;

  constructor(
    private readonly runnerFactory?: () => Promise<ContainerlabRunner>,
  ) {}

  /**
   * Runner efectivo: en producción resuelve el perfil de la conexión `CONTAINERLAB`
   * guardada (modo/distro WSL) y cae al `.env` cuando no hay; en tests se inyecta una
   * factoría y no se toca la base de datos.
   */
  private async runner(): Promise<ContainerlabRunner> {
    if (this.runnerFactory) return this.runnerFactory();
    return resolveRunner((await getContainerlabProfile()) ?? undefined);
  }

  private async cliente(): Promise<ContainerlabClient> {
    const runner = await this.runner();
    if (!this.clienteCache || this.runnerCache !== runner) {
      this.runnerCache = runner;
      this.clienteCache = new ContainerlabClient(runner);
    }
    return this.clienteCache;
  }

  private async raiz(): Promise<{ runner: ContainerlabRunner; root: string }> {
    const runner = await this.runner();
    return { runner, root: rutaLabsEfectiva(runner.kind, runner.labsRoot) };
  }

  /**
   * Toda la E/S de los `.clab.yml` pasa por `ContainerlabRunner`: en local/WSL es el sistema
   * de archivos de Windows y en SSH es SFTP bajo `CONTAINERLAB_SSH_LABS_ROOT` (con `~`
   * expandido por `realpath`). Nunca se usa `node:fs` directamente en este servicio.
   */
  private async rutaDe(name: string): Promise<{
    runner: ContainerlabRunner;
    root: string;
    file: string;
    name: string;
  }> {
    const nombre = validateLabName(name);
    const { runner, root } = await this.raiz();
    return { runner, root, file: resolveLabFile(root, nombre), name: nombre };
  }

  /**
   * Bloqueo por laboratorio. Se adquiere SIEMPRE de forma síncrona antes del primer `await`
   * de una operación mutante y se libera en `finally`; así no hay TOCTOU entre validar y
   * escribir. Las lecturas (list/get/status/logs) no se bloquean.
   */
  private adquirirBloqueo(nombre: string): void {
    if (this.locks.has(nombre)) {
      throw new ContainerlabError(
        "CONFLICT",
        `Ya hay una operación en curso para el laboratorio '${nombre}'. Espera a que termine.`,
      );
    }
    this.locks.add(nombre);
  }

  private liberarBloqueo(nombre: string): void {
    this.locks.delete(nombre);
  }

  private async conBloqueo<T>(
    name: string,
    fn: (nombre: string) => Promise<T>,
  ): Promise<T> {
    const nombre = validateLabName(name);
    this.adquirirBloqueo(nombre);
    try {
      return await fn(nombre);
    } finally {
      this.liberarBloqueo(nombre);
    }
  }

  private rutaHashes(runner: ContainerlabRunner): string {
    return unirRuta(runner.kind, rutaLabsEfectiva(runner.kind, runner.labsRoot), ARCHIVO_HASHES);
  }

  private async cargarHashes(runner: ContainerlabRunner): Promise<void> {
    const root = rutaLabsEfectiva(runner.kind, runner.labsRoot);
    if (this.hashesCargados && this.hashesRoot === root) return;
    if (this.hashesRoot !== root) {
      this.deployedHashes.clear();
      this.hashesRoot = root;
    }
    try {
      const texto = await runner.readFile(this.rutaHashes(runner));
      const datos = JSON.parse(texto) as unknown;
      if (datos && typeof datos === "object" && !Array.isArray(datos)) {
        for (const [nombre, hash] of Object.entries(datos as Record<string, unknown>)) {
          if (typeof hash === "string" && hash.trim()) this.deployedHashes.set(nombre, hash);
        }
      }
    } catch {
      // Archivo ausente o corrupto: los hashes simplemente no se conocen todavía.
    }
    this.hashesCargados = true;
  }

  private async guardarHashes(runner: ContainerlabRunner): Promise<void> {
    try {
      await this.escribirAtomico(
        runner,
        this.rutaHashes(runner),
        JSON.stringify(Object.fromEntries(this.deployedHashes), null, 2),
      );
    } catch (error) {
      Logger.warning({
        message:
          "[CONTAINERLAB] No se pudo persistir .deployed-hashes.json; needsRedeploy no sobrevivirá a un reinicio.",
        data: mensajeDeError(error),
      });
    }
  }

  /**
   * Contención de rutas: tras `stat`, se resuelve el destino real (symlinks incluidos) y se
   * exige que siga bajo la raíz. Si el archivo no existe, la ruta ya viene construida por
   * `resolveLabFile` (nombre validado, sin traversal). En SSH `realPath` usa SFTP realpath.
   */
  private async verificarContencion(
    runner: ContainerlabRunner,
    root: string,
    file: string,
  ): Promise<void> {
    const destinoReal = await runner.realPath(file);
    if (!destinoReal) return;
    const raizReal = (await runner.realPath(root)) ?? (await runner.expandPath(root));
    const normalizar = (valor: string): string =>
      runner.kind === "ssh"
        ? valor.replace(/\\/g, "/").replace(/\/+/g, "/")
        : path.resolve(valor);
    const base = normalizar(raizReal);
    const destino = normalizar(destinoReal);
    const separador = runner.kind === "ssh" ? "/" : path.sep;
    const prefijo = base.endsWith(separador) ? base : `${base}${separador}`;
    if (destino !== base && !destino.startsWith(prefijo)) {
      throw new ContainerlabError(
        "INVALID_NAME",
        "La ruta real del laboratorio queda fuera de la raíz configurada (posible symlink).",
        file,
      );
    }
  }

  /**
   * Defensa en profundidad: `configs/<lab>` debe resolver exactamente a una carpeta real
   * colgando de la raíz `configs`, no a un symlink hacia otro laboratorio. Sin esto,
   * `verificarContencion(root, …)` aceptaría un `configs/<lab>` enlazado a `configs/otro`.
   */
  private async verificarCarpetaDeLab(
    runner: ContainerlabRunner,
    root: string,
    labName: string,
    carpetaEsperada: string,
  ): Promise<void> {
    const configsDir = unirRuta(runner.kind, root, "configs");
    const realConfigs = await runner.realPath(configsDir);
    const realCarpeta = await runner.realPath(carpetaEsperada);
    if (!realConfigs || !realCarpeta) return;

    const normalizar = (valor: string): string =>
      runner.kind === "ssh"
        ? valor.replace(/\\/g, "/").replace(/\/+/g, "/")
        : path.resolve(valor);
    const esperada = normalizar(unirRuta(runner.kind, realConfigs, labName));
    if (normalizar(realCarpeta) !== esperada) {
      throw new ContainerlabError(
        "INVALID_NAME",
        `La carpeta 'configs/${labName}' resuelve a '${realCarpeta}' y no a '${esperada}' ` +
          "(posible symlink). Elige una carpeta real dentro de la raíz del laboratorio.",
        realCarpeta,
      );
    }
  }

  private asegurarActivo(): void {
    if (!envConfig.CONTAINERLAB_ENABLED) {
      throw new ContainerlabError(
        "DISABLED",
        "Containerlab está deshabilitado en este servidor (CONTAINERLAB_ENABLED=false).",
      );
    }
  }

  private async escribirAtomico(
    runner: ContainerlabRunner,
    file: string,
    contenido: string,
  ): Promise<void> {
    const temporal = `${file}.tmp`;
    await runner.writeFile(temporal, contenido);
    try {
      await runner.renameFile(temporal, file);
    } catch (error) {
      await runner.removeFile(temporal).catch(() => undefined);
      throw error;
    }
  }

  private async leerTopologia(name: string): Promise<{
    runner: ContainerlabRunner;
    file: string;
    name: string;
    yaml: string;
    topology: ParsedTopology;
  }> {
    const { runner, root, file, name: nombre } = await this.rutaDe(name);
    const stat = await runner.statFile(file);
    if (!stat) {
      throw new ContainerlabError("NOT_FOUND", `No existe el laboratorio '${nombre}'.`);
    }
    await this.verificarContencion(runner, root, file);
    const yaml = await runner.readFile(file);
    const topology = parseContainerlabTopology(yaml, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    return { runner, file, name: nombre, yaml, topology };
  }

  private crearOperacion(name: string, action: OperationAction): OperationState {
    const operation: OperationState = {
      lab: name,
      action,
      status: "pending",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      lines: [],
    };
    this.operations.set(name, operation);
    containerlabLogHub.emitOperation(name, operation);
    return operation;
  }

  private actualizarOperacion(
    operation: OperationState,
    status: OperationState["status"],
    error: string | null,
  ): void {
    operation.status = status;
    operation.error = error;
    if (status === "succeeded" || status === "failed") {
      operation.finishedAt = new Date().toISOString();
    }
    containerlabLogHub.emitOperation(operation.lab, operation);
  }

  private registrarLinea(
    operation: OperationState,
    line: string,
    stream: LogStream,
  ): void {
    const ts = new Date().toISOString();
    const entrada: LogLine = {
      id: crypto.randomUUID(),
      ts,
      at: ts,
      line,
      text: line,
      stream,
    };
    operation.lines.push(entrada);
    if (operation.lines.length > 1_000) operation.lines.splice(0, operation.lines.length - 1_000);
    containerlabLogHub.emit(operation.lab, entrada);
  }

  private async auditar(
    actor: ContainerlabActor,
    action: string,
    name: string,
    detalle: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      await prismaClient.log.create({
        data: {
          level: "LAB_ACTION",
          title: `Containerlab: ${action} ${name}`,
          content: JSON.stringify({ lab: name, action, ...detalle }).slice(0, 4_000),
          userId: actor.id,
        },
      });
    } catch (error) {
      Logger.warning({
        message: "[CONTAINERLAB] No se pudo auditar la acción en la tabla Log.",
        data: { action, lab: name, error: mensajeDeError(error) },
      });
    }
  }

  operationOf(name: string): OperationState | null {
    return this.operations.get(name) ?? null;
  }

  logLines(name: string, limit = 300): LogLine[] {
    return containerlabLogHub.buffered(name, limit);
  }

  removeLabLogs(name: string): void {
    containerlabLogHub.clear(name);
  }

  async capabilities(force = false): Promise<ContainerlabCapabilities> {
    return (await this.cliente()).capabilities(force);
  }

  /**
   * Capacidades con una distro/modo concreta sin guardarla (prueba desde Conexiones).
   * Sin override usa el perfil guardado, igual que `capabilities()`.
   */
  async capabilitiesFor(
    force = false,
    profileOverride?: RunnerProfileHint,
  ): Promise<ContainerlabCapabilities> {
    if (!profileOverride) return this.capabilities(force);
    const guardado = (await getContainerlabProfile()) ?? {};
    const runner = await resolveRunner({ ...guardado, ...profileOverride });
    return new ContainerlabClient(runner).capabilities(force);
  }

  kinds() {
    return kindCatalog();
  }

  templates(): TopologyTemplateInfo[] {
    return topologyTemplates();
  }

  async listLabs(actor: ContainerlabActor): Promise<LabSummary[]> {
    this.asegurarActivo();
    void actor;
    const { runner, root } = await this.raiz();

    let archivos: string[] = [];
    try {
      // Lectura pura: si la raíz no existe todavía se devuelve una lista vacía y NO se crea.
      archivos = (await runner.listDir(root))
        .filter((archivo) => /\.clab\.ya?ml$/i.test(archivo))
        .slice(0, envConfig.CONTAINERLAB_MAX_LABS);
    } catch (error) {
      if (esNoExiste(error)) return [];
      throw new ContainerlabError(
        "NOT_AVAILABLE",
        `No se pudo leer la raíz de laboratorios '${root}'.`,
        mensajeDeError(error),
      );
    }
    if (archivos.length === 0) return [];
    await this.cargarHashes(runner);

    let inspeccion: Record<string, unknown[]> = {};
    try {
      inspeccion = await (await this.cliente()).listInspectAll();
    } catch (error) {
      Logger.warning({
        message: "[CONTAINERLAB] No se pudo ejecutar 'inspect --all'; se listan los archivos sin estado.",
        data: mensajeDeError(error),
      });
    }

    const resumenes: LabSummary[] = [];
    for (const archivo of archivos) {
      const name = nombreDesdeArchivo(archivo);
      let file = `${root.replace(/[\\/]+$/, "")}/${archivo}`;
      try {
        file = resolveLabFile(root, name);
        if ((await runner.statFile(file)) === null) {
          throw new ContainerlabError("NOT_FOUND", "El archivo ya no existe.");
        }
        await this.verificarContencion(runner, root, file);
        const yaml = await runner.readFile(file);
        const topology = parseContainerlabTopology(yaml, {
          maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
        });
        const claveInspect = topology.name || name;
        const filas = inspeccion[claveInspect] ?? [];
        const status = filas.length > 0 ? inspectRowsToStatus(claveInspect, filas, topology) : null;
        const stat = await runner.statFile(file);
        const hash = sha256(yaml);
        const desplegado = Boolean(status?.deployed);
        const registrado = this.deployedHashes.get(name);
        const operation = this.operations.get(name) ?? null;
        resumenes.push(
          resumenDeLab({
            name,
            file,
            topology,
            deployed: desplegado,
            runningNodes: status?.nodes.filter((nodo) => nodo.state === "running").length ?? 0,
            totalNodes: topology.nodes.length,
            updatedAt: stat ? new Date(stat.mtimeMs).toISOString() : null,
            needsRedeploy: desplegado && Boolean(registrado) && registrado !== hash,
            error: primerError(topology),
            operation,
          }),
        );
      } catch (error) {
        const vacia: ParsedTopology = {
          name,
          prefix: `clab-${name}`,
          groups: [],
          nodes: [],
          links: [],
          issues: [],
        };
        resumenes.push(
          resumenDeLab({
            name,
            file,
            topology: vacia,
            deployed: false,
            runningNodes: 0,
            totalNodes: 0,
            updatedAt: null,
            needsRedeploy: false,
            error: mensajeDeError(error),
            operation: this.operations.get(name) ?? null,
          }),
        );
      }
    }

    return resumenes.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getLab(actor: ContainerlabActor, name: string): Promise<LabDetail> {
    this.asegurarActivo();
    void actor;
    const { runner, file, name: nombre, yaml, topology } = await this.leerTopologia(name);
    await this.cargarHashes(runner);
    const client = await this.cliente();
    const clave = topology.name || nombre;

    let status = await client.inspectLab(clave).catch((error) => {
      const updatedAt = new Date().toISOString();
      return {
        lab: clave,
        deployed: false,
        state: "unknown" as const,
        nodes: [],
        updatedAt,
        inspectAt: updatedAt,
        error: mensajeDeError(error),
      };
    });

    const enEjecucion = status.nodes.filter((nodo) => nodo.state === "running").slice(0, 20);
    if (enEjecucion.length > 0) {
      const interfaces = await Promise.all(
        enEjecucion.map(async (nodo) => {
          const encontradas = await client.inspectInterfaces(file, nodo.container).catch(() => []);
          return { nodo, encontradas };
        }),
      );
      const porContenedor = new Map(interfaces.map(({ nodo, encontradas }) => [nodo.container, encontradas]));
      status = {
        ...status,
        nodes: status.nodes.map((nodo) =>
          porContenedor.has(nodo.container)
            ? { ...nodo, interfaces: porContenedor.get(nodo.container) ?? [] }
            : nodo,
        ),
      };
    }

    const hash = sha256(yaml);
    const registrado = this.deployedHashes.get(nombre);
    const stat = await runner.statFile(file);
    const operation = this.operations.get(nombre) ?? null;
    const needsRedeploy = status.deployed && Boolean(registrado) && registrado !== hash;
    const lab = resumenDeLab({
      name: nombre,
      file,
      topology,
      deployed: status.deployed,
      runningNodes: status.nodes.filter((nodo) => nodo.state === "running").length,
      totalNodes: topology.nodes.length,
      updatedAt: stat ? new Date(stat.mtimeMs).toISOString() : null,
      needsRedeploy,
      error: primerError(topology),
      operation,
    });

    return {
      name: nombre,
      file,
      lab,
      yaml,
      topology,
      status,
      operation,
      logs: containerlabLogHub.buffered(nombre, 300),
      needsRedeploy,
    };
  }

  async saveLab(
    actor: ContainerlabActor,
    input: SaveLabInput,
  ): Promise<{ lab: LabSummary; yaml: string; topology: ParsedTopology }> {
    this.asegurarActivo();
    const contenido = String(input.yaml ?? "");
    if (!contenido.trim()) {
      throw new ContainerlabError("INVALID", "El YAML del laboratorio está vacío.");
    }
    if (Buffer.byteLength(contenido, "utf8") > MAX_YAML_BYTES) {
      throw new ContainerlabError("INVALID", "El YAML supera el máximo de 1 MB.");
    }

    const inicial = parseContainerlabTopology(contenido, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    const errores = inicial.issues.filter((issue) => issue.severity === "error");
    if (errores.length > 0) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El YAML no es válido: ${errores[0].message}`,
        JSON.stringify(errores.slice(0, 10)),
      );
    }

    const nombre = validateLabName(String(input.name ?? "").trim() || inicial.name);
    let finalYaml = contenido;
    if (inicial.name !== nombre) finalYaml = withLabName(contenido, nombre);

    const topology = parseContainerlabTopology(finalYaml, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    return this.conBloqueo(nombre, async (nombreBloqueado) => {
      const { runner, root, file } = await this.rutaDe(nombreBloqueado);
      await runner.ensureDir(root);
      await this.cargarHashes(runner);

      const existente = await runner.statFile(file);
      if (existente) await this.verificarContencion(runner, root, file);
      if (existente && !input.overwrite) {
        throw new ContainerlabError(
          "CONFLICT",
          `El laboratorio '${nombreBloqueado}' ya existe. Envía overwrite=true para reemplazarlo.`,
        );
      }

      await this.escribirAtomico(runner, file, finalYaml);
      await this.verificarContencion(runner, root, file);
      const stat = await runner.statFile(file);

      let status: LabRuntimeStatus | null = null;
      try {
        status = await (await this.cliente()).inspectLab(topology.name || nombreBloqueado);
      } catch {
        // Sin inspect no se puede afirmar que esté desplegado; se informa UNDEFINED.
      }
      const deployed = Boolean(status?.deployed);
      const runningNodes =
        status?.nodes.filter((nodo) => nodo.state === "running").length ?? 0;
      const hash = sha256(finalYaml);
      const registrado = this.deployedHashes.get(nombreBloqueado);
      const lab = resumenDeLab({
        name: nombreBloqueado,
        file,
        topology,
        deployed,
        runningNodes,
        totalNodes: topology.nodes.length,
        updatedAt: stat ? new Date(stat.mtimeMs).toISOString() : new Date().toISOString(),
        needsRedeploy: deployed && Boolean(registrado) && registrado !== hash,
        error: primerError(topology),
        operation: this.operations.get(nombreBloqueado) ?? null,
      });

      await this.auditar(actor, existente ? "update" : "create", nombreBloqueado, {
        file,
        nodes: topology.nodes.length,
        links: topology.links.length,
      });

      return { lab, yaml: finalYaml, topology };
    });
  }

  /**
   * Lee, edita y escribe un laboratorio DENTRO del mismo bloqueo por nombre: evita la carrera
   * read-modify-write entre `getLab` y `saveLab`. No despliega.
   */
  async editLab(
    actor: ContainerlabActor,
    name: string,
    edits: TopologyEditSpec,
  ): Promise<{
    lab: LabSummary;
    yaml: string;
    topology: ParsedTopology;
    changes: TopologyChanges;
  }> {
    this.asegurarActivo();
    return this.conBloqueo(name, async (nombreBloqueado) => {
      const { runner, file, yaml, topology: actual } = await this.leerTopologia(nombreBloqueado);
      const erroresActuales = actual.issues.filter((issue) => issue.severity === "error");
      if (erroresActuales.length > 0) {
        throw new ContainerlabError(
          "INVALID_TOPOLOGY",
          `El laboratorio '${nombreBloqueado}' tiene errores: ${erroresActuales[0].message}`,
          JSON.stringify(erroresActuales.slice(0, 10)),
        );
      }

      const editado = editTopologyYaml(yaml, edits, {
        maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
      });
      if (Buffer.byteLength(editado.yaml, "utf8") > MAX_YAML_BYTES) {
        throw new ContainerlabError("INVALID", "El YAML supera el máximo de 1 MB.");
      }
      const root = rutaLabsEfectiva(runner.kind, runner.labsRoot);
      await this.cargarHashes(runner);
      await this.verificarContencion(runner, root, file);
      await this.escribirAtomico(runner, file, editado.yaml);
      await this.verificarContencion(runner, root, file);
      const stat = await runner.statFile(file);

      let status: LabRuntimeStatus | null = null;
      try {
        status = await (await this.cliente()).inspectLab(editado.topology.name || nombreBloqueado);
      } catch {
        // Sin inspect no se puede afirmar que esté desplegado; se informa UNDEFINED.
      }
      const deployed = Boolean(status?.deployed);
      const runningNodes =
        status?.nodes.filter((nodo) => nodo.state === "running").length ?? 0;
      const hash = sha256(editado.yaml);
      const registrado = this.deployedHashes.get(nombreBloqueado);
      const lab = resumenDeLab({
        name: nombreBloqueado,
        file,
        topology: editado.topology,
        deployed,
        runningNodes,
        totalNodes: editado.topology.nodes.length,
        updatedAt: stat ? new Date(stat.mtimeMs).toISOString() : new Date().toISOString(),
        needsRedeploy: deployed && Boolean(registrado) && registrado !== hash,
        error: primerError(editado.topology),
        operation: this.operations.get(nombreBloqueado) ?? null,
      });

      await this.auditar(actor, "edit", nombreBloqueado, {
        file,
        nodes: editado.topology.nodes.length,
        links: editado.topology.links.length,
        changes: editado.changes,
      });

      return { lab, yaml: editado.yaml, topology: editado.topology, changes: editado.changes };
    });
  }

  async deleteLabFile(actor: ContainerlabActor, name: string): Promise<void> {
    this.asegurarActivo();
    return this.conBloqueo(name, async (nombre) => {
      const { runner, root, file } = await this.rutaDe(nombre);
      const stat = await runner.statFile(file);
      if (!stat) {
        throw new ContainerlabError("NOT_FOUND", `No existe el laboratorio '${nombre}'.`);
      }
      await this.verificarContencion(runner, root, file);
      await this.cargarHashes(runner);
      const { topology } = await this.leerTopologia(nombre);
      const status = await (await this.cliente()).inspectLab(topology.name || nombre);
      if (status.deployed) {
        throw new ContainerlabError(
          "CONFLICT",
          `El laboratorio '${nombre}' está desplegado. Destrúyelo primero (destroy) antes de borrar el archivo.`,
        );
      }
      await runner.removeFile(file);
      this.deployedHashes.delete(nombre);
      await this.guardarHashes(runner);
      await this.eliminarInventario(topology.name || nombre);
      containerlabLogHub.clear(nombre);
      await this.auditar(actor, "delete", nombre, { file });
    });
  }

  private async contenedoresDetenidos(
    client: ContainerlabClient,
    labName: string,
    topology: ParsedTopology,
    operation: OperationState,
  ): Promise<string[]> {
    try {
      const status = await client.inspectLab(labName);
      const nombres = new Set(topology.nodes.map((nodo) => nodo.name));
      const contenedoresEsperados = new Set(
        [...nombres].map((nombre) => nombreContenedor(labName, nombre)),
      );
      const obsoletos: string[] = [];
      for (const nodo of status.nodes) {
        // Solo un contenedor realmente detenido es obsoleto: los estados transitorios
        // (`starting`, `paused`, `destroying`, `unknown`) no deben forzar `--reconfigure`.
        if (nodo.state !== "stopped") continue;
        // Pertenencia exacta a este laboratorio: `clab-<lab>-<nodo>` o el nombre corto
        // literal; cualquier contenedor de otro laboratorio queda fuera.
        const pertenece =
          contenedoresEsperados.has(nodo.containerName) || nombres.has(nodo.containerName);
        if (pertenece) obsoletos.push(nodo.containerName || nodo.name);
      }
      return obsoletos;
    } catch (error) {
      // Un inspect fallido nunca debe impedir el despliegue, pero debe quedar visible.
      this.registrarLinea(
        operation,
        `No se pudo consultar el estado del laboratorio antes del despliegue: ${mensajeDeError(error)}`,
        "system",
      );
      return [];
    }
  }

  private async procesoDeploy(
    actor: ContainerlabActor,
    name: string,
    options: DeployLabOptions,
    operation: OperationState,
    yaml: string,
    file: string,
    topology: ParsedTopology,
  ): Promise<void> {
    const client = await this.cliente();
    const runner = await this.runner();
    let reconfigure = options.reconfigure === true;
    const onLine = (line: string, stream: LogStream): void =>
      this.registrarLinea(operation, line, stream);
    try {
      this.actualizarOperacion(operation, "running", null);
      if (!reconfigure) {
        const obsoletos = await this.contenedoresDetenidos(
          client,
          topology.name || name,
          topology,
          operation,
        );
        if (obsoletos.length > 0) {
          reconfigure = true;
          this.registrarLinea(
            operation,
            `Se detectaron contenedores detenidos u obsoletos (${obsoletos.join(", ")}); se reconfigurará el laboratorio con --reconfigure.`,
            "system",
          );
        }
      }
      try {
        await client.deploy(file, { reconfigure, onLine });
      } catch (error) {
        if (reconfigure || !esErrorDeContenedorObsoleto(error)) throw error;
        reconfigure = true;
        this.registrarLinea(
          operation,
          "El despliegue falló por contenedores existentes en mal estado; se reintenta una vez con --reconfigure.",
          "system",
        );
        await client.deploy(file, { reconfigure, onLine });
      }
      this.deployedHashes.set(name, sha256(yaml));
      await this.guardarHashes(runner);
      this.actualizarOperacion(operation, "succeeded", null);
      await this.auditar(actor, "deploy", name, {
        file,
        reconfigure,
        nodes: topology.nodes.length,
      });
      if (envConfig.CONTAINERLAB_SYNC_INVENTORY) {
        try {
          // Ya estamos bajo el lock de esta operación: se usa la variante interna para no
          // re-entrar en el bloqueo (deadlock) y serializar el inventario.
          await this.sincronizarInventarioInterno(actor, name);
        } catch (error) {
          Logger.warning({
            message: "[CONTAINERLAB] El despliegue terminó pero no se pudo sincronizar el inventario.",
            data: { lab: name, error: mensajeDeError(error) },
          });
        }
      }
    } catch (error) {
      const detalle = mensajeDeError(error);
      this.registrarLinea(operation, detalle, "system");
      this.actualizarOperacion(operation, "failed", detalle);
      await this.auditar(actor, "deploy:error", name, { error: detalle });
    } finally {
      this.liberarBloqueo(name);
    }
  }

  async deploy(
    actor: ContainerlabActor,
    name: string,
    options: DeployLabOptions = {},
  ): Promise<OperationState> {
    this.asegurarActivo();
    const nombre = validateLabName(name);
    // Lock síncrono antes del primer await: dos deploys concurrentes no pueden pasar ambos.
    this.adquirirBloqueo(nombre);
    let datos: { file: string; name: string; yaml: string; topology: ParsedTopology };
    try {
      await this.cargarHashes(await this.runner());
      datos = await this.leerTopologia(nombre);
      // Preflight: los errores de topología (p. ej. endpoints como mapa que Containerlab 0.83
      // rechaza) deben detenerse aquí y no como un `cannot unmarshal !!map into string` del CLI.
      const errores = datos.topology.issues.filter((issue) => issue.severity === "error");
      if (errores.length > 0) {
        throw new ContainerlabError(
          "INVALID_TOPOLOGY",
          `No se puede desplegar '${nombre}': ${errores[0].message}`,
          JSON.stringify(errores.slice(0, 10)),
        );
      }
      // Guardar un borrador con `nodes: {}` es válido; desplegarlo, no.
      if (datos.topology.nodes.length === 0) {
        throw new ContainerlabError(
          "INVALID_TOPOLOGY",
          `No se puede desplegar '${nombre}': el laboratorio no tiene nodos. Añade al menos uno.`,
        );
      }
    } catch (error) {
      this.liberarBloqueo(nombre);
      throw error;
    }
    const operation = this.crearOperacion(nombre, "deploy");
    void this.procesoDeploy(
      actor,
      nombre,
      options,
      operation,
      datos.yaml,
      datos.file,
      datos.topology,
    ).catch((error) => {
      Logger.error({
        message: "[CONTAINERLAB] Error no controlado durante el despliegue.",
        data: { lab: nombre, error: mensajeDeError(error) },
      });
      this.liberarBloqueo(nombre);
    });
    return operation;
  }

  async deployAndWait(
    actor: ContainerlabActor,
    name: string,
    options: DeployLabOptions = {},
  ): Promise<OperationState> {
    const operation = await this.deploy(actor, name, options);
    return this.waitOperation(operation.lab, envConfig.CONTAINERLAB_DEPLOY_TIMEOUT_MS + 15_000);
  }

  private async procesoDestroy(
    actor: ContainerlabActor,
    name: string,
    options: DestroyLabOptions,
    operation: OperationState,
    file: string,
    topology: ParsedTopology,
  ): Promise<void> {
    const client = await this.cliente();
    const runner = await this.runner();
    try {
      this.actualizarOperacion(operation, "running", null);
      await client.destroy(file, {
        cleanup: options.cleanup === true,
        onLine: (line, stream) => this.registrarLinea(operation, line, stream),
      });
      this.deployedHashes.delete(name);
      await this.guardarHashes(runner);
      const clave = topology.name || name;
      await this.eliminarInventario(clave);
      this.actualizarOperacion(operation, "succeeded", null);
      await this.auditar(actor, "destroy", name, {
        file,
        cleanup: options.cleanup === true,
      });
      if (options.deleteFile) {
        await runner.removeFile(file);
        containerlabLogHub.clear(name);
        await this.auditar(actor, "delete", name, { file, afterDestroy: true });
      }
    } catch (error) {
      const detalle = mensajeDeError(error);
      this.registrarLinea(operation, detalle, "system");
      this.actualizarOperacion(operation, "failed", detalle);
      await this.auditar(actor, "destroy:error", name, { error: detalle });
    } finally {
      this.liberarBloqueo(name);
    }
  }

  async destroy(
    actor: ContainerlabActor,
    name: string,
    options: DestroyLabOptions,
  ): Promise<OperationState> {
    this.asegurarActivo();
    const nombre = validateLabName(name);
    if (String(options.confirmation ?? "") !== nombre) {
      throw new ContainerlabError(
        "INVALID",
        `Confirmación incorrecta: para destruir '${nombre}' repite el nombre exacto en 'confirmation'.`,
      );
    }
    this.adquirirBloqueo(nombre);
    let datos: { file: string; topology: ParsedTopology };
    try {
      await this.cargarHashes(await this.runner());
      datos = await this.leerTopologia(nombre);
    } catch (error) {
      this.liberarBloqueo(nombre);
      throw error;
    }
    const operation = this.crearOperacion(nombre, "destroy");
    void this.procesoDestroy(actor, nombre, options, operation, datos.file, datos.topology).catch(
      (error) => {
        Logger.error({
          message: "[CONTAINERLAB] Error no controlado durante la destrucción.",
          data: { lab: nombre, error: mensajeDeError(error) },
        });
        this.liberarBloqueo(nombre);
      },
    );
    return operation;
  }

  async destroyAndWait(
    actor: ContainerlabActor,
    name: string,
    options: DestroyLabOptions,
  ): Promise<OperationState> {
    const operation = await this.destroy(actor, name, options);
    return this.waitOperation(operation.lab, envConfig.CONTAINERLAB_DEPLOY_TIMEOUT_MS + 15_000);
  }

  async waitOperation(name: string, timeoutMs: number): Promise<OperationState> {
    const inicio = Date.now();
    while (true) {
      const operation = this.operations.get(name);
      if (!operation) {
        throw new ContainerlabError("NOT_FOUND", `No hay una operación registrada para '${name}'.`);
      }
      if (operation.finishedAt) return operation;
      if (Date.now() - inicio >= timeoutMs) return operation;
      await delay(250);
    }
  }

  async lifecycle(
    actor: ContainerlabActor,
    name: string,
    action: LifecycleAction,
  ): Promise<LabRuntimeStatus> {
    this.asegurarActivo();
    return this.conBloqueo(name, async (nombre) => {
      const { file, topology } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      await client.lifecycle(action, file);
      await this.auditar(actor, action, nombre, { file });
      return client.inspectLab(topology.name || nombre);
    });
  }

  private validarNodo(node: string): string {
    const limpio = String(node ?? "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(limpio)) {
      throw new ContainerlabError("INVALID", `Nombre de nodo no válido: '${limpio}'.`);
    }
    return limpio;
  }

  async nodeAction(
    actor: ContainerlabActor,
    name: string,
    node: string,
    action: NodeAction,
  ): Promise<LabRuntimeStatus> {
    this.asegurarActivo();
    const nodo = this.validarNodo(node);
    return this.conBloqueo(name, async (nombre) => {
      const { file, topology } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      await client.nodeLifecycle(action, file, nodo);
      await this.auditar(actor, `node:${action}`, nombre, { node: nodo, file });
      return client.inspectLab(topology.name || nombre);
    });
  }

  async saveConfig(
    actor: ContainerlabActor,
    name: string,
    node?: string | null,
  ): Promise<{ message: string; output: string }> {
    this.asegurarActivo();
    const nodo = node ? this.validarNodo(node) : null;
    return this.conBloqueo(name, async (nombre) => {
      const { file } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      const output = await client.saveConfig(file, nodo);
      await this.auditar(actor, "save-config", nombre, { node: nodo, file });
      return { message: "Configuración guardada.", output };
    });
  }

  async logs(actor: ContainerlabActor, name: string, tail = 300): Promise<LogLine[]> {
    this.asegurarActivo();
    void actor;
    const nombre = validateLabName(name);
    return containerlabLogHub.buffered(nombre, Math.max(1, Math.min(2_000, Math.floor(tail) || 300)));
  }

  async images(actor: ContainerlabActor): Promise<Array<Record<string, string>>> {
    this.asegurarActivo();
    void actor;
    return (await this.cliente()).images();
  }

  async nodeLogs(
    actor: ContainerlabActor,
    name: string,
    node: string,
    tail = 200,
  ): Promise<{ node: string; container: string; logs: string }> {
    this.asegurarActivo();
    void actor;
    const nodo = this.validarNodo(node);
    const { topology, name: nombre } = await this.leerTopologia(name);
    const client = await this.cliente();
    const { container } = await this.resolverContenedor(client, topology.name || nombre, nodo);
    validarNombreContenedor(container);
    const logs = await client.nodeLogs(container, tail);
    return { node: nodo, container, logs };
  }

  async inspect(actor: ContainerlabActor, name: string): Promise<LabRuntimeStatus> {
    this.asegurarActivo();
    void actor;
    const { topology, name: nombre } = await this.leerTopologia(name);
    return (await this.cliente()).inspectLab(topology.name || nombre);
  }

  async exec(
    actor: ContainerlabActor,
    name: string,
    node: string,
    command: string,
  ): Promise<{ node: string; container: string; command: string; output: string }> {
    this.asegurarActivo();
    const nodo = this.validarNodo(node);
    return this.conBloqueo(name, async (nombre) => {
      const { topology } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      const { container } = await this.resolverContenedor(client, topology.name || nombre, nodo);
      validarNombreContenedor(container);
      const output = await client.exec(container, command);
      await this.auditar(actor, "exec", nombre, {
        node: nodo,
        container,
      });
      return { node: nodo, container, command, output };
    });
  }

  private async ejecutarEnNodo(
    nombre: string,
    topology: ParsedTopology,
    nodo: string,
    args: string[],
    options?: { stdin?: string; timeoutMs?: number },
  ): Promise<{ container: string; output: string }> {
    const client = await this.cliente();
    if (!topology.nodes.some((candidato) => candidato.name === nodo)) {
      throw new ContainerlabError(
        "NOT_FOUND",
        `El nodo '${nodo}' no existe en la topología del laboratorio '${nombre}'.`,
      );
    }
    const { container, runtime } = await this.resolverContenedor(
      client,
      topology.name || nombre,
      nodo,
    );
    validarNombreContenedor(container);
    if (!runtime) {
      throw new ContainerlabError(
        "NOT_FOUND",
        `El nodo '${nodo}' no está desplegado en el laboratorio '${nombre}'. Despliega con clab_deploy y espera con clab_wait_ready.`,
      );
    }
    if (runtime.state !== "running") {
      throw new ContainerlabError(
        "CONFLICT",
        `El nodo '${nodo}' no está en ejecución (estado: ${runtime.state}). Arráncalo y espera con clab_wait_ready antes de operarlo.`,
      );
    }
    const output = await client.execArgv(container, args, options);
    return { container, output };
  }

  /** Ejecuta un argv ya validado dentro del nodo (sin shell) y lo audita. */
  async execNodeArgv(
    actor: ContainerlabActor,
    name: string,
    node: string,
    args: string[],
    options?: { stdin?: string; timeoutMs?: number },
  ): Promise<{ node: string; container: string; output: string }> {
    this.asegurarActivo();
    const nodo = this.validarNodo(node);
    return this.conBloqueo(name, async (nombre) => {
      const { topology } = await this.leerTopologia(nombre);
      const { container, output } = await this.ejecutarEnNodo(nombre, topology, nodo, args, options);
      await this.auditar(actor, "exec-argv", nombre, {
        node: nodo,
        container,
        argv: args.slice(0, 20),
        stdin: options?.stdin != null,
      });
      return { node: nodo, container, output };
    });
  }

  /** Lee la configuración en ejecución del nodo con el plan de lectura de su vendor. */
  async getNodeConfig(
    actor: ContainerlabActor,
    name: string,
    node: string,
    mode?: NodeCliMode,
  ): Promise<NodeConfigReadResult> {
    this.asegurarActivo();
    const nodo = this.validarNodo(node);
    const { topology, name: nombre } = await this.leerTopologia(name);
    const definicion = topology.nodes.find((candidato) => candidato.name === nodo);
    if (!definicion) {
      throw new ContainerlabError(
        "NOT_FOUND",
        `El nodo '${nodo}' no existe en el laboratorio '${nombre}'.`,
      );
    }
    const kind = definicion.kind ?? null;
    const plan = construirPlanLectura(kind, mode);
    const { output } = await this.ejecutarEnNodo(nombre, topology, nodo, plan.args, {
      stdin: plan.stdin,
    });
    await this.auditar(actor, "config:get", nombre, { node: nodo, mode: plan.mode });
    return {
      node: nodo,
      kind: kind ?? "unknown",
      mode: plan.mode,
      command: plan.display,
      output,
    };
  }

  /**
   * Aplica un lote de configuración por CLI (vtysh/cEOS/Junos/SR Linux/shell), verifica con
   * lecturas y, salvo `save=false`, persiste con `containerlab save` DENTRO del mismo lock:
   * el guardado nunca puede perderse por un CONFLICT posterior a la aplicación.
   */
  async applyNodeConfig(
    actor: ContainerlabActor,
    name: string,
    node: string,
    input: ApplyNodeConfigInput,
  ): Promise<ApplyNodeConfigResult> {
    this.asegurarActivo();
    const nodo = this.validarNodo(node);
    return this.conBloqueo(name, async (nombre) => {
      const { topology, file } = await this.leerTopologia(nombre);
      const definicion = topology.nodes.find((candidato) => candidato.name === nodo);
      if (!definicion) {
        throw new ContainerlabError(
          "NOT_FOUND",
          `El nodo '${nodo}' no existe en el laboratorio '${nombre}'.`,
        );
      }
      const kind = definicion.kind ?? null;
      const modo = resolverModoCli(kind, input.mode);
      const comandos = validarComandosConfig(input.commands, modo);
      const plan = construirPlanConfig(kind, comandos, modo);

      if (input.dryRun) {
        return {
          dryRun: true as const,
          node: nodo,
          kind: kind ?? "unknown",
          mode: plan.mode,
          plan,
        };
      }

      const client = await this.cliente();
      const { container, runtime } = await this.resolverContenedor(
        client,
        topology.name || nombre,
        nodo,
      );
      validarNombreContenedor(container);
      if (!runtime) {
        throw new ContainerlabError(
          "NOT_FOUND",
          `El nodo '${nodo}' no está desplegado en el laboratorio '${nombre}'. Despliega con clab_deploy y espera con clab_wait_ready.`,
        );
      }
      if (runtime.state !== "running") {
        throw new ContainerlabError(
          "CONFLICT",
          `El nodo '${nodo}' no está en ejecución (estado: ${runtime.state}). Arráncalo y espera con clab_wait_ready antes de configurarlo.`,
        );
      }

      const output = await client.execArgv(container, plan.args, { stdin: plan.stdin });
      const results: NodeCommandOutput[] = [{ command: plan.display, output }];

      const verify: NodeCommandOutput[] = [];
      if (input.verify && input.verify.length > 0) {
        const lecturas = validarComandosConfig(input.verify, modo);
        for (const lectura of lecturas) {
          const planLectura = construirPlanLecturaComando(kind, lectura, modo);
          const salida = await client.execArgv(container, planLectura.args, {
            stdin: planLectura.stdin,
          });
          verify.push({ command: planLectura.display, output: salida });
        }
      } else {
        const planLectura = construirPlanLectura(kind, modo);
        const salida = await client.execArgv(container, planLectura.args, {
          stdin: planLectura.stdin,
        });
        verify.push({ command: planLectura.display, output: salida });
      }

      let saved = false;
      let saveError: string | null = null;
      if (input.save !== false) {
        try {
          await client.saveConfig(file, nodo);
          saved = true;
        } catch (error) {
          // La configuración ya está aplicada: nunca se pierde el resultado por el guardado.
          saveError = mensajeDeError(error);
          Logger.warning({
            message: "[CONTAINERLAB] La configuración se aplicó pero 'containerlab save' falló.",
            data: { lab: nombre, node: nodo, error: saveError },
          });
        }
      }

      await this.auditar(actor, "apply-config", nombre, {
        node: nodo,
        container,
        mode: plan.mode,
        commandsCount: comandos.length,
        commands: comandos.join("\n").slice(0, 4_000),
        verified: verify.length,
        saved,
        saveError,
      });

      return {
        dryRun: false as const,
        node: nodo,
        kind: kind ?? "unknown",
        mode: plan.mode,
        results,
        verify,
        saved,
        saveError,
      };
    });
  }

  /** Espera a que todos los nodos del laboratorio estén `running` (sondeo cada 2 s). */
  async waitReady(
    actor: ContainerlabActor,
    name: string,
    timeoutSeconds = 60,
  ): Promise<WaitReadyResult> {
    this.asegurarActivo();
    void actor;
    const nombre = validateLabName(name);
    const { topology } = await this.leerTopologia(nombre);
    const client = await this.cliente();
    const clave = topology.name || nombre;
    const limite = Math.min(300, Math.max(5, Math.floor(Number(timeoutSeconds)) || 60));
    const timeoutMs = limite * 1_000;
    const inicio = Date.now();

    let status = await client.inspectLab(clave);
    while (true) {
      // Sin despliegue no hay nada que esperar: devolverlo al instante evita bloquear el turno.
      if (!status.deployed || status.nodes.length === 0) {
        return { ready: false, waitedMs: Date.now() - inicio, status };
      }
      const listo = status.nodes.every((nodoEstado) => nodoEstado.state === "running");
      if (listo) return { ready: true, waitedMs: Date.now() - inicio, status };
      if (Date.now() - inicio >= timeoutMs) {
        return { ready: false, waitedMs: Date.now() - inicio, status };
      }
      await delay(2_000);
      status = await client.inspectLab(clave);
    }
  }

  /** Ping desde dentro de un nodo (read-only). */
  async pingNode(
    actor: ContainerlabActor,
    name: string,
    node: string,
    target: string,
    count = 4,
  ): Promise<{ node: string; container: string; target: string; count: number; output: string }> {
    const destino = validarDestinoPing(target);
    const cantidad = Math.min(10, Math.max(1, Math.floor(Number(count)) || 4));
    const resultado = await this.execNodeArgv(actor, name, node, [
      "sh",
      "-lc",
      `ping -c ${cantidad} -W 2 ${destino}`,
    ]);
    return {
      node: resultado.node,
      container: resultado.container,
      target: destino,
      count: cantidad,
      output: resultado.output,
    };
  }

  /** Interfaces reales por nodo (o solo el indicado) a partir de `inspect`. */
  async nodeInterfaces(
    actor: ContainerlabActor,
    name: string,
    node?: string | null,
  ): Promise<NodeInterfacesEntry[]> {
    this.asegurarActivo();
    void actor;
    const nodo = node ? this.validarNodo(node) : null;
    const { topology, file, name: nombre } = await this.leerTopologia(name);
    if (nodo && !topology.nodes.some((candidato) => candidato.name === nodo)) {
      throw new ContainerlabError(
        "NOT_FOUND",
        `El nodo '${nodo}' no existe en la topología del laboratorio '${nombre}'.`,
      );
    }
    const client = await this.cliente();
    const status = await client.inspectLab(topology.name || nombre);
    const seleccion = nodo
      ? status.nodes.filter(
          (candidato) => candidato.name === nodo || candidato.container === nodo,
        )
      : status.nodes;
    if (nodo && seleccion.length === 0) {
      throw new ContainerlabError(
        "NOT_FOUND",
        `El nodo '${nodo}' no está desplegado en el laboratorio '${nombre}'.`,
      );
    }

    // Tandas de 4: `inspect interfaces` lanza un proceso por nodo y no queremos 100 a la vez.
    const resultados: NodeInterfacesEntry[] = [];
    const TANDA = 4;
    for (let indice = 0; indice < seleccion.length; indice += TANDA) {
      const tanda = seleccion.slice(indice, indice + TANDA);
      const parcial = await Promise.all(
        tanda.map(async (candidato) => ({
          node: candidato.name,
          container: candidato.container,
          state: candidato.state,
          ipv4: candidato.ipv4,
          ipv6: candidato.ipv6,
          interfaces: await client.inspectInterfaces(file, candidato.container).catch(() => []),
        })),
      );
      resultados.push(...parcial);
    }
    return resultados;
  }

  /** Descarga una imagen Docker. Nunca borra imágenes. */
  async pullImage(
    actor: ContainerlabActor,
    image: string,
  ): Promise<{ image: string; output: string }> {
    this.asegurarActivo();
    const referencia = validarImagen(image);
    const runner = await this.runner();
    const salida = await runner.run(
      runner.dockerBin,
      ["pull", referencia],
      { timeoutMs: 300_000 },
    );
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        `No se pudo descargar la imagen '${referencia}'.`,
        (salida.stderr || salida.stdout).slice(-4_000) || null,
      );
    }
    await this.auditar(actor, "image:pull", referencia, { image: referencia });
    return {
      image: referencia,
      output: `${salida.stdout}${salida.stderr ? `\n${salida.stderr}` : ""}`.trim(),
    };
  }

  /**
   * Escribe un startup-config y fija `startup-config` del nodo en el YAML. No despliega:
   * los cambios aplican en el siguiente redeploy.
   */
  async setStartupConfig(
    actor: ContainerlabActor,
    name: string,
    node: string,
    content: string,
    configPath?: string,
  ): Promise<{ node: string; configPath: string; yaml: string; topology: ParsedTopology }> {
    this.asegurarActivo();
    const nodo = this.validarNodo(node);
    const contenido = String(content ?? "");
    if (!contenido.trim()) {
      throw new ContainerlabError("INVALID", "El contenido del startup-config está vacío.");
    }
    if (Buffer.byteLength(contenido, "utf8") > 300 * 1024) {
      throw new ContainerlabError("INVALID", "El startup-config supera los 300 KB.");
    }

    return this.conBloqueo(name, async (nombre) => {
      const { runner, file, yaml, topology } = await this.leerTopologia(nombre);
      const definicion = topology.nodes.find((candidato) => candidato.name === nodo);
      if (!definicion) {
        throw new ContainerlabError(
          "NOT_FOUND",
          `El nodo '${nodo}' no existe en el laboratorio '${nombre}'.`,
        );
      }

      const root = rutaLabsEfectiva(runner.kind, runner.labsRoot);
      // Cada laboratorio tiene SU carpeta: pisar configs de otro lab es imposible.
      const nombreLab = validateLabName(nombre);
      const prefijo = `configs/${nombreLab}/`;
      const cruda = String(configPath ?? "").trim() || `${prefijo}${nodo}.cfg`;
      const relativa = cruda.replace(/\\/g, "/");
      // La función pura valida prefijo, traversal, extensiones y dotfiles antes de escribir.
      const actualizado = setNodeStartupConfig(yaml, nodo, relativa, {
        prefix: prefijo,
        maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
      });
      const partes = relativa.split("/");
      const carpeta = unirRuta(runner.kind, root, ...partes.slice(0, -1));
      const carpetaEsperada = unirRuta(runner.kind, root, "configs", nombreLab);
      const destino = unirRuta(runner.kind, root, ...partes);
      if (partes.length > 1) {
        await runner.ensureDir(carpeta);
        await this.verificarCarpetaDeLab(runner, root, nombreLab, carpetaEsperada);
        // Contención de la CARPETA antes de escribir: impide seguir un symlink fuera de la raíz.
        await this.verificarContencion(runner, root, carpeta);
      }
      await this.escribirAtomico(runner, destino, contenido);
      await this.verificarContencion(runner, root, destino);
      // Defensa en profundidad: el destino también debe quedar dentro de configs/<lab>.
      await this.verificarContencion(runner, carpetaEsperada, destino);

      if (Buffer.byteLength(actualizado.yaml, "utf8") > MAX_YAML_BYTES) {
        throw new ContainerlabError("INVALID", "El YAML supera el máximo de 1 MB.");
      }
      await this.escribirAtomico(runner, file, actualizado.yaml);
      await this.verificarContencion(runner, root, file);

      await this.auditar(actor, "startup-config", nombre, {
        node: nodo,
        configPath: relativa,
        file,
      });
      return {
        node: nodo,
        configPath: relativa,
        yaml: actualizado.yaml,
        topology: actualizado.topology,
      };
    });
  }

  async updatePositions(
    actor: ContainerlabActor,
    name: string,
    positions: Record<string, ClabPosition>,
    yaml?: string,
  ): Promise<{ yaml: string; topology: ParsedTopology }> {
    this.asegurarActivo();
    return this.conBloqueo(name, async (nombre) => {
      const { runner, root, file } = await this.rutaDe(nombre);
      const stat = await runner.statFile(file);
      if (!stat) {
        throw new ContainerlabError("NOT_FOUND", `No existe el laboratorio '${nombre}'.`);
      }
      await this.verificarContencion(runner, root, file);

      // El frontend envía el YAML del editor para no perder cambios sin guardar. Si no viene,
      // se aplica sobre el archivo actual (compatibilidad con clientes antiguos).
      let base = yaml != null ? String(yaml) : await runner.readFile(file);
      const previa = parseContainerlabTopology(base, {
        maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
      });
      const errores = previa.issues.filter((issue) => issue.severity === "error");
      if (errores.length > 0) {
        throw new ContainerlabError(
          "INVALID_TOPOLOGY",
          `No se aplican posiciones a un YAML inválido: ${errores[0].message}`,
          JSON.stringify(errores.slice(0, 10)),
        );
      }
      if (previa.name !== nombre) base = withLabName(base, nombre);

      const finalYaml = applyPositionsToYaml(base, normalizarPosiciones(positions));
      const topology = parseContainerlabTopology(finalYaml, {
        maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
      });
      await this.escribirAtomico(runner, file, finalYaml);
      await this.verificarContencion(runner, root, file);
      await this.auditar(actor, "layout", nombre, {
        file,
        nodes: topology.nodes.length,
      });
      return { yaml: finalYaml, topology };
    });
  }

  async autoLayout(actor: ContainerlabActor, name: string): Promise<{ yaml: string; topology: ParsedTopology }> {
    const { topology } = await this.leerTopologia(name);
    const positions = layoutTopology(topology);
    return this.updatePositions(actor, name, positions);
  }

  private async resolverContenedor(
    client: ContainerlabClient,
    labName: string,
    node: string,
  ): Promise<{ container: string; status: LabRuntimeStatus; runtime: RuntimeNode | null }> {
    const status = await client.inspectLab(labName);
    const runtime =
      status.nodes.find((candidato) => candidato.name === node) ??
      status.nodes.find((candidato) => candidato.container === node) ??
      null;
    return {
      container: runtime?.container ?? nombreContenedor(status.lab || labName, node),
      status,
      runtime,
    };
  }

  async setImpairment(
    actor: ContainerlabActor,
    name: string,
    input: {
      node: string;
      interface: string;
      delay?: string | number;
      jitter?: string | number;
      loss?: string | number;
      rate?: string | number;
      corruption?: string | number;
    },
  ): Promise<{ node: string; container: string; output: string }> {
    this.asegurarActivo();
    const nodo = this.validarNodo(input.node);
    return this.conBloqueo(name, async (nombre) => {
      const { topology } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      const { container } = await this.resolverContenedor(client, topology.name || nombre, nodo);
      validarNombreContenedor(container);
      const output = await client.netemSet(container, {
        interface: input.interface,
        delay: input.delay,
        jitter: input.jitter,
        loss: input.loss,
        rate: input.rate,
        corruption: input.corruption,
      });
      await this.auditar(actor, "impairment:set", nombre, {
        node: nodo,
        interface: input.interface,
      });
      return { node: nodo, container, output };
    });
  }

  async showImpairments(
    actor: ContainerlabActor,
    name: string,
    node?: string | null,
  ): Promise<ImpairmentEntry[]> {
    this.asegurarActivo();
    void actor;
    const { topology, name: nombre, file } = await this.leerTopologia(name);
    const client = await this.cliente();
    const status = await client.inspectLab(topology.name || nombre);

    const candidatos = node
      ? [this.validarNodo(node)]
      : status.nodes.filter((nodoEstado) => nodoEstado.state === "running").map((nodoEstado) => nodoEstado.name);

    const resultado: ImpairmentEntry[] = [];
    for (const candidato of candidatos) {
      const runtime =
        status.nodes.find((nodoEstado) => nodoEstado.name === candidato) ??
        status.nodes.find((nodoEstado) => nodoEstado.container === candidato) ??
        null;
      const container = runtime?.container ?? nombreContenedor(status.lab || nombre, candidato);
      try {
        validarNombreContenedor(container);
        const output = await client.netemShow(container);
        const interfaces = runtime
          ? await client.inspectInterfaces(file, container).catch(() => [])
          : [];
        resultado.push({
          node: candidato,
          container,
          output,
          error: null,
          interfaces: parsearImpairments(interfaces, output),
        });
      } catch (error) {
        resultado.push({
          node: candidato,
          container,
          output: "",
          error: mensajeDeError(error),
          interfaces: [],
        });
      }
    }
    return resultado;
  }

  async resetImpairment(
    actor: ContainerlabActor,
    name: string,
    input: { node: string; interface: string },
  ): Promise<{ node: string; container: string; output: string }> {
    this.asegurarActivo();
    const nodo = this.validarNodo(input.node);
    return this.conBloqueo(name, async (nombre) => {
      const { topology } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      const { container } = await this.resolverContenedor(client, topology.name || nombre, nodo);
      validarNombreContenedor(container);
      const output = await client.netemReset(container, input.interface);
      await this.auditar(actor, "impairment:reset", nombre, {
        node: nodo,
        interface: input.interface,
      });
      return { node: nodo, container, output };
    });
  }

  async setLinkState(
    actor: ContainerlabActor,
    name: string,
    endpoints: LinkEndpointInput[],
    up: boolean,
  ): Promise<LinkStateResult[]> {
    this.asegurarActivo();
    return this.conBloqueo(name, async (nombre) => {
      const { topology, file } = await this.leerTopologia(nombre);
      const client = await this.cliente();
      const status = await client.inspectLab(topology.name || nombre);
      const resultados: LinkStateResult[] = [];

      for (const endpoint of endpoints) {
        const nodo = this.validarNodo(endpoint.node);
        const runtime =
          status.nodes.find((candidato) => candidato.name === nodo) ??
          status.nodes.find((candidato) => candidato.container === nodo) ??
          null;
        const container = runtime?.container ?? nombreContenedor(status.lab || nombre, nodo);
        try {
          validarNombreContenedor(container);
          const interfaces = runtime
            ? await client.inspectInterfaces(file, container).catch(() => [])
            : [];
          const elegida =
            interfaces.find((candidato) => candidato.name === endpoint.interface) ??
            interfaces.find((candidato) => candidato.alias === endpoint.interface) ??
            null;
          const iface = elegida?.name ?? endpoint.interface;
          await client.linkSet(container, iface, up);
          resultados.push({
            node: nodo,
            interface: iface,
            container,
            up,
            ok: true,
            error: null,
          });
        } catch (error) {
          resultados.push({
            node: nodo,
            interface: endpoint.interface,
            container,
            up,
            ok: false,
            error: mensajeDeError(error),
          });
        }
      }

      await this.auditar(actor, "link:state", nombre, {
        endpoints,
        up,
        ok: resultados.every((resultado) => resultado.ok),
      });
      return resultados;
    });
  }

  /**
   * Inventario temporal: los nodos en ejecución con IPv4 se registran como DeviceProviders
   * `GENERIC` + `SSH` para que la terminal y el agente puedan conectarse. Nunca se devuelve
   * la contraseña al cliente.
   */
  async syncInventory(
    actor: ContainerlabActor,
    name: string,
  ): Promise<Array<{ id: string; name: string; host: string; node: string }>> {
    this.asegurarActivo();
    return this.conBloqueo(name, (nombre) =>
      this.sincronizarInventarioInterno(actor, nombre),
    );
  }

  /**
   * Variante interna SIN bloqueo: solo la usan operaciones que ya retienen el lock del
   * laboratorio (por ejemplo el deploy en segundo plano). Serializar aquí evita que dos
   * sincronizaciones creen filas duplicadas con findFirst + create.
   */
  private async sincronizarInventarioInterno(
    actor: ContainerlabActor,
    name: string,
  ): Promise<Array<{ id: string; name: string; host: string; node: string }>> {
    const { topology, name: nombre } = await this.leerTopologia(name);
    const client = await this.cliente();
    const status = await client.inspectLab(topology.name || nombre);
    const lab = status.lab || nombre;
    const prefijo = prefijoInventario(lab);

    const sincronizados: Array<{ id: string; name: string; host: string; node: string }> = [];
    for (const nodo of status.nodes) {
      if (nodo.state !== "running" || !nodo.ipv4) continue;
      const credenciales = credencialesPorKind(nodo.kind);
      const deviceName = `${prefijo}${nodo.name}`;
      // `status: OFFLINE` es honesto: todavía no se ha probado el SSH del nodo. Se evita
      // marcar ONLINE sin haber abierto una conexión real.
      const datos = {
        name: deviceName,
        typeDevice: "GENERIC" as const,
        protocol: "SSH" as const,
        host: nodo.ipv4,
        port: 22,
        username: credenciales.username,
        password: credenciales.password,
        status: "OFFLINE",
        isTemporary: true,
      };
      // Nunca se actualiza una conexión real del usuario aunque coincida el nombre: solo
      // filas temporales SSH creadas por el inventario de Containerlab.
      const existente = await prismaClient.deviceProviders.findFirst({
        where: { name: deviceName, isTemporary: true, protocol: "SSH" },
      });
      const guardado = existente
        ? await prismaClient.deviceProviders.update({ where: { id: existente.id }, data: datos })
        : await prismaClient.deviceProviders.create({ data: datos });
      sincronizados.push({
        id: guardado.id,
        name: guardado.name,
        host: nodo.ipv4,
        node: nodo.name,
      });
    }

    // Elimina filas temporales de nodos que ya no están en ejecución.
    const nombresVigentes = new Set(sincronizados.map((item) => item.name));
    const previos = await prismaClient.deviceProviders.findMany({
      where: { name: { startsWith: prefijo }, isTemporary: true },
      select: { id: true, name: true },
    });
    const obsoletos = previos.filter((item) => !nombresVigentes.has(item.name));
    if (obsoletos.length > 0) {
      await prismaClient.deviceProviders.deleteMany({
        where: { id: { in: obsoletos.map((item) => item.id) }, isTemporary: true },
      });
    }

    await this.auditar(actor, "inventory:sync", nombre, {
      lab,
      nodes: sincronizados.map((item) => item.node),
      removed: obsoletos.length,
    });
    return sincronizados;
  }

  private async eliminarInventario(lab: string): Promise<void> {
    if (!lab) return;
    const prefijo = prefijoInventario(lab);
    try {
      await prismaClient.deviceProviders.deleteMany({
        where: { name: { startsWith: prefijo }, isTemporary: true },
      });
    } catch (error) {
      Logger.warning({
        message: "[CONTAINERLAB] No se pudieron borrar las conexiones temporales del laboratorio.",
        data: { lab, error: mensajeDeError(error) },
      });
    }
  }

  async openTerminalSession(input: {
    actor: ContainerlabActor;
    lab: string;
    node: string;
    command?: string;
    cols?: number;
    rows?: number;
    callbacks: {
      onData: (chunk: string) => void;
      onExit: (code: number | null) => void;
      onError: (error: Error) => void;
    };
  }): Promise<{ sessionId: string; container: string; command: string; close: () => void; write: (data: string) => void; resize: (cols: number, rows: number) => void }> {
    this.asegurarActivo();
    const rol = String(input.actor.role ?? "").toUpperCase();
    if (rol !== "ADMIN" && rol !== "STAFF") {
      throw new ContainerlabError(
        "TERMINAL",
        "Solo ADMIN/STAFF pueden abrir una terminal interactiva de Containerlab.",
      );
    }
    const lab = validateLabName(input.lab);
    const nodo = this.validarNodo(input.node);
    const command = validarComandoTerminal(input.command);
    const { topology } = await this.leerTopologia(lab);
    const client = await this.cliente();
    const { container, runtime } = await this.resolverContenedor(client, topology.name || lab, nodo);
    validarNombreContenedor(container);
    if (runtime && runtime.state !== "running") {
      throw new ContainerlabError(
        "UNSUPPORTED",
        `El nodo '${nodo}' no está en ejecución (estado: ${runtime.state}).`,
      );
    }

    const runner = await this.runner();
    const handle = runner.spawnInteractive(
      runner.dockerBin,
      ["exec", "-it", container, command],
      {
        cols: input.cols,
        rows: input.rows,
        onData: input.callbacks.onData,
        onExit: input.callbacks.onExit,
        onError: input.callbacks.onError,
      },
    );

    await this.auditar(input.actor, "terminal:open", lab, { node: nodo, container, command });

    return {
      sessionId: crypto.randomUUID(),
      container,
      command,
      close: handle.close,
      write: handle.write,
      resize: handle.resize,
    };
  }
}

export const containerlabService = new ContainerlabService();
