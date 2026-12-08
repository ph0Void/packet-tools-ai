import { isMap, parseDocument } from "yaml";
import { layoutTopology } from "./layoutTopology";
export { layoutTopology };
import type {
  LabRuntimeStatus,
  LabSummary,
  LinkEndpoint,
  ParsedTopology,
  RuntimeInterface,
  RuntimeNode,
  TopologyIssue,
  TopologyLink,
  TopologyNode,
} from "../../service/client/ContainerlabService";

interface Objeto {
  [clave: string]: unknown;
}

function esObjeto(valor: unknown): valor is Objeto {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function texto(valor: unknown): string | null {
  if (typeof valor === "string") {
    const limpio = valor.trim();
    return limpio.length > 0 ? limpio : null;
  }
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  if (typeof valor === "boolean") return String(valor);
  return null;
}

function numero(valor: unknown): number | null {
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  const textoValor = texto(valor);
  if (textoValor === null) return null;
  const convertido = Number(textoValor);
  return Number.isFinite(convertido) ? convertido : null;
}

function mapaTextos(valor: unknown): Record<string, string> {
  if (!esObjeto(valor)) return {};
  const resultado: Record<string, string> = {};
  for (const [clave, contenido] of Object.entries(valor)) {
    const limpio = texto(contenido);
    if (limpio !== null) resultado[clave] = limpio;
  }
  return resultado;
}

function posicionDesde(labels: Record<string, string>): { x: number; y: number } | null {
  const x = numero(labels["graph-posX"]);
  const y = numero(labels["graph-posY"]);
  return x !== null && y !== null ? { x, y } : null;
}

function endpointDesde(
  valor: unknown,
  issues?: TopologyIssue[],
  numeroEnlace?: number,
): LinkEndpoint | null {
  if (typeof valor === "string") {
    const partes = valor.split(":");
    const node = partes[0]?.trim() ?? "";
    if (!node) return null;
    return { node, iface: partes.slice(1).join(":").trim() || "eth1" };
  }
  if (esObjeto(valor)) {
    issues?.push({
      severity: "error",
      message: `El enlace ${numeroEnlace ?? "?"}: los endpoints deben ser cadenas "nodo:interfaz"; containerlab 0.83 no acepta mapas.`,
    });
    const node = texto(valor.node) ?? texto(valor.device) ?? texto(valor.host);
    if (!node) return null;
    return {
      node,
      iface: texto(valor.iface) ?? texto(valor.interface) ?? texto(valor.port) ?? "eth1",
      ipv4: texto(valor.ipv4) ?? texto(valor.ip),
      ipv6: texto(valor.ipv6),
    };
  }
  return null;
}

function extremosBrief(valor: string): LinkEndpoint[] {
  const partes = valor.split(/\s*(?:<->|--|—)\s*/).filter(Boolean);
  return partes.map((parte) => endpointDesde(parte)).filter((e): e is LinkEndpoint => e !== null);
}

function extremosDesde(
  valor: unknown,
  issues?: TopologyIssue[],
  numeroEnlace?: number,
): LinkEndpoint[] {
  if (typeof valor === "string") return extremosBrief(valor);
  if (esObjeto(valor)) {
    const resultado = extremosDesde(valor.endpoints, issues, numeroEnlace);
    if (resultado.length > 0) return resultado;
    const a = endpointDesde(valor.a ?? valor.left, issues, numeroEnlace);
    const b = endpointDesde(valor.b ?? valor.right, issues, numeroEnlace);
    return [a, b].filter((e): e is LinkEndpoint => e !== null);
  }
  if (Array.isArray(valor)) {
    return valor
      .map((extremo) => endpointDesde(extremo, issues, numeroEnlace))
      .filter((e): e is LinkEndpoint => e !== null);
  }
  return [];
}

function enlacesDesde(valor: unknown, nombres: Set<string>, issues: TopologyIssue[]): TopologyLink[] {
  if (!Array.isArray(valor)) return [];
  const enlaces: TopologyLink[] = [];
  valor.forEach((crudo, indice) => {
    const objeto = esObjeto(crudo) ? crudo : {};
    const endpoints = extremosDesde(crudo, issues, indice + 1);
    if (typeof crudo === "string" && endpoints.length === 0) {
      issues.push({
        severity: "warning",
        message: `Enlace ${indice + 1} con formato no reconocido.`,
      });
      return;
    }
    if (endpoints.length < 2) {
      issues.push({
        severity: "warning",
        message: `Enlace ${indice + 1} necesita dos extremos.`,
      });
      if (endpoints.length === 0) return;
    }
    for (const endpoint of endpoints) {
      if (!nombres.has(endpoint.node)) {
        issues.push({
          severity: "warning",
          message: `El enlace ${indice + 1} referencia al nodo desconocido "${endpoint.node}".`,
        });
      }
    }
    const host = endpoints.find((e) => e.node.toLowerCase() === "host");
    enlaces.push({
      id: `link-${indice + 1}`,
      index: indice + 1,
      type: texto(objeto.type) ?? texto(objeto.linkType),
      endpoints,
      hostInterface: host?.iface ?? null,
      label: texto(objeto.label),
    });
  });
  return enlaces;
}

export function parseTopology(yamlTexto: string): ParsedTopology {
  const issues: TopologyIssue[] = [];
  const documento = parseDocument(yamlTexto);

  for (const error of documento.errors) {
    const posicion = error.linePos?.[0];
    issues.push({
      severity: "error",
      message: error.message.split("\n")[0],
      ...(posicion ? { line: posicion.line, column: posicion.col } : {}),
    });
  }

  const bruto: unknown = documento.toJS();
  const raiz: Objeto = esObjeto(bruto) ? bruto : {};
  const topologia: Objeto = esObjeto(raiz.topology) ? raiz.topology : {};
  const defaults: Objeto = esObjeto(topologia.defaults) ? topologia.defaults : {};
  const kinds: Objeto = esObjeto(topologia.kinds) ? topologia.kinds : {};
  const groups: Objeto = esObjeto(topologia.groups) ? topologia.groups : {};
  const nodosBrutos: Objeto = esObjeto(topologia.nodes) ? topologia.nodes : {};

  const nodes: TopologyNode[] = Object.entries(nodosBrutos).map(([clave, valor]) => {
    const conf: Objeto = esObjeto(valor) ? valor : {};
    const group = texto(conf.group);
    const groupConf: Objeto = group && esObjeto(groups[group]) ? groups[group] : {};
    const kind =
      texto(conf.kind) ?? texto(groupConf.kind) ?? texto(defaults.kind) ?? "linux";
    const kindConf: Objeto = esObjeto(kinds[kind]) ? kinds[kind] : {};
    const labels = {
      ...mapaTextos(defaults.labels),
      ...mapaTextos(kindConf.labels),
      ...mapaTextos(groupConf.labels),
      ...mapaTextos(conf.labels),
    };
    const mgmt: Objeto = esObjeto(conf.mgmt) ? conf.mgmt : {};

    return {
      id: clave,
      name: texto(conf.name) ?? clave,
      kind,
      image: texto(conf.image) ?? texto(groupConf.image) ?? texto(kindConf.image) ?? texto(defaults.image),
      group,
      type: texto(conf.type) ?? texto(groupConf.type) ?? texto(kindConf.type) ?? texto(defaults.type),
      position: posicionDesde(labels),
      labels,
      mgmtIpv4: texto(mgmt.ipv4) ?? texto(conf.mgmtIpv4) ?? texto(labels["mgmt-ipv4"]),
      mgmtIpv6: texto(mgmt.ipv6) ?? texto(conf.mgmtIpv6) ?? texto(labels["mgmt-ipv6"]),
      startupConfig: texto(conf.startupConfig) ?? texto(conf.startup_config),
    };
  });

  const nombres = new Set(nodes.map((n) => n.name));
  const links = enlacesDesde(topologia.links, nombres, issues);

  return {
    name: texto(raiz.name) ?? texto(topologia.name) ?? "lab",
    prefix: texto(raiz.prefix) ?? texto(topologia.prefix),
    nodes,
    links,
    groups: Object.keys(groups),
    issues,
  };
}

export interface ParseoConRespaldo {
  topology: ParsedTopology;
  issues: TopologyIssue[];
  valido: boolean;
}

export function parsearConRespaldo(
  yamlTexto: string,
  respaldo: ParsedTopology | null,
): ParseoConRespaldo {
  const parsed = parseTopology(yamlTexto);
  const valido = !parsed.issues.some((issue) => issue.severity === "error");
  if (valido) return { topology: parsed, issues: parsed.issues, valido: true };
  return {
    topology:
      respaldo ?? {
        name: parsed.name,
        prefix: parsed.prefix,
        nodes: [],
        links: [],
        groups: [],
        issues: parsed.issues,
      },
    issues: parsed.issues,
    valido: false,
  };
}

export function aplicarPosicionesAYaml(
  yamlTexto: string,
  positions: Record<string, { x: number; y: number }>,
): string {
  const claves = Object.keys(positions);
  if (claves.length === 0) return yamlTexto;
  const documento = parseDocument(yamlTexto);
  let cambios = 0;
  for (const nombre of claves) {
    const rutaNodo = ["topology", "nodes", nombre];
    if (!isMap(documento.getIn(rutaNodo))) continue;
    const base = [...rutaNodo, "labels"];
    documento.setIn([...base, "graph-posX"], String(Math.round(positions[nombre].x)));
    documento.setIn([...base, "graph-posY"], String(Math.round(positions[nombre].y)));
    cambios += 1;
  }
  return cambios > 0 ? documento.toString() : yamlTexto;
}

export function topologyVacia(): ParsedTopology {
  return { name: "", prefix: null, nodes: [], links: [], groups: [], issues: [] };
}

export interface RuntimeNodeView extends RuntimeNode {
  present: boolean;
}

export function mergeRuntime(
  topology: ParsedTopology,
  status: LabRuntimeStatus | null | undefined,
): Record<string, RuntimeNodeView> {
  const resultado: Record<string, RuntimeNodeView> = {};
  const lista = status?.nodes ?? [];
  for (const nodo of topology.nodes) {
    const encontrado = lista.find(
      (r) =>
        r.name === nodo.name ||
        (Boolean(r.containerName) &&
          (r.containerName === nodo.name ||
            r.containerName?.endsWith(`-${nodo.name}`) === true)),
    );
    resultado[nodo.name] = encontrado
      ? { ...encontrado, present: true }
      : {
          name: nodo.name,
          state: "absent",
          status: "absent",
          interfaces: [],
          present: false,
        };
  }
  return resultado;
}

export type NodeLed =
  | "undeployed"
  | "deploying"
  | "running"
  | "stopped"
  | "paused"
  | "error";

export function nodeLed(
  runtime: RuntimeNodeView | null | undefined,
  labStatus?: string | null,
): NodeLed {
  if (labStatus === "DEPLOYING" || labStatus === "DESTROYING") return "deploying";
  if (!runtime || !runtime.present) return "undeployed";
  const combinado = `${runtime.state ?? ""} ${runtime.status ?? ""}`.toLowerCase();
  if (combinado.includes("paus")) return "paused";
  if (combinado.includes("error") || combinado.includes("dead")) return "error";
  if (
    combinado.includes("created") ||
    combinado.includes("restart") ||
    combinado.includes("starting")
  ) {
    return "deploying";
  }
  if (combinado.includes("running") || combinado.includes(" up")) return "running";
  if (
    combinado.includes("exited") ||
    combinado.includes("stopped") ||
    combinado.includes("down")
  ) {
    return "stopped";
  }
  return labStatus === "RUNNING" ? "running" : "undeployed";
}

export function estadoLab(
  lab: LabSummary | null | undefined,
  status: LabRuntimeStatus | null | undefined,
): string {
  const reciente = status?.state?.toUpperCase();
  if (reciente && reciente !== "UNDEFINED") return reciente;
  const directo = lab?.status ?? status?.state;
  if (directo) return String(directo).toUpperCase();
  return status?.deployed ? "RUNNING" : "UNDEFINED";
}

export function interfazCaida(
  nombre: string,
  iface: string,
  runtime: Record<string, RuntimeNodeView>,
): boolean {
  const nodo = runtime[nombre];
  if (!nodo?.present) return false;
  return nodo.interfaces.some(
    (interfaz: RuntimeInterface) =>
      (interfaz.name === iface || interfaz.alias === iface) &&
      /(?:down|false|administratively)/i.test(interfaz.state ?? ""),
  );
}

export function tieneNetem(
  nombre: string,
  iface: string,
  runtime: Record<string, RuntimeNodeView>,
): boolean {
  const nodo = runtime[nombre];
  if (!nodo?.present) return false;
  return nodo.interfaces.some(
    (interfaz: RuntimeInterface) =>
      (interfaz.name === iface || interfaz.alias === iface) &&
      Boolean(interfaz.netem) &&
      Object.keys(interfaz.netem ?? {}).length > 0,
  );
}

export interface NodeActions {
  canManage: boolean;
  canOperate: boolean;
  onConsole: (nodo: TopologyNode) => void;
  onLogs: (nodo: TopologyNode) => void;
  onSaveConfig: (nodo: TopologyNode) => void;
  onAskAi: (nodo: TopologyNode) => void;
  onCopyIp: (ip: string) => void;
}

export interface CanvasNode {
  id: string;
  type: "containerlabNode";
  position: { x: number; y: number };
  data: {
    info: TopologyNode;
    runtime: RuntimeNodeView | null;
    led: NodeLed;
  };
}

export interface CanvasEdge {
  id: string;
  type: "containerlabEdge";
  source: string;
  target: string;
  data: {
    link: TopologyLink;
    down: boolean;
    deploying: boolean;
    netem: boolean;
  };
}

export function buildNodesAndEdges(
  topology: ParsedTopology,
  status: LabRuntimeStatus | null | undefined,
  labStatus?: string | null,
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const disenio = layoutTopology(topology);
  const runtime = mergeRuntime(disenio, status);
  const idsPorNombre = new Map(disenio.nodes.map((n) => [n.name, n.id]));
  const desplegando = labStatus === "DEPLOYING" || labStatus === "DESTROYING";

  return {
    nodes: disenio.nodes.map((nodo) => ({
      id: nodo.id,
      type: "containerlabNode" as const,
      position: nodo.position ?? { x: 0, y: 0 },
      data: {
        info: nodo,
        runtime: runtime[nodo.name] ?? null,
        led: nodeLed(runtime[nodo.name], labStatus),
      },
    })),
    edges: disenio.links.map((enlace) => {
      const down = enlace.endpoints.some((e) => interfazCaida(e.node, e.iface, runtime));
      const netem = enlace.endpoints.some((e) => tieneNetem(e.node, e.iface, runtime));
      const deploying =
        desplegando ||
        enlace.endpoints.some((e) => {
          const nodo = runtime[e.node];
          return nodo?.present && /created|restart|start/i.test(nodo.state);
        });
      return {
        id: enlace.id,
        type: "containerlabEdge" as const,
        source: idsPorNombre.get(enlace.endpoints[0]?.node ?? "") ?? enlace.endpoints[0]?.node ?? "",
        target:
          idsPorNombre.get(enlace.endpoints[1]?.node ?? "") ??
          enlace.endpoints[1]?.node ??
          enlace.endpoints[0]?.node ??
          "",
        data: { link: enlace, down, deploying, netem },
      };
    }),
  };
}
