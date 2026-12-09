import { envConfig } from "@/config/EnvConfig";
import {
  LabHttpClient,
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
  type LabCapabilities,
  type VirtualBootConfig,
  type VirtualLabDetail,
  type VirtualLabSummary,
  type VirtualNode,
  type VirtualNodeInterface,
} from "./types";

interface ClassicAuthInfo {
  username?: string | null;
  folder?: string | null;
  role?: string | null;
}

const MAX_LABS = () => envConfig.LAB_MAX_LABS;
const MAX_DEPTH = () => envConfig.LAB_FOLDER_SCAN_DEPTH;

function texto(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpio = valor.trim();
  return limpio ? limpio : null;
}

function numero(valor: unknown): number | null {
  const numeroValor = Number(valor);
  return Number.isFinite(numeroValor) ? numeroValor : null;
}

function segundosAFecha(valor: unknown): string | null {
  const numeroValor = numero(valor);
  if (!numeroValor || numeroValor <= 0) return null;
  const milisegundos = numeroValor > 10_000_000_000 ? numeroValor : numeroValor * 1000;
  const fecha = new Date(milisegundos);
  return Number.isNaN(fecha.getTime()) ? null : fecha.toISOString();
}

function mapaDeObjetos(valor: unknown): Array<[string, Record<string, unknown>]> {
  if (Array.isArray(valor)) {
    return valor
      .filter((item) => item && typeof item === "object")
      .map((item, indice) => [String((item as Record<string, unknown>).id ?? indice + 1), item as Record<string, unknown>]);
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

function nombreDeCarpeta(folder: Record<string, unknown>): string | null {
  return texto(folder.name) ?? texto(folder.file) ?? texto(folder.path);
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

function hostDeUrl(valor: unknown): string | null {
  const url = texto(valor);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

function puertoDeUrl(valor: unknown): number | null {
  const url = texto(valor);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const puerto = Number(parsed.port);
    return Number.isFinite(puerto) && puerto > 0 ? puerto : null;
  } catch {
    return null;
  }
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

export interface ClassicLabApiOptions {
  provider: "EVE_NG" | "PNET_LAB";
  baseUrl: string;
  username: string | null;
  password: string | null;
  tlsVerify: boolean;
  timeoutMs: number;
}

export class ClassicLabApi {
  readonly provider: "EVE_NG" | "PNET_LAB";
  readonly http: LabHttpClient;
  readonly username: string | null;
  private readonly password: string | null;

  constructor(options: ClassicLabApiOptions) {
    this.provider = options.provider;
    this.username = texto(options.username);
    this.password = typeof options.password === "string" && options.password.length > 0 ? options.password : null;
    this.http = new LabHttpClient({
      baseUrl: options.baseUrl,
      tlsVerify: options.tlsVerify,
      timeoutMs: options.timeoutMs,
    });
  }

  get baseUrl(): string {
    return this.http.baseUrl;
  }

  async login(): Promise<void> {
    if (!this.username || !this.password) {
      throw new LabError(
        "AUTH",
        "El servidor de laboratorio necesita usuario y contraseña para iniciar sesión.",
      );
    }
    const respuesta = await this.http.request("POST", "/api/auth/login", {
      json: { username: this.username, password: this.password, html5: "0" },
      followRedirects: false,
    });
    if (!respuestaEsCorrecta(respuesta)) {
      throw new LabError(
        "AUTH",
        `No se pudo iniciar sesión en ${this.provider === "EVE_NG" ? "EVE-NG" : "PNetLab"}: ${mensajeDeRespuesta(respuesta)}. Revisa usuario, contraseña y que el servidor esté accesible.`,
      );
    }
  }

  async ensureSession(): Promise<void> {
    if (!this.http.tieneCookies) await this.login();
  }

  private async api(
    metodo: string,
    ruta: string,
    options: {
      json?: unknown;
      form?: Record<string, string>;
      retryAuth?: boolean;
      timeoutMs?: number;
    } = {},
  ): Promise<ReturnType<LabHttpClient["request"]>> {
    await this.ensureSession();
    let respuesta = await this.http.request(metodo, ruta, {
      json: options.json,
      form: options.form,
      timeoutMs: options.timeoutMs,
    });

    const codigo = codigoDeRespuesta(respuesta);
    const sesionCaducada =
      respuesta.status === 401 ||
      codigo === 401 ||
      /(90001|not logged|session.*(expired|timeout)|unauthorized)/i.test(respuesta.text);

    if (sesionCaducada && options.retryAuth !== false) {
      this.http.limpiarCookies();
      await this.login();
      respuesta = await this.http.request(metodo, ruta, {
        json: options.json,
        form: options.form,
        timeoutMs: options.timeoutMs,
      });
    }

    if (!respuestaEsCorrecta(respuesta)) {
      const codigoFinal = codigoDeRespuesta(respuesta);
      if (codigoFinal === 401 || respuesta.status === 401) {
        throw new LabError("AUTH", "La sesión con el servidor de laboratorio caducó o las credenciales no son válidas.");
      }
      if (respuesta.status === 404 || codigoFinal === 404) {
        throw new LabError("NOT_FOUND", `No existe el recurso en el servidor de laboratorio: ${mensajeDeRespuesta(respuesta)}`);
      }
      throw new LabError(
        "PROVIDER",
        `El servidor de laboratorio respondió ${respuesta.status}: ${mensajeDeRespuesta(respuesta)}`,
      );
    }

    return respuesta;
  }

  async getUser(): Promise<ClassicAuthInfo> {
    const respuesta = await this.api("GET", "/api/auth");
    const datos = (datosDeRespuesta<Record<string, unknown>>(respuesta) ?? {}) as Record<string, unknown>;
    return {
      username: texto(datos.username),
      folder: texto(datos.folder),
      role: texto(datos.role),
    };
  }

  async getStatus(): Promise<Record<string, unknown>> {
    const respuesta = await this.api("GET", "/api/status");
    const datos = datosDeRespuesta(respuesta);
    return (datos && typeof datos === "object" ? datos : {}) as Record<string, unknown>;
  }

  async listLabs(): Promise<VirtualLabSummary[]> {
    const labs = new Map<string, VirtualLabSummary>();
    let raiz = "/";

    try {
      const user = await this.getUser();
      if (user.folder && user.folder !== "/") raiz = user.folder;
    } catch {
      raiz = "/";
    }

    const visitadas = new Set<string>();

    const listarCarpeta = async (carpeta: string, profundidad: number): Promise<void> => {
      if (profundidad > MAX_DEPTH() || labs.size >= MAX_LABS()) return;
      const claveCarpeta = carpeta || "/";
      if (visitadas.has(claveCarpeta)) return;
      visitadas.add(claveCarpeta);

      const candidatos = claveCarpeta === "/" ? ["/api/folders/", "/api/folders"] : [`/api/folders${codificarRutaLab(claveCarpeta)}`];
      let respuesta: Awaited<ReturnType<ClassicLabApi["api"]>> | null = null;
      let ultimoError: unknown = null;

      for (const candidato of candidatos) {
        try {
          respuesta = await this.api("GET", candidato);
          break;
        } catch (error) {
          ultimoError = error;
        }
      }

      if (!respuesta) {
        if (claveCarpeta === raiz) throw ultimoError;
        return;
      }

      const datos = (datosDeRespuesta<Record<string, unknown>>(respuesta) ?? {}) as Record<string, unknown>;
      const carpetas = listaDeObjetos(datos.folders ?? datos.Folders);
      const archivos = listaDeObjetos(datos.labs ?? datos.Labs);

      for (const archivo of archivos) {
        const externo =
          texto(archivo.path) ??
          `${claveCarpeta.replace(/\/+$/, "")}/${texto(archivo.file) ?? texto(archivo.filename) ?? ""}`;
        if (!externo || externo === "/") continue;
        if (labs.has(externo)) continue;
        const nombre = texto(archivo.name) ?? nombreDesdeArchivo(archivo.file ?? archivo.filename ?? externo);
        labs.set(externo, {
          externalId: externo,
          name: nombre,
          description: texto(archivo.description),
          provider: this.provider,
          nodeCount: null,
          runningNodes: null,
          updatedAt: segundosAFecha(archivo.mtime ?? archivo.modified),
          metadata: { file: texto(archivo.file), folder: claveCarpeta },
        });
        if (labs.size >= MAX_LABS()) break;
      }

      for (const carpetaHija of carpetas) {
        const nombreHija = nombreDeCarpeta(carpetaHija);
        if (!nombreHija || nombreHija === ".." || nombreHija === ".") continue;
        const rutaHija =
          texto(carpetaHija.path) ??
          `${claveCarpeta.replace(/\/+$/, "")}/${nombreHija}`;
        if (!rutaHija || rutaHija === claveCarpeta) continue;
        await listarCarpeta(rutaHija, profundidad + 1);
      }
    };

    await listarCarpeta(raiz, 0);
    return [...labs.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async getLab(path: string): Promise<VirtualLabDetail> {
    const ruta = codificarRutaLab(path);
    const respuesta = await this.api("GET", `/api/labs${ruta}`);
    const datos = (datosDeRespuesta<Record<string, unknown>>(respuesta) ?? {}) as Record<string, unknown>;
    const nodos = await this.listNodes(path);
    return {
      externalId: path,
      name: texto(datos.name) ?? nombreDesdeArchivo(datos.filename ?? path),
      description: texto(datos.description),
      provider: this.provider,
      nodeCount: nodos.length,
      runningNodes: nodos.filter((nodo) => nodo.status === "RUNNING").length,
      updatedAt: null,
      metadata: {
        id: texto(datos.id),
        author: texto(datos.author),
        version: texto(datos.version),
        filename: texto(datos.filename),
      },
      nodes: nodos,
    };
  }

  async listNodes(path: string): Promise<VirtualNode[]> {
    const ruta = codificarRutaLab(path);
    const respuesta = await this.api("GET", `/api/labs${ruta}/nodes`);
    const datos = datosDeRespuesta(respuesta);
    const servidor = this.http.hostname;
    return mapaDeObjetos(datos).map(([clave, nodo]) => this.mapNode(clave, nodo, servidor));
  }

  private mapNode(clave: string, nodo: Record<string, unknown>, servidor: string): VirtualNode {
    const url = texto(nodo.url) ?? texto(nodo.console_url);
    const hostUrl = hostDeUrl(url);
    const hostExplicito = texto(nodo.console_host);
    const hostFinal = hostExplicito && !esHostLocal(hostExplicito)
      ? hostExplicito
      : hostUrl && !esHostLocal(hostUrl)
        ? hostUrl
        : servidor;
    const puerto = puertoDeUrl(url) ?? numero(nodo.port) ?? numero(nodo.console_port);
    const protocolo = protocoloDeConsola(nodo);
    const consoleTarget: ConsoleTarget | null =
      hostFinal && puerto && protocolo !== "UNKNOWN"
        ? { protocol: protocolo, host: hostFinal, port: puerto }
        : null;

    const interfaces: VirtualNodeInterface[] = [];
    const ethernets = nodo.ethernets ?? nodo.interfaces;
    for (const [indice, valor] of mapaDeObjetos(ethernets)) {
      if (valor && typeof valor === "object") {
        interfaces.push({
          name: texto((valor as Record<string, unknown>).name) ?? `if${indice}`,
          networkId: numero((valor as Record<string, unknown>).network_id),
        });
      } else if (typeof valor === "string") {
        interfaces.push({ name: valor, networkId: null });
      }
    }

    return {
      externalId: texto(nodo.id) ?? clave,
      name: texto(nodo.name) ?? `nodo-${clave}`,
      type: texto(nodo.type) ?? "unknown",
      template: texto(nodo.template),
      image: texto(nodo.image),
      status: estadoDeNodo(nodo.status),
      statusCode: numero(nodo.status),
      console: consoleTarget,
      interfaces,
      metadata: {
        console: texto(nodo.console),
        url,
        uuid: texto(nodo.uuid),
      },
    };
  }

  async getNode(path: string, nodeId: string): Promise<VirtualNode> {
    const ruta = codificarRutaLab(path);
    const respuesta = await this.api("GET", `/api/labs${ruta}/nodes/${encodeURIComponent(nodeId)}`);
    const datos = (datosDeRespuesta<Record<string, unknown>>(respuesta) ?? {}) as Record<string, unknown>;
    return this.mapNode(nodeId, datos, this.http.hostname);
  }

  async nodeAction(path: string, nodeId: string, action: "start" | "stop" | "wipe" | "export"): Promise<void> {
    const ruta = `${codificarRutaLab(path)}/nodes/${encodeURIComponent(nodeId)}/${action}`;
    try {
      await this.api("GET", `/api/labs${ruta}`);
      return;
    } catch (error) {
      if (!(error instanceof LabError) || error.statusCode !== 404) throw error;
    }
    await this.api("POST", `/api/labs${ruta}`, { json: {} });
  }

  async getNodeConfig(path: string, nodeId: string): Promise<string> {
    const ruta = codificarRutaLab(path);
    const candidatos = [
      `/api/labs${ruta}/configs/${encodeURIComponent(nodeId)}`,
      `/api/labs${ruta}/nodes/${encodeURIComponent(nodeId)}/config`,
    ];
    let ultimoError: unknown = null;

    for (const candidato of candidatos) {
      try {
        const respuesta = await this.api("GET", candidato);
        const datos = datosDeRespuesta(respuesta);
        if (typeof datos === "string") return datos;
        if (datos && typeof datos === "object") {
          const registro = datos as Record<string, unknown>;
          const contenido = registro.data ?? registro.config ?? registro.content;
          if (typeof contenido === "string") return contenido;
        }
        return respuesta.text;
      } catch (error) {
        ultimoError = error;
      }
    }

    throw ultimoError instanceof LabError
      ? ultimoError
      : new LabError("PROVIDER", "No se pudo leer la configuración de arranque del nodo.");
  }

  async pushNodeConfig(path: string, nodeId: string, config: string): Promise<void> {
    const ruta = codificarRutaLab(path);
    const candidatos = [
      `/api/labs${ruta}/configs/${encodeURIComponent(nodeId)}`,
      `/api/labs${ruta}/nodes/${encodeURIComponent(nodeId)}/config`,
    ];
    let ultimoError: unknown = null;

    for (const candidato of candidatos) {
      try {
        await this.api("POST", candidato, {
          json: { id: nodeId, data: config },
        });
        return;
      } catch (error) {
        ultimoError = error;
      }
    }

    throw ultimoError instanceof LabError
      ? ultimoError
      : new LabError("PROVIDER", "No se pudo guardar la configuración de arranque del nodo.");
  }

  async createLab(input: CreateVirtualLabInput): Promise<VirtualLabSummary> {
    const carpeta = (input.folder ?? "/").trim() || "/";
    const respuesta = await this.api("POST", "/api/labs", {
      json: {
        path: carpeta,
        name: input.name,
        version: "1",
        author: input.author ?? this.username ?? "",
        description: input.description ?? "",
        body: "",
      },
    });
    void respuesta;
    const externo = `${carpeta.replace(/\/+$/, "")}/${input.name}.unl`;
    return {
      externalId: externo,
      name: input.name,
      description: input.description ?? null,
      provider: this.provider,
      nodeCount: 0,
      runningNodes: 0,
      updatedAt: new Date().toISOString(),
      metadata: { folder: carpeta },
    };
  }

  async deleteLab(path: string): Promise<void> {
    await this.api("DELETE", `/api/labs${codificarRutaLab(path)}`);
  }

  async getConsole(path: string, nodeId: string): Promise<ConsoleTarget> {
    const nodo = await this.getNode(path, nodeId);
    if (!nodo.console) {
      throw new LabError(
        "UNSUPPORTED",
        `El nodo '${nodo.name}' no expone una consola Telnet/SSH accesible. Abre la consola desde la interfaz web del servidor de laboratorio.`,
      );
    }
    if (nodo.console.protocol !== "TELNET" && nodo.console.protocol !== "SSH") {
      throw new LabError(
        "UNSUPPORTED",
        `La consola del nodo '${nodo.name}' es de tipo ${nodo.console.protocol} y no se integra en la terminal web. Usa la consola HTML5/VNC del servidor de laboratorio.`,
      );
    }
    return nodo.console;
  }

  async listBootConfigs(path: string): Promise<VirtualBootConfig[]> {
    const ruta = codificarRutaLab(path);
    let respuesta: import("./LabHttpClient").LabHttpResponse;
    try {
      respuesta = await this.api("GET", `/api/labs${ruta}/configs`);
    } catch (error) {
      if (
        error instanceof LabError &&
        (error.statusCode === 400 || error.statusCode === 404 || error.statusCode === 405)
      ) {
        return [];
      }
      throw error;
    }
    const datos = datosDeRespuesta(respuesta);
    const configs: VirtualBootConfig[] = [];

    for (const [clave, valor] of mapaDeObjetos(datos)) {
      if (valor && typeof valor === "object") {
        const registro = valor as Record<string, unknown>;
        const nombre = texto(registro.name) ?? texto(registro.cfsid) ?? clave;
        configs.push({
          externalId: texto(registro.id) ?? texto(registro.cfsid) ?? clave,
          name: nombre,
          isDefault: Boolean(registro.default ?? registro.isDefault ?? false) || nombre.toLowerCase() === "default",
          metadata: { raw: registro },
        });
      }
    }

    if (configs.length === 0 && Array.isArray(datos)) {
      for (const item of datos) {
        if (typeof item === "string") {
          configs.push({ externalId: item, name: item, isDefault: item.toLowerCase() === "default", metadata: {} });
        }
      }
    }

    return configs;
  }

  async selectBootConfig(path: string, configId: string): Promise<void> {
    const ruta = codificarRutaLab(path);
    await this.api("POST", `/api/labs${ruta}/configs`, { json: { cfsid: configId } });
  }

  async health(): Promise<{ version: string | null; username: string | null; latencyMs: number; message: string; mode: string }> {
    const inicio = Date.now();
    const estado = await this.getStatus();
    let username: string | null = this.username;
    try {
      const usuario = await this.getUser();
      username = usuario.username ?? username;
    } catch {
      username = this.username;
    }
    return {
      version: texto(estado.version),
      username,
      latencyMs: Date.now() - inicio,
      message: "Conexión correcta con el servidor de laboratorio.",
      mode: "classic",
    };
  }
}

export function capacidadesClassicas(): LabCapabilities {
  return {
    snapshots: false,
    bootConfigs: true,
    cloneFromSnapshot: false,
    consoles: ["TELNET", "SSH"],
    topologyEdit: false,
    fileManager: false,
    guacamoleConsole: false,
  };
}
