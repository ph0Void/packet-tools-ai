import type {
  LabDetail,
  LabLogLine,
  LabOperation,
  LabRuntimeStatus,
  LabStatus,
  LabSummary,
  ParsedTopology,
  RuntimeInterface,
  RuntimeNode,
} from "../../service/client/ContainerlabService";
import { parseTopology } from "./topology";

type Obj = Record<string, unknown>;

let contadorLogs = 0;

const ESTADOS: LabStatus[] = [
  "UNDEFINED",
  "DEPLOYING",
  "RUNNING",
  "PARTIAL",
  "STOPPED",
  "DESTROYING",
  "ERROR",
];

function obj(valor: unknown): Obj {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Obj)
    : {};
}

function arr(valor: unknown): unknown[] {
  return Array.isArray(valor) ? valor : [];
}

function str(valor: unknown): string | null {
  if (typeof valor === "string") {
    const limpio = valor.trim();
    return limpio.length > 0 ? limpio : null;
  }
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return null;
}

function num(valor: unknown): number {
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  const texto = str(valor);
  if (texto === null) return 0;
  const convertido = Number(texto);
  return Number.isFinite(convertido) ? convertido : 0;
}

function bool(valor: unknown): boolean | undefined {
  if (typeof valor === "boolean") return valor;
  const texto = str(valor);
  if (texto === null) return undefined;
  if (/^(true|1|yes)$/i.test(texto)) return true;
  if (/^(false|0|no)$/i.test(texto)) return false;
  return undefined;
}

function estadoValido(valor: unknown): LabStatus | null {
  const texto = str(valor);
  if (!texto) return null;
  const normalizado = texto.toUpperCase();
  return ESTADOS.find((e) => e === normalizado) ?? null;
}

export function estadoDesdeDatos(
  lab: unknown = null,
  runtime: unknown = null,
): LabStatus {
  const datos = obj(lab);
  const ejecucion = obj(runtime);
  const explicitoTipo = estadoValido(ejecucion.state) ?? estadoValido(datos.status);
  if (explicitoTipo) return explicitoTipo;

  const nodos = arr(ejecucion.nodes);
  const parados = nodos.filter((n) => /exited|stopped|dead|down/i.test(str(obj(n).state) ?? ""));
  const corriendo = nodos.filter((n) => /running|up/i.test(str(obj(n).state) ?? ""));
  const desplegado = bool(datos.deployed) ?? bool(ejecucion.deployed);
  const total = num(datos.totalNodes) || nodos.length;
  const activos = num(datos.runningNodes) || corriendo.length;

  if (desplegado === false) return "UNDEFINED";
  if (activos > 0 && total > 0 && activos < total) return "PARTIAL";
  if (activos > 0) return "RUNNING";
  if (desplegado === true || corriendo.length > 0 || parados.length > 0) return "STOPPED";
  return "UNDEFINED";
}

export function normalizarResumenLab(valor: unknown): LabSummary {
  const datos = obj(valor);
  const anidado = obj(datos.lab);
  const base = Object.keys(anidado).length > 0 ? anidado : datos;
  const cuenta = obj(base.kindCounts);
  const kindCounts: Record<string, number> = {};
  for (const [clave, cantidad] of Object.entries(cuenta)) {
    kindCounts[clave] = num(cantidad);
  }
  const estado = estadoDesdeDatos(base, datos.status ?? base.status);
  return {
    name: str(base.name) ?? "",
    file: str(base.file) ?? "",
    nodeCount: num(base.nodeCount),
    linkCount: num(base.linkCount),
    status: estado,
    runningNodes: num(base.runningNodes),
    totalNodes: num(base.totalNodes),
    needsRedeploy: bool(base.needsRedeploy) ?? false,
    updatedAt: str(base.updatedAt) ?? null,
    kindCounts,
    operation: ((base.operation ?? datos.operation) as LabOperation | null | undefined) ?? null,
  };
}

function normalizarInterfaz(valor: unknown): RuntimeInterface {
  const datos = obj(valor);
  return {
    name: str(datos.name) ?? str(datos.interface) ?? "",
    state: str(datos.state) ?? "",
    alias: str(datos.alias),
    mac: str(datos.mac),
    mtu: datos.mtu === undefined ? null : num(datos.mtu),
    netem: datos.netem && typeof datos.netem === "object" ? (datos.netem as Record<string, unknown>) : null,
  };
}

function normalizarNodoRuntime(valor: unknown): RuntimeNode {
  const datos = obj(valor);
  return {
    name: str(datos.name) ?? "",
    containerName: str(datos.containerName) ?? str(datos.container),
    containerId: str(datos.containerId),
    image: str(datos.image),
    kind: str(datos.kind),
    state: str(datos.state) ?? "",
    status: str(datos.status) ?? "",
    health: str(datos.health),
    ipv4: str(datos.ipv4),
    ipv6: str(datos.ipv6),
    owner: str(datos.owner),
    interfaces: arr(datos.interfaces).map(normalizarInterfaz),
  };
}

export function normalizarRuntimeStatus(valor: unknown): LabRuntimeStatus {
  const datos = obj(valor);
  const nodes = arr(datos.nodes).map(normalizarNodoRuntime);
  return {
    lab: str(datos.lab) ?? str(datos.name) ?? "",
    deployed: bool(datos.deployed) ?? nodes.some((n) => /running|up/i.test(n.state)),
    state: estadoDesdeDatos(datos, datos),
    nodes,
    inspectAt: str(datos.inspectAt) ?? str(datos.inspect_at) ?? null,
    error: str(datos.error) ?? null,
  };
}

export function normalizarLineaLog(valor: unknown): LabLogLine {
  const datos = obj(valor);
  const texto = str(datos.text) ?? str(datos.line) ?? str(datos.message) ?? "";
  const at = str(datos.at) ?? str(datos.ts) ?? str(datos.timestamp) ?? new Date().toISOString();
  return {
    id: str(datos.id) ?? `log-${++contadorLogs}`,
    at,
    stream: str(datos.stream) ?? str(datos.level) ?? "info",
    text: texto,
  };
}

// Tope por defecto de líneas de la consola (el mismo que tenía el store).
export const MAX_LOGS = 800;

// Fusiona líneas sin duplicar ids: una línea repetida (p. ej. el replay del
// socket tras cargar el detalle) conserva su última aparición y su contenido
// más reciente. El resultado se ordena cronológicamente por `at`; si la fecha
// falta, no se puede interpretar o se repite, manda el orden de entrada. Así,
// un snapshot de la API más antiguo fusionado tras líneas de socket recientes
// (loadLogs) no queda detrás de las líneas nuevas solo por ir como entrante.
export function fusionarLogs(
  actuales: LabLogLine[],
  entrantes: LabLogLine[] | LabLogLine,
  maximo: number = MAX_LOGS,
): LabLogLine[] {
  const combinadas = [
    ...(Array.isArray(actuales) ? actuales : []),
    ...(Array.isArray(entrantes) ? entrantes : entrantes ? [entrantes] : []),
  ];
  const ultimaPosicion = new Map<string, number>();
  combinadas.forEach((linea, indice) => {
    if (linea?.id) ultimaPosicion.set(linea.id, indice);
  });
  const fusionadas = combinadas.filter(
    (linea, indice) => !linea?.id || ultimaPosicion.get(linea.id) === indice,
  );
  const decoradas = fusionadas.map((linea, indice) => ({
    linea,
    indice,
    tiempo: Date.parse(linea?.at ?? ""),
  }));
  decoradas.sort((a, b) => {
    if (Number.isFinite(a.tiempo) && Number.isFinite(b.tiempo) && a.tiempo !== b.tiempo) {
      return a.tiempo - b.tiempo;
    }
    return a.indice - b.indice;
  });
  const ordenadas = decoradas.map((decorada) => decorada.linea);
  const limite = Math.floor(maximo);
  if (!Number.isFinite(limite) || limite <= 0) return [];
  return ordenadas.length > limite ? ordenadas.slice(-limite) : ordenadas;
}

export function normalizarLabDetail(valor: unknown): LabDetail {
  const datos = obj(valor);
  const anidado = obj(datos.lab);
  const base = Object.keys(anidado).length > 0 ? anidado : datos;
  const yaml = str(datos.yaml) ?? "";
  const topologia =
    datos.topology && typeof datos.topology === "object" && Array.isArray(obj(datos.topology).nodes)
      ? (datos.topology as ParsedTopology)
      : parseTopology(yaml);
  return {
    lab: normalizarResumenLab(base),
    yaml,
    topology: topologia,
    status: datos.status || base.status ? normalizarRuntimeStatus(datos.status ?? base.status) : null,
    logs: arr(datos.logs).map(normalizarLineaLog),
    operation: ((datos.operation ?? base.operation) as LabOperation | null | undefined) ?? null,
  };
}

export interface CapabilityView {
  enabled: boolean;
  disponible: boolean;
  mode: string;
  platform: string;
  dockerAvailable: boolean;
  dockerVersion: string;
  containerlabAvailable: boolean;
  containerlabVersion: string;
  containerlabPath: string;
  labsRoot: string;
  labsRootOk: boolean;
  wslDistros: string[];
  wslSelected: string;
  requirements: Array<{ name: string; available: boolean; command: string }>;
  errors: string[];
}

export function normalizarCapabilities(valor: unknown): CapabilityView {
  const datos = obj(valor);
  const legacyDocker = obj(datos.docker);
  const legacyClab = obj(datos.containerlab);
  const legacyRoot = obj(datos.labsRoot);
  const docker = obj(datos.docker);
  const clab = obj(datos.containerlab);
  const root = obj(datos.labsRoot);
  const wsl = obj(datos.wsl);
  const raices = [str(root.path), str(legacyRoot.path), str(datos.labsDir), str(datos.labsRoot)];
  const versionDocker = str(docker.version) ?? str(legacyDocker.version) ?? str(datos.dockerVersion) ?? "—";
  const versionClab =
    str(clab.version) ??
    str(legacyClab.version) ??
    str(datos.containerlabVersion) ??
    str(datos.version) ??
    "—";
  const enabled = bool(datos.enabled) ?? bool(datos.available) ?? true;
  const dockerAvailable =
    bool(docker.available) ??
    bool(legacyDocker.available) ??
    bool(datos.dockerAvailable) ??
    versionDocker !== "—";
  const containerlabAvailable =
    bool(clab.available) ??
    bool(legacyClab.available) ??
    bool(datos.available) ??
    versionClab !== "—";
  const errores = [docker.error, clab.error, root.error]
    .map((e) => str(e))
    .filter((e): e is string => e !== null);

  const requisitos = arr(datos.requirements).map((crudo) => {
    const nombre = str(crudo) ?? JSON.stringify(crudo);
    const clave = nombre.toLowerCase();
    const disponible = clave.includes("containerlab") || clave.includes("clab")
      ? containerlabAvailable
      : clave.includes("docker")
        ? dockerAvailable
        : clave.includes("wsl")
          ? arr(wsl.distros).length > 0
          : clave.includes("labs") || clave.includes("root") || clave.includes("directorio")
            ? bool(root.writable) ?? bool(root.exists) ?? false
            : true;
    return { name: nombre, available: disponible, command: /\s/.test(nombre) ? nombre : "" };
  });

  return {
    enabled,
    disponible: enabled && containerlabAvailable && dockerAvailable,
    mode: str(datos.mode) ?? "—",
    platform: str(datos.platform) ?? "—",
    dockerAvailable,
    dockerVersion: versionDocker,
    containerlabAvailable,
    containerlabVersion: versionClab,
    containerlabPath: str(clab.path) ?? str(legacyClab.path) ?? "—",
    labsRoot: raices.find((r): r is string => r !== null) ?? "—",
    labsRootOk: (bool(root.writable) ?? bool(root.exists) ?? true) === true,
    wslDistros: arr(wsl.distros).map((d) => str(d) ?? "").filter(Boolean),
    wslSelected: str(wsl.selected) ?? "—",
    requirements: requisitos,
    errors: errores,
  };
}

export interface ImpairmentView {
  interface: string;
  alias: string;
  delay: number;
  jitter: number;
  loss: number;
  rate: number;
  corruption: number;
}

function numeroConUnidad(valor: unknown, factorSegundo = false): number {
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  const texto = str(valor);
  if (!texto) return 0;
  const encontrado = texto.match(/(-?\d+(?:\.\d+)?)\s*(ns|us|µs|ms|s|m)?/i);
  if (!encontrado) return 0;
  const cantidad = Number(encontrado[1]);
  if (!Number.isFinite(cantidad)) return 0;
  if (!factorSegundo) return cantidad;
  const unidad = (encontrado[2] ?? "ms").toLowerCase();
  const factor = unidad === "s" ? 1000 : unidad === "m" ? 60000 : unidad === "ns" ? 0.000001 : unidad === "us" || unidad === "µs" ? 0.001 : 1;
  return cantidad * factor;
}

function numeroDe(texto: string, patron: RegExp): number {
  const encontrado = texto.match(patron);
  if (!encontrado) return 0;
  const valor = Number(encontrado[1]);
  return Number.isFinite(valor) ? valor : 0;
}

function impairmentDesde(valor: unknown): ImpairmentView | null {
  const datos = obj(valor);
  const interfaz = str(datos.interface) ?? str(datos.name);
  if (!interfaz) return null;
  return {
    interface: interfaz,
    alias: str(datos.alias) ?? "",
    delay: numeroConUnidad(datos.delay, true),
    jitter: numeroConUnidad(datos.jitter, true),
    loss: numeroConUnidad(datos.loss),
    rate: numeroConUnidad(datos.rate),
    corruption: numeroConUnidad(datos.corruption),
  };
}

export function normalizarImpairments(valor: unknown): ImpairmentView[] {
  const entradas = Array.isArray(valor) ? valor : [valor];
  const desdeInterfaces = entradas.flatMap((entrada) =>
    arr(obj(entrada).interfaces)
      .map(impairmentDesde)
      .filter((item): item is ImpairmentView => item !== null),
  );
  if (desdeInterfaces.length > 0) return desdeInterfaces;

  const alternativa = entradas.flatMap((entrada) =>
    arr(obj(entrada).impairments)
      .map(impairmentDesde)
      .filter((item): item is ImpairmentView => item !== null),
  );
  if (alternativa.length > 0) return alternativa;

  const filas = entradas.flatMap((entrada) => {
    const salida = str(obj(entrada).output);
    if (!salida) return [];
    return salida
      .split(/\r?\n/)
      .map((linea) => linea.trim())
      .filter((linea) => /delay|jitter|loss|rate|corrupt/i.test(linea))
      .map((linea) => {
        const interfaz = linea.match(/^([A-Za-z0-9_.\-@]+)/)?.[1] ?? "";
        if (!interfaz) return null;
        const duracion = (clave: string) =>
          numeroConUnidad(linea.match(new RegExp(`${clave}\\s+(\\d+(?:\\.\\d+)?\\s*(?:ns|us|µs|ms|s|m)?)`, "i"))?.[1], true);
        return {
          interface: interfaz,
          alias: "",
          delay: duracion("delay"),
          jitter: duracion("jitter"),
          loss: numeroDe(linea, /loss\s+(\d+(?:\.\d+)?)/i),
          rate: numeroDe(linea, /rate\s+(\d+(?:\.\d+)?)/i),
          corruption: numeroDe(linea, /corrupt(?:ion)?\s+(\d+(?:\.\d+)?)/i),
        };
      })
      .filter((fila): fila is ImpairmentView => fila !== null);
  });
  if (filas.length > 0) return filas;

  return entradas
    .map(impairmentDesde)
    .filter((item): item is ImpairmentView => item !== null);
}

export interface PosicionLienzo {
  x: number;
  y: number;
}

export function iniciarEnvioPosiciones(
  pendientes: Record<string, PosicionLienzo>,
  enVuelo: Record<string, PosicionLienzo>,
): {
  enviadas: Record<string, PosicionLienzo>;
  pendientes: Record<string, PosicionLienzo>;
  enVuelo: Record<string, PosicionLienzo>;
} {
  const enviadas = { ...enVuelo, ...pendientes };
  const restantes = { ...pendientes };
  for (const clave of Object.keys(enviadas)) delete restantes[clave];
  return { enviadas, pendientes: restantes, enVuelo: { ...enviadas } };
}

export function finalizarEnvioPosiciones(
  enVuelo: Record<string, PosicionLienzo>,
  enviadas: Record<string, PosicionLienzo>,
): Record<string, PosicionLienzo> {
  const restante = { ...enVuelo };
  for (const [clave, posicion] of Object.entries(enviadas)) {
    const actual = restante[clave];
    if (actual && actual.x === posicion.x && actual.y === posicion.y) {
      delete restante[clave];
    }
  }
  return restante;
}

export function respuestaVigente(labActual: string | null, labEsperado: string): boolean {
  return labActual === labEsperado;
}

export function operacionTerminada(operation: LabOperation | null | undefined): boolean {
  return /completed|succeeded|success|done|finished|error|failed/i.test(operation?.status ?? "");
}
