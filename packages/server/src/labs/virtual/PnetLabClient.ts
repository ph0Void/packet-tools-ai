import WebSocket from "ws";
import { Resvg } from "@resvg/resvg-js";
import { envConfig } from "@/config/EnvConfig";
import { ClassicLabApi, capacidadesClassicas } from "./ClassicLabApi";
import {
  LabHttpClient,
  type LabHttpResponse,
  type LabMultipartFile,
  codificarRutaLab,
  codigoDeRespuesta,
  datosDeRespuesta,
  mensajeDeRespuesta,
  respuestaEsCorrecta,
} from "./LabHttpClient";
import { LabError, mensajeDeError } from "./errors";
import {
  estadoDeNodo,
  nombreDesdeArchivo,
  type AddVirtualNodeInput,
  type ConsoleTarget,
  type CreateVirtualLabInput,
  type CreateVirtualSnapshotInput,
  type LabCapabilities,
  type ProviderHealth,
  type VirtualBootConfig,
  type VirtualConsoleReadResult,
  type VirtualConsoleSendResult,
  type VirtualLabBackup,
  type VirtualLabClient,
  type VirtualLabDetail,
  type VirtualLabSummary,
  type VirtualLabTopologyClient,
  type VirtualLinkInput,
  type VirtualNode,
  type VirtualNodeAdded,
  type VirtualNodeInterface,
  type VirtualNodeTemplate,
  type VirtualRunningLab,
  type VirtualSnapshot,
} from "./types";

export interface PnetLabClientOptions {
  baseUrl: string;
  username: string | null;
  password: string | null;
  tlsVerify: boolean;
  timeoutMs: number;
}

type PnetMode = "session" | "classic";

interface PnetAuthInfo {
  username?: string | null;
  lab?: string | number | null;
  folder?: string | null;
  role?: string | null;
  version?: string | null;
}

const MAX_SNAPSHOTS = () => envConfig.LAB_MAX_SNAPSHOTS;
const MAX_LABS = () => envConfig.LAB_MAX_LABS;
const MAX_DEPTH = () => envConfig.LAB_FOLDER_SCAN_DEPTH;

function texto(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpio = valor.trim();
  return limpio ? limpio : null;
}

function numero(valor: unknown): number | null {
  const valorNumero = Number(valor);
  return Number.isFinite(valorNumero) ? valorNumero : null;
}

function idDeNodo(nodeId: unknown): number {
  const valor = String(nodeId ?? "").trim();
  if (!/^\d+$/.test(valor)) {
    throw new LabError(
      "INVALID",
      `El id de nodo '${valor || "(vacío)"}' no es válido: usa el id numérico devuelto por lab_nodes_list / lab_node_add.`,
    );
  }
  return Number(valor);
}

function normalizarLabPath(path: string): string {
  let valor = String(path ?? "").trim();
  if (!valor) throw new LabError("INVALID", "La ruta del laboratorio es obligatoria.");
  if (!valor.startsWith("/")) valor = `/${valor}`;
  if (!valor.toLowerCase().endsWith(".unl")) valor += ".unl";
  return valor;
}

function sinBarraInicial(path: string): string {
  return String(path ?? "").replace(/^\/+/, "");
}

function mapaDeObjetos(valor: unknown): Array<[string, Record<string, unknown>]> {
  if (Array.isArray(valor)) {
    return valor
      .filter((item) => item && typeof item === "object")
      .map((item, indice) => [
        String((item as Record<string, unknown>).id ?? indice + 1),
        item as Record<string, unknown>,
      ]);
  }
  if (valor && typeof valor === "object") {
    return Object.entries(valor as Record<string, unknown>)
      .filter(([, item]) => item && typeof item === "object")
      .map(([clave, item]) => [clave, item as Record<string, unknown>]);
  }
  return [];
}

function listaDeObjetos(valor: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(valor)) {
    return valor.filter((item) => item && typeof item === "object") as Array<Record<string, unknown>>;
  }
  return mapaDeObjetos(valor).map(([, item]) => item);
}

function milisegundosAFecha(valor: unknown): string | null {
  const valorNumero = numero(valor);
  if (!valorNumero || valorNumero <= 0) return null;
  const milisegundos = valorNumero > 10_000_000_000 ? valorNumero : valorNumero * 1000;
  const fecha = new Date(milisegundos);
  return Number.isNaN(fecha.getTime()) ? null : fecha.toISOString();
}

function protocoloDeConsola(node: Record<string, unknown>): ConsoleTarget["protocol"] {
  const consoleType = (texto(node.console) ?? texto(node.console_type) ?? "").toLowerCase();
  const url = (texto(node.url) ?? texto(node.console_url) ?? "").toLowerCase();
  const bruto = `${consoleType} ${url}`;
  if (bruto.includes("vnc")) return "VNC";
  if (bruto.includes("rdp")) return "RDP";
  if (bruto.includes("ssh")) return "SSH";
  if (bruto.includes("telnet") || url.startsWith("telnet:")) return "TELNET";
  return "UNKNOWN";
}

function puertoDeConsola(node: Record<string, unknown>): number | null {
  const directo = numero(node.port) ?? numero(node.console_port) ?? numero(node.consolePort);
  if (directo) return directo;
  const url = texto(node.url) ?? texto(node.console_url);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const puerto = Number(parsed.port);
    return Number.isFinite(puerto) && puerto > 0 ? puerto : null;
  } catch {
    return null;
  }
}

function pistaCaptcha(cuerpo: string): string {
  return /captcha/i.test(String(cuerpo ?? ""))
    ? ". PNetLab tiene el CAPTCHA activo: desactívalo en su interfaz (Mode → Captcha) para poder iniciar sesión por API."
    : "";
}

const COOKIE_DE_SESION = /session|phpsessid/i;

function nombreDeCookie(cruda: string): string {
  const primera = String(cruda ?? "").split(";")[0] ?? "";
  const indice = primera.indexOf("=");
  return indice > 0 ? primera.slice(0, indice).trim() : "";
}

function tieneCookieDeSesion(respuesta: LabHttpResponse): boolean {
  const cookies = respuesta.headers["set-cookie"] ?? [];
  return cookies.some((cruda) => COOKIE_DE_SESION.test(nombreDeCookie(cruda)));
}

function redirigeAlLogin(respuesta: LabHttpResponse): boolean {
  const destino = String(respuesta.headers.location ?? "");
  return destino.length > 0 && /login/i.test(destino);
}

function esRespuestaDeSesionCaducada(respuesta: { status: number; text: string }): boolean {
  return (
    respuesta.status === 401 ||
    respuesta.status === 412 ||
    /(90001|session.*(expired|timeout)|not logged|unauthorized)/i.test(respuesta.text)
  );
}

export class PnetLabClient implements VirtualLabClient, VirtualLabTopologyClient {
  readonly kind = "PNET_LAB" as const;
  readonly http: LabHttpClient;
  readonly username: string | null;
  private readonly password: string | null;
  private readonly classic: ClassicLabApi;

  private mode: PnetMode | null = null;
  private currentLab: string | null = null;
  private cola: Promise<unknown> = Promise.resolve();
  private capabilityCache = new Map<string, { at: number; value: LabCapabilities }>();
  private snapshotsDisponible = false;

  constructor(options: PnetLabClientOptions) {
    this.username = texto(options.username);
    this.password = typeof options.password === "string" && options.password.length > 0 ? options.password : null;
    this.http = new LabHttpClient({
      baseUrl: options.baseUrl,
      tlsVerify: options.tlsVerify,
      timeoutMs: options.timeoutMs,
    });
    this.classic = new ClassicLabApi({
      provider: "PNET_LAB",
      baseUrl: options.baseUrl,
      username: options.username,
      password: options.password,
      tlsVerify: options.tlsVerify,
      timeoutMs: options.timeoutMs,
    });
  }

  get baseUrl(): string {
    return this.http.baseUrl;
  }

  get currentMode(): PnetMode | null {
    return this.mode;
  }

  private serializar<T>(fn: () => Promise<T>): Promise<T> {
    const siguiente = this.cola.then(fn, fn);
    this.cola = siguiente.then(
      () => undefined,
      () => undefined,
    );
    return siguiente;
  }

  async login(): Promise<void> {
    const errores: string[] = [];

    try {
      await this.loginSesion();
      this.mode = "session";
      return;
    } catch (error) {
      errores.push(error instanceof Error ? error.message : String(error));
    }

    try {
      await this.classic.login();
      this.mode = "classic";
      this.currentLab = null;
      return;
    } catch (error) {
      errores.push(error instanceof Error ? error.message : String(error));
    }

    this.mode = null;
    throw new LabError(
      "AUTH",
      "No se pudo iniciar sesión en PNetLab. " +
        "Comprueba la URL, el usuario y la contraseña. En PNetLab la cuenta debe existir en el servidor (login local/offline). " +
        `Detalle: ${errores.join(" | ")}`,
    );
  }

  private async loginSesion(): Promise<void> {
    if (!this.username || !this.password) {
      throw new LabError("AUTH", "PNetLab necesita usuario y contraseña para iniciar sesión.");
    }

    this.http.borrarCookie("XSRF-TOKEN");
    try {
      await this.http.request("GET", "/store/public/auth/login/offline", {
        headers: { Accept: "text/html,application/xhtml+xml" },
        timeoutMs: Math.min(this.http.timeoutMs, 8_000),
      });
    } catch {
      // El bootstrap solo aporta la cookie CSRF; sin él se intenta el login igualmente.
    }

    const cabeceras: Record<string, string> = { "X-Requested-With": "XMLHttpRequest" };
    const tokenCsrf = this.http.tokenCsrf();
    if (tokenCsrf) cabeceras["X-XSRF-TOKEN"] = tokenCsrf;

    const respuesta = await this.http.request("POST", "/store/public/auth/login/login", {
      json: {
        username: this.username,
        password: this.password,
        html: "1",
        captcha: "",
      },
      headers: cabeceras,
      followRedirects: false,
    });

    const cuerpo = (respuesta.json ?? {}) as Record<string, unknown>;
    const estado = String(cuerpo.status ?? "").toLowerCase();
    const codigo = Number(cuerpo.code);
    const resultado =
      cuerpo.result === true ||
      cuerpo.success === true ||
      cuerpo.status === true ||
      estado === "success" ||
      estado === "ok" ||
      codigo === 200;
    const redirigidoConCookie =
      respuesta.status >= 300 &&
      respuesta.status < 400 &&
      tieneCookieDeSesion(respuesta) &&
      !redirigeAlLogin(respuesta);
    const sesionPorCookie =
      respuesta.status === 200 &&
      tieneCookieDeSesion(respuesta) &&
      cuerpo.error !== true &&
      estado !== "fail" &&
      estado !== "error";

    if (!tieneCookieDeSesion(respuesta) || (!resultado && !redirigidoConCookie && !sesionPorCookie)) {
      const detalle = mensajeDeRespuesta(respuesta).replace(/[\s.:]+$/u, "");
      throw new LabError(
        "AUTH",
        `Login de PNetLab rechazado: ${detalle}${pistaCaptcha(respuesta.text)}`,
      );
    }

    this.currentLab = null;
  }

  async ensureSession(): Promise<void> {
    if (!this.mode) await this.login();
  }

  private async peticionSesion(
    metodo: string,
    ruta: string,
    options: {
      json?: unknown;
      headers?: Record<string, string>;
      multipart?: { fields?: Record<string, string>; files?: LabMultipartFile[] };
      retry?: boolean;
    } = {},
  ): Promise<import("./LabHttpClient").LabHttpResponse> {
    await this.ensureSession();
    if (this.mode !== "session") {
      throw new LabError(
        "UNSUPPORTED",
        "Este PNetLab solo admite la API clásica compatible con EVE-NG.",
      );
    }

    const peticion = () =>
      this.http.request(metodo, ruta, {
        json: options.json,
        multipart: options.multipart,
        headers: options.headers,
      });
    let respuesta = await peticion();
    if (esRespuestaDeSesionCaducada(respuesta) && options.retry !== false) {
      const labPrevio = this.currentLab;
      this.http.limpiarCookies();
      this.mode = null;
      this.currentLab = null;
      await this.login();
      if (labPrevio) await this.abrirLabDirecto(labPrevio);
      respuesta = await peticion();
    }
    return respuesta;
  }

  private asegurarRespuesta(
    respuesta: import("./LabHttpClient").LabHttpResponse,
    contexto: string,
  ): unknown {
    if (!respuestaEsCorrecta(respuesta)) {
      const cuerpo = (respuesta.json ?? {}) as Record<string, unknown>;
      const codigo = codigoDeRespuesta(respuesta);
      if (respuesta.status === 401 || codigo === 401 || codigo === 90001) {
        throw new LabError("AUTH", `La sesión de PNetLab caducó: ${mensajeDeRespuesta(respuesta)}`);
      }
      if (respuesta.status === 404 || codigo === 404) {
        throw new LabError("NOT_FOUND", `${contexto}: ${mensajeDeRespuesta(respuesta)}`);
      }
      if (cuerpo.success === false || codigo >= 400) {
        throw new LabError("PROVIDER", `${contexto}: ${mensajeDeRespuesta(respuesta)}`);
      }
      throw new LabError("PROVIDER", `${contexto}: ${mensajeDeRespuesta(respuesta)}`);
    }
    return datosDeRespuesta(respuesta);
  }

  private async abrirLabDirecto(path: string, reintentar: boolean = true): Promise<void> {
    const normalizada = normalizarLabPath(path);
    const candidatos = [normalizada, sinBarraInicial(normalizada)];

    let ultimoMensaje = "";
    for (const candidato of candidatos) {
      const respuesta = await this.http.request("POST", "/api/labs/session/factory/create", {
        json: { path: candidato },
      });
      if (respuestaEsCorrecta(respuesta)) {
        this.currentLab = normalizada;
        return;
      }
      if (reintentar && esRespuestaDeSesionCaducada(respuesta)) {
        this.http.limpiarCookies();
        this.mode = null;
        this.currentLab = null;
        await this.login();
        if (this.mode === "session") {
          await this.abrirLabDirecto(normalizada, false);
          return;
        }
      }
      ultimoMensaje = mensajeDeRespuesta(respuesta);
    }

    throw new LabError(
      "PROVIDER",
      `PNetLab no pudo abrir el laboratorio '${normalizada}': ${ultimoMensaje || "sin detalle"}`,
    );
  }

  private async asegurarLab(path: string): Promise<void> {
    const normalizada = normalizarLabPath(path);
    if (this.currentLab === normalizada) return;
    await this.abrirLabDirecto(normalizada);
  }

  async health(): Promise<ProviderHealth> {
    const inicio = Date.now();
    try {
      await this.ensureSession();
      if (this.mode === "classic") {
        const datos = await this.classic.health();
        return {
          ok: true,
          provider: this.kind,
          version: datos.version,
          latencyMs: Date.now() - inicio,
          message: "Conexión correcta con PNetLab (API clásica compatible con EVE-NG).",
          username: datos.username,
          mode: "classic",
        };
      }

      const respuesta = await this.peticionSesion("GET", "/api/auth");
      const datos = (datosDeRespuesta<Record<string, unknown>>(respuesta) ?? {}) as Record<string, unknown>;
      let version = texto(datos.version);
      if (!version) {
        try {
          const estado = await this.peticionSesion("GET", "/api/status");
          const cuerpoEstado = (estado.json ?? {}) as Record<string, unknown>;
          const dataEstado = (cuerpoEstado.data ?? {}) as Record<string, unknown>;
          version = texto(dataEstado.version);
        } catch {
          version = null;
        }
      }
      return {
        ok: true,
        provider: this.kind,
        version,
        latencyMs: Date.now() - inicio,
        message: "Conexión correcta con PNetLab.",
        username: texto(datos.username) ?? this.username,
        mode: "session",
      };
    } catch (error) {
      return {
        ok: false,
        provider: this.kind,
        version: null,
        latencyMs: Date.now() - inicio,
        message: error instanceof Error ? error.message : String(error),
        username: this.username,
        mode: this.mode,
      };
    }
  }

  async capabilities(path?: string): Promise<LabCapabilities> {
    await this.ensureSession();
    if (this.mode === "classic") {
      const base = capacidadesClassicas();
      if (!path) return { ...base, bootConfigs: false };
      try {
        const configs = await this.classic.listBootConfigs(path);
        return { ...base, bootConfigs: configs.length > 0 };
      } catch {
        return { ...base, bootConfigs: false };
      }
    }
    if (!path) {
      return {
        snapshots: true,
        bootConfigs: true,
        cloneFromSnapshot: false,
        consoles: ["TELNET"],
        topologyEdit: true,
        fileManager: true,
        guacamoleConsole: true,
      };
    }

    const clave = normalizarLabPath(path);
    const cache = this.capabilityCache.get(clave);
    if (cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.value;

    let snapshots = false;
    let bootConfigs = false;
    try {
      await this.listSnapshots(clave);
      snapshots = this.snapshotsDisponible;
    } catch {
      snapshots = false;
    }
    try {
      bootConfigs = (await this.listBootConfigs(clave)).length > 0;
    } catch {
      bootConfigs = false;
    }

    const value: LabCapabilities = {
      snapshots,
      bootConfigs,
      cloneFromSnapshot: false,
      consoles: ["TELNET"],
      topologyEdit: true,
      fileManager: true,
      guacamoleConsole: true,
    };
    this.capabilityCache.set(clave, { at: Date.now(), value });
    return value;
  }

  async listLabs(): Promise<VirtualLabSummary[]> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.listLabs();

      const labs = new Map<string, VirtualLabSummary>();
      const visitadas = new Set<string>();

      const listar = async (carpeta: string, profundidad: number): Promise<void> => {
        if (profundidad > MAX_DEPTH() || labs.size >= MAX_LABS()) return;
        const clave = carpeta || "/";
        if (visitadas.has(clave)) return;
        visitadas.add(clave);

        const ruta =
          clave === "/"
            ? "/api/folders"
            : `/api/folders/${codificarRutaLab(clave).replace(/^\/+/, "")}`;

        let respuesta: import("./LabHttpClient").LabHttpResponse;
        try {
          respuesta = await this.peticionSesion("GET", ruta);
        } catch (error) {
          if (clave !== "/") throw error;
          respuesta = await this.peticionSesion("GET", "/api/folders/");
        }

        const datosCrudos = this.asegurarRespuesta(respuesta, "Listado de laboratorios de PNetLab");
        const datos = Array.isArray(datosCrudos)
          ? ({ labs: datosCrudos } as Record<string, unknown>)
          : (datosCrudos && typeof datosCrudos === "object"
              ? datosCrudos
              : {}) as Record<string, unknown>;
        const archivos = listaDeObjetos(datos.labs ?? datos.Labs);
        const carpetas = listaDeObjetos(datos.folders ?? datos.Folders);

        for (const archivo of archivos) {
          const externo =
            texto(archivo.path) ??
            `${clave.replace(/\/+$/, "")}/${texto(archivo.file) ?? texto(archivo.filename) ?? ""}`;
          if (!externo || externo === "/" || labs.has(externo)) continue;
          const nombre = texto(archivo.name) ?? nombreDesdeArchivo(archivo.file ?? archivo.filename ?? externo);
          labs.set(externo, {
            externalId: externo,
            name: nombre,
            description: texto(archivo.description),
            provider: this.kind,
            nodeCount: null,
            runningNodes: null,
            updatedAt: milisegundosAFecha(archivo.mtime ?? archivo.modified),
            metadata: { file: texto(archivo.file), folder: clave },
          });
          if (labs.size >= MAX_LABS()) break;
        }

        for (const carpetaHija of carpetas) {
          const nombreHija = texto(carpetaHija.name) ?? texto(carpetaHija.path);
          if (!nombreHija || nombreHija === ".." || nombreHija === ".") continue;
          const rutaHija =
            texto(carpetaHija.path) ?? `${clave.replace(/\/+$/, "")}/${nombreHija}`;
          if (!rutaHija || rutaHija === clave) continue;
          await listar(rutaHija, profundidad + 1);
        }
      };

      await listar("/", 0);
      return [...labs.values()].sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  private async topologia(path: string): Promise<Record<string, unknown>> {
    await this.asegurarLab(path);
    const respuesta = await this.peticionSesion("GET", "/api/labs/session/topology");
    const datos = this.asegurarRespuesta(respuesta, "Topología de PNetLab");
    return (datos && typeof datos === "object" ? datos : {}) as Record<string, unknown>;
  }

  async getLab(path: string): Promise<VirtualLabDetail> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.getLab(path);

      const topo = await this.topologia(path);
      const nodos = this.mapNodos(topo.nodes);
      const info = (topo.labinfo ?? topo.lab ?? {}) as Record<string, unknown>;
      return {
        externalId: normalizarLabPath(path),
        name: texto(info.name) ?? nombreDesdeArchivo(info.filename ?? path),
        description: texto(info.description),
        provider: this.kind,
        nodeCount: nodos.length,
        runningNodes: nodos.filter((nodo) => nodo.status === "RUNNING").length,
        updatedAt: null,
        metadata: {
          id: texto(info.id),
          author: texto(info.author),
          version: texto(info.version),
          filename: texto(info.filename),
        },
        nodes: nodos,
      };
    });
  }

  async listNodes(path: string): Promise<VirtualNode[]> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.listNodes(path);
      const topo = await this.topologia(path);
      return this.mapNodos(topo.nodes);
    });
  }

  private mapNodos(valor: unknown): VirtualNode[] {
    const servidor = this.http.hostname;
    return mapaDeObjetos(valor).map(([clave, nodo]) => this.mapNodo(clave, nodo, servidor));
  }

  private mapNodo(clave: string, nodo: Record<string, unknown>, servidor: string): VirtualNode {
    const hostExplicito = texto(nodo.console_host) ?? texto(nodo.host);
    const host = hostExplicito && !esHostLocal(hostExplicito) ? hostExplicito : servidor;
    const puerto = puertoDeConsola(nodo);
    const protocolo = protocoloDeConsola(nodo);

    const interfaces: VirtualNodeInterface[] = [];
    for (const [indice, valor] of mapaDeObjetos(nodo.ethernets ?? nodo.interfaces)) {
      interfaces.push({
        name: texto(valor.name) ?? `if${indice}`,
        networkId: numero(valor.network_id),
      });
    }

    return {
      externalId: texto(nodo.id) ?? clave,
      name: texto(nodo.name) ?? `nodo-${clave}`,
      type: texto(nodo.type) ?? "unknown",
      template: texto(nodo.template),
      image: texto(nodo.image),
      status: estadoDeNodo(nodo.status),
      statusCode: numero(nodo.status),
      console:
        puerto && protocolo !== "UNKNOWN"
          ? { protocol: protocolo, host, port: puerto }
          : null,
      interfaces,
      metadata: {
        console: texto(nodo.console),
        url: texto(nodo.url),
        uuid: texto(nodo.uuid),
        ram: numero(nodo.ram),
        cpu: numero(nodo.cpu),
      },
    };
  }

  async startNode(path: string, nodeId: string): Promise<void> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "start");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/start", {
        json: { id },
      });
      this.asegurarRespuesta(respuesta, "Encendido del nodo de PNetLab");
    });
  }

  async stopNode(path: string, nodeId: string): Promise<void> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "stop");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/stop", {
        json: { id },
      });
      this.asegurarRespuesta(respuesta, "Apagado del nodo de PNetLab");
    });
  }

  async restartNode(path: string, nodeId: string): Promise<void> {
    idDeNodo(nodeId);
    await this.stopNode(path, nodeId);
    await this.startNode(path, nodeId);
  }

  async wipeNode(path: string, nodeId: string): Promise<void> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "wipe");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/wipe", {
        json: { id },
      });
      this.asegurarRespuesta(respuesta, "Wipe del nodo de PNetLab");
    });
  }

  async getNodeConfig(path: string, nodeId: string): Promise<string> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.getNodeConfig(path, nodeId);
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion(
        "GET",
        `/api/labs/session/configs?id=${encodeURIComponent(String(id))}`,
      );
      const datos = this.asegurarRespuesta(respuesta, "Configuración de arranque de PNetLab");
      if (typeof datos === "string") return datos;
      if (datos && typeof datos === "object") {
        const registro = datos as Record<string, unknown>;
        const contenido = registro.data ?? registro.config ?? registro.content;
        if (typeof contenido === "string") return contenido;
        return JSON.stringify(datos, null, 2);
      }
      return "";
    });
  }

  async pushNodeConfig(path: string, nodeId: string, config: string): Promise<void> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.pushNodeConfig(path, nodeId, config);
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/configs/edit", {
        json: { id, data: config },
      });
      this.asegurarRespuesta(respuesta, "Guardado de configuración de arranque en PNetLab");
    });
  }

  async exportNodeConfig(path: string, nodeId: string): Promise<void> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "export");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/export", {
        json: { id },
      });
      this.asegurarRespuesta(respuesta, "Exportación de configuración de PNetLab");
    });
  }

  async createLab(input: CreateVirtualLabInput): Promise<VirtualLabSummary> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.createLab(input);

      const carpeta = (input.folder ?? "/").trim() || "/";
      const externo = normalizarLabPath(`${carpeta.replace(/\/+$/, "")}/${input.name}`);

      const respuesta = await this.peticionSesion("POST", "/api/labs/session/factory/create", {
        json: {
          path: externo,
          name: input.name,
          version: "1",
          author: input.author ?? this.username ?? "",
          description: input.description ?? "",
          body: "",
        },
      });
      this.asegurarRespuesta(respuesta, "Creación del laboratorio en PNetLab");
      this.currentLab = externo;

      return {
        externalId: externo,
        name: input.name,
        description: input.description ?? null,
        provider: this.kind,
        nodeCount: 0,
        runningNodes: 0,
        updatedAt: new Date().toISOString(),
        metadata: { folder: carpeta },
      };
    });
  }

  async deleteLab(path: string): Promise<void> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.deleteLab(path);
        return;
      }

      const normalizada = normalizarLabPath(path);
      await this.asegurarLab(normalizada);

      const infoRespuesta = await this.peticionSesion("GET", "/api/auth");
      const info = (datosDeRespuesta<Record<string, unknown>>(infoRespuesta) ?? {}) as Record<string, unknown>;
      const sesionLab = info.lab;

      let destruido = false;
      if (sesionLab !== null && sesionLab !== undefined && String(sesionLab).trim() !== "") {
        const destruir = await this.peticionSesion("POST", "/api/labs/session/factory/destroy", {
          json: { lab_session: sesionLab },
        });
        destruido = respuestaEsCorrecta(destruir);
      }
      this.currentLab = null;

      const borrar = await this.http.request("DELETE", "/api/labs", {
        json: { path: normalizada },
      });
      if (respuestaEsCorrecta(borrar)) return;

      const borrarClasico = await this.http.request(
        "DELETE",
        `/api/labs${codificarRutaLab(normalizada)}`,
      );
      if (respuestaEsCorrecta(borrarClasico)) return;

      if (destruido) {
        throw new LabError(
          "PROVIDER",
          `PNetLab detuvo el laboratorio pero no pudo borrar el archivo '${normalizada}': ${mensajeDeRespuesta(borrar)}. ` +
            "Comprueba que el laboratorio no esté abierto en la interfaz web.",
        );
      }
      throw new LabError(
        "PROVIDER",
        `PNetLab no pudo borrar el laboratorio '${normalizada}': ${mensajeDeRespuesta(borrar)}`,
      );
    });
  }

  async console(path: string, nodeId: string): Promise<ConsoleTarget> {
    idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.getConsole(path, nodeId);

      const nodos = await this.listNodesInterno(path);
      const nodo = nodos.find((item) => item.externalId === nodeId);
      if (!nodo) {
        throw new LabError("NOT_FOUND", `No existe el nodo '${nodeId}' en el laboratorio.`);
      }
      if (!nodo.console) {
        throw new LabError(
          "UNSUPPORTED",
          `El nodo '${nodo.name}' no expone una consola Telnet/SSH accesible. Abre la consola desde la interfaz web de PNetLab.`,
        );
      }
      if (nodo.console.protocol !== "TELNET" && nodo.console.protocol !== "SSH") {
        throw new LabError(
          "UNSUPPORTED",
          `La consola del nodo '${nodo.name}' es de tipo ${nodo.console.protocol} y no se integra en la terminal web.`,
        );
      }
      return nodo.console;
    });
  }

  private async listNodesInterno(path: string): Promise<VirtualNode[]> {
    const topo = await this.topologia(path);
    return this.mapNodos(topo.nodes);
  }

  private candidatosSnapshots(): string[] {
    return [
      "/api/labs/session/snapshots",
      "/api/labs/session/nodes/snapshots",
      "/api/labs/session/node/snapshots",
      "/api/labs/session/snapshot",
      "/api/labs/session/nodes/snapshot",
    ];
  }

  async listSnapshots(path: string, nodeId?: string | null): Promise<VirtualSnapshot[]> {
    if (nodeId) idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return [];

      await this.asegurarLab(path);
      let ultimoMensaje = "";

      for (const ruta of this.candidatosSnapshots()) {
        try {
          const respuesta = await this.peticionSesion("GET", ruta);
          if (!respuestaEsCorrecta(respuesta)) {
            ultimoMensaje = mensajeDeRespuesta(respuesta);
            continue;
          }
          this.snapshotsDisponible = true;
          const datos = datosDeRespuesta(respuesta);
          const snapshots = this.normalizarSnapshots(datos, nodeId);
          if (snapshots.length > 0 || responsivenessVacia(datos)) return snapshots;
        } catch {
          continue;
        }
      }

      if (ultimoMensaje && /90001|401|412/.test(ultimoMensaje)) {
        throw new LabError("AUTH", `No se pudieron listar los snapshots de PNetLab: ${ultimoMensaje}`);
      }
      return [];
    });
  }

  private normalizarSnapshots(datos: unknown, nodeId?: string | null): VirtualSnapshot[] {
    const filas = Array.isArray(datos)
      ? datos
      : datos && typeof datos === "object"
        ? listaDeObjetos(
            (datos as Record<string, unknown>).snapshots ??
              (datos as Record<string, unknown>).items ??
              (datos as Record<string, unknown>).list ??
              datos,
          )
        : [];

    const resultado: VirtualSnapshot[] = [];
    for (let indice = 0; indice < filas.length; indice += 1) {
      const fila = filas[indice];
      const id = texto(fila.id) ?? texto(fila.snapshot_id) ?? texto(fila.name) ?? String(indice + 1);
      const node = texto(fila.node_id) ?? texto(fila.nodeId) ?? nodeId ?? null;
      if (nodeId && node && String(node) !== String(nodeId)) continue;
      const tamano = numero(fila.size) ?? numero(fila.size_bytes);
      resultado.push({
        externalId: id,
        name: texto(fila.name) ?? texto(fila.snapshot_name) ?? id,
        nodeExternalId: node,
        sizeBytes: tamano !== null ? String(tamano) : texto(fila.size_bytes),
        createdAt: milisegundosAFecha(fila.created_at ?? fila.createdAt ?? fila.date),
        metadata: { raw: fila as Record<string, unknown> },
      });
      if (resultado.length >= MAX_SNAPSHOTS()) break;
    }
    return resultado;
  }

  async createSnapshot(path: string, input: CreateVirtualSnapshotInput): Promise<VirtualSnapshot> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        throw new LabError("UNSUPPORTED", "PNetLab con API clásica no expone snapshots de nodos.");
      }
      await this.asegurarLab(path);
      const existentes = await this.listSnapshotsInterno(path, input.nodeExternalId);
      if (existentes.length >= MAX_SNAPSHOTS()) {
        throw new LabError(
          "CONFLICT",
          `El laboratorio alcanzó el límite de ${MAX_SNAPSHOTS()} snapshots. Elimina uno antes de crear otro.`,
        );
      }

      const nombre = input.name.trim();
      if (!nombre) throw new LabError("INVALID", "El snapshot necesita un nombre.");

      let ultimoMensaje = "";
      for (const ruta of this.candidatosSnapshots()) {
        try {
          const respuesta = await this.peticionSesion("POST", ruta, {
            json: {
              id: input.nodeExternalId ? idDeNodo(input.nodeExternalId) : undefined,
              node_id: input.nodeExternalId ?? undefined,
              name: nombre,
            },
          });
          if (!respuestaEsCorrecta(respuesta)) {
            ultimoMensaje = mensajeDeRespuesta(respuesta);
            continue;
          }
          this.snapshotsDisponible = true;
          return {
            externalId: nombre,
            name: nombre,
            nodeExternalId: input.nodeExternalId,
            sizeBytes: null,
            createdAt: new Date().toISOString(),
            metadata: {},
          };
        } catch (error) {
          ultimoMensaje = error instanceof Error ? error.message : String(error);
        }
      }

      throw new LabError(
        "UNSUPPORTED",
        `PNetLab no aceptó la creación del snapshot en este servidor/versión. ${ultimoMensaje ? `Detalle: ${ultimoMensaje}` : "La API de snapshots no está verificada en esta versión."}`,
      );
    });
  }

  private async listSnapshotsInterno(path: string, nodeId?: string | null): Promise<VirtualSnapshot[]> {
    for (const ruta of this.candidatosSnapshots()) {
      try {
        const respuesta = await this.peticionSesion("GET", ruta);
        if (!respuestaEsCorrecta(respuesta)) continue;
        this.snapshotsDisponible = true;
        const datos = datosDeRespuesta(respuesta);
        return this.normalizarSnapshots(datos, nodeId);
      } catch {
        continue;
      }
    }
    return [];
  }

  async restoreSnapshot(path: string, snapshotId: string, nodeId?: string | null): Promise<void> {
    if (nodeId) idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        throw new LabError("UNSUPPORTED", "PNetLab con API clásica no expone snapshots de nodos.");
      }
      await this.asegurarLab(path);

      const candidatos: Array<{ ruta: string; json: Record<string, unknown> }> = [
        {
          ruta: "/api/labs/session/snapshots/restore",
          json: { id: snapshotId, node_id: nodeId ?? undefined },
        },
        {
          ruta: "/api/labs/session/nodes/snapshot/restore",
          json: { id: snapshotId, node_id: nodeId ?? undefined },
        },
        {
          ruta: "/api/labs/session/nodes/snapshots/restore",
          json: { id: snapshotId, node_id: nodeId ?? undefined },
        },
      ];

      let ultimoMensaje = "";
      for (const candidato of candidatos) {
        try {
          const respuesta = await this.peticionSesion("POST", candidato.ruta, { json: candidato.json });
          if (respuestaEsCorrecta(respuesta)) return;
          ultimoMensaje = mensajeDeRespuesta(respuesta);
        } catch (error) {
          ultimoMensaje = error instanceof Error ? error.message : String(error);
        }
      }
      throw new LabError(
        "UNSUPPORTED",
        `PNetLab no aceptó la restauración del snapshot. ${ultimoMensaje ? `Detalle: ${ultimoMensaje}` : ""}`,
      );
    });
  }

  async deleteSnapshot(path: string, snapshotId: string): Promise<void> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        throw new LabError("UNSUPPORTED", "PNetLab con API clásica no expone snapshots de nodos.");
      }
      await this.asegurarLab(path);

      const intentos: Array<() => Promise<import("./LabHttpClient").LabHttpResponse>> = [
        () => this.peticionSesion("DELETE", `/api/labs/session/snapshots/${encodeURIComponent(snapshotId)}`),
        () => this.peticionSesion("POST", "/api/labs/session/snapshots/delete", { json: { id: snapshotId } }),
        () => this.peticionSesion("POST", "/api/labs/session/nodes/snapshot/delete", { json: { id: snapshotId } }),
      ];

      let ultimoMensaje = "";
      for (const intento of intentos) {
        try {
          const respuesta = await intento();
          if (respuestaEsCorrecta(respuesta)) return;
          ultimoMensaje = mensajeDeRespuesta(respuesta);
        } catch (error) {
          ultimoMensaje = error instanceof Error ? error.message : String(error);
        }
      }
      throw new LabError(
        "UNSUPPORTED",
        `PNetLab no aceptó el borrado del snapshot. ${ultimoMensaje ? `Detalle: ${ultimoMensaje}` : ""}`,
      );
    });
  }

  async listBootConfigs(path: string): Promise<VirtualBootConfig[]> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.listBootConfigs(path);

      await this.asegurarLab(path);
      const candidatos = [
        "/api/labs/session/configs/list",
        "/api/labs/session/configs",
        "/api/labs/session/boot/configs",
      ];

      for (const ruta of candidatos) {
        try {
          const respuesta = await this.peticionSesion("GET", ruta);
          if (!respuestaEsCorrecta(respuesta)) continue;
          const datos = datosDeRespuesta(respuesta);
          const configs = this.normalizarBootConfigs(datos);
          if (configs.length > 0) return configs;
        } catch {
          continue;
        }
      }
      return [];
    });
  }

  private normalizarBootConfigs(datos: unknown): VirtualBootConfig[] {
    const filas = Array.isArray(datos)
      ? datos
      : datos && typeof datos === "object"
        ? listaDeObjetos(
            (datos as Record<string, unknown>).configs ??
              (datos as Record<string, unknown>).configsets ??
              (datos as Record<string, unknown>).items ??
              datos,
          )
        : [];

    const resultado: VirtualBootConfig[] = [];
    for (let indice = 0; indice < filas.length; indice += 1) {
      const fila = filas[indice];
      const id = texto(fila.id) ?? texto(fila.cfsid) ?? texto(fila.name);
      if (!id) continue;
      const nombre = texto(fila.name) ?? id;
      resultado.push({
        externalId: id,
        name: nombre,
        isDefault:
          Boolean(fila.default ?? fila.isDefault ?? fila.is_default) ||
          nombre.toLowerCase() === "default",
        metadata: { raw: fila as Record<string, unknown>, indice },
      });
    }
    return resultado;
  }

  async selectBootConfig(path: string, configId: string): Promise<void> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.selectBootConfig(path, configId);
        return;
      }
      await this.asegurarLab(path);
      const candidatos = [
        "/api/labs/session/configs/select",
        "/api/labs/session/boot/config",
        "/api/labs/session/configs",
      ];
      let ultimoMensaje = "";
      for (const ruta of candidatos) {
        try {
          const respuesta = await this.peticionSesion("POST", ruta, {
            json: { id: configId, cfsid: configId },
          });
          if (respuestaEsCorrecta(respuesta)) return;
          ultimoMensaje = mensajeDeRespuesta(respuesta);
        } catch (error) {
          ultimoMensaje = error instanceof Error ? error.message : String(error);
        }
      }
      throw new LabError(
        "UNSUPPORTED",
        `PNetLab no aceptó la selección de la configuración de arranque. ${ultimoMensaje ? `Detalle: ${ultimoMensaje}` : ""}`,
      );
    });
  }

  // --- Edición de topología y gestor de archivos (PNetLab, modo sesión) ----

  private exigirSesion(accion: string): void {
    if (this.mode !== "session") {
      throw new LabError(
        "UNSUPPORTED",
        `${accion} solo está disponible en PNetLab con la API de sesión. Este servidor usa la API clásica compatible con EVE-NG.`,
      );
    }
  }

  async listarPlantillas(): Promise<VirtualNodeTemplate[]> {
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Listar las plantillas de nodos");
      const respuesta = await this.peticionSesion("GET", "/api/list/templates/");
      const datos = this.asegurarRespuesta(respuesta, "Plantillas de PNetLab");
      if (!datos || typeof datos !== "object" || Array.isArray(datos)) return [];
      return Object.entries(datos as Record<string, unknown>)
        .filter(([, valor]) => !String(valor ?? "").trim().toLowerCase().endsWith(".missing"))
        .map(([template, valor]) => ({ template, name: texto(valor) ?? template }))
        .sort((a, b) => a.template.localeCompare(b.template));
    });
  }

  async opcionesPlantilla(template: string): Promise<Record<string, unknown>> {
    const clave = String(template ?? "").trim();
    if (!clave) {
      throw new LabError("INVALID", "Indica la plantilla (la clave que devuelve el listado de plantillas).");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Consultar las opciones de una plantilla");
      const respuesta = await this.peticionSesion(
        "GET",
        `/api/list/templates/${encodeURIComponent(clave)}`,
      );
      const datos = this.asegurarRespuesta(respuesta, `Opciones de la plantilla '${clave}'`);
      const opciones =
        datos && typeof datos === "object" && !Array.isArray(datos)
          ? (datos as Record<string, unknown>).options
          : null;
      const aplanadas: Record<string, unknown> = {};
      for (const [nombre, valor] of Object.entries(
        opciones && typeof opciones === "object" ? (opciones as Record<string, unknown>) : {},
      )) {
        aplanadas[nombre] =
          valor && typeof valor === "object" && !Array.isArray(valor) && "value" in valor
            ? (valor as Record<string, unknown>).value
            : valor;
      }
      return aplanadas;
    });
  }

  async anadirNodo(path: string, input: AddVirtualNodeInput): Promise<VirtualNodeAdded> {
    const plantilla = String(input.template ?? "").trim();
    if (!plantilla) throw new LabError("INVALID", "Indica la plantilla del nodo ('template').");
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Añadir nodos");
      await this.asegurarLab(path);

      const tipo = (texto(input.nodeType) ?? "iol").toLowerCase();
      const cuerpo: Record<string, unknown> = {
        type: tipo,
        template: plantilla,
        name: texto(input.name) ?? plantilla.toUpperCase(),
        icon: texto(input.icon) ?? "Router.png",
        ram: numero(input.ram) ?? 1024,
        cpu: numero(input.cpu) ?? 1,
        cpulimit: 1,
        ethernet: numero(input.ethernet) ?? 1,
        serial: numero(input.serial) ?? 0,
        config: "1",
        config_script: "embedded",
        delay: numero(input.delay) ?? 0,
        left: String(numero(input.left) ?? 100),
        top: String(numero(input.top) ?? 200),
      };
      if (tipo === "iol") cuerpo.nvram = numero(input.nvram) ?? 1024;
      const imagen = texto(input.image);
      if (imagen) cuerpo.image = imagen;

      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/add", {
        json: cuerpo,
        // `nodes/add` no es idempotente: repetirlo puede crear nodos duplicados.
        retry: false,
      });
      const datos = this.asegurarRespuesta(respuesta, "Alta de nodo en PNetLab");
      const contenedor =
        datos && typeof datos === "object" && !Array.isArray(datos)
          ? (datos as Record<string, unknown>)
          : {};
      const anidado = contenedor.update;
      const fuente =
        contenedor.nodes ??
        (anidado && typeof anidado === "object" && !Array.isArray(anidado)
          ? (anidado as Record<string, unknown>).nodes
          : undefined);

      const entradas = mapaDeObjetos(fuente).filter(([, nodo]) => {
        const id = numero(nodo.id);
        return id !== null && Number.isInteger(id) && id > 0;
      });
      if (entradas.length === 0) {
        throw new LabError(
          "OPERATION_FAILED",
          "PNetLab aceptó 'nodes/add' pero no devolvió el nodo nuevo (respuesta sin 'nodes' con id). " +
            "Revisa la topología con lab_nodes_list antes de reintentar para no duplicar el nodo.",
        );
      }

      let elegido = entradas[0];
      for (const entrada of entradas) {
        if ((numero(entrada[1].id) ?? 0) > (numero(elegido[1].id) ?? 0)) elegido = entrada;
      }
      const nodo = elegido[1];
      const interfaces: Record<string, string> = {};
      for (const [indice, valor] of mapaDeObjetos(nodo.ethernets ?? nodo.interfaces)) {
        interfaces[indice] = texto(valor.name) ?? `if${indice}`;
      }
      return {
        id: String(numero(nodo.id) ?? elegido[0]),
        name: texto(nodo.name) ?? `nodo-${elegido[0]}`,
        template: texto(nodo.template),
        type: texto(nodo.type) ?? "unknown",
        consolePort: numero(nodo.port ?? nodo.console_port),
        interfaces,
      };
    });
  }

  async eliminarNodo(path: string, nodeId: string): Promise<void> {
    const id = idDeNodo(nodeId);
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Eliminar nodos");
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/delete", {
        json: { id },
      });
      this.asegurarRespuesta(respuesta, "Borrado del nodo en PNetLab");
    });
  }

  async conectarNodos(path: string, input: VirtualLinkInput): Promise<void> {
    const srcIf = indiceInterfazIol(input.sourceInterface);
    const destIf = indiceInterfazIol(input.targetInterface);
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Conectar nodos");
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/networks/p2p", {
        json: {
          name: "",
          src_id: idDeNodo(input.sourceNodeId),
          src_if: srcIf,
          dest_id: idDeNodo(input.targetNodeId),
          dest_if: destIf,
        },
      });
      this.asegurarRespuesta(respuesta, "Creación del enlace en PNetLab");
    });
  }

  async desconectarNodo(path: string, nodeId: string, iface: string | number): Promise<void> {
    const id = idDeNodo(nodeId);
    const indice = indiceInterfazIol(iface);
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Desconectar interfaces");
      const topo = await this.topologia(path);
      const entrada = mapaDeObjetos(topo.nodes).find(
        ([clave, nodo]) => String(nodo.id ?? clave) === String(id),
      );
      if (!entrada) {
        throw new LabError("NOT_FOUND", `No existe el nodo '${id}' en el laboratorio.`);
      }
      const ethernets = mapaDeObjetos(entrada[1].ethernets ?? entrada[1].interfaces);
      const puerto = ethernets.find(([clave]) => clave === String(indice));
      const red = numero(puerto?.[1]?.network_id);
      if (!puerto || !red) {
        throw new LabError(
          "INVALID",
          `La interfaz '${indice}' del nodo '${id}' no está conectada a ninguna red. Revisa la topología antes de desconectar.`,
        );
      }
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/networks/delete", {
        json: { id: red },
      });
      this.asegurarRespuesta(respuesta, "Borrado del enlace en PNetLab");
    });
  }

  private async labsEnEjecucion(): Promise<VirtualRunningLab[]> {
    // El panel admin de Laravel exige CSRF: sin X-XSRF-TOKEN responde 419
    // "Page Expired" con una página HTML (que nunca debe llegar al usuario).
    const cabeceras: Record<string, string> = { "X-Requested-With": "XMLHttpRequest" };
    const tokenCsrf = this.http.tokenCsrf();
    if (tokenCsrf) cabeceras["X-XSRF-TOKEN"] = tokenCsrf;

    const respuesta = await this.peticionSesion(
      "POST",
      "/store/public/admin/lab_sessions/filter",
      {
        json: {
          data: { page_number: 1, page_quantity: 500, page_total: 0, flag_filter_change: 1 },
        },
        headers: cabeceras,
      },
    );

    if (!respuestaEsCorrecta(respuesta)) {
      if (respuesta.status === 419 || /page expired/i.test(respuesta.text)) {
        throw new LabError(
          "AUTH",
          "PNetLab rechazó el listado de sesiones con 'Page Expired' (419): la petición exige un " +
            "token CSRF válido. Vuelve a iniciar sesión con la cuenta de API (y ciérrala en la " +
            "interfaz web si comparte usuario) antes de reintentar.",
        );
      }
      throw new LabError(
        "PROVIDER",
        `PNetLab no devolvió las sesiones en ejecución (HTTP ${respuesta.status || "sin código"}).`,
      );
    }

    const datos = datosDeRespuesta<unknown>(respuesta);
    const contenedor =
      datos && typeof datos === "object" && !Array.isArray(datos)
        ? (datos as Record<string, unknown>)
        : {};
    const filas = listaDeObjetos(
      contenedor.data_table ?? contenedor.rows ?? contenedor,
    );
    return filas.map((fila) => ({
      sessionId: texto(fila.lab_session_id),
      labPath: texto(fila.lab_session_path) ?? "",
      labId: texto(fila.lab_session_lid),
      pod: texto(fila.lab_session_pod),
      runningNodes: numero(fila.lab_session_running),
      metadata: fila,
    }));
  }

  async listarLabsEnEjecucion(): Promise<VirtualRunningLab[]> {
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Listar laboratorios en ejecución");
      return this.labsEnEjecucion();
    });
  }

  async pararLab(path: string): Promise<{ labPath: string; stoppedSessions: string[] }> {
    const normalizada = normalizarLabPath(path);
    const sinBarra = sinBarraInicial(normalizada);
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Parar laboratorios");
      const coincide = (ruta: string): boolean => {
        if (!ruta) return false;
        if (ruta === normalizada || ruta === sinBarra) return true;
        try {
          return normalizarLabPath(ruta) === normalizada;
        } catch {
          return false;
        }
      };
      const sesiones = (await this.labsEnEjecucion()).filter((sesion) =>
        coincide(sesion.labPath),
      );
      const detenidas: string[] = [];
      for (const sesion of sesiones) {
        if (!sesion.sessionId) continue;
        try {
          await this.peticionSesion("POST", "/api/labs/session/factory/stopNodes", {
            json: { lab_session: sesion.sessionId },
          });
        } catch {
          // La sesión pudo cerrarse por su cuenta; se intenta destruir igualmente.
        }
        try {
          await this.peticionSesion("POST", "/api/labs/session/factory/destroy", {
            json: { lab_session: sesion.sessionId },
          });
        } catch {
          // Si ya no existe, no hay nada más que detener.
        }
        detenidas.push(sesion.sessionId);
      }
      this.currentLab = null;
      return { labPath: normalizada, stoppedSessions: detenidas };
    });
  }

  async crearCarpeta(path: string, name: string): Promise<void> {
    const carpeta = String(path ?? "").trim() || "/";
    if (!carpeta.startsWith("/") || carpeta.includes("..") || carpeta.includes("\\")) {
      throw new LabError("INVALID", "La carpeta padre no es válida: debe empezar por '/' y no llevar '..'.");
    }
    const nombre = String(name ?? "").trim();
    if (!nombre || nombre === "." || nombre === ".." || /[\\/]/.test(nombre)) {
      throw new LabError("INVALID", "El nombre de la carpeta debe tener 1-80 caracteres y no puede llevar barras.");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Crear carpetas");
      const respuesta = await this.peticionSesion("POST", "/api/folders/add", {
        json: { path: carpeta, name: nombre },
      });
      this.asegurarRespuesta(respuesta, "Creación de la carpeta en PNetLab");
    });
  }

  async eliminarCarpeta(path: string): Promise<void> {
    const carpeta = String(path ?? "").trim().replace(/\/+$/, "");
    if (!carpeta.startsWith("/") || carpeta === "" || carpeta.includes("..") || carpeta.includes("\\")) {
      throw new LabError("INVALID", "La carpeta no es válida: no se permite la raíz ni rutas con '..'.");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Eliminar carpetas");
      const respuesta = await this.peticionSesion("POST", "/api/folders/delete", {
        json: { path: carpeta },
      });
      this.asegurarRespuesta(respuesta, "Borrado de la carpeta en PNetLab");
      if (this.currentLab && (this.currentLab === `${carpeta}.unl` || this.currentLab.startsWith(`${carpeta}/`))) {
        this.currentLab = null;
      }
    });
  }

  async clonarLab(path: string, name: string): Promise<void> {
    const origen = normalizarLabPath(path);
    const nombre = String(name ?? "").trim();
    if (!nombre || nombre === "." || nombre === ".." || /[\\/]/.test(nombre)) {
      throw new LabError("INVALID", "Indica un nombre nuevo válido (sin barras ni '..').");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Clonar laboratorios");
      const respuesta = await this.peticionSesion("POST", "/api/labs", {
        json: { source: origen, name: nombre },
      });
      this.asegurarRespuesta(respuesta, "Clonado del laboratorio en PNetLab");
      if (this.currentLab === origen) this.currentLab = null;
    });
  }

  async moverLab(path: string, folder: string): Promise<void> {
    const origen = normalizarLabPath(path);
    const destino = (String(folder ?? "/").trim() || "/").replace(/\/+$/, "") || "/";
    if (!destino.startsWith("/") || destino.includes("..") || destino.includes("\\")) {
      throw new LabError("INVALID", "La carpeta destino no es válida.");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Mover laboratorios");
      const respuesta = await this.peticionSesion("POST", "/api/labs/move", {
        json: { path: origen, new_path: destino },
      });
      this.asegurarRespuesta(respuesta, "Movimiento del laboratorio en PNetLab");
      if (this.currentLab === origen) this.currentLab = null;
    });
  }

  async renombrarLab(path: string, newName: string): Promise<void> {
    const origen = normalizarLabPath(path);
    const nombre = String(newName ?? "").trim();
    if (!nombre || nombre === "." || nombre === ".." || /[\\/]/.test(nombre)) {
      throw new LabError("INVALID", "Indica un nombre nuevo válido (sin barras ni '..').");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Renombrar laboratorios");
      const respuesta = await this.peticionSesion("POST", "/api/labs/edit", {
        json: { path: origen, data: { name: nombre } },
      });
      this.asegurarRespuesta(respuesta, "Renombrado del laboratorio en PNetLab");
      if (this.currentLab === origen) this.currentLab = null;
    });
  }

  async descargarLab(path: string): Promise<VirtualLabBackup> {
    const normalizada = normalizarLabPath(path);
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Descargar copias de laboratorio");
      const corte = normalizada.lastIndexOf("/");
      const carpeta = corte <= 0 ? "/" : normalizada.slice(0, corte);
      const respuesta = await this.peticionSesion("POST", "/api/export", {
        json: { "0": normalizada, path: carpeta },
      });
      const datos = this.asegurarRespuesta(respuesta, "Exportación del laboratorio");
      const destino =
        typeof datos === "string"
          ? datos
          : datos && typeof datos === "object"
            ? texto((datos as Record<string, unknown>).data) ??
              texto((datos as Record<string, unknown>).path)
            : null;
      if (!destino) {
        throw new LabError("PROVIDER", "PNetLab no devolvió la ruta del .zip exportado.");
      }
      const rutaZip = destino.startsWith("/") ? destino : `/${destino}`;
      const descarga = await this.http.request("GET", codificarRutaLab(rutaZip));
      if (!respuestaEsCorrecta(descarga) || descarga.raw.length === 0) {
        throw new LabError(
          "PROVIDER",
          `PNetLab no entregó el .zip exportado: ${mensajeDeRespuesta(descarga)}`,
        );
      }
      const nombre = rutaZip.split("/").pop() || "laboratorio.zip";
      return { filename: nombre, bytes: descarga.raw };
    });
  }

  async subirLab(bytes: Buffer, folder: string, filename: string): Promise<void> {
    const carpeta = (String(folder ?? "/").trim() || "/").replace(/\/+$/, "") || "/";
    if (!carpeta.startsWith("/") || carpeta.includes("..") || carpeta.includes("\\")) {
      throw new LabError("INVALID", "La carpeta destino no es válida.");
    }
    if (!bytes || bytes.length === 0) {
      throw new LabError("INVALID", "El .zip del laboratorio está vacío.");
    }
    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Importar copias de laboratorio");
      const respuesta = await this.peticionSesion("POST", "/api/import", {
        multipart: {
          fields: { path: carpeta },
          files: [
            {
              field: "file",
              filename: filename || "import.zip",
              contentType: "application/zip",
              data: bytes,
            },
          ],
        },
      });
      this.asegurarRespuesta(respuesta, "Importación del laboratorio");
    });
  }

  // --- Consola Guacamole (WebSocket) ---------------------------------------

  private async enlaceConsola(nodeId: string): Promise<{ wsUrl: string }> {
    const respuesta = await this.peticionSesion(
      "GET",
      `/api/labs/session/console_guac_link?node_id=${encodeURIComponent(nodeId)}`,
    );
    const datos = this.asegurarRespuesta(respuesta, "Enlace de consola de PNetLab");
    let enlace = "";
    if (typeof datos === "string") {
      enlace = datos;
    } else if (datos && typeof datos === "object") {
      const registro = datos as Record<string, unknown>;
      enlace = texto(registro.link) ?? texto(registro.url) ?? texto(registro.data) ?? "";
    }
    if (!enlace) enlace = respuesta.text.trim().replace(/^"|"$/g, "");
    const partes = decodificarEnlaceConsola(enlace);
    const esquema = this.http.origen.startsWith("https") ? "wss" : "ws";
    const params = new URLSearchParams({
      token: partes.token,
      GUAC_DATA_SOURCE: partes.dataSource,
      GUAC_ID: partes.guacId,
      GUAC_TYPE: partes.type,
      GUAC_WIDTH: "1024",
      GUAC_HEIGHT: "768",
      GUAC_DPI: "96",
      GUAC_TIMEZONE: "UTC",
      GUAC_AUDIO: "audio/L16",
      GUAC_IMAGE: "image/png",
    });
    return {
      wsUrl: `${esquema}://${this.http.hostConPuerto}/html5/websocket-tunnel?${params.toString()}`,
    };
  }

  private async abrirTunelGuacamole(nodeId: string): Promise<WebSocket> {
    const { wsUrl } = await this.enlaceConsola(nodeId);
    const cabeceras: Record<string, string> = { "User-Agent": "PacketToolsLabs/1.0" };
    const cookie = this.http.cookieHeader();
    if (cookie) cabeceras.Cookie = cookie;

    return new Promise<WebSocket>((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl, ["guacamole"], {
          headers: cabeceras,
          rejectUnauthorized: this.http.tlsVerify,
          handshakeTimeout: Math.min(this.http.timeoutMs, 20_000),
          maxPayload: 16 * 1024 * 1024,
          perMessageDeflate: false,
        });
      } catch (error) {
        reject(
          new LabError(
            "PROVIDER",
            `No se pudo abrir la consola Guacamole del nodo '${nodeId}': ${mensajeDeError(error)}`,
          ),
        );
        return;
      }
      const temporizador = setTimeout(() => {
        ws.terminate();
        reject(
          new LabError(
            "TIMEOUT",
            `La consola Guacamole del nodo '${nodeId}' no abrió el túnel a tiempo.`,
          ),
        );
      }, Math.min(this.http.timeoutMs, 20_000));
      ws.once("open", () => {
        clearTimeout(temporizador);
        resolve(ws);
      });
      ws.once("error", (error) => {
        clearTimeout(temporizador);
        reject(
          new LabError(
            "PROVIDER",
            `No se pudo abrir la consola Guacamole del nodo '${nodeId}': ${mensajeDeError(error)}`,
          ),
        );
      });
    });
  }

  private bombearSync(ws: WebSocket): { detener: () => void } {
    const alRecibir = (datos: WebSocket.RawData): void => {
      for (const parte of datos.toString().split(";")) {
        if (!parte.startsWith("4.sync,")) continue;
        try {
          ws.send(`${parte};`);
        } catch {
          // El túnel ya se cerró; el cliente lo detecta al escribir.
        }
      }
    };
    ws.on("message", alRecibir);
    return {
      detener: () => {
        ws.off("message", alRecibir);
      },
    };
  }

  private async escribirLineas(
    ws: WebSocket,
    lineas: string[],
    esperaEntreLineas = 700,
  ): Promise<void> {
    const pulsar = (codigo: number): void => {
      if (ws.readyState !== WebSocket.OPEN) {
        throw new LabError("PROVIDER", "La consola Guacamole se cerró antes de terminar.");
      }
      ws.send(instruccionGuacamole("key", codigo, 1));
      ws.send(instruccionGuacamole("key", codigo, 0));
    };
    for (const linea of lineas) {
      for (const caracter of linea) {
        pulsar(caracter.codePointAt(0) ?? 0);
        await esperarMilisegundos(20);
      }
      pulsar(KEYSYM_ENTER);
      await esperarMilisegundos(esperaEntreLineas);
    }
  }

  async enviarConsolaGuacamole(
    path: string,
    nodeId: string,
    commands: string[],
  ): Promise<VirtualConsoleSendResult> {
    const lineas = (commands ?? [])
      .map((comando) => String(comando ?? ""))
      .filter((linea) => linea.trim().length > 0);
    if (lineas.length === 0) {
      throw new LabError("INVALID", "Indica al menos un comando para la consola.");
    }
    idDeNodo(nodeId);

    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Operar consolas Guacamole");
      await this.asegurarLab(path);

      const intentos = 3;
      let ultimo = "";
      for (let intento = 1; intento <= intentos; intento += 1) {
        let ws: WebSocket | null = null;
        let bombeo: { detener: () => void } | null = null;
        let cerrada = false;
        try {
          ws = await this.abrirTunelGuacamole(nodeId);
          ws.on("close", () => {
            cerrada = true;
          });
          bombeo = this.bombearSync(ws);
          await esperarMilisegundos(2_500);
          comprobarConsolaAbierta(cerrada, nodeId);
          await this.escribirLineas(ws, lineas);
          comprobarConsolaAbierta(cerrada, nodeId);
          await esperarMilisegundos(1_500);
          comprobarConsolaAbierta(cerrada, nodeId);
          return { linesSent: lineas.length, attempts: intento };
        } catch (error) {
          ultimo = mensajeDeError(error);
          if (intento < intentos) await esperarMilisegundos(8_000);
        } finally {
          bombeo?.detener();
          cerrarWebSocket(ws);
        }
      }
      throw new LabError(
        "PROVIDER",
        `La consola del nodo '${nodeId}' no quedó disponible tras ${intentos} intentos. ` +
          "Una consola PNetLab admite un único cliente: cierra la pestaña de consola del navegador o recarga el nodo. " +
          `Último error: ${ultimo || "sin detalle"}`,
      );
    });
  }

  async leerConsolaGuacamole(
    path: string,
    nodeId: string,
    commands: string[],
  ): Promise<VirtualConsoleReadResult> {
    const lineas = (commands ?? [])
      .map((comando) => String(comando ?? ""))
      .filter((linea) => linea.trim().length > 0);
    idDeNodo(nodeId);

    return this.serializar(async () => {
      await this.ensureSession();
      this.exigirSesion("Leer consolas Guacamole");
      await this.asegurarLab(path);

      const pantalla = new PantallaGuacamole(1024, 768);
      let ws: WebSocket | null = null;
      let alRecibir: ((datos: WebSocket.RawData) => void) | null = null;
      let resto = "";

      try {
        ws = await this.abrirTunelGuacamole(nodeId);
        const tunel = ws;
        alRecibir = (datos: WebSocket.RawData): void => {
          const { instrucciones, resto: pendiente } = parsearInstruccionesGuacamole(
            resto + datos.toString(),
          );
          resto = pendiente;
          for (const instruccion of instrucciones) {
            if (instruccion[0] === "sync") {
              try {
                tunel.send(instruccionGuacamole(...instruccion));
              } catch {
                // El túnel se cerró; la lectura devuelve lo dibujado hasta ahora.
              }
              continue;
            }
            pantalla.aplicar(instruccion);
          }
        };
        tunel.on("message", alRecibir);

        await esperarMilisegundos(2_500);
        if (lineas.length > 0) {
          for (const linea of lineas) await this.escribirLineas(tunel, [linea]);
        } else {
          await this.escribirLineas(tunel, [""]);
        }
        await esperarMilisegundos(3_000);
      } finally {
        if (ws && alRecibir) ws.off("message", alRecibir);
        cerrarWebSocket(ws);
      }

      const png = pantalla.aPng();
      if (!png) {
        return {
          png: null,
          message:
            "La consola Guacamole se abrió pero no se pudo reconstruir la pantalla como PNG " +
            "(no llegaron teselas de dibujo o el renderizador no está disponible en este servidor). " +
            "Abre la consola en la interfaz web para verla; la escritura con lab_console_send sigue funcionando.",
        };
      }
      return {
        png,
        message:
          "PNG de la consola capturado y guardado en el servidor. Es una imagen de pantalla: " +
          "este canal no la entrega al modelo. El opcode 'copy' (scroll) no se reconstruye, " +
          "así que con mucho desplazamiento la imagen puede quedar desfasada; verifica por texto " +
          "con lab_console_send + lab_node_config_export.",
      };
    });
  }
}

function responsivenessVacia(datos: unknown): boolean {
  if (datos === null || datos === undefined) return true;
  if (Array.isArray(datos)) return datos.length === 0;
  if (typeof datos === "object") {
    return Object.keys(datos as Record<string, unknown>).length === 0;
  }
  return false;
}

function esHostLocal(host: string | null): boolean {
  if (!host) return true;
  const limpio = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    limpio === "localhost" ||
    limpio === "127.0.0.1" ||
    limpio === "0.0.0.0" ||
    limpio === "::1" ||
    limpio === "::"
  );
}

// --- Guacamole y utilidades de topología ----------------------------------

/** X11 keysym de Return (Enter) para el protocolo Guacamole. */
export const KEYSYM_ENTER = 65293;

/**
 * Índice de interfaz que espera PNetLab en `nodes/add` y `networks/p2p`.
 * IOL agrupa las interfaces de cuatro en cuatro y las indexa `grupo + puerto * 16`:
 * `e0/0`->0, `e0/1`->16, `e0/2`->32, `e0/3`->48, `e1/0`->1...
 */
export function indiceInterfazIol(port: string | number): number {
  if (typeof port === "number") {
    if (Number.isInteger(port) && port >= 0) return port;
    throw new LabError("INVALID", `Índice de interfaz no válido: ${port}.`);
  }
  const crudo = String(port ?? "")
    .trim()
    .toLowerCase()
    .replace(/^ethernet/, "")
    .replace(/^e/, "")
    .trim();
  if (!crudo) {
    throw new LabError("INVALID", "Indica la interfaz (por ejemplo 'e0/1' o su índice 16).");
  }
  const partes = crudo.split("/");
  if (partes.length === 2) {
    const grupo = Number(partes[0]);
    const puerto = Number(partes[1]);
    if (!Number.isInteger(grupo) || !Number.isInteger(puerto) || grupo < 0 || puerto < 0) {
      throw new LabError("INVALID", `Interfaz IOL no válida: '${port}'. Usa el formato e0/1.`);
    }
    return puerto * 16 + grupo;
  }
  const directo = Number(crudo);
  if (!Number.isInteger(directo) || directo < 0) {
    throw new LabError("INVALID", `Interfaz no válida: '${port}'. Usa 'e0/1' o un índice numérico.`);
  }
  return directo;
}

/** Construye una instrucción Guacamole `LEN.VALUE,LEN.VALUE;` con longitudes en bytes. */
export function instruccionGuacamole(...elementos: Array<string | number>): string {
  return `${elementos
    .map((elemento) => {
      const valor = String(elemento);
      return `${Buffer.byteLength(valor, "utf8")}.${valor}`;
    })
    .join(",")};`;
}

/** Parser incremental del protocolo Guacamole: devuelve instrucciones completas y el resto. */
export function parsearInstruccionesGuacamole(buffer: string): {
  instrucciones: string[][];
  resto: string;
} {
  const instrucciones: string[][] = [];
  let i = 0;
  const total = buffer.length;
  while (i < total) {
    const inicio = i;
    const elementos: string[] = [];
    let completo = true;
    while (true) {
      const punto = buffer.indexOf(".", i);
      if (punto === -1) {
        completo = false;
        break;
      }
      const longitud = Number(buffer.slice(i, punto));
      if (!Number.isInteger(longitud) || longitud < 0) {
        completo = false;
        break;
      }
      const desde = punto + 1;
      const hasta = desde + longitud;
      if (hasta > total) {
        completo = false;
        break;
      }
      elementos.push(buffer.slice(desde, hasta));
      const separador = hasta < total ? buffer[hasta] : "";
      if (separador === ";") {
        instrucciones.push(elementos);
        i = hasta + 1;
        break;
      }
      if (separador === ",") {
        i = hasta + 1;
        continue;
      }
      completo = false;
      break;
    }
    if (!completo) return { instrucciones, resto: buffer.slice(inicio) };
  }
  return { instrucciones, resto: "" };
}

/** Decodifica `/client/<base64>?token=...` en sus parámetros Guacamole. */
export function decodificarEnlaceConsola(enlace: string): {
  guacId: string;
  type: string;
  dataSource: string;
  token: string;
} {
  const textoEnlace = String(enlace ?? "").trim();
  const marca = textoEnlace.indexOf("/client/");
  if (marca < 0) {
    throw new LabError(
      "PROVIDER",
      "PNetLab no devolvió un enlace de consola Guacamole válido (formato /client/<id>?token=...).",
    );
  }
  const codificado = textoEnlace.slice(marca + "/client/".length).split("?")[0] ?? "";
  const marcaToken = textoEnlace.indexOf("token=");
  const token =
    marcaToken >= 0
      ? (textoEnlace.slice(marcaToken + "token=".length).split("&")[0] ?? "")
      : "";
  let decodificado = "";
  try {
    const limpio = (() => {
      try {
        return decodeURIComponent(codificado);
      } catch {
        return codificado;
      }
    })();
    decodificado = Buffer.from(limpio, "base64").toString("utf8");
  } catch {
    throw new LabError("PROVIDER", "El enlace de consola de PNetLab no se pudo decodificar.");
  }
  const [guacId, type, dataSource] = decodificado.split("\u0000");
  if (!guacId || !type || !dataSource) {
    throw new LabError(
      "PROVIDER",
      "El enlace de consola de PNetLab no trae los parámetros Guacamole esperados.",
    );
  }
  return { guacId, type, dataSource, token };
}

function esperarMilisegundos(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function comprobarConsolaAbierta(cerrada: boolean, nodeId: string): void {
  if (cerrada) {
    throw new LabError(
      "PROVIDER",
      `La consola del nodo '${nodeId}' se cerró antes de terminar (probablemente la ocupa otro cliente).`,
    );
  }
}

function cerrarWebSocket(ws: WebSocket | null): void {
  if (!ws) return;
  try {
    ws.close();
  } catch {
    // Ya estaba cerrado.
  }
  try {
    ws.terminate();
  } catch {
    // Idem.
  }
}

function dimensionesPng(datos: Buffer): { width: number; height: number } | null {
  if (datos.length < 24) return null;
  if (datos.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
  const width = datos.readUInt32BE(16);
  const height = datos.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function mimeSeguro(mime: string): string {
  return /^[a-z]+\/[a-z0-9.+-]+$/i.test(mime) ? mime : "image/png";
}

interface CapaGuacamole {
  ancho: number;
  alto: number;
  padre: number;
  x: number;
  y: number;
  z: number;
  elementos: string[];
}

/**
 * Reconstruye el framebuffer de una consola Guacamole a partir de sus instrucciones
 * de dibujo (teselas PNG + rellenos) y lo compone como PNG con @resvg/resvg-js.
 * Ignora `copy` (desplazamientos de scroll); el resto son opcodes de terminal.
 */
class PantallaGuacamole {
  private readonly capas = new Map<number, CapaGuacamole>();
  private readonly rectangulos = new Map<number, [number, number, number, number]>();
  private readonly flujos = new Map<
    number,
    { capa: number; x: number; y: number; mime: string; partes: string[] }
  >();

  constructor(
    private readonly ancho = 1024,
    private readonly alto = 768,
  ) {
    this.capas.set(0, {
      ancho: this.ancho,
      alto: this.alto,
      padre: 0,
      x: 0,
      y: 0,
      z: 0,
      elementos: [],
    });
  }

  private capa(id: number): CapaGuacamole {
    let capa = this.capas.get(id);
    if (!capa) {
      capa = {
        ancho: this.ancho,
        alto: this.alto,
        padre: 0,
        x: 0,
        y: 0,
        z: 0,
        elementos: [],
      };
      this.capas.set(id, capa);
    }
    return capa;
  }

  aplicar(instruccion: string[]): void {
    if (!instruccion || instruccion.length === 0) return;
    const operacion = instruccion[0];
    const argumentos = instruccion.slice(1);
    try {
      switch (operacion) {
        case "size": {
          const id = Number(argumentos[0]);
          const ancho = Number(argumentos[1]);
          const alto = Number(argumentos[2]);
          if (Number.isFinite(id) && ancho > 0 && alto > 0) {
            const capa = this.capa(id);
            capa.ancho = ancho;
            capa.alto = alto;
          }
          break;
        }
        case "rect": {
          const id = Number(argumentos[0]);
          const [x, y, ancho, alto] = argumentos.slice(1, 5).map(Number);
          if ([x, y, ancho, alto].every((valor) => Number.isFinite(valor))) {
            this.rectangulos.set(id, [x, y, ancho, alto]);
          }
          break;
        }
        case "cfill": {
          const id = Number(argumentos[1]);
          const [r, g, b, alfa] = argumentos.slice(2, 6).map(Number);
          const rectangulo = this.rectangulos.get(id);
          if (
            rectangulo &&
            [r, g, b, alfa].every((valor) => Number.isFinite(valor)) &&
            rectangulo[2] > 0 &&
            rectangulo[3] > 0
          ) {
            const [x, y, ancho, alto] = rectangulo;
            const opacidad = Math.min(1, Math.max(0, alfa / 255)).toFixed(3);
            this.capa(id).elementos.push(
              `<rect x="${x}" y="${y}" width="${ancho}" height="${alto}" fill="rgb(${r},${g},${b})" fill-opacity="${opacidad}"/>`,
            );
          }
          break;
        }
        case "img": {
          const flujo = Number(argumentos[0]);
          const id = Number(argumentos[2]);
          const mime = String(argumentos[3] ?? "image/png");
          const x = Number(argumentos[4]);
          const y = Number(argumentos[5]);
          if (Number.isFinite(flujo) && Number.isFinite(id) && Number.isFinite(x) && Number.isFinite(y)) {
            this.flujos.set(flujo, { capa: id, x, y, mime, partes: [] });
          }
          break;
        }
        case "blob": {
          const flujo = Number(argumentos[0]);
          const datos = String(argumentos[1] ?? "");
          this.flujos.get(flujo)?.partes.push(datos);
          break;
        }
        case "end": {
          const flujo = Number(argumentos[0]);
          const estado = this.flujos.get(flujo);
          this.flujos.delete(flujo);
          if (estado && estado.partes.length > 0) {
            const base64 = estado.partes.join("");
            const dimensiones = dimensionesPng(Buffer.from(base64, "base64"));
            if (dimensiones) {
              this.capa(estado.capa).elementos.push(
                `<image x="${estado.x}" y="${estado.y}" width="${dimensiones.width}" height="${dimensiones.height}" href="data:${mimeSeguro(estado.mime)};base64,${base64}"/>`,
              );
            }
          }
          break;
        }
        case "move": {
          const id = Number(argumentos[0]);
          const padre = Number(argumentos[1]);
          const x = Number(argumentos[2]);
          const y = Number(argumentos[3]);
          const z = Number(argumentos[4]);
          if ([id, padre, x, y, z].every((valor) => Number.isFinite(valor))) {
            const capa = this.capa(id);
            capa.padre = padre;
            capa.x = x;
            capa.y = y;
            capa.z = z;
          }
          break;
        }
        case "dispose": {
          const id = Number(argumentos[0]);
          this.capas.delete(id);
          break;
        }
        default:
          break;
      }
    } catch {
      // Una instrucción mal formada no debe abortar la captura completa.
    }
  }

  private posicion(id: number): { x: number; y: number } {
    let x = 0;
    let y = 0;
    let actual = id;
    const visitadas = new Set<number>();
    while (actual !== 0 && !visitadas.has(actual)) {
      visitadas.add(actual);
      const capa = this.capas.get(actual);
      if (!capa) break;
      x += capa.x;
      y += capa.y;
      actual = capa.padre;
    }
    return { x, y };
  }

  aPng(): Buffer | null {
    const dibujadas = [...this.capas.entries()].filter(
      ([, capa]) => capa.elementos.length > 0,
    );
    if (dibujadas.length === 0) return null;

    const ordenadas = [...this.capas.entries()].sort(([idA, a], [idB, b]) => {
      if (idA === 0) return -1;
      if (idB === 0) return 1;
      return a.z - b.z || idA - idB;
    });
    const grupos: string[] = [];
    for (const [id, capa] of ordenadas) {
      if (capa.elementos.length === 0) continue;
      const { x, y } = this.posicion(id);
      grupos.push(`<g transform="translate(${x},${y})">${capa.elementos.join("")}</g>`);
    }
    if (grupos.length === 0) return null;

    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.ancho}" height="${this.alto}" ` +
      `viewBox="0 0 ${this.ancho} ${this.alto}">` +
      `<rect width="100%" height="100%" fill="#000"/>${grupos.join("")}</svg>`;
    try {
      return new Resvg(svg, { fitTo: { mode: "original" } }).render().asPng();
    } catch {
      return null;
    }
  }
}
