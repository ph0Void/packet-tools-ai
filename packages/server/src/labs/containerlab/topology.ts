import { Document, isSeq, parseDocument, stringify } from "yaml";
import type { YAMLError } from "yaml";
import {
  ContainerlabError,
  type ClabEndpoint,
  type ClabLink,
  type ClabNode,
  type ClabPosition,
  type KindInfo,
  type LabRuntimeStatus,
  type ParsedTopology,
  type RuntimeInterface,
  type RuntimeNode,
  type RuntimeNodeHealth,
  type RuntimeNodeState,
  type TopologyIssue,
  type TopologyTemplateInfo,
} from "./types";

const NOMBRE_LAB_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/;
const NOMBRE_NODO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MAX_NODOS_POR_DEFECTO = 100;

const ESPACIADO_HORIZONTAL = 280;
const ESPACIADO_VERTICAL = 190;

const IMAGENES = {
  ceos: "ceos:4.32.0F",
  srl: "ghcr.io/nokia/srlinux:latest",
  frr: "frrouting/frr:latest",
  linux: "alpine:latest",
} as const;

function texto(valor: unknown): string | null {
  if (typeof valor === "string") {
    const limpio = valor.trim();
    return limpio ? limpio : null;
  }
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  if (typeof valor === "boolean") return String(valor);
  return null;
}

function numero(valor: unknown): number | null {
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  if (typeof valor === "string" && valor.trim()) {
    const n = Number(valor.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return Boolean(valor) && typeof valor === "object" && !Array.isArray(valor);
}

/** Calcula línea/columna (1-based) a partir del offset del error de `yaml`. */
function posicionDesdeOffset(
  fuente: string,
  offset: number,
): { line: number | null; column: number | null } {
  if (!Number.isFinite(offset) || offset < 0) return { line: null, column: null };
  const hasta = fuente.slice(0, offset);
  const lineas = hasta.split("\n");
  return {
    line: lineas.length,
    column: lineas[lineas.length - 1].length + 1,
  };
}

function posicionDeError(
  error: YAMLError,
  fuente: string,
): { line: number | null; column: number | null } {
  const declarada = error.linePos?.[0];
  if (declarada) return { line: declarada.line, column: declarada.col };
  return posicionDesdeOffset(fuente, error.pos?.[0] ?? -1);
}

function issue(
  severity: TopologyIssue["severity"],
  message: string,
  line: number | null = null,
  column: number | null = null,
): TopologyIssue {
  return { severity, message, line, column };
}

/** Nivel de la capa para el auto-layout (super-spine 0, spine 1, leaf 2, hosts 3). */
export function inferirNivel(fuentes: string[]): number {
  const textoUnido = fuentes.filter(Boolean).join(" ").toLowerCase();
  if (/super[-_ ]?spine/.test(textoUnido)) return 0;
  if (/spine/.test(textoUnido)) return 1;
  if (/leaf/.test(textoUnido)) return 2;
  if (/(\bhost\b|\bclient\b|\bserver\b|\blinux\b|\balpine\b|\bfrr\b|\bpc\b|endpoint)/.test(textoUnido)) {
    return 3;
  }
  return 2;
}

function leerLabels(
  bruto: unknown,
  nombre: string,
  issues: TopologyIssue[],
): Record<string, string> {
  if (bruto == null) return {};
  if (typeof bruto === "string") {
    issues.push(
      issue(
        "warning",
        `El nodo '${nombre}' declara 'labels' como texto; se ignoran sus posiciones gráficas.`,
      ),
    );
    return {};
  }
  if (!esObjeto(bruto)) return {};
  const labels: Record<string, string> = {};
  for (const [clave, valor] of Object.entries(bruto)) {
    const textoValor = texto(valor);
    if (textoValor !== null) labels[clave] = textoValor;
  }
  return labels;
}

function leerPosicion(labels: Record<string, string>): ClabPosition | null {
  const x = numero(labels["graph-posX"] ?? labels["graph-posx"]);
  const y = numero(labels["graph-posY"] ?? labels["graph-posy"]);
  if (x === null || y === null) return null;
  return { x, y };
}

interface OpcionesEndpoint {
  /** El endpoint viene de la lista `links[].endpoints`, que Containerlab solo admite como cadena. */
  enLista?: boolean;
  /** Número del enlace (1-based) para el mensaje del issue. */
  enlace?: number | null;
}

function parsearEndpoint(
  bruto: unknown,
  issues: TopologyIssue[],
  opciones: OpcionesEndpoint = {},
): ClabEndpoint | null {
  if (typeof bruto === "string") {
    const indice = bruto.indexOf(":");
    if (indice <= 0) {
      issues.push(
        issue(
          "warning",
          `Endpoint de enlace con formato no reconocido: '${bruto}'. Se esperaba "nodo:interfaz".`,
        ),
      );
      return null;
    }
    return {
      node: bruto.slice(0, indice).trim(),
      interface: bruto.slice(indice + 1).trim() || null,
      iface: bruto.slice(indice + 1).trim() || null,
      mac: null,
      ipv4: null,
      ipv6: null,
    };
  }
  if (!esObjeto(bruto)) return null;
  const node = texto(bruto.node) ?? texto(bruto.nodo);
  const contexto = opciones.enlace != null ? `El enlace #${opciones.enlace} declara` : "El endpoint declara";
  if (!node) {
    issues.push(
      issue(
        opciones.enLista ? "error" : "warning",
        `${contexto} un endpoint sin 'node'; se omite el extremo.`,
      ),
    );
    return null;
  }
  // Containerlab 0.83 falla al desplegar con `cannot unmarshal !!map into string`: la lista
  // `links.endpoints` solo acepta cadenas "nodo:interfaz". El singular `endpoint` (macvlan,
  // host-interface) sí admite mapa, así que solo se marca error dentro de la lista.
  if (opciones.enLista) {
    issues.push(
      issue(
        "error",
        `${contexto} el endpoint de '${node}' como mapa. Containerlab 0.83 solo acepta cadenas "nodo:interfaz" en 'links.endpoints' (por ejemplo endpoints: ["r1:eth1", "r2:eth1"]); el formato con node/iface/ipv4 no es válido y el despliegue falla.`,
      ),
    );
  }
  const iface = texto(bruto.interface) ?? texto(bruto.iface) ?? texto(bruto.interfaz);
  return {
    node,
    interface: iface,
    iface,
    mac: texto(bruto.mac),
    ipv4: texto(bruto.ipv4) ?? texto(bruto["ipv4-address"]),
    ipv6: texto(bruto.ipv6) ?? texto(bruto["ipv6-address"]),
  };
}

/**
 * Parsea y valida un `.clab.yml`. Es una función PURA (sin fs) y nunca lanza por errores de
 * sintaxis: devuelve `issues` con severidad para que la UI pueda mostrarlos.
 */
export function parseContainerlabTopology(
  yamlText: string,
  opts?: { maxNodes?: number },
): ParsedTopology {
  const issues: TopologyIssue[] = [];
  const maxNodos = Math.max(1, opts?.maxNodes ?? MAX_NODOS_POR_DEFECTO);
  const vacia: ParsedTopology = {
    name: "",
    prefix: null,
    groups: [],
    nodes: [],
    links: [],
    issues,
  };

  const fuente = String(yamlText ?? "");
  if (!fuente.trim()) {
    issues.push(issue("error", "El YAML está vacío."));
    return vacia;
  }

  const doc = parseDocument(fuente, { prettyErrors: false });
  for (const error of doc.errors) {
    const pos = posicionDeError(error, fuente);
    issues.push(issue("error", error.message, pos.line, pos.column));
  }
  for (const warning of doc.warnings) {
    const pos = posicionDeError(warning, fuente);
    issues.push(issue("warning", warning.message, pos.line, pos.column));
  }
  if (doc.errors.length > 0) return vacia;

  let datos: unknown;
  try {
    datos = doc.toJS({ maxAliasCount: 200 });
  } catch (error) {
    issues.push(
      issue(
        "error",
        `No se pudo interpretar el YAML: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    return vacia;
  }

  if (!esObjeto(datos)) {
    issues.push(issue("error", "La raíz del YAML debe ser un mapa."));
    return vacia;
  }

  const nombreLab = texto(datos.name) ?? "";
  if (!nombreLab) {
    issues.push(issue("error", "Falta el campo obligatorio 'name' del laboratorio."));
  } else if (!NOMBRE_LAB_RE.test(nombreLab)) {
    issues.push(
      issue(
        "error",
        `El nombre del laboratorio '${nombreLab}' no es válido (solo letras, números, guion y guion bajo; máximo 63).`,
      ),
    );
  }

  const topologia = esObjeto(datos.topology) ? datos.topology : {};
  const defaults = esObjeto(topologia.defaults) ? topologia.defaults : {};
  const kinds = esObjeto(topologia.kinds) ? topologia.kinds : {};
  const groups = esObjeto(topologia.groups) ? topologia.groups : {};

  const nodosBrutos = esObjeto(topologia.nodes) ? topologia.nodes : null;
  if (!nodosBrutos) {
    issues.push(
      issue("error", "No hay 'topology.nodes': un laboratorio Containerlab necesita al menos un nodo."),
    );
  }

  const nodos: ClabNode[] = [];
  if (nodosBrutos) {
    for (const [nombre, valor] of Object.entries(nodosBrutos)) {
      const bruto = esObjeto(valor) ? valor : {};
      if (!NOMBRE_NODO_RE.test(nombre)) {
        issues.push(
          issue(
            "error",
            `El nombre del nodo '${nombre}' no es válido (solo letras, números, punto, guion y guion bajo; máximo 128).`,
          ),
        );
      }

      const grupoNombre = texto(bruto.group) ?? texto(defaults.group) ?? null;
      const grupo = grupoNombre && esObjeto(groups[grupoNombre]) ? groups[grupoNombre] : null;
      const kindId = texto(bruto.kind) ?? texto(grupo?.kind) ?? texto(defaults.kind) ?? null;
      const kindDef = kindId && esObjeto(kinds[kindId]) ? kinds[kindId] : null;

      const image =
        texto(bruto.image) ??
        texto(grupo?.image) ??
        texto(kindDef?.image) ??
        texto(defaults.image) ??
        null;
      const type =
        texto(bruto.type) ??
        texto(grupo?.type) ??
        texto(kindDef?.type) ??
        texto(defaults.type) ??
        null;
      const startupConfig =
        texto(bruto["startup-config"]) ??
        texto(grupo?.["startup-config"]) ??
        texto(kindDef?.["startup-config"]) ??
        texto(defaults["startup-config"]) ??
        null;

      const labels = leerLabels(bruto.labels, nombre, issues);
      const position = leerPosicion(labels);
      const nivelDeclarado = numero(labels["graph-level"]);
      const level =
        nivelDeclarado !== null
          ? Math.max(0, Math.round(nivelDeclarado))
          : inferirNivel([nombre, grupoNombre ?? "", kindId ?? "", type ?? ""]);

      nodos.push({
        id: nombre,
        name: nombre,
        kind: kindId,
        image,
        type,
        group: grupoNombre,
        startupConfig,
        level,
        position,
        labels,
        icon: labels["graph-icon"] ?? null,
        graphGroup: labels["graph-group"] ?? null,
      });
    }
  }

  if (nodos.length === 0) {
    // Un `nodes: {}` es un borrador válido para editar después; solo el despliegue lo rechaza.
    if (nodosBrutos) {
      issues.push(
        issue("warning", "El laboratorio no tiene nodos todavía; añade al menos uno antes de desplegar."),
      );
    }
  } else if (nodos.length > maxNodos) {
    issues.push(
      issue(
        "error",
        `El laboratorio tiene ${nodos.length} nodos y el máximo permitido es ${maxNodos}.`,
      ),
    );
  }

  const indices = new Map(nodos.map((nodo) => [nodo.name, nodo]));
  const links: ClabLink[] = [];
  const enlacesBrutos = topologia.links;

  if (enlacesBrutos != null && !Array.isArray(enlacesBrutos)) {
    issues.push(issue("error", "'topology.links' debe ser una lista."));
  } else if (Array.isArray(enlacesBrutos)) {
    enlacesBrutos.forEach((bruto, indice) => {
      if (!esObjeto(bruto)) {
        issues.push(issue("warning", `El enlace #${indice + 1} no es un mapa; se omite.`));
        return;
      }

      const endpoints: ClabEndpoint[] = [];
      const lista = Array.isArray(bruto.endpoints) ? bruto.endpoints : null;
      if (lista) {
        for (const candidato of lista) {
          const endpoint = parsearEndpoint(candidato, issues, {
            enLista: true,
            enlace: indice + 1,
          });
          if (endpoint) endpoints.push(endpoint);
        }
      } else if (bruto.endpoint != null) {
        const endpoint = parsearEndpoint(bruto.endpoint, issues);
        if (endpoint) endpoints.push(endpoint);
      }

      const hostInterface = texto(bruto["host-interface"]);
      if (hostInterface && !endpoints.some((endpoint) => endpoint.node === "host")) {
        endpoints.push({
          node: "host",
          interface: hostInterface,
          iface: hostInterface,
          mac: null,
          ipv4: null,
          ipv6: null,
        });
      }

      if (endpoints.length === 0) {
        issues.push(
          issue("warning", `El enlace #${indice + 1} no declara endpoints; se omite.`),
        );
        return;
      }
      if (endpoints.length < 2) {
        issues.push(
          issue(
            "warning",
            `El enlace #${indice + 1} solo declara un extremo; Containerlab normalmente necesita dos.`,
          ),
        );
      }

      for (const endpoint of endpoints) {
        if (endpoint.node !== "host" && !indices.has(endpoint.node)) {
          issues.push(
            issue(
              "warning",
              `El enlace #${indice + 1} referencia el nodo '${endpoint.node}', que no existe en 'topology.nodes'.`,
            ),
          );
        }
      }

      links.push({
        id: `link-${indice}`,
        index: indice,
        endpoints,
        type: texto(bruto.type),
        mtu: numero(bruto.mtu),
        label: texto(bruto.label),
        hostInterface,
      });
    });
  }

  const prefix = nombreLab ? `clab-${nombreLab}` : null;
  return {
    name: nombreLab,
    prefix,
    groups: Object.keys(groups).sort(),
    nodes: nodos,
    links,
    issues,
  };
}

/**
 * Auto-layout determinista SOLO para nodos sin posición. Cada nivel es una fila centrada;
 * el espaciado (280x190) es mayor que el tamaño de tarjeta de la UI para que no se solapen.
 */
export function layoutTopology(
  topology: ParsedTopology,
): Record<string, ClabPosition> {
  const niveles = new Map<number, ClabNode[]>();
  for (const nodo of topology.nodes) {
    if (nodo.position) continue;
    const lista = niveles.get(nodo.level) ?? [];
    lista.push(nodo);
    niveles.set(nodo.level, lista);
  }

  const posiciones: Record<string, ClabPosition> = {};
  for (const [nivel, nodos] of [...niveles.entries()].sort((a, b) => a[0] - b[0])) {
    nodos.forEach((nodo, indice) => {
      posiciones[nodo.name] = {
        x: Math.round((indice - (nodos.length - 1) / 2) * ESPACIADO_HORIZONTAL),
        y: Math.round(nivel * ESPACIADO_VERTICAL),
      };
    });
  }
  return posiciones;
}

/**
 * Escribe `graph-posX`/`graph-posY` con `yaml` (Document) para preservar comentarios y el
 * formato del resto del archivo. Crea el mapa `labels` si falta. Los nodos ausentes se
 * ignoran (la UI puede enviar posiciones de un snapshot anterior del editor).
 */
export function applyPositionsToYaml(
  yamlText: string,
  positions: Record<string, ClabPosition>,
): string {
  const fuente = String(yamlText ?? "");
  const doc = parseDocument(fuente, { prettyErrors: false });
  if (doc.errors.length > 0) {
    const primero = doc.errors[0];
    const pos = posicionDeError(primero, fuente);
    throw new ContainerlabError(
      "INVALID_YAML",
      `No se pueden aplicar posiciones: el YAML tiene errores (línea ${pos.line ?? "?"}).`,
      primero.message,
    );
  }

  for (const [nombre, posicion] of Object.entries(positions ?? {})) {
    if (!Number.isFinite(posicion?.x) || !Number.isFinite(posicion?.y)) continue;
    const nodo = doc.getIn(["topology", "nodes", nombre]);
    if (nodo == null) continue;
    doc.setIn(["topology", "nodes", nombre, "labels", "graph-posX"], String(Math.round(posicion.x)));
    doc.setIn(["topology", "nodes", nombre, "labels", "graph-posY"], String(Math.round(posicion.y)));
  }

  return doc.toString({ lineWidth: 0 });
}

/** Cambia `name` preservando comentarios y formato. */
export function withLabName(yamlText: string, name: string): string {
  const fuente = String(yamlText ?? "");
  const doc = parseDocument(fuente, { prettyErrors: false });
  if (doc.errors.length > 0) {
    throw new ContainerlabError(
      "INVALID_YAML",
      "No se puede cambiar el nombre: el YAML tiene errores.",
      doc.errors[0].message,
    );
  }
  doc.setIn(["name"], name);
  return doc.toString({ lineWidth: 0 });
}

function nodoPlantilla(
  kind: string,
  image: string,
  x: number,
  y: number,
): Record<string, unknown> {
  return {
    kind,
    image,
    labels: {
      "graph-posX": String(x),
      "graph-posY": String(y),
    },
  };
}

/** Plantillas mínimas y válidas para arrancar un laboratorio desde cero. */
export function generateTopologyTemplate(
  template: TopologyTemplateInfo["id"],
  name: string,
): string {
  const lab = validateLabName(name || "lab");
  const cabecera =
    "# Plantilla Containerlab generada por Packet Tools\n" +
    "# Las posiciones del editor viven en labels graph-posX / graph-posY.\n";

  let cuerpo: Record<string, unknown>;

  if (template === "frr-pair") {
    cuerpo = {
      name: lab,
      topology: {
        nodes: {
          r1: nodoPlantilla("linux", IMAGENES.frr, -140, 0),
          r2: nodoPlantilla("linux", IMAGENES.frr, 140, 0),
        },
        links: [{ endpoints: ["r1:eth1", "r2:eth1"] }],
      },
    };
  } else if (template === "linux-pair") {
    cuerpo = {
      name: lab,
      topology: {
        nodes: {
          h1: nodoPlantilla("linux", IMAGENES.linux, -140, 0),
          h2: nodoPlantilla("linux", IMAGENES.linux, 140, 0),
        },
        links: [{ endpoints: ["h1:eth1", "h2:eth1"] }],
      },
    };
  } else if (template === "spine-leaf") {
    const nodos: Record<string, unknown> = {
      spine1: nodoPlantilla("arista_ceos", IMAGENES.ceos, -140, 0),
      spine2: nodoPlantilla("arista_ceos", IMAGENES.ceos, 140, 0),
      leaf1: nodoPlantilla("nokia_srlinux", IMAGENES.srl, -280, ESPACIADO_VERTICAL),
      leaf2: nodoPlantilla("nokia_srlinux", IMAGENES.srl, 0, ESPACIADO_VERTICAL),
      leaf3: nodoPlantilla("nokia_srlinux", IMAGENES.srl, 280, ESPACIADO_VERTICAL),
    };
    const links: Array<{ endpoints: string[] }> = [];
    const hojas = ["leaf1", "leaf2", "leaf3"];
    ["spine1", "spine2"].forEach((spine, indiceSpine) => {
      hojas.forEach((leaf, indiceLeaf) => {
        links.push({
          endpoints: [
            `${spine}:eth${indiceLeaf + 1}`,
            `${leaf}:e1-${indiceSpine + 1}`,
          ],
        });
      });
    });
    cuerpo = { name: lab, topology: { nodes: nodos, links } };
  } else {
    cuerpo = {
      name: lab,
      topology: {
        nodes: {
          node1: nodoPlantilla("linux", IMAGENES.linux, 0, 0),
        },
        links: [],
      },
    };
  }

  return cabecera + stringify(cuerpo, { lineWidth: 0 });
}

export function topologyTemplates(): TopologyTemplateInfo[] {
  return [
    { id: "blank", label: "Vacío", description: "Un único nodo linux listo para editar." },
    { id: "frr-pair", label: "Par FRR", description: "Dos routers FRR enlazados por eth1." },
    { id: "linux-pair", label: "Par Linux", description: "Dos contenedores Alpine enlazados." },
    {
      id: "spine-leaf",
      label: "Spine-Leaf",
      description: "Dos spines Arista cEOS y tres hojas Nokia SR Linux en malla completa.",
    },
  ];
}

export interface TopologyNodeSpec {
  name: string;
  kind: string;
  image?: string | null;
  group?: string | null;
  mgmtIpv4?: string | null;
  labels?: Record<string, string> | null;
  position?: { x: number; y: number } | null;
}

export interface TopologyLinkSpec {
  from: string;
  to: string;
  type?: string | null;
}

export interface TopologyGroupSpec {
  name: string;
  kind?: string | null;
  image?: string | null;
}

export interface TopologySpec {
  name: string;
  nodes: TopologyNodeSpec[];
  links?: TopologyLinkSpec[];
  groups?: TopologyGroupSpec[];
  autoLayout?: boolean;
}

export interface TopologyEditSpec {
  addNodes?: TopologyNodeSpec[];
  addLinks?: TopologyLinkSpec[];
  removeNodes?: string[];
  removeLinks?: Array<{ from: string; to: string }>;
  autoLayout?: boolean;
}

export interface TopologyChanges {
  nodesAdded: number;
  nodesRemoved: number;
  linksAdded: number;
  linksRemoved: number;
}

const NOMBRE_NODO_SPEC_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const NOMBRE_GRUPO_SPEC_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KIND_SPEC_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const INTERFAZ_SPEC_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const TIPO_ENLACE_SPEC_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const IPV4_SPEC_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/;
const NOMBRES_RESERVADOS = new Set(["__proto__", "prototype", "constructor"]);

interface SpecEndpoint {
  node: string;
  iface: string | null;
}

interface GrupoNormalizado {
  kind: string | null;
  image: string | null;
}

function validarNombreReservado(nombre: string, tipo: "nodo" | "grupo"): void {
  if (NOMBRES_RESERVADOS.has(nombre)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El nombre de ${tipo} '${nombre}' está reservado por JavaScript; elige otro.`,
    );
  }
}

function catalogoDeKinds(): Map<string, KindInfo> {
  return new Map(kindCatalog().map((kind) => [kind.id, kind]));
}

function validarIpv4(valor: string, nombre: string): void {
  const coincidencia = IPV4_SPEC_RE.exec(valor);
  const octetos = coincidencia?.slice(1, 5).map(Number) ?? [];
  const prefijo = coincidencia?.[5] != null ? Number(coincidencia[5]) : null;
  if (
    !coincidencia ||
    octetos.some((octeto) => octeto > 255) ||
    (prefijo !== null && prefijo > 32)
  ) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El nodo '${nombre}' declara 'mgmtIpv4' inválido: '${valor}'. Usa una IPv4 como 172.20.20.10 o 172.20.20.10/24.`,
    );
  }
}

function validarKind(kind: string, nombre: string): void {
  if (!KIND_SPEC_RE.test(kind)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El kind '${kind}' de '${nombre}' no es válido: usa letras, números, punto, guion y guion bajo.`,
    );
  }
}

function normalizarGrupos(
  grupos: TopologyGroupSpec[] | undefined,
  catalogo: Map<string, KindInfo>,
): {
  nodosYaml: Record<string, unknown>;
  nombres: Set<string>;
  definiciones: Map<string, GrupoNormalizado>;
} {
  const nodosYaml: Record<string, unknown> = Object.create(null);
  const nombres = new Set<string>();
  const definiciones = new Map<string, GrupoNormalizado>();
  for (const grupo of grupos ?? []) {
    const nombre = String(grupo?.name ?? "").trim();
    if (!nombre) {
      throw new ContainerlabError("INVALID_TOPOLOGY", "Cada grupo necesita un 'name'.");
    }
    validarNombreReservado(nombre, "grupo");
    if (!NOMBRE_GRUPO_SPEC_RE.test(nombre)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El nombre del grupo '${nombre}' no es válido: letras, números, guion y guion bajo (máximo 64, empezando por letra o número).`,
      );
    }
    if (nombres.has(nombre)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El grupo '${nombre}' está duplicado: los nombres de grupo deben ser únicos.`,
      );
    }
    nombres.add(nombre);

    const kind = texto(grupo.kind);
    const image = texto(grupo.image);
    if (kind) validarKind(kind, nombre);
    const info = kind ? catalogo.get(kind) : undefined;
    if (kind && !info && !image) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El kind '${kind}' del grupo '${nombre}' no está en el catálogo; indica 'image' explícitamente.`,
      );
    }
    const imagenFinal = image ?? info?.defaultImage ?? null;
    definiciones.set(nombre, { kind: kind ?? null, image: imagenFinal });
    const definicion: Record<string, unknown> = {};
    if (kind) definicion.kind = kind;
    if (imagenFinal) definicion.image = imagenFinal;
    nodosYaml[nombre] = definicion;
  }
  return { nodosYaml, nombres, definiciones };
}

function nodoParaYaml(
  nodo: TopologyNodeSpec,
  catalogo: Map<string, KindInfo>,
  grupos: Set<string>,
  definicionesGrupos: Map<string, GrupoNormalizado> = new Map(),
): { nombre: string; definicion: Record<string, unknown> } {
  const nombre = String(nodo?.name ?? "").trim();
  if (!nombre) {
    throw new ContainerlabError("INVALID_TOPOLOGY", "Cada nodo necesita un 'name'.");
  }
  validarNombreReservado(nombre, "nodo");
  if (!NOMBRE_NODO_SPEC_RE.test(nombre)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El nombre del nodo '${nombre}' no es válido: letras, números, punto, guion y guion bajo (máximo 128, empezando por letra o número).`,
    );
  }

  const kind = texto(nodo.kind);
  if (!kind) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El nodo '${nombre}' necesita un 'kind' (por ejemplo frr, linux, nokia_srlinux).`,
    );
  }
  validarKind(kind, nombre);

  const grupo = texto(nodo.group);
  if (grupo && !grupos.has(grupo)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El nodo '${nombre}' referencia el grupo '${grupo}', que no está declarado en 'groups'.`,
    );
  }

  const info = catalogo.get(kind);
  const defGrupo = grupo ? definicionesGrupos.get(grupo) : undefined;
  const image = texto(nodo.image) ?? defGrupo?.image ?? info?.defaultImage ?? null;
  if (!image) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El kind '${kind}' no está en el catálogo; indica 'image' explícitamente para el nodo '${nombre}' (por ejemplo 'vendor/imagen:tag').`,
    );
  }

  const mgmtIpv4 = texto(nodo.mgmtIpv4);
  if (mgmtIpv4) validarIpv4(mgmtIpv4, nombre);

  const labels: Record<string, string> = Object.create(null);
  for (const [clave, valor] of Object.entries(nodo.labels ?? {})) {
    const claveLimpia = String(clave ?? "").trim();
    if (!claveLimpia) continue;
    labels[claveLimpia] = valor == null ? "" : String(valor).trim();
  }
  if (nodo.position) {
    const { x, y } = nodo.position;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `La posición del nodo '${nombre}' necesita 'x' e 'y' numéricos.`,
      );
    }
    labels["graph-posX"] = String(Math.round(x));
    labels["graph-posY"] = String(Math.round(y));
  }

  const definicion: Record<string, unknown> = { kind, image };
  if (grupo) definicion.group = grupo;
  if (mgmtIpv4) definicion["mgmt-ipv4"] = mgmtIpv4;
  if (Object.keys(labels).length > 0) definicion.labels = labels;
  return { nombre, definicion };
}

function endpointDesdeSpec(valor: string, campo: "from" | "to"): SpecEndpoint {
  const limpio = String(valor ?? "").trim();
  if (!limpio) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El enlace no declara '${campo}': usa "nodo" o "nodo:interfaz".`,
    );
  }
  const indice = limpio.indexOf(":");
  const nodo = indice >= 0 ? limpio.slice(0, indice).trim() : limpio;
  const iface = indice >= 0 ? limpio.slice(indice + 1).trim() : "";
  if (!nodo || !NOMBRE_NODO_SPEC_RE.test(nodo)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El extremo '${limpio}' no es válido: usa "nodo" o "nodo:interfaz" con un nombre de nodo válido.`,
    );
  }
  if (indice >= 0 && !iface) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El extremo '${limpio}' no declara la interfaz después de ':'.`,
    );
  }
  if (iface && !INTERFAZ_SPEC_RE.test(iface)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `La interfaz '${iface}' del extremo '${limpio}' no es válida (ejemplo esperado: eth1 o e1-1).`,
    );
  }
  return { node: nodo, iface: iface || null };
}

const INTERFAZ_AUTO_MAX = 128;

function registrarInterfazUsada(
  usadas: Map<string, Set<string>>,
  nodo: string,
  iface: string,
): void {
  const lista = usadas.get(nodo) ?? new Set<string>();
  lista.add(iface);
  usadas.set(nodo, lista);
}

/** Registra las interfaces declaradas explícitamente en los extremos `nodo:iface`. */
function registrarInterfacesDeclaradas(
  links: TopologyLinkSpec[] | undefined,
  usadas: Map<string, Set<string>>,
): void {
  for (const link of links ?? []) {
    for (const valor of [link?.from, link?.to]) {
      const limpio = String(valor ?? "").trim();
      const indice = limpio.indexOf(":");
      if (indice <= 0) continue;
      const nodo = limpio.slice(0, indice).trim();
      const iface = limpio.slice(indice + 1).trim();
      if (nodo && iface) registrarInterfazUsada(usadas, nodo, iface);
    }
  }
}

/**
 * Asigna la primera interfaz libre del nodo (`ethN` o `e1-N` para Nokia SR Linux/SR-SIM)
 * cuando el extremo no la declara. Containerlab necesita siempre `nodo:interfaz`.
 */
function asignarInterfaz(
  endpoint: SpecEndpoint,
  kinds: Map<string, string>,
  usadas: Map<string, Set<string>>,
): SpecEndpoint {
  if (endpoint.iface) {
    registrarInterfazUsada(usadas, endpoint.node, endpoint.iface);
    return endpoint;
  }
  const estilo = estiloInterfazKind(kinds.get(endpoint.node) ?? "");
  const lista = usadas.get(endpoint.node) ?? new Set<string>();
  usadas.set(endpoint.node, lista);
  for (let indice = 1; indice <= INTERFAZ_AUTO_MAX; indice += 1) {
    const nombre = nombreInterfaz(estilo, indice);
    if (lista.has(nombre)) continue;
    lista.add(nombre);
    return { node: endpoint.node, iface: nombre };
  }
  throw new ContainerlabError(
    "INVALID_TOPOLOGY",
    `El nodo '${endpoint.node}' agota las ${INTERFAZ_AUTO_MAX} interfaces disponibles; indica la interfaz explícitamente.`,
  );
}

function claveEndpoint(endpoint: SpecEndpoint): string {
  return `${endpoint.node}:${endpoint.iface ?? ""}`;
}

function claveEnlace(desde: SpecEndpoint, hasta: SpecEndpoint): string {
  return [claveEndpoint(desde), claveEndpoint(hasta)].sort().join("|");
}

function enlaceParaYaml(
  link: TopologyLinkSpec,
  nodos: Set<string>,
  existentes: Set<string>,
  contexto: {
    /** Kind por nodo: decide el estilo de la interfaz autoasignada (ethN vs e1-N). */
    kinds?: Map<string, string>;
    /** Interfaces ya usadas por nodo; se completa con las autoasignadas. */
    usadas?: Map<string, Set<string>>;
  } = {},
): Record<string, unknown> {
  const desde = endpointDesdeSpec(link?.from, "from");
  const hasta = endpointDesdeSpec(link?.to, "to");
  const etiqueta = `${desde.node} -> ${hasta.node}`;
  for (const endpoint of [desde, hasta]) {
    if (endpoint.node === "host") {
      throw new ContainerlabError(
        "UNSUPPORTED",
        `El enlace ${etiqueta} usa 'host': esta tool no crea enlaces hacia el host. Usa 'clab_save_topology' con 'host-interface' o edita el YAML.`,
      );
    }
    if (!nodos.has(endpoint.node)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El enlace ${etiqueta} referencia el nodo '${endpoint.node}', que no existe en la topología.`,
      );
    }
  }
  if (desde.node === hasta.node) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El enlace ${etiqueta} une el nodo '${desde.node}' consigo mismo; usa dos nodos distintos.`,
    );
  }
  const type = texto(link.type);
  if (type && !TIPO_ENLACE_SPEC_RE.test(type)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El tipo de enlace '${type}' no es válido: usa minúsculas, números, guion y guion bajo (máximo 32, por ejemplo veth o macvlan).`,
    );
  }
  const clave = claveEnlace(desde, hasta);
  if (existentes.has(clave)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El enlace ${etiqueta} está duplicado: cada par de extremos solo puede aparecer una vez.`,
    );
  }
  existentes.add(clave);

  // El duplicado se decide con los extremos declarados; después la interfaz se completa para
  // que Containerlab reciba siempre cadenas "nodo:interfaz" (nunca objetos).
  const kinds = contexto.kinds ?? new Map<string, string>();
  const usadas = contexto.usadas ?? new Map<string, Set<string>>();
  const desdeFinal = asignarInterfaz(desde, kinds, usadas);
  const hastaFinal = asignarInterfaz(hasta, kinds, usadas);

  const salida: Record<string, unknown> = {};
  salida.endpoints = [
    `${desdeFinal.node}:${String(desdeFinal.iface)}`,
    `${hastaFinal.node}:${String(hastaFinal.iface)}`,
  ];
  if (type) salida.type = type;
  return salida;
}

function aValorJs(valor: unknown): unknown {
  if (
    valor &&
    typeof valor === "object" &&
    typeof (valor as { toJSON?: unknown }).toJSON === "function"
  ) {
    try {
      return (valor as { toJSON: () => unknown }).toJSON();
    } catch {
      return valor;
    }
  }
  return valor;
}

function endpointsDeEnlaceBruto(bruto: unknown): SpecEndpoint[] {
  const plano = aValorJs(bruto);
  if (!esObjeto(plano)) return [];
  const lista = Array.isArray(plano.endpoints)
    ? plano.endpoints
    : plano.endpoint != null
      ? [plano.endpoint]
      : [];
  const salida: SpecEndpoint[] = [];
  for (const valor of lista) {
    if (typeof valor === "string") {
      const indice = valor.indexOf(":");
      if (indice <= 0) {
        const nodo = valor.trim();
        if (nodo) salida.push({ node: nodo, iface: null });
        continue;
      }
      salida.push({
        node: valor.slice(0, indice).trim(),
        iface: valor.slice(indice + 1).trim() || null,
      });
      continue;
    }
    if (!esObjeto(valor)) continue;
    const nodo = texto(valor.node) ?? texto(valor.nodo);
    if (!nodo) continue;
    salida.push({
      node: nodo,
      iface: texto(valor.interface) ?? texto(valor.iface) ?? texto(valor.interfaz),
    });
  }
  const hostInterface = texto(plano["host-interface"]);
  if (hostInterface && !salida.some((endpoint) => endpoint.node === "host")) {
    salida.push({ node: "host", iface: hostInterface });
  }
  return salida;
}

function claveDeEnlaceBruto(bruto: unknown): string | null {
  const endpoints = endpointsDeEnlaceBruto(bruto);
  if (endpoints.length < 2) return null;
  return endpoints.map(claveEndpoint).sort().join("|");
}

function coincideEnlace(
  endpoints: SpecEndpoint[],
  desde: SpecEndpoint,
  hasta: SpecEndpoint,
): boolean {
  if (endpoints.length !== 2) return false;
  const coincide = (a: SpecEndpoint, b: SpecEndpoint) =>
    a.node === b.node && (b.iface === null || a.iface === b.iface);
  return (
    (coincide(endpoints[0], desde) && coincide(endpoints[1], hasta)) ||
    (coincide(endpoints[0], hasta) && coincide(endpoints[1], desde))
  );
}

function erroresDeTopologia(topology: ParsedTopology): TopologyIssue[] {
  return topology.issues.filter((topologyIssue) => topologyIssue.severity === "error");
}

function fallarSiHayErrores(topology: ParsedTopology, contexto: string): void {
  const errores = erroresDeTopologia(topology);
  if (errores.length > 0) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `${contexto}: ${errores[0].message}`,
      JSON.stringify(errores.slice(0, 10)),
    );
  }
}

/**
 * Construye un `.clab.yml` válido a partir de una especificación (nodos, enlaces y grupos).
 * Es PURA: no escribe en disco. Valida nombres, kinds, imágenes por defecto, grupos, enlaces
 * y aplica auto-layout a los nodos sin posición cuando `autoLayout !== false`.
 */
export function buildTopologyFromSpec(
  spec: TopologySpec,
  options?: { maxNodes?: number },
): { name: string; yaml: string; topology: ParsedTopology } {
  const maxNodos = Math.max(1, options?.maxNodes ?? MAX_NODOS_POR_DEFECTO);
  const nombre = validateLabName(String(spec?.name ?? "").trim());
  const nodosSpec = Array.isArray(spec?.nodes) ? spec.nodes : [];
  if (nodosSpec.length === 0) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      "El esquema necesita al menos un nodo en 'nodes'.",
    );
  }
  if (nodosSpec.length > maxNodos) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El esquema tiene ${nodosSpec.length} nodos y el máximo permitido es ${maxNodos}.`,
    );
  }

  const catalogo = catalogoDeKinds();
  const grupos = normalizarGrupos(spec.groups, catalogo);
  const nodos: Record<string, unknown> = Object.create(null);
  const usados = new Set<string>();
  const kinds = new Map<string, string>();
  for (const nodoSpec of nodosSpec) {
    const { nombre: nombreNodo, definicion } = nodoParaYaml(
      nodoSpec,
      catalogo,
      grupos.nombres,
      grupos.definiciones,
    );
    if (usados.has(nombreNodo)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El nodo '${nombreNodo}' está duplicado: los nombres de nodo deben ser únicos.`,
      );
    }
    usados.add(nombreNodo);
    nodos[nombreNodo] = definicion;
    kinds.set(nombreNodo, String(definicion.kind ?? ""));
  }

  const enlaces: Record<string, unknown>[] = [];
  const clavesEnlace = new Set<string>();
  const interfacesUsadas = new Map<string, Set<string>>();
  registrarInterfacesDeclaradas(spec.links, interfacesUsadas);
  for (const link of spec.links ?? []) {
    enlaces.push(
      enlaceParaYaml(link, usados, clavesEnlace, { kinds, usadas: interfacesUsadas }),
    );
  }

  const cuerpo: Record<string, unknown> = {
    name: nombre,
    topology: {
      nodes: nodos,
      links: enlaces,
    },
  };
  if (grupos.nombres.size > 0) {
    (cuerpo.topology as Record<string, unknown>).groups = grupos.nodosYaml;
  }

  let salida = new Document(cuerpo).toString({ lineWidth: 0 });
  if (spec.autoLayout !== false) {
    const inicial = parseContainerlabTopology(salida, { maxNodes: maxNodos });
    const posiciones = layoutTopology(inicial);
    if (Object.keys(posiciones).length > 0) salida = applyPositionsToYaml(salida, posiciones);
  }

  const topology = parseContainerlabTopology(salida, { maxNodes: maxNodos });
  fallarSiHayErrores(topology, "El esquema generado no es válido");
  return { name: topology.name, yaml: salida, topology };
}

/**
 * Edita un `.clab.yml` existente preservando comentarios y orden: añade nodos/enlaces, los
 * elimina y valida el resultado. Es PURA: no escribe en disco. `changes` refleja los conteos
 * reales aplicados (incluidos los enlaces borrados junto a un nodo).
 */
export function editTopologyYaml(
  yamlTexto: string,
  edits: TopologyEditSpec = {},
  options?: { maxNodes?: number },
): { yaml: string; topology: ParsedTopology; changes: TopologyChanges } {
  const maxNodos = Math.max(1, options?.maxNodes ?? MAX_NODOS_POR_DEFECTO);
  const fuente = String(yamlTexto ?? "");
  if (!fuente.trim()) {
    throw new ContainerlabError("INVALID", "No hay YAML que editar.");
  }

  const doc = parseDocument(fuente, { prettyErrors: false });
  if (doc.errors.length > 0) {
    throw new ContainerlabError(
      "INVALID_YAML",
      `El YAML actual tiene errores de sintaxis: ${doc.errors[0].message}`,
    );
  }

  const inicial = parseContainerlabTopology(fuente, { maxNodes: maxNodos });
  fallarSiHayErrores(inicial, "La topología actual no es válida");

  const catalogo = catalogoDeKinds();
  const grupos = new Set(inicial.groups);
  const definicionesGrupos = new Map<string, GrupoNormalizado>();
  for (const nombreGrupo of inicial.groups) {
    const bruto = aValorJs(doc.getIn(["topology", "groups", nombreGrupo]));
    const definicion = esObjeto(bruto) ? bruto : {};
    definicionesGrupos.set(nombreGrupo, {
      kind: texto(definicion.kind),
      image: texto(definicion.image),
    });
  }
  const nombres = new Set(inicial.nodes.map((nodo) => nodo.name));
  const kinds = new Map<string, string>();
  for (const nodo of inicial.nodes) kinds.set(nodo.name, nodo.kind ?? "");

  const secuenciaBruta = doc.getIn(["topology", "links"]);
  const items: unknown[] = isSeq(secuenciaBruta) ? secuenciaBruta.items : [];
  const indicesAEliminar = new Set<number>();

  for (const objetivo of edits.removeLinks ?? []) {
    const desde = endpointDesdeSpec(objetivo?.from, "from");
    const hasta = endpointDesdeSpec(objetivo?.to, "to");
    const coincidencias: number[] = [];
    items.forEach((item, indice) => {
      if (indicesAEliminar.has(indice)) return;
      if (coincideEnlace(endpointsDeEnlaceBruto(item), desde, hasta)) {
        coincidencias.push(indice);
      }
    });
    if (coincidencias.length === 0) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `No existe un enlace entre '${objetivo?.from}' y '${objetivo?.to}' en la topología.`,
      );
    }
    if (coincidencias.length > 1 && (!desde.iface || !hasta.iface)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `Hay ${coincidencias.length} enlaces entre '${objetivo?.from}' y '${objetivo?.to}'; indica las interfaces exactas (por ejemplo "${desde.node}:eth1" y "${hasta.node}:eth1") para borrar solo uno.`,
      );
    }
    indicesAEliminar.add(coincidencias[0]);
  }

  const nodosAEliminar = new Set<string>();
  for (const valor of edits.removeNodes ?? []) {
    const nombre = String(valor ?? "").trim();
    if (!nombre) {
      throw new ContainerlabError("INVALID_TOPOLOGY", "Los nombres de 'removeNodes' no pueden estar vacíos.");
    }
    if (!nombres.has(nombre)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `No existe el nodo '${nombre}' en la topología.`,
      );
    }
    nodosAEliminar.add(nombre);
  }

  if (nodosAEliminar.size > 0) {
    items.forEach((item, indice) => {
      if (indicesAEliminar.has(indice)) return;
      const endpoints = endpointsDeEnlaceBruto(item);
      if (endpoints.some((endpoint) => nodosAEliminar.has(endpoint.node))) {
        indicesAEliminar.add(indice);
      }
    });
  }

  for (const nodo of nodosAEliminar) nombres.delete(nodo);
  if (indicesAEliminar.size > 0 && isSeq(secuenciaBruta)) {
    [...indicesAEliminar]
      .sort((a, b) => b - a)
      .forEach((indice) => secuenciaBruta.items.splice(indice, 1));
  }
  for (const nodo of nodosAEliminar) {
    doc.deleteIn(["topology", "nodes", nodo]);
  }

  const nodosAgregados: string[] = [];
  for (const nodoSpec of edits.addNodes ?? []) {
    const { nombre, definicion } = nodoParaYaml(
      nodoSpec,
      catalogo,
      grupos,
      definicionesGrupos,
    );
    if (nombres.has(nombre)) {
      throw new ContainerlabError(
        "INVALID_TOPOLOGY",
        `El nodo '${nombre}' ya existe: los nombres de nodo deben ser únicos.`,
      );
    }
    doc.setIn(["topology", "nodes", nombre], definicion);
    nombres.add(nombre);
    kinds.set(nombre, String(definicion.kind ?? ""));
    nodosAgregados.push(nombre);
  }

  const clavesEnlace = new Set<string>();
  for (const item of items) {
    const clave = claveDeEnlaceBruto(item);
    if (clave) clavesEnlace.add(clave);
  }
  const enlacesAgregados = edits.addLinks ?? [];
  if (enlacesAgregados.length > 0) {
    const existente = doc.getIn(["topology", "links"]);
    if (!isSeq(existente)) doc.setIn(["topology", "links"], doc.createNode([]));
    const secuencia = doc.getIn(["topology", "links"]);
    const interfacesUsadas = new Map<string, Set<string>>();
    for (const item of items) {
      for (const endpoint of endpointsDeEnlaceBruto(item)) {
        if (endpoint.iface) {
          registrarInterfazUsada(interfacesUsadas, endpoint.node, endpoint.iface);
        }
      }
    }
    registrarInterfacesDeclaradas(enlacesAgregados, interfacesUsadas);
    for (const link of enlacesAgregados) {
      const enlace = enlaceParaYaml(link, nombres, clavesEnlace, {
        kinds,
        usadas: interfacesUsadas,
      });
      if (isSeq(secuencia)) secuencia.add(enlace);
    }
  }

  if (nombres.size === 0) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      "La topología no puede quedar sin nodos; añade al menos uno antes de eliminar el último.",
    );
  }
  if (nombres.size > maxNodos) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `La topología tendría ${nombres.size} nodos y el máximo permitido es ${maxNodos}.`,
    );
  }

  let salida = doc.toString({ lineWidth: 0 });
  if (edits.autoLayout !== false && nodosAgregados.length > 0) {
    const intermedia = parseContainerlabTopology(salida, { maxNodes: maxNodos });
    fallarSiHayErrores(intermedia, "La topología editada no es válida");
    const posiciones = layoutTopology(intermedia);
    const soloNuevos: Record<string, ClabPosition> = Object.create(null);
    for (const nombre of nodosAgregados) {
      const posicion = posiciones[nombre];
      if (posicion) soloNuevos[nombre] = posicion;
    }
    if (Object.keys(soloNuevos).length > 0) salida = applyPositionsToYaml(salida, soloNuevos);
  }

  const topology = parseContainerlabTopology(salida, { maxNodes: maxNodos });
  fallarSiHayErrores(topology, "La topología editada no es válida");
  return {
    yaml: salida,
    topology,
    changes: {
      nodesAdded: nodosAgregados.length,
      nodesRemoved: nodosAEliminar.size,
      linksAdded: enlacesAgregados.length,
      linksRemoved: indicesAEliminar.size,
    },
  };
}

function estadoDeFila(valor: unknown): RuntimeNodeState {
  const crudo = String(valor ?? "").trim().toLowerCase();
  if (crudo === "running" || crudo === "up" || crudo.startsWith("up ")) return "running";
  if (["exited", "created", "dead", "stopped", "down"].includes(crudo)) return "stopped";
  if (/\b(exited|dead|created|stopped|down)\b/.test(crudo)) return "stopped";
  if (crudo === "paused" || crudo === "pause" || crudo.includes("paused")) return "paused";
  if (["restarting", "starting", "created_starting"].includes(crudo) || crudo.includes("restarting")) {
    return "starting";
  }
  if (["removing", "destroying"].includes(crudo) || crudo.includes("removing")) return "destroying";
  return "unknown";
}

function saludDeFila(status: unknown): RuntimeNodeHealth {
  const textoEstado = String(status ?? "").toLowerCase();
  if (!textoEstado) return "unknown";
  if (textoEstado.includes("unhealthy")) return "unhealthy";
  if (textoEstado.includes("(healthy)") || /\bhealthy\b/.test(textoEstado)) return "healthy";
  if (textoEstado.includes("health: starting") || textoEstado.includes("starting")) return "starting";
  if (/\bup\b/.test(textoEstado)) return "healthy";
  return "unknown";
}

function partirDireccion(valor: unknown): { direccion: string | null; prefijo: string | null } {
  const crudo = texto(valor);
  if (!crudo) return { direccion: null, prefijo: null };
  const [direccion, prefijo] = crudo.split("/");
  return { direccion: direccion.trim() || null, prefijo: prefijo ?? null };
}

function normalizarFilas(rows: unknown, labName: string): Record<string, unknown>[] {
  if (Array.isArray(rows)) return rows.filter(esObjeto);
  if (!esObjeto(rows)) return [];

  if (Array.isArray(rows.lab)) return rows.lab.filter(esObjeto);
  if (Array.isArray(rows.containers)) return rows.containers.filter(esObjeto);
  if (Array.isArray(rows[labName])) return (rows[labName] as unknown[]).filter(esObjeto);

  for (const valor of Object.values(rows)) {
    if (Array.isArray(valor)) return valor.filter(esObjeto);
  }

  if ("container_name" in rows || "containerName" in rows || "lab_name" in rows) return [rows];
  return [];
}

function nombreCortoDeContenedor(
  contenedor: string,
  labName: string,
  topology?: ParsedTopology,
): string {
  if (!contenedor) return "";
  for (const nodo of topology?.nodes ?? []) {
    if (contenedor === nodo.name || contenedor.endsWith(`-${nodo.name}`)) {
      return nodo.name;
    }
  }
  const prefijoClab = `clab-${labName}-`;
  let corto = contenedor;
  if (corto.startsWith(prefijoClab)) {
    corto = corto.slice(prefijoClab.length);
  } else if (corto.startsWith("clab-")) {
    const partes = corto.split("-");
    corto = partes.slice(2).join("-") || corto;
  }
  return corto || contenedor;
}

/**
 * Parser defensivo para `containerlab inspect --format json`. Acepta `{lab:[rows]}`,
 * `{containers:[rows]}`, un array plano, un mapa de laboratorio -> filas o una fila suelta.
 */
export function inspectRowsToStatus(
  labName: string,
  rows: unknown,
  topology?: ParsedTopology,
): LabRuntimeStatus {
  const filas = normalizarFilas(rows, labName);
  const nodes: RuntimeNode[] = filas.map((fila) => {
    const contenedor =
      texto(fila.container_name) ??
      texto(fila.containerName) ??
      texto(fila.name) ??
      texto(fila.container) ??
      "";
    const estadoCrudo = fila.state ?? fila.state_status ?? fila.status;
    const estado = estadoDeFila(fila.state ?? fila.state_status ?? fila.status);
    const ipv4 = partirDireccion(fila.ipv4_address ?? fila.ipv4);
    const ipv6 = partirDireccion(fila.ipv6_address ?? fila.ipv6);
    const containerId = texto(fila.container_id) ?? texto(fila.containerId);
    return {
      name: nombreCortoDeContenedor(contenedor, labName, topology),
      container: contenedor,
      containerName: contenedor,
      containerId,
      state: estado,
      health: saludDeFila(fila.status ?? fila.health ?? estadoCrudo),
      image: texto(fila.image) ?? null,
      kind: texto(fila.kind) ?? null,
      ipv4: ipv4.direccion,
      ipv4Prefix: ipv4.prefijo,
      ipv6: ipv6.direccion,
      ipv6Prefix: ipv6.prefijo,
      interfaces: [],
    };
  });

  const updatedAt = new Date().toISOString();
  const enEjecucion = nodes.filter((nodo) => nodo.state === "running").length;
  const state: LabRuntimeStatus["state"] =
    nodes.length === 0
      ? "stopped"
      : enEjecucion === nodes.length
        ? "running"
        : enEjecucion === 0
          ? "stopped"
          : "partial";

  return {
    lab: labName,
    deployed: filas.length > 0,
    state,
    nodes,
    updatedAt,
    inspectAt: updatedAt,
    error: null,
  };
}

/** Catálogo de kinds con la imagen por defecto y el comando de consola esperado. */
export function kindCatalog(): KindInfo[] {
  return [
    {
      id: "nokia_srlinux",
      label: "Nokia SR Linux",
      family: "Nokia",
      icon: "nokia",
      color: "#0f62fe",
      defaultImage: IMAGENES.srl,
      consoleCommand: "sr_cli",
      description: "Router Linux de Nokia; CLI propia sobre SR Linux.",
    },
    {
      id: "nokia_srsim",
      label: "Nokia SR-SIM",
      family: "Nokia",
      icon: "nokia",
      color: "#123f8e",
      defaultImage: "ghcr.io/nokia/srsim:latest",
      consoleCommand: "sr_cli",
      description: "Simulador Nokia SR OS; CLI propia.",
    },
    {
      id: "arista_ceos",
      label: "Arista cEOS",
      family: "Arista",
      icon: "arista",
      color: "#f97316",
      defaultImage: IMAGENES.ceos,
      consoleCommand: "Cli",
      description: "Arista cEOS; requiere la imagen licenciada ceos.",
    },
    {
      id: "frr",
      label: "FRR",
      family: "Linux",
      icon: "linux",
      color: "#16a34a",
      defaultImage: IMAGENES.frr,
      consoleCommand: "vtysh",
      description: "Free Range Routing sobre Linux; vtysh para la CLI.",
    },
    {
      id: "linux",
      label: "Linux",
      family: "Linux",
      icon: "linux",
      color: "#64748b",
      defaultImage: IMAGENES.linux,
      consoleCommand: "bash",
      description: "Contenedor Linux genérico (host, cliente, servidor).",
    },
    {
      id: "sonic-vs",
      label: "SONiC VS",
      family: "SONiC",
      icon: "switch",
      color: "#0ea5e9",
      defaultImage: "docker-sonic-vs:latest",
      consoleCommand: "bash",
      description: "Switch SONiC en contenedor.",
    },
    {
      id: "cumulus_linux",
      label: "Cumulus Linux",
      family: "Cumulus",
      icon: "switch",
      color: "#22c55e",
      defaultImage: "networkop/cx:latest",
      consoleCommand: "bash",
      description: "Switch Cumulus Linux (NVUE/FRR).",
    },
    {
      id: "juniper_crpd",
      label: "Juniper cRPD",
      family: "Juniper",
      icon: "juniper",
      color: "#15803d",
      defaultImage: "crpd:latest",
      consoleCommand: "cli",
      description: "Junos cRPD en contenedor Linux.",
    },
    {
      id: "juniper_vjunosrouter",
      label: "Juniper vJunos Router",
      family: "Juniper",
      icon: "juniper",
      color: "#166534",
      defaultImage: "vjunos-router:latest",
      consoleCommand: "cli",
      description: "Router virtual Junos (requiere imagen licenciada).",
    },
    {
      id: "cisco_iol",
      label: "Cisco IOL",
      family: "Cisco",
      icon: "cisco",
      color: "#1d4ed8",
      defaultImage: "vrnetlab/cisco_iol:17.12.01",
      consoleCommand: "bash",
      description: "IOS on Linux; imagen Cisco de laboratorio.",
    },
    {
      id: "cisco_xrd",
      label: "Cisco XRd",
      family: "Cisco",
      icon: "cisco",
      color: "#1e3a8a",
      defaultImage: "ios-xr/xrd-control-plane:latest",
      consoleCommand: "bash",
      description: "IOS XR control-plane en contenedor.",
    },
    {
      id: "vyosnetworks_vyos",
      label: "VyOS",
      family: "VyOS",
      icon: "linux",
      color: "#7c3aed",
      defaultImage: "vyos:latest",
      consoleCommand: "bash",
      description: "Router VyOS; CLI de configuración propia.",
    },
    {
      id: "mikrotik_chr",
      label: "MikroTik CHR",
      family: "MikroTik",
      icon: "router",
      color: "#0ea5e9",
      defaultImage: "mikrotik/chr:7.24.5",
      consoleCommand: "sh",
      description: "RouterOS CHR con la imagen oficial de MikroTik.",
    },
    {
      id: "generic_vm",
      label: "VM genérica",
      family: "Virtual",
      icon: "server",
      color: "#475569",
      defaultImage: "generic_vm:latest",
      consoleCommand: "bash",
      description: "Máquina virtual genérica vía vrnetlab.",
    },
  ];
}

const RUTA_CONFIG_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const EXTENSION_RESERVADA_RE = /\.(?:clab\.ya?ml|ya?ml|json)$/i;

function validarRutaConfig(configPath: string, prefix?: string): string {
  const limpio = String(configPath ?? "").trim().replace(/\\/g, "/");
  if (!limpio) {
    throw new ContainerlabError("INVALID", "La ruta del startup-config está vacía.");
  }
  if (limpio.length > 255) {
    throw new ContainerlabError("INVALID", "La ruta del startup-config supera 255 caracteres.");
  }
  if (limpio.startsWith("/") || /^[A-Za-z]:/.test(limpio)) {
    throw new ContainerlabError(
      "INVALID",
      "La ruta del startup-config debe ser relativa a la raíz del laboratorio (sin '/' inicial).",
    );
  }
  const partes = limpio.split("/");
  if (partes.some((parte) => !parte || parte === "." || parte === "..")) {
    throw new ContainerlabError(
      "INVALID",
      "La ruta del startup-config no puede contener '..', '.' ni segmentos vacíos.",
    );
  }
  if (!RUTA_CONFIG_RE.test(limpio)) {
    throw new ContainerlabError(
      "INVALID",
      "La ruta del startup-config solo admite letras, números, '.', '_', '-' y '/'.",
    );
  }
  if (partes.some((parte) => parte.startsWith("."))) {
    throw new ContainerlabError(
      "INVALID",
      "La ruta del startup-config no puede incluir segmentos ocultos (que empiezan por '.').",
    );
  }
  if (EXTENSION_RESERVADA_RE.test(limpio)) {
    throw new ContainerlabError(
      "INVALID",
      "La ruta del startup-config no puede usar extensiones .clab.yml, .yml, .yaml ni .json.",
    );
  }
  if (prefix) {
    const base = String(prefix).trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (!base || base.includes("..") || base.startsWith("/")) {
      throw new ContainerlabError("INVALID", "El prefijo del startup-config no es válido.");
    }
    if (!limpio.startsWith(`${base}/`)) {
      throw new ContainerlabError(
        "INVALID",
        `El startup-config debe vivir dentro de '${base}/'; recibido: '${limpio}'.`,
      );
    }
  }
  return limpio;
}

export interface ClosTopologyInput {
  name: string;
  superSpines?: number;
  spines: number;
  leaves: number;
  kind?: string;
  image?: string;
  hostsPerLeaf?: number;
  groupPrefix?: string;
}

export interface ClosTopologySummary {
  superSpines: number;
  spines: number;
  leaves: number;
  hosts: number;
  nodes: number;
  links: number;
  groups: string[];
  kind: string;
  interfaceStyle: "eth" | "srl";
}

function enteroEnRango(
  valor: unknown,
  campo: string,
  minimo: number,
  maximo: number,
): number {
  if (valor === undefined || valor === null) {
    if (minimo === 0) return 0;
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `Falta '${campo}': usa un valor entre ${minimo} y ${maximo}.`,
    );
  }
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < minimo || numero > maximo) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `'${campo}' debe ser un entero entre ${minimo} y ${maximo} (recibido: ${String(valor)}).`,
    );
  }
  return numero;
}

function estiloInterfazKind(kind: string): "eth" | "srl" {
  const id = kind.trim().toLowerCase();
  return id.includes("srlinux") || id.includes("srsim") ? "srl" : "eth";
}

function nombreInterfaz(estilo: "eth" | "srl", indice: number): string {
  return estilo === "srl" ? `e1-${indice}` : `eth${indice}`;
}

/**
 * Genera un laboratorio CLOS (super-spine -> spine -> leaf -> hosts) como especificación
 * estructurada y lo compila con `buildTopologyFromSpec`. PURA: no escribe en disco.
 */
export function generateClosTopologySpec(
  input: ClosTopologyInput,
  options?: { maxNodes?: number },
): {
  name: string;
  yaml: string;
  topology: ParsedTopology;
  summary: ClosTopologySummary;
} {
  const superSpines = enteroEnRango(input?.superSpines, "superSpines", 0, 8);
  const spines = enteroEnRango(input?.spines, "spines", 1, 16);
  const leaves = enteroEnRango(input?.leaves, "leaves", 1, 32);
  const hostsPerLeaf = enteroEnRango(input?.hostsPerLeaf, "hostsPerLeaf", 0, 8);

  const kind = String(input?.kind ?? "").trim() || "frr";
  if (!KIND_SPEC_RE.test(kind)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El kind '${kind}' no es válido: usa letras, números, punto, guion y guion bajo.`,
    );
  }
  const image = texto(input?.image) ?? undefined;
  const prefijo = texto(input?.groupPrefix);
  if (prefijo && !NOMBRE_GRUPO_SPEC_RE.test(prefijo)) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `'groupPrefix' no es válido: usa letras, números, guion y guion bajo (máximo 64).`,
    );
  }

  const estilo = estiloInterfazKind(kind);
  const catalogo = catalogoDeKinds();
  const info = catalogo.get(kind);
  const imagenSwitches = image ?? info?.defaultImage ?? undefined;
  if (!imagenSwitches) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El kind '${kind}' no está en el catálogo; indica 'image' explícitamente.`,
    );
  }
  const imagenHosts = catalogo.get("linux")?.defaultImage ?? IMAGENES.linux;

  const grupo = (base: string): string => (prefijo ? `${prefijo}-${base}` : base);
  const grupos: TopologyGroupSpec[] = [
    { name: grupo("spines"), kind, image: imagenSwitches },
    { name: grupo("leaves"), kind, image: imagenSwitches },
  ];
  if (superSpines > 0) {
    grupos.unshift({ name: grupo("super-spines"), kind, image: imagenSwitches });
  }
  if (hostsPerLeaf > 0) {
    grupos.push({ name: grupo("hosts"), kind: "linux", image: imagenHosts });
  }

  const nodos: TopologyNodeSpec[] = [];
  const estilos = new Map<string, "eth" | "srl">();
  const contadores = new Map<string, number>();

  const centrar = (indice: number, total: number, y: number) => ({
    x: Math.round((indice - (total - 1) / 2) * 240),
    y,
  });

  const agregarCapa = (
    prefijoNodo: string,
    cantidad: number,
    y: number,
    kindNodo: string,
    imageNodo: string,
    grupoNodo: string,
    estiloNodo: "eth" | "srl",
  ): string[] => {
    const nombres: string[] = [];
    for (let indice = 1; indice <= cantidad; indice += 1) {
      const nombre = `${prefijoNodo}${indice}`;
      nombres.push(nombre);
      nodos.push({
        name: nombre,
        kind: kindNodo,
        image: imageNodo,
        group: grupoNodo,
        position: centrar(indice - 1, cantidad, y),
      });
      estilos.set(nombre, estiloNodo);
    }
    return nombres;
  };

  const superSpineNames =
    superSpines > 0
      ? agregarCapa("super-spine", superSpines, 0, kind, imagenSwitches, grupo("super-spines"), estilo)
      : [];
  const spineNames = agregarCapa("spine", spines, 200, kind, imagenSwitches, grupo("spines"), estilo);
  const leafNames = agregarCapa("leaf", leaves, 400, kind, imagenSwitches, grupo("leaves"), estilo);

  const hostNames = new Map<string, string[]>();
  if (hostsPerLeaf > 0) {
    leafNames.forEach((leaf, indice) => {
      const hosts: string[] = [];
      for (let host = 1; host <= hostsPerLeaf; host += 1) {
        const total = leaves * hostsPerLeaf;
        const posicion = indice * hostsPerLeaf + (host - 1);
        const nombre = `host-${indice + 1}-${host}`;
        hosts.push(nombre);
        nodos.push({
          name: nombre,
          kind: "linux",
          image: imagenHosts,
          group: grupo("hosts"),
          position: centrar(posicion, total, 600),
        });
        estilos.set(nombre, "eth");
      }
      hostNames.set(leaf, hosts);
    });
  }

  const enlaces: TopologyLinkSpec[] = [];
  const conectar = (izquierda: string, derecha: string): void => {
    const interfaz = (nodo: string): string => {
      const siguiente = (contadores.get(nodo) ?? 0) + 1;
      contadores.set(nodo, siguiente);
      return nombreInterfaz(estilos.get(nodo) ?? "eth", siguiente);
    };
    enlaces.push({
      from: `${izquierda}:${interfaz(izquierda)}`,
      to: `${derecha}:${interfaz(derecha)}`,
    });
  };

  for (const superior of superSpineNames) {
    for (const spine of spineNames) conectar(superior, spine);
  }
  for (const spine of spineNames) {
    for (const leaf of leafNames) conectar(spine, leaf);
  }
  for (const leaf of leafNames) {
    for (const host of hostNames.get(leaf) ?? []) conectar(leaf, host);
  }

  const construido = buildTopologyFromSpec(
    {
      name: String(input?.name ?? ""),
      nodes: nodos,
      links: enlaces,
      groups: grupos,
      autoLayout: false,
    },
    options,
  );

  return {
    name: construido.name,
    yaml: construido.yaml,
    topology: construido.topology,
    summary: {
      superSpines,
      spines,
      leaves,
      hosts: leaves * hostsPerLeaf,
      nodes: nodos.length,
      links: enlaces.length,
      groups: grupos.map((item) => item.name),
      kind,
      interfaceStyle: estilo,
    },
  };
}

/**
 * Fija `topology.nodes[node].startup-config` conservando comentarios y orden. PURA.
 *
 * `options.prefix` confina la ruta a una carpeta (por ejemplo `configs/<lab>/`) y
 * `options.maxNodes` valida el resultado contra el límite del entorno. Si el YAML resultante
 * tuviera issues de severidad error, lanza `INVALID_TOPOLOGY`.
 */
export function setNodeStartupConfig(
  yamlTexto: string,
  node: string,
  configPath: string,
  options?: { maxNodes?: number; prefix?: string },
): { yaml: string; topology: ParsedTopology } {
  const fuente = String(yamlTexto ?? "");
  if (!fuente.trim()) {
    throw new ContainerlabError("INVALID", "No hay YAML que actualizar.");
  }
  const nombre = String(node ?? "").trim();
  if (!nombre) {
    throw new ContainerlabError("INVALID_TOPOLOGY", "Indica el nodo cuyo startup-config se actualiza.");
  }
  const ruta = validarRutaConfig(configPath, options?.prefix);

  const doc = parseDocument(fuente, { prettyErrors: false });
  if (doc.errors.length > 0) {
    throw new ContainerlabError(
      "INVALID_YAML",
      `El YAML tiene errores de sintaxis: ${doc.errors[0].message}`,
    );
  }
  if (doc.getIn(["topology", "nodes", nombre]) == null) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `No existe el nodo '${nombre}' en la topología.`,
    );
  }

  doc.setIn(["topology", "nodes", nombre, "startup-config"], ruta);
  const salida = doc.toString({ lineWidth: 0 });
  const topology = parseContainerlabTopology(salida, {
    maxNodes: Math.max(1, options?.maxNodes ?? 10_000),
  });
  const errores = topology.issues.filter((issue) => issue.severity === "error");
  if (errores.length > 0) {
    throw new ContainerlabError(
      "INVALID_TOPOLOGY",
      `El YAML con el startup-config no es válido: ${errores[0].message}`,
      JSON.stringify(errores.slice(0, 10)),
    );
  }
  return { yaml: salida, topology };
}

export function validateLabName(name: string): string {
  const limpio = String(name ?? "").trim();
  if (!NOMBRE_LAB_RE.test(limpio)) {
    throw new ContainerlabError(
      "INVALID_NAME",
      "Nombre de laboratorio no válido: usa letras, números, guion y guion bajo (máximo 63, empezando por letra o número).",
      limpio || null,
    );
  }
  return limpio;
}

export function labFileName(name: string): string {
  return `${validateLabName(name)}.clab.yml`;
}

/**
 * Resuelve la ruta del archivo sin tocar el disco. Se construye a mano (no `node:path`)
 * porque el mismo helper se usa con raíces remotas (`~/packet-tools/labs`) y locales.
 */
export function resolveLabFile(root: string, name: string): string {
  const archivo = labFileName(name);
  const raiz = String(root ?? "").replace(/[\\/]+$/, "");
  if (!raiz) {
    throw new ContainerlabError("INVALID", "La raíz de laboratorios no está configurada.");
  }
  if (raiz.includes("..")) {
    throw new ContainerlabError("INVALID_NAME", "La raíz de laboratorios no puede contener '..'.");
  }
  return `${raiz}/${archivo}`;
}
