import { envConfig } from "@/config/EnvConfig";
import { ClassicLabApi, capacidadesClassicas } from "./ClassicLabApi";
import {
  LabHttpClient,
  type LabHttpResponse,
  codificarRutaLab,
  codigoDeRespuesta,
  datosDeRespuesta,
  mensajeDeRespuesta,
  respuestaEsCorrecta,
} from "./LabHttpClient";
import { LabError } from "./errors";
import {
  estadoDeNodo,
  nombreDesdeArchivo,
  type ConsoleTarget,
  type CreateVirtualLabInput,
  type CreateVirtualSnapshotInput,
  type LabCapabilities,
  type ProviderHealth,
  type VirtualBootConfig,
  type VirtualLabClient,
  type VirtualLabDetail,
  type VirtualLabSummary,
  type VirtualNode,
  type VirtualNodeInterface,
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

function idDeNodo(nodeId: string): string | number {
  return /^\d+$/.test(nodeId) ? Number(nodeId) : nodeId;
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

export class PnetLabClient implements VirtualLabClient {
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
    options: { json?: unknown; retry?: boolean } = {},
  ): Promise<import("./LabHttpClient").LabHttpResponse> {
    await this.ensureSession();
    if (this.mode !== "session") {
      throw new LabError(
        "UNSUPPORTED",
        "Este PNetLab solo admite la API clásica compatible con EVE-NG.",
      );
    }

    let respuesta = await this.http.request(metodo, ruta, { json: options.json });
    if (esRespuestaDeSesionCaducada(respuesta) && options.retry !== false) {
      const labPrevio = this.currentLab;
      this.http.limpiarCookies();
      this.mode = null;
      this.currentLab = null;
      await this.login();
      if (labPrevio) await this.abrirLabDirecto(labPrevio);
      respuesta = await this.http.request(metodo, ruta, { json: options.json });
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
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "start");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/start", {
        json: { id: idDeNodo(nodeId) },
      });
      this.asegurarRespuesta(respuesta, "Encendido del nodo de PNetLab");
    });
  }

  async stopNode(path: string, nodeId: string): Promise<void> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "stop");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/stop", {
        json: { id: idDeNodo(nodeId) },
      });
      this.asegurarRespuesta(respuesta, "Apagado del nodo de PNetLab");
    });
  }

  async restartNode(path: string, nodeId: string): Promise<void> {
    await this.stopNode(path, nodeId);
    await this.startNode(path, nodeId);
  }

  async wipeNode(path: string, nodeId: string): Promise<void> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "wipe");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/wipe", {
        json: { id: idDeNodo(nodeId) },
      });
      this.asegurarRespuesta(respuesta, "Wipe del nodo de PNetLab");
    });
  }

  async getNodeConfig(path: string, nodeId: string): Promise<string> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") return this.classic.getNodeConfig(path, nodeId);
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion(
        "GET",
        `/api/labs/session/configs?id=${encodeURIComponent(nodeId)}`,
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
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.pushNodeConfig(path, nodeId, config);
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/configs/edit", {
        json: { id: idDeNodo(nodeId), data: config },
      });
      this.asegurarRespuesta(respuesta, "Guardado de configuración de arranque en PNetLab");
    });
  }

  async exportNodeConfig(path: string, nodeId: string): Promise<void> {
    return this.serializar(async () => {
      await this.ensureSession();
      if (this.mode === "classic") {
        await this.classic.nodeAction(path, nodeId, "export");
        return;
      }
      await this.asegurarLab(path);
      const respuesta = await this.peticionSesion("POST", "/api/labs/session/nodes/export", {
        json: { id: idDeNodo(nodeId) },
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
