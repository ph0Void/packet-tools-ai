import path from "node:path";
import {
  LineCounter,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  stringify,
} from "yaml";
import type { YAMLMap } from "yaml";
import { validationError } from "@/core/errors";
import type {
  ClabLink,
  ClabNode,
  ClabRuntimeNode,
  NetemOptions,
  ParsedTopology,
  TopologyIssue,
} from "./types";


const LAB_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/;
const NODE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const INTERFACE_RE = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,63}$/;
const ENDPOINT_RE =
  /^([A-Za-z0-9][A-Za-z0-9_.-]{0,127}):([A-Za-z0-9][A-Za-z0-9_./:-]{0,63})$/;
const NETEM_TIME_RE = /^\d+(\.\d+)?(us|ms|s)$/;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const MAX_NODES = 100;
const MAX_LINKS = 1000;
const POSITION_X_STEP = 280;
const POSITION_Y_STEP = 190;
const POSITION_MARGIN = 40;


interface PositionedIssue extends TopologyIssue {
  line: number | null;
  column: number | null;
}


function toRecord(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}


function toText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}


function toLabels(value: unknown): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [key, raw] of Object.entries(toRecord(value))) {
    const text = toText(raw);
    if (text !== null) labels[key] = text;
  }
  return labels;
}


function toNumber(value: unknown): number | null {
  const raw = typeof value === "number" ? value : Number(value);
  return Number.isFinite(raw) ? raw : null;
}


function jsonValue(node: unknown): unknown {
  if (node && typeof node === "object" && "toJSON" in node) {
    try {
      return (node as { toJSON(): unknown }).toJSON();
    } catch {
      return null;
    }
  }
  return null;
}


function positionOf(lineCounter: LineCounter, node: unknown): {
  line: number | null;
  column: number | null;
} {
  if (!node || typeof node !== "object" || !("range" in node)) {
    return { line: null, column: null };
  }
  const range = (node as { range?: [number, number, number] }).range;
  if (!range || typeof range[0] !== "number") {
    return { line: null, column: null };
  }
  const position = lineCounter.linePos(range[0]);
  return { line: position.line, column: position.col };
}


function issue(
  message: string,
  position: { line: number | null; column: number | null },
): PositionedIssue {
  return { message, line: position.line, column: position.column };
}


function endpointParts(endpoint: string): { node: string; iface: string } | null {
  const match = ENDPOINT_RE.exec(endpoint.trim());
  if (!match) return null;
  return { node: match[1], iface: match[2] };
}


function isEndpoint(value: string): boolean {
  return endpointParts(value) !== null;
}


function splitBrief(value: string): [string, string] | null {
  const text = value.trim();
  for (const separator of ["--", "-"]) {
    let index = text.indexOf(separator);
    while (index > 0 && index < text.length - separator.length) {
      const left = text.slice(0, index).trim();
      const right = text.slice(index + separator.length).trim();
      if (isEndpoint(left) && isEndpoint(right)) return [left, right];
      index = text.indexOf(separator, index + 1);
    }
  }
  return null;
}


function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
  }
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}


function endpointFromValue(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const data = toRecord(value);
    const node = toText(data.node);
    const iface = toText(data.interface);
    if (node && iface) return `${node}:${iface}`;
  }
  return null;
}


function endpointList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => endpointFromValue(item))
      .filter((item): item is string => item !== null);
  }
  const single = endpointFromValue(value);
  return single ? [single] : [];
}


function hostEndpoint(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? `host:${trimmed}` : null;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const data = toRecord(value);
    const iface = toText(data.interface);
    if (!iface) return null;
    const node = toText(data.node);
    return node ? `${node}:${iface}` : `host:${iface}`;
  }
  return null;
}


function resolveField(
  nodeData: Record<string, unknown>,
  groupData: Record<string, unknown>,
  kindData: Record<string, unknown>,
  defaults: Record<string, unknown>,
  field: string,
): string | null {
  return (
    toText(nodeData[field]) ??
    toText(groupData[field]) ??
    toText(kindData[field]) ??
    toText(defaults[field])
  );
}


function parseNode(
  name: string,
  nodeData: Record<string, unknown>,
  topologyData: Record<string, unknown>,
  position: { line: number | null; column: number | null },
  parsed: ParsedTopology,
): ClabNode | null {
  if (!NODE_NAME_RE.test(name)) {
    parsed.errors.push(
      issue(
        `Nombre de nodo inválido '${name}': debe empezar por letra o número y usar solo letras, números, '_', '.' o '-' (máximo 128).`,
        position,
      ),
    );
    return null;
  }

  const defaults = toRecord(topologyData.defaults);
  const kindConfigs = toRecord(topologyData.kinds);
  const groups = toRecord(topologyData.groups);

  const nodeGroups = [
    ...stringList(nodeData.groups),
    ...stringList(nodeData.group),
  ];
  const groupName = nodeGroups[0] ?? null;
  const groupData = groupName ? toRecord(groups[groupName]) : {};

  const kindName =
    toText(nodeData.kind) ??
    toText(groupData.kind) ??
    toText(defaults.kind);
  const kindData = kindName ? toRecord(kindConfigs[kindName]) : {};

  const labels = toLabels(nodeData.labels);
  const rawX = toNumber(labels["graph-posX"]);
  const rawY = toNumber(labels["graph-posY"]);
  const rawLevel = toNumber(labels["graph-level"]);

  return {
    name,
    kind: kindName,
    image: resolveField(nodeData, groupData, kindData, defaults, "image"),
    type: resolveField(nodeData, groupData, kindData, defaults, "type"),
    startupConfig: resolveField(
      nodeData,
      groupData,
      kindData,
      defaults,
      "startup-config",
    ),
    group: groupName,
    labels,
    position: rawX !== null && rawY !== null ? { x: rawX, y: rawY } : null,
    level: rawLevel,
  };
}


function parseLink(
  raw: unknown,
  position: { line: number | null; column: number | null },
  parsed: ParsedTopology,
): ClabLink | null {
  let endpoints: string[] = [];
  let type: string | null = null;
  let labels: Record<string, string> = {};

  if (typeof raw === "string") {
    const split = splitBrief(raw);
    if (!split) {
      parsed.errors.push(
        issue(
          `Enlace breve inválido '${raw.trim()}': usa el formato 'nodo:interfaz-nodo:interfaz'.`,
          position,
        ),
      );
      return null;
    }
    endpoints = [...split];
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const data = toRecord(raw);
    endpoints = endpointList(data.endpoints);
    if (endpoints.length === 0 && data.endpoint !== undefined) {
      const single = endpointFromValue(data.endpoint);
      if (single) {
        const split = splitBrief(single);
        endpoints = split ? [...split] : [single];
      }
    }
    const host = hostEndpoint(data["host-interface"]);
    if (host && endpoints.length === 1) {
      endpoints.push(host);
    }
    type = toText(data.type);
    labels = toLabels(data.labels);
  } else {
    parsed.errors.push(issue("Enlace con formato no reconocido.", position));
    return null;
  }

  if (endpoints.length !== 2) {
    parsed.errors.push(
      issue(
        `Cada enlace debe declarar exactamente dos extremos (encontrados ${endpoints.length}).`,
        position,
      ),
    );
    return null;
  }

  for (const endpoint of endpoints) {
    const parts = endpointParts(endpoint);
    if (!parts) {
      parsed.errors.push(
        issue(
          `Extremo de enlace inválido '${endpoint}': usa 'nodo:interfaz' con una interfaz válida.`,
          position,
        ),
      );
      return null;
    }
    if (parts.node !== "host") {
      const known = parsed.nodes.some((node) => node.name === parts.node);
      if (!known) {
        parsed.warnings.push(
          issue(
            `El enlace referencia el nodo '${parts.node}', que no está declarado en la topología.`,
            position,
          ),
        );
      }
    }
  }

  return {
    endpoints: [endpoints[0], endpoints[1]],
    type,
    labels,
    line: position.line,
    column: position.column,
  };
}


export function parseTopology(yamlText: string): ParsedTopology {
  const parsed: ParsedTopology = {
    name: null,
    prefix: null,
    nodes: [],
    links: [],
    errors: [],
    warnings: [],
  };

  if (!yamlText || yamlText.trim().length === 0) {
    parsed.errors.push({
      message: "La topología está vacía.",
      line: null,
      column: null,
    });
    return parsed;
  }

  const lineCounter = new LineCounter();
  let document: ReturnType<typeof parseDocument>;
  try {
    document = parseDocument(yamlText, { lineCounter, prettyErrors: false });
  } catch (error) {
    parsed.errors.push({
      message: `No se pudo analizar el YAML: ${
        error instanceof Error ? error.message : String(error)
      }`,
      line: null,
      column: null,
    });
    return parsed;
  }

  for (const error of document.errors) {
    const position = error.linePos?.[0];
    parsed.errors.push({
      message: error.message,
      line: position?.line ?? null,
      column: position?.col ?? null,
    });
  }

  if (!isMap(document.contents)) {
    parsed.errors.push({
      message: "La raíz de la topología debe ser un objeto YAML.",
      line: null,
      column: null,
    });
    return parsed;
  }

  const root = document.contents as YAMLMap;
  const nameNode = root.get("name", true);
  const nameValue = isScalar(nameNode) ? toText(nameNode.value) : null;
  parsed.name = nameValue;
  if (nameValue === null) {
    parsed.warnings.push({
      message:
        "La topología no declara 'name'; Containerlab usará el nombre del archivo.",
      line: null,
      column: null,
    });
  } else if (!LAB_NAME_RE.test(nameValue)) {
    parsed.errors.push(
      issue(
        `Nombre de laboratorio inválido '${nameValue}': debe empezar por letra o número y usar solo letras, números, '_' o '-' (máximo 63).`,
        positionOf(lineCounter, nameNode),
      ),
    );
  }

  const prefixNode = root.get("prefix", true);
  parsed.prefix = isScalar(prefixNode) ? toText(prefixNode.value) : null;

  let data: Record<string, unknown>;
  try {
    data = toRecord(document.toJS({ maxAliasCount: 100 }));
  } catch (error) {
    parsed.errors.push({
      message: `No se pudo interpretar el YAML: ${
        error instanceof Error ? error.message : String(error)
      }`,
      line: null,
      column: null,
    });
    return parsed;
  }

  const topologyNode = root.get("topology", true);
  if (!isMap(topologyNode)) {
    parsed.errors.push({
      message: "La topología debe declarar un objeto 'topology'.",
      line: null,
      column: null,
    });
    return parsed;
  }

  const topologyData = toRecord(data.topology);
  const resolvedNodes = toRecord(topologyData.nodes);
  const nodesNode = (topologyNode as YAMLMap).get("nodes", true);

  if (isMap(nodesNode)) {
    for (const pair of (nodesNode as YAMLMap).items) {
      const key = isScalar(pair.key) ? toText(pair.key.value) : null;
      if (!key) {
        parsed.errors.push(
          issue(
            "Cada nodo debe tener un nombre de texto como clave.",
            positionOf(lineCounter, pair.key),
          ),
        );
        continue;
      }
      const nodeData = toRecord(resolvedNodes[key]);
      const node = parseNode(
        key,
        nodeData,
        topologyData,
        positionOf(lineCounter, pair.key),
        parsed,
      );
      if (node) parsed.nodes.push(node);
    }
  } else {
    parsed.errors.push({
      message: "La topología debe declarar 'topology.nodes'.",
      line: null,
      column: null,
    });
  }

  if (parsed.nodes.length === 0) {
    parsed.errors.push({
      message: "La topología no declara ningún nodo.",
      line: null,
      column: null,
    });
  } else if (parsed.nodes.length > MAX_NODES) {
    parsed.errors.push({
      message: `La topología declara ${parsed.nodes.length} nodos; el máximo admitido es ${MAX_NODES}.`,
      line: null,
      column: null,
    });
  }

  const linksNode = (topologyNode as YAMLMap).get("links", true);
  const resolvedLinks = Array.isArray(topologyData.links) ? topologyData.links : null;
  if (isSeq(linksNode)) {
    linksNode.items.forEach((item, index) => {
      const resolved = resolvedLinks ? resolvedLinks[index] : undefined;
      const link = parseLink(
        resolved !== undefined
          ? resolved
          : isScalar(item)
            ? item.value
            : jsonValue(item),
        positionOf(lineCounter, item),
        parsed,
      );
      if (link) parsed.links.push(link);
    });
  } else if (linksNode !== undefined && linksNode !== null) {
    parsed.errors.push({
      message: "El campo 'topology.links' debe ser una lista.",
      line: null,
      column: null,
    });
  }

  if (parsed.links.length > MAX_LINKS) {
    parsed.errors.push({
      message: `La topología declara ${parsed.links.length} enlaces; el máximo admitido es ${MAX_LINKS}.`,
      line: null,
      column: null,
    });
  }

  return parsed;
}


function deriveLevel(node: ClabNode): number {
  const haystack = `${node.name} ${node.kind ?? ""} ${node.image ?? ""}`.toLowerCase();
  if (/super[-_ ]?spine/.test(haystack)) return 0;
  if (/spine/.test(haystack)) return 1;
  if (/leaf|tor\b/.test(haystack)) return 2;
  const kind = (node.kind ?? "").toLowerCase();
  if (kind === "host" || /\b(linux|alpine|ubuntu|debian|frr|host)\b/.test(haystack)) {
    return 3;
  }
  return 2;
}


export function layoutTopology(
  topology: ParsedTopology,
): Record<string, { x: number; y: number }> {
  const levels = new Map<number, string[]>();
  for (const node of topology.nodes) {
    if (node.position) continue;
    const level = node.level ?? deriveLevel(node);
    const names = levels.get(level) ?? [];
    names.push(node.name);
    levels.set(level, names);
  }

  const positions: Record<string, { x: number; y: number }> = {};
  for (const level of [...levels.keys()].sort((a, b) => a - b)) {
    const names = (levels.get(level) ?? []).slice().sort();
    names.forEach((name, index) => {
      positions[name] = {
        x: POSITION_MARGIN + index * POSITION_X_STEP,
        y: POSITION_MARGIN + level * POSITION_Y_STEP,
      };
    });
  }
  return positions;
}


export function applyPositions(
  yamlText: string,
  positions: Record<string, { x: number; y: number }>,
): string {
  const document = parseDocument(yamlText);
  if (document.errors.length > 0) {
    throw validationError(
      `No se pueden aplicar posiciones a un YAML inválido: ${document.errors[0].message}`,
      "Corrige el error de sintaxis (revisa containerlab_validate_topology) y vuelve a intentarlo.",
    );
  }
  if (!isMap(document.contents)) {
    throw validationError(
      "La raíz de la topología debe ser un objeto YAML.",
      "Usa un YAML con 'name' y 'topology.nodes'.",
    );
  }

  const nodes = document.get("topology")
    ? (document.getIn(["topology", "nodes"]) as unknown)
    : null;
  if (!isMap(nodes)) {
    throw validationError(
      "La topología no declara 'topology.nodes'.",
      "Crea la topología con containerlab_generate_topology o corrige el YAML.",
    );
  }

  for (const [name, position] of Object.entries(positions)) {
    const node = (nodes as YAMLMap).get(name, true);
    if (!isMap(node)) continue;
    document.setIn(
      ["topology", "nodes", name, "labels", "graph-posX"],
      String(position.x),
    );
    document.setIn(
      ["topology", "nodes", name, "labels", "graph-posY"],
      String(position.y),
    );
  }

  return document.toString({ lineWidth: 0 });
}


interface TemplateNode {
  kind: string;
  image: string;
  x: number;
  y: number;
  level?: number;
}


function templateNode(config: TemplateNode): Record<string, unknown> {
  return {
    kind: config.kind,
    image: config.image,
    labels: {
      "graph-posX": String(config.x),
      "graph-posY": String(config.y),
      ...(config.level !== undefined ? { "graph-level": String(config.level) } : {}),
    },
  };
}


function renderTopology(
  name: string,
  nodes: Record<string, Record<string, unknown>>,
  links: Array<{ endpoints: [string, string] }>,
): string {
  return stringify(
    {
      name,
      topology: {
        nodes,
        ...(links.length > 0 ? { links } : {}),
      },
    },
    { lineWidth: 0 },
  );
}


export function generateTopology(
  template: "blank" | "frr-pair" | "linux-pair" | "spine-leaf",
  name: string,
): string {
  const labName = validateLabName(name);

  if (template === "frr-pair") {
    return renderTopology(
      labName,
      {
        r1: templateNode({ kind: "linux", image: "frrouting/frr:latest", x: 40, y: 230 }),
        r2: templateNode({ kind: "linux", image: "frrouting/frr:latest", x: 320, y: 230 }),
      },
      [{ endpoints: ["r1:eth1", "r2:eth1"] }],
    );
  }

  if (template === "linux-pair") {
    return renderTopology(
      labName,
      {
        h1: templateNode({ kind: "linux", image: "alpine:latest", x: 40, y: 230 }),
        h2: templateNode({ kind: "linux", image: "alpine:latest", x: 320, y: 230 }),
      },
      [{ endpoints: ["h1:eth1", "h2:eth1"] }],
    );
  }

  if (template === "spine-leaf") {
    const nodes: Record<string, Record<string, unknown>> = {
      spine1: templateNode({ kind: "arista_ceos", image: "ceos:4.32.0F", x: 40, y: 230 }),
      spine2: templateNode({ kind: "arista_ceos", image: "ceos:4.32.0F", x: 320, y: 230 }),
      leaf1: templateNode({
        kind: "nokia_srlinux",
        image: "ghcr.io/nokia/srlinux:latest",
        x: 40,
        y: 420,
      }),
      leaf2: templateNode({
        kind: "nokia_srlinux",
        image: "ghcr.io/nokia/srlinux:latest",
        x: 320,
        y: 420,
      }),
      leaf3: templateNode({
        kind: "nokia_srlinux",
        image: "ghcr.io/nokia/srlinux:latest",
        x: 600,
        y: 420,
      }),
    };

    const links: Array<{ endpoints: [string, string] }> = [];
    for (const spine of ["spine1", "spine2"]) {
      for (const leaf of ["leaf1", "leaf2", "leaf3"]) {
        links.push({ endpoints: [`${spine}:eth${links.length + 1}`, `${leaf}:eth${links.length + 1}`] });
      }
    }

    return renderTopology(labName, nodes, links);
  }

  return renderTopology(
    labName,
    {
      node1: templateNode({ kind: "linux", image: "alpine:latest", x: 40, y: 230 }),
    },
    [],
  );
}


function stateFrom(value: unknown): string {
  const raw = String(value ?? "").toLowerCase();
  if (raw.includes("running")) return "running";
  if (raw.includes("paused")) return "paused";
  if (raw.includes("restarting")) return "restarting";
  if (raw.includes("exited") || raw.includes("stopped") || raw.includes("dead")) {
    return "stopped";
  }
  if (raw.includes("created")) return "created";
  return raw ? raw : "unknown";
}


function healthFrom(raw: Record<string, unknown>): "healthy" | "unhealthy" | "none" {
  const health = String(raw.health ?? raw.status ?? "").toLowerCase();
  if (health.includes("unhealthy")) return "unhealthy";
  if (health.includes("healthy")) return "healthy";
  return "none";
}


function looksLikeContainer(value: Record<string, unknown>): boolean {
  return ["name", "containerName", "state", "status", "kind", "image", "ipv4_address"]
    .some((key) => value[key] !== undefined);
}


function asInspectRows(
  values: unknown[],
  key: string | null = null,
): Array<{ key: string | null; value: Record<string, unknown> }> {
  return values.map((value) => ({ key, value: toRecord(value) }));
}


function inspectRows(
  rows: unknown,
  labName: string,
): Array<{ key: string | null; value: Record<string, unknown> }> {
  if (Array.isArray(rows)) return asInspectRows(rows);
  if (!rows || typeof rows !== "object") return [];

  const data = toRecord(rows);
  const named = data[labName];
  if (Array.isArray(named)) return asInspectRows(named);

  for (const key of ["lab", "containers"]) {
    if (Array.isArray(data[key])) return asInspectRows(data[key] as unknown[]);
  }

  const firstArray = Object.values(data).find((value) => Array.isArray(value));
  if (Array.isArray(firstArray)) return asInspectRows(firstArray);

  if (looksLikeContainer(data)) {
    return [{ key: null, value: data }];
  }

  return Object.entries(data)
    .filter(([, value]) => value && typeof value === "object" && !Array.isArray(value))
    .map(([key, value]) => ({ key, value: toRecord(value) }));
}


export function mapInspect(
  labName: string,
  rows: unknown,
  topology?: ParsedTopology,
): ClabRuntimeNode[] {
  const prefix = `clab-${labName}-`;
  const topologyNames = new Map<string, string>();
  for (const node of topology?.nodes ?? []) {
    topologyNames.set(node.name.toLowerCase(), node.name);
  }

  const result: ClabRuntimeNode[] = [];
  for (const { key, value } of inspectRows(rows, labName)) {
    const containerName =
      toText(value.name) ?? toText(value.containerName) ?? toText(key) ?? "";
    if (!containerName) continue;

    const containerLower = containerName.toLowerCase();
    let shortName = containerName;
    const direct = [...topologyNames.entries()].find(
      ([name]) =>
        containerLower === name || containerLower.endsWith(`-${name}`),
    );
    if (direct) {
      shortName = direct[1];
    } else {
      if (shortName.toLowerCase().startsWith(prefix.toLowerCase())) {
        shortName = shortName.slice(prefix.length);
      }
      const exact = topologyNames.get(shortName.toLowerCase());
      if (exact) {
        shortName = exact;
      } else {
        const withoutIndex = shortName.replace(/-\d+$/, "");
        const indexed = topologyNames.get(withoutIndex.toLowerCase());
        if (indexed) shortName = indexed;
      }
    }

    result.push({
      name: shortName,
      containerName,
      lab: toText(value.lab_name) ?? toText(value.labName) ?? toText(value.lab) ?? labName,
      kind: toText(value.kind),
      image: toText(value.image),
      state: stateFrom(value.state ?? value.status),
      health: healthFrom(value),
      ipv4:
        toText(value.ipv4_address) ??
        toText(value.ipv4Address) ??
        toText(value.IPv4Address) ??
        toText(value.ipv4),
    });
  }
  return result;
}


export function validateLabName(name: string): string {
  const value = (name ?? "").trim();
  if (!LAB_NAME_RE.test(value)) {
    throw validationError(
      `Nombre de laboratorio inválido '${value}': debe empezar por letra o número y usar solo letras, números, '_' o '-' (máximo 63).`,
      "Usa un nombre simple como 'lab-ospf' o 'spine-leaf-1'.",
    );
  }
  if (process.platform === "win32" && WINDOWS_RESERVED_NAME_RE.test(value)) {
    throw validationError(
      `El nombre '${value}' está reservado por Windows y no puede usarse como archivo.`,
      "Elige otro nombre, por ejemplo 'lab-con' o 'lab-ospf'.",
    );
  }
  return value;
}


export function labFileName(name: string): string {
  return `${validateLabName(name)}.clab.yml`;
}


export function resolveLabFile(labsDir: string, name: string): string {
  const fileName = labFileName(name);
  if (path.isAbsolute(fileName) || fileName.includes("/") || fileName.includes("\\")) {
    throw validationError(
      "El nombre del laboratorio no puede contener rutas ni separadores.",
      "Usa solo el nombre, por ejemplo 'lab-ospf'.",
    );
  }
  const base = path.resolve(labsDir);
  const file = path.resolve(base, fileName);
  if (file !== path.join(base, fileName) || !file.startsWith(base + path.sep)) {
    throw validationError(
      "La ruta de la topología sale de la carpeta de laboratorios.",
      "Revisa el nombre del laboratorio y la carpeta configurada.",
    );
  }
  return file;
}


export function validateCommand(command: string): string {
  const value = command ?? "";
  if (value.trim().length === 0) {
    throw validationError(
      "El comando está vacío.",
      "Indica un comando corto, por ejemplo 'ip addr show' o 'vtysh -c \"show ip route\"'.",
    );
  }
  if (value.length > 2000) {
    throw validationError(
      `El comando tiene ${value.length} caracteres; el máximo es 2000.`,
      "Divide la operación en comandos más cortos.",
    );
  }
  if (value.includes("\0")) {
    throw validationError(
      "El comando contiene un byte NUL y no es válido.",
      "Elimina caracteres de control del comando.",
    );
  }
  return value.trim();
}


export function validateInterface(name: string): string {
  const value = (name ?? "").trim();
  if (!INTERFACE_RE.test(value)) {
    throw validationError(
      `Interfaz inválida '${value}'.`,
      "Usa el nombre real de la interfaz del contenedor, por ejemplo 'eth1' o 'Ethernet1'.",
    );
  }
  return value;
}


export function validateNetem(input: NetemOptions): NetemOptions {
  const result: NetemOptions = {};

  if (input.delay !== undefined) {
    const value = String(input.delay).trim();
    if (!NETEM_TIME_RE.test(value)) {
      throw validationError(
        `Retardo inválido '${value}'.`,
        "Usa un tiempo con unidad, por ejemplo '100ms', '1s' o '500us'.",
      );
    }
    result.delay = value;
  }

  if (input.jitter !== undefined) {
    const value = String(input.jitter).trim();
    if (!NETEM_TIME_RE.test(value)) {
      throw validationError(
        `Jitter inválido '${value}'.`,
        "Usa un tiempo con unidad, por ejemplo '10ms' o '0.5s'.",
      );
    }
    result.jitter = value;
  }

  for (const field of ["loss", "corruption"] as const) {
    const raw = input[field];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw validationError(
        `El valor de '${field}' debe estar entre 0 y 100.`,
        "Indica un porcentaje, por ejemplo 5 para un 5 %.",
      );
    }
    result[field] = value;
  }

  if (input.rate !== undefined) {
    const value = Number(input.rate);
    if (!Number.isFinite(value) || value < 0 || value > 100_000_000) {
      throw validationError(
        "El valor de 'rate' debe estar entre 0 y 100000000.",
        "Indica el ancho de banda en bytes por segundo.",
      );
    }
    result.rate = value;
  }

  if (Object.keys(result).length === 0) {
    throw validationError(
      "No indicaste ninguna limitación que aplicar.",
      "Proporciona al menos delay, jitter, loss, corruption o rate.",
    );
  }

  return result;
}
