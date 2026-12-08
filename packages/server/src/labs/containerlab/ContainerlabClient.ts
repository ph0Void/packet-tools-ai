import path from "node:path";
import { envConfig } from "@/config/EnvConfig";
import {
  ContainerlabError,
  mensajeDeError,
  type ContainerlabCapabilities,
  type LabRuntimeStatus,
  type RuntimeInterface,
} from "./types";
import { inspectRowsToStatus } from "./topology";
import {
  detectWslDistros,
  resolveRunner,
  rutaLabsEfectiva,
  runnerInfo,
  type ContainerlabRunner,
  type RunResult,
} from "./runner";

export type LineStream = "stdout" | "stderr";
export type LineHandler = (line: string, stream: LineStream) => void;

export interface StreamingOptions {
  onLine?: LineHandler;
}

export interface DeployOptions extends StreamingOptions {
  reconfigure?: boolean;
}

export interface DestroyOptions extends StreamingOptions {
  cleanup?: boolean;
}

export interface ImpairmentInput {
  node: string;
  interface: string;
  delay?: string | number;
  jitter?: string | number;
  loss?: string | number;
  rate?: string | number;
  corruption?: string | number;
}

const COMANDOS_BLOQUEADOS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f?\s+\/(?:\s|$)/i,
  /\bmkfs(\.\w+)?\b/i,
  /\bdd\s+if=/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /:\(\)\s*\{/,
  />\s*\/dev\/sd/i,
  /\bchmod\s+777\s+\//i,
  /\b(containerlab|docker)\s+/i,
  /\bip\s+link\s+set\s+\S+\s+down\b/i,
];

function cache(valor: string | null | undefined): string | null {
  const limpio = String(valor ?? "").trim();
  return limpio ? limpio : null;
}

function extraerVersion(salida: string): string | null {
  const lineas = String(salida ?? "").split(/\r?\n/);
  for (const linea of lineas) {
    if (/version/i.test(linea)) {
      const encontrada = /(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/.exec(linea);
      if (encontrada) return encontrada[1];
    }
  }
  for (const linea of lineas) {
    const encontrada = /(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/.exec(linea);
    if (encontrada) return encontrada[1];
  }
  return null;
}

function recolectarLineas(salida: string): string[] {
  return String(salida ?? "")
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter(Boolean);
}

function parsearJson(texto: string): unknown {
  const limpio = String(texto ?? "").trim();
  if (!limpio) return null;
  try {
    return JSON.parse(limpio);
  } catch {
    const inicio = limpio.indexOf("{");
    const fin = limpio.lastIndexOf("}");
    if (inicio >= 0 && fin > inicio) {
      try {
        return JSON.parse(limpio.slice(inicio, fin + 1));
      } catch {
        return null;
      }
    }
    const inicioLista = limpio.indexOf("[");
    const finLista = limpio.lastIndexOf("]");
    if (inicioLista >= 0 && finLista > inicioLista) {
      try {
        return JSON.parse(limpio.slice(inicioLista, finLista + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function numero(valor: unknown): number | null {
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  if (typeof valor === "string" && valor.trim()) {
    const n = Number(valor.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function texto(valor: unknown): string | null {
  if (typeof valor === "string") return valor.trim() || null;
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return null;
}

function interfazDesde(valor: unknown): RuntimeInterface | null {
  if (!valor || typeof valor !== "object") return null;
  const fila = valor as Record<string, unknown>;
  const name = texto(fila.name) ?? texto(fila.ifname) ?? texto(fila.interface) ?? texto(fila.intf);
  if (!name) return null;
  const netemBruto = fila.netem ?? fila.qdisc;
  const netem =
    netemBruto && typeof netemBruto === "object"
      ? Object.fromEntries(
          Object.entries(netemBruto as Record<string, unknown>)
            .map(([clave, dato]) => [clave, texto(dato) ?? ""])
            .filter(([, dato]) => dato !== ""),
        )
      : null;
  return {
    name,
    alias: texto(fila.alias) ?? texto(fila.ifalias),
    mac: texto(fila.mac) ?? texto(fila.address),
    mtu: numero(fila.mtu),
    state: texto(fila.state) ?? texto(fila.operstate) ?? texto(fila.oper_state),
    ipv4: texto(fila.ipv4) ?? texto(fila.ipv4_address) ?? texto(fila.ip),
    ipv6: texto(fila.ipv6) ?? texto(fila.ipv6_address),
    netem: netem && Object.keys(netem).length > 0 ? netem : null,
  };
}

function parsearInterfacesContainerlab(payload: unknown): RuntimeInterface[] {
  if (!payload) return [];
  let items: unknown[] = [];
  if (Array.isArray(payload)) items = payload;
  else if (typeof payload === "object") {
    const registro = payload as Record<string, unknown>;
    if (Array.isArray(registro.interfaces)) items = registro.interfaces;
    else if (Array.isArray(registro.links)) items = registro.links;
    else if (Array.isArray(registro.ifaces)) items = registro.ifaces;
    else items = Object.entries(registro).map(([nombre, dato]) =>
      dato && typeof dato === "object" ? { name: nombre, ...(dato as Record<string, unknown>) } : null,
    );
  }
  return items.flatMap((item) => {
    const interfaz = interfazDesde(item);
    return interfaz ? [interfaz] : [];
  });
}

function parsearInterfacesIpJson(payload: unknown): RuntimeInterface[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const fila = item as Record<string, unknown>;
    const name = texto(fila.ifname) ?? texto(fila.name);
    if (!name) return [];
    const addrInfo = Array.isArray(fila.addr_info) ? fila.addr_info : [];
    let ipv4: string | null = null;
    let ipv6: string | null = null;
    for (const direccion of addrInfo) {
      if (!direccion || typeof direccion !== "object") continue;
      const dato = direccion as Record<string, unknown>;
      const familia = texto(dato.family);
      const valor = texto(dato.local);
      if (!valor) continue;
      if (familia === "inet" && !ipv4) ipv4 = `${valor}/${texto(dato.prefixlen) ?? ""}`.replace(/\/$/, "");
      if (familia === "inet6" && !ipv6) ipv6 = `${valor}/${texto(dato.prefixlen) ?? ""}`.replace(/\/$/, "");
    }
    return [
      {
        name,
        alias: texto(fila.ifalias),
        mac: texto(fila.address),
        mtu: numero(fila.mtu),
        state: texto(fila.operstate),
        ipv4,
        ipv6,
        netem: null,
      },
    ];
  });
}

function valorConUnidad(
  valor: string | number | undefined,
  unidad: "ms" | "%" | "mbit",
): string | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor === "number") {
    if (!Number.isFinite(valor) || valor < 0) return null;
    return `${valor}${unidad}`;
  }
  const limpio = valor.trim();
  return limpio || null;
}

const INTERFAZ_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const NOMBRE_CONTENEDOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** Valida nombres de interfaz/alias antes de pasarlos a docker/containerlab (sin shell). */
function validarInterfaz(valor: unknown, campo: string): string {
  const limpio = String(valor ?? "").trim();
  if (!limpio || limpio.startsWith("-") || !INTERFAZ_RE.test(limpio)) {
    throw new ContainerlabError(
      "INVALID",
      `${campo} no válido: usa letras, números, '.', '_', ':' o '-' (máximo 64, sin empezar por '-').`,
      limpio || null,
    );
  }
  return limpio;
}

export class ContainerlabClient {
  private capsCache: { at: number; value: ContainerlabCapabilities } | null = null;

  constructor(private readonly runner: ContainerlabRunner) {}

  get kind() {
    return this.runner.kind;
  }

  private async ejecutar(
    bin: string,
    args: string[],
    timeoutMs = envConfig.CONTAINERLAB_TIMEOUT_MS,
  ) {
    return this.runner.run(bin, args, { timeoutMs });
  }

  async capabilities(force = false): Promise<ContainerlabCapabilities> {
    if (!force && this.capsCache && Date.now() - this.capsCache.at < 30_000) {
      return this.capsCache.value;
    }

    const modo = this.runner.kind;
    const base: ContainerlabCapabilities = {
      enabled: envConfig.CONTAINERLAB_ENABLED,
      mode: modo,
      platform: process.platform,
      wsl: {
        distros: modo === "wsl" ? await detectWslDistros(true) : runnerInfo.wslDistros,
        selected: modo === "wsl" ? runnerInfo.wslDistro : null,
      },
      docker: { available: false, version: null, error: null },
      containerlab: { available: false, version: null, path: null, error: null },
      labsRoot: { path: "", exists: false, writable: false, error: null },
      requirements: [],
    };

    if (!envConfig.CONTAINERLAB_ENABLED) {
      base.labsRoot.path = rutaLabsEfectiva(modo);
      base.docker.error = "Containerlab está deshabilitado (CONTAINERLAB_ENABLED=false).";
      base.containerlab.error = "Containerlab está deshabilitado.";
      base.requirements.push(
        "Activa CONTAINERLAB_ENABLED cuando el host tenga Docker y el binario containerlab instalados.",
      );
      return base;
    }

    const requisitos: string[] = [];

    let docker: RunResult | null = null;
    let errorDocker: string | null = null;
    try {
      docker = await this.ejecutar(envConfig.CONTAINERLAB_DOCKER_BIN, [
        "version",
        "--format",
        "{{.Server.Version}}",
      ]);
    } catch (error) {
      errorDocker = mensajeDeError(error);
    }
    if (docker && docker.code === 0) {
      base.docker = {
        available: true,
        version: cache(docker.stdout) ?? extraerVersion(docker.stdout),
        error: null,
      };
    } else {
      const detalle =
        errorDocker ??
        (docker ? cache(docker.stderr) ?? cache(docker.stdout) ?? (docker.timedOut ? "tiempo de espera agotado" : "no disponible") : "no disponible");
      base.docker = { available: false, version: null, error: detalle };
      requisitos.push(
        `Docker no responde (${detalle}). Arranca el daemon y comprueba CONTAINERLAB_DOCKER_BIN.`,
      );
    }

    let clab: RunResult | null = null;
    let errorClab: string | null = null;
    try {
      clab = await this.ejecutar(envConfig.CONTAINERLAB_BIN, ["version"]);
    } catch (error) {
      errorClab = mensajeDeError(error);
    }
    if (clab && clab.code === 0) {
      base.containerlab = {
        available: true,
        version: extraerVersion(`${clab.stdout}\n${clab.stderr}`),
        path: envConfig.CONTAINERLAB_BIN,
        error: null,
      };
    } else {
      const detalle =
        errorClab ??
        (clab ? cache(clab.stderr) ?? cache(clab.stdout) ?? (clab.timedOut ? "tiempo de espera agotado" : "no disponible") : "no disponible");
      base.containerlab = {
        available: false,
        version: null,
        path: envConfig.CONTAINERLAB_BIN,
        error: detalle,
      };
      requisitos.push(
        `El binario containerlab no está disponible (${detalle}). Instálalo o ajusta CONTAINERLAB_BIN.`,
      );
    }

    const raizConfigurada = rutaLabsEfectiva(modo);
    let raiz = raizConfigurada;
    let exists = false;
    let writable = false;
    let errorRaiz: string | null = null;
    try {
      raiz = await this.runner.expandPath(raizConfigurada);
      // Endpoint de lectura: NO se crea la raíz. Solo se comprueba su existencia/lectura;
      // `saveLab`/`deploy` son los únicos que llaman a `ensureDir`.
      exists = (await this.runner.statFile(raiz)) !== null;
      if (exists) {
        await this.runner.listDir(raiz);
        writable = true;
      }
    } catch (error) {
      errorRaiz = mensajeDeError(error);
      exists = false;
      writable = false;
    }
    base.labsRoot = { path: raiz, exists, writable, error: errorRaiz };
    if (!exists) {
      requisitos.push(
        `La raíz de laboratorios '${raiz}' todavía no existe; se creará al guardar o desplegar un laboratorio.`,
      );
    } else if (!writable) {
      requisitos.push(
        `La raíz de laboratorios '${raiz}' no es legible (${errorRaiz ?? "sin detalle"}).`,
      );
    }

    if (modo === "wsl" && base.wsl.distros.length === 0) {
      requisitos.push(
        "No se detectó ninguna distribución WSL. Instala WSL2 o cambia CONTAINERLAB_MODE a local/ssh.",
      );
    }
    if (modo === "ssh" && !cache(envConfig.CONTAINERLAB_SSH_HOST)) {
      requisitos.push("El modo SSH necesita CONTAINERLAB_SSH_HOST.");
    }

    base.requirements = requisitos;
    this.capsCache = { at: Date.now(), value: base };
    return base;
  }

  /** `inspect --all --format json` devuelto como mapa laboratorio -> filas. */
  async listInspectAll(): Promise<Record<string, unknown[]>> {
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_BIN, [
      "inspect",
      "--all",
      "--format",
      "json",
    ]);
    if (salida.code !== 0) return {};
    const payload = parsearJson(salida.stdout);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
    const resultado: Record<string, unknown[]> = {};
    for (const [lab, filas] of Object.entries(payload as Record<string, unknown>)) {
      if (Array.isArray(filas)) resultado[lab] = filas;
    }
    return resultado;
  }

  async inspectLab(name: string, timeoutMs = envConfig.CONTAINERLAB_TIMEOUT_MS): Promise<LabRuntimeStatus> {
    const salida = await this.ejecutar(
      envConfig.CONTAINERLAB_BIN,
      ["inspect", "--name", name, "--format", "json"],
      timeoutMs,
    );
    const textoSalida = `${salida.stdout}\n${salida.stderr}`;
    if (salida.code !== 0 || /not found|no containers|no such lab/i.test(textoSalida)) {
      const updatedAt = new Date().toISOString();
      return {
        lab: name,
        deployed: false,
        state: "stopped",
        nodes: [],
        updatedAt,
        inspectAt: updatedAt,
        error: null,
      };
    }
    const payload = parsearJson(salida.stdout);
    if (!payload) {
      const updatedAt = new Date().toISOString();
      return {
        lab: name,
        deployed: false,
        state: "unknown",
        nodes: [],
        updatedAt,
        inspectAt: updatedAt,
        error: "No se pudo interpretar la salida JSON de 'containerlab inspect'.",
      };
    }
    return inspectRowsToStatus(name, payload);
  }

  async inspectInterfaces(
    labFile: string,
    containerName: string,
  ): Promise<RuntimeInterface[]> {
    try {
      const salida = await this.ejecutar(envConfig.CONTAINERLAB_BIN, [
        "inspect",
        "interfaces",
        "-t",
        labFile,
        "-f",
        "json",
        "-n",
        containerName,
      ]);
      if (salida.code === 0) {
        const directas = parsearInterfacesContainerlab(parsearJson(salida.stdout));
        if (directas.length > 0) return directas;
      }
    } catch {
      // Se intenta el fallback con `docker exec`; un fallo de interfaces nunca debe tumbar
      // el estado del laboratorio.
    }

    try {
      const salida = await this.ejecutar(envConfig.CONTAINERLAB_DOCKER_BIN, [
        "exec",
        containerName,
        "ip",
        "-j",
        "addr",
        "show",
      ]);
      if (salida.code === 0) {
        return parsearInterfacesIpJson(parsearJson(salida.stdout));
      }
    } catch {
      // sin interfaces
    }
    return [];
  }

  private async streaming(
    args: string[],
    timeoutMs: number,
    options: StreamingOptions = {},
  ): Promise<string> {
    const resultado = await this.runner.runStream(envConfig.CONTAINERLAB_BIN, args, {
      timeoutMs,
      onStdout: (line) => options.onLine?.(line, "stdout"),
      onStderr: (line) => options.onLine?.(line, "stderr"),
    });
    if (resultado.timedOut) {
      throw new ContainerlabError(
        "TIMEOUT",
        `La operación de Containerlab superó el tiempo máximo (${timeoutMs} ms).`,
        resultado.stderr.slice(-2_000) || null,
      );
    }
    if (resultado.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "Containerlab terminó con error.",
        (resultado.stderr || resultado.stdout).slice(-4_000) || null,
      );
    }
    return resultado.stdout;
  }

  async deploy(labFile: string, options: DeployOptions = {}): Promise<string> {
    const args = ["deploy", "-t", labFile];
    if (options.reconfigure) args.push("--reconfigure");
    return this.streaming(args, envConfig.CONTAINERLAB_DEPLOY_TIMEOUT_MS, options);
  }

  async destroy(labFile: string, options: DestroyOptions = {}): Promise<string> {
    const args = ["destroy", "-t", labFile];
    if (options.cleanup) args.push("--cleanup");
    return this.streaming(args, envConfig.CONTAINERLAB_DEPLOY_TIMEOUT_MS, options);
  }

  async lifecycle(
    action: "start" | "stop" | "restart",
    labFile: string,
    options: StreamingOptions = {},
  ): Promise<string> {
    return this.streaming([action, "-t", labFile], envConfig.CONTAINERLAB_DEPLOY_TIMEOUT_MS, options);
  }

  private nombreLabDeArchivo(labFile: string): string {
    const base = String(labFile ?? "").split(/[\\/]/).pop() ?? "";
    return base.replace(/\.clab\.ya?ml$/i, "") || base;
  }

  async nodeLifecycle(
    action: "start" | "stop" | "restart" | "pause" | "unpause",
    labFile: string,
    node: string,
    options: StreamingOptions = {},
  ): Promise<string> {
    if (action === "pause" || action === "unpause") {
      const contenedor = `clab-${this.nombreLabDeArchivo(labFile)}-${node}`;
      const salida = await this.ejecutar(envConfig.CONTAINERLAB_DOCKER_BIN, [action, contenedor]);
      if (salida.code !== 0) {
        throw new ContainerlabError(
          "RUNNER",
          `No se pudo ${action === "pause" ? "pausar" : "reanudar"} el nodo '${node}'.`,
          (salida.stderr || salida.stdout).slice(-2_000) || null,
        );
      }
      return salida.stdout;
    }
    return this.streaming(
      [action, "-t", labFile, "--node", node],
      envConfig.CONTAINERLAB_DEPLOY_TIMEOUT_MS,
      options,
    );
  }

  async saveConfig(labFile: string, node?: string | null): Promise<string> {
    const args = ["save", "-t", labFile];
    if (node) args.push("--node-filter", node);
    return this.streaming(args, envConfig.CONTAINERLAB_TIMEOUT_MS);
  }

  async nodeLogs(container: string, tail = 200): Promise<string> {
    const cantidad = Math.max(1, Math.min(5_000, Math.floor(tail) || 200));
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_DOCKER_BIN, [
      "logs",
      "--tail",
      String(cantidad),
      container,
    ]);
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        `No se pudieron leer los logs del contenedor '${container}'.`,
        (salida.stderr || salida.stdout).slice(-2_000) || null,
      );
    }
    return `${salida.stdout}\n${salida.stderr}`.trim();
  }

  async exec(container: string, command: string): Promise<string> {
    const limpio = String(command ?? "").trim();
    if (!limpio) throw new ContainerlabError("INVALID", "El comando está vacío.");
    if (limpio.length > 4_000) {
      throw new ContainerlabError("INVALID", "El comando supera los 4000 caracteres.");
    }
    if (COMANDOS_BLOQUEADOS.some((patron) => patron.test(limpio))) {
      throw new ContainerlabError(
        "EXEC_BLOQUEADO",
        "El comando contiene una operación bloqueada por seguridad (borrado masivo, reinicio del host o manipulación del runtime).",
      );
    }
    const salida = await this.ejecutar(
      envConfig.CONTAINERLAB_DOCKER_BIN,
      ["exec", container, "sh", "-lc", limpio],
      envConfig.CONTAINERLAB_TIMEOUT_MS,
    );
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "El comando dentro del contenedor terminó con error.",
        (salida.stderr || salida.stdout).slice(-4_000) || null,
      );
    }
    return `${salida.stdout}${salida.stderr ? `\n${salida.stderr}` : ""}`.trim();
  }

  /**
   * Ejecuta `docker exec [-i] <container> <argv...>` SIN shell. Los planes de CLI ya se
   * validan en `nodeCommands`, así que aquí no se aplica `COMANDOS_BLOQUEADOS` (que asume
   * una línea de shell). Devuelve stdout+stderr y falla con `RUNNER` si el código no es 0.
   */
  async execArgv(
    container: string,
    args: string[],
    options?: { stdin?: string; timeoutMs?: number },
  ): Promise<string> {
    const nombre = String(container ?? "").trim();
    if (!NOMBRE_CONTENEDOR_RE.test(nombre)) {
      throw new ContainerlabError(
        "INVALID",
        "Nombre de contenedor no válido para 'docker exec'.",
        nombre || null,
      );
    }
    const argv = (Array.isArray(args) ? args : []).map((arg) => String(arg ?? ""));
    if (argv.length === 0) {
      throw new ContainerlabError("INVALID", "El comando está vacío.");
    }
    if (argv.some((arg) => arg.includes("\u0000"))) {
      throw new ContainerlabError("INVALID", "El comando contiene un byte nulo.");
    }

    const usarStdin = options?.stdin !== undefined;
    const salida = await this.runner.run(
      envConfig.CONTAINERLAB_DOCKER_BIN,
      ["exec", ...(usarStdin ? ["-i"] : []), nombre, ...argv],
      {
        timeoutMs: options?.timeoutMs ?? envConfig.CONTAINERLAB_TIMEOUT_MS,
        stdin: options?.stdin,
      },
    );
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "El comando dentro del contenedor terminó con error.",
        (salida.stderr || salida.stdout).slice(-4_000) || null,
      );
    }
    return `${salida.stdout}${salida.stderr ? `\n${salida.stderr}` : ""}`.trim();
  }

  async netemSet(container: string, input: Omit<ImpairmentInput, "node">): Promise<string> {
    const iface = validarInterfaz(input.interface, "La interfaz");
    const args = ["tools", "netem", "set", "-n", container, "-i", iface];
    const delay = valorConUnidad(input.delay, "ms");
    const jitter = valorConUnidad(input.jitter, "ms");
    const loss = valorConUnidad(input.loss, "%");
    const rate = valorConUnidad(input.rate, "mbit");
    const corruption = valorConUnidad(input.corruption, "%");
    if (delay) args.push("--delay", delay);
    if (jitter) args.push("--jitter", jitter);
    if (loss) args.push("--loss", loss);
    if (rate) args.push("--rate", rate);
    if (corruption) args.push("--corruption", corruption);
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_BIN, args);
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "No se pudo aplicar la emulación de red (netem).",
        (salida.stderr || salida.stdout).slice(-2_000) || null,
      );
    }
    return `${salida.stdout}${salida.stderr}`.trim();
  }

  async netemShow(container: string): Promise<string> {
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_BIN, [
      "tools",
      "netem",
      "show",
      "-n",
      container,
    ]);
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "No se pudo consultar la emulación de red (netem).",
        (salida.stderr || salida.stdout).slice(-2_000) || null,
      );
    }
    return `${salida.stdout}${salida.stderr}`.trim();
  }

  async netemReset(container: string, iface: string): Promise<string> {
    const interfaz = validarInterfaz(iface, "La interfaz");
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_BIN, [
      "tools",
      "netem",
      "reset",
      "-n",
      container,
      "-i",
      interfaz,
    ]);
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "No se pudo restablecer la emulación de red (netem).",
        (salida.stderr || salida.stdout).slice(-2_000) || null,
      );
    }
    return `${salida.stdout}${salida.stderr}`.trim();
  }

  async images(): Promise<Array<Record<string, string>>> {
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_DOCKER_BIN, [
      "images",
      "--format",
      "{{json .}}",
    ]);
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        "No se pudieron listar las imágenes Docker.",
        (salida.stderr || salida.stdout).slice(-2_000) || null,
      );
    }
    return recolectarLineas(salida.stdout).flatMap((linea) => {
      const dato = parsearJson(linea);
      return dato && typeof dato === "object" && !Array.isArray(dato)
        ? [dato as Record<string, string>]
        : [];
    });
  }

  async linkSet(container: string, iface: string, up: boolean): Promise<string> {
    const interfaz = validarInterfaz(iface, "La interfaz");
    const salida = await this.ejecutar(envConfig.CONTAINERLAB_DOCKER_BIN, [
      "exec",
      container,
      "ip",
      "link",
      "set",
      interfaz,
      up ? "up" : "down",
    ]);
    if (salida.code !== 0) {
      throw new ContainerlabError(
        "RUNNER",
        `No se pudo poner la interfaz '${interfaz}' en estado ${up ? "up" : "down"}.`,
        (salida.stderr || salida.stdout).slice(-2_000) || null,
      );
    }
    return salida.stdout.trim();
  }
}

/** Crea el cliente con el runner que corresponde al entorno actual. */
export async function crearContainerlabClient(): Promise<ContainerlabClient> {
  return new ContainerlabClient(await resolveRunner());
}

/** Nombre de contenedor que Containerlab asigna a un nodo. */
export function nombreContenedor(lab: string, node: string): string {
  return `clab-${lab}-${node}`;
}

/** Expone la raíz efectiva sin resolver `~` (útil para mensajes de UI). */
export function raizLabsConfigurada(kind: ContainerlabRunner["kind"]): string {
  return kind === "ssh" ? envConfig.CONTAINERLAB_SSH_LABS_ROOT : path.resolve(process.cwd(), envConfig.LABS_ROOT);
}
