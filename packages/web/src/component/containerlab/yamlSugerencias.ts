import type { KindInfo, ParsedTopology } from "../../service/client/ContainerlabService";

export type TipoSugerencia = "key" | "kind" | "image" | "group" | "endpoint" | "value";

export interface Sugerencia {
  label: string;
  insertText: string;
  detail?: string;
  type: TipoSugerencia;
  replaceStart: number;
  replaceEnd: number;
}

export interface ContextoSugerencias {
  kinds: KindInfo[];
  images: string[];
  topology: ParsedTopology;
}

type Candidato = Omit<Sugerencia, "replaceStart" | "replaceEnd">;

function clave(nombre: string, detail?: string): Candidato {
  return { label: nombre, insertText: `${nombre}:`, type: "key", detail };
}

function valores(nombres: string[], tipo: TipoSugerencia, detail?: string): Candidato[] {
  return [...new Set(nombres.filter(Boolean))].map((nombre) => ({
    label: nombre,
    insertText: nombre,
    type: tipo,
    detail,
  }));
}

const RAIZ: Candidato[] = [
  { label: "name", insertText: "name: ", type: "key" },
  clave("prefix"),
  clave("topology"),
];

const TOPOLOGIA: Candidato[] = ["nodes", "links", "groups", "kinds", "defaults"].map((nombre) =>
  clave(nombre),
);

const NODO: Candidato[] = [
  "kind",
  "image",
  "group",
  "type",
  "labels",
  "mgmt-ipv4",
  "startup-config",
  "binds",
  "env",
  "exec",
  "cmd",
  "ports",
  "mgmt",
].map((nombre) => clave(nombre));

const ENLACE: Candidato[] = ["endpoints", "type", "host-interface", "mtu", "label"].map((nombre) =>
  clave(nombre),
);

const DEFAULTS: Candidato[] = [
  "kind",
  "image",
  "type",
  "labels",
  "prefix",
  "binds",
  "env",
  "exec",
  "cmd",
  "ports",
].map((nombre) => clave(nombre));

const ETIQUETAS: Candidato[] = [
  "graph-posX",
  "graph-posY",
  "clab-node-name",
  "mgmt-ipv4",
  "mgmt-ipv6",
  "topology",
  "family",
].map((nombre) => clave(nombre));

const KINDS_BASE = [
  "frr",
  "linux",
  "alpine",
  "ubuntu",
  "vyos",
  "cisco",
  "cisco_iol",
  "mikrotik_chr",
  "nokia_srlinux",
  "arista_ceos",
  "sonic",
  "cumulus",
  "bridge",
  "host",
  "firewall",
];

function rutaEn(yaml: string, cursor: number): string[] {
  const lineas = yaml.slice(0, cursor).split("\n");
  const pila: Array<{ indentacion: number; clave: string }> = [];
  for (let i = 0; i < lineas.length - 1; i += 1) {
    const linea = lineas[i] ?? "";
    if (!linea.trim() || /^\s*#/.test(linea)) continue;
    const encontrado = linea.match(/^(\s*)(?:-\s+)?([A-Za-z0-9_.-]+)\s*:/);
    if (!encontrado) continue;
    const indentacion = encontrado[1]?.length ?? 0;
    while (pila.length > 0 && (pila[pila.length - 1]?.indentacion ?? 0) >= indentacion) {
      pila.pop();
    }
    pila.push({ indentacion, clave: encontrado[2] ?? "" });
  }
  return pila.map((entrada) => entrada.clave);
}

function claveValor(textoLinea: string): { clave: string; valor: string } | null {
  const limpio = textoLinea.replace(/^\s*(?:-\s+)?/, "");
  const encontrado = limpio.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
  if (!encontrado) return null;
  return { clave: encontrado[1] ?? "", valor: encontrado[2] ?? "" };
}

function nombreKind(info: KindInfo): string | null {
  if (typeof info === "string") return info;
  return typeof info.name === "string" && info.name ? info.name : null;
}

function imagenPorDefecto(info: KindInfo): string | null {
  const valor = (info as { defaultImage?: unknown }).defaultImage;
  return typeof valor === "string" && valor ? valor : null;
}

function sugerenciasEndpoints(contexto: ContextoSugerencias): Candidato[] {
  const usos = new Map<string, number>();
  for (const enlace of contexto.topology.links) {
    for (const extremo of enlace.endpoints) {
      usos.set(extremo.node, (usos.get(extremo.node) ?? 0) + 1);
    }
  }
  return contexto.topology.nodes.map((nodo) => {
    const numero = (usos.get(nodo.name) ?? 0) + 1;
    const srlinux = /srlinux|srsim|nokia/i.test(nodo.kind);
    const iface = srlinux ? `e1-${numero}` : `eth${numero}`;
    return {
      label: `${nodo.name}:${iface}`,
      insertText: `${nodo.name}:${iface}`,
      type: "endpoint" as const,
      detail: nodo.kind,
    };
  });
}

function clavesPara(ruta: string[], contexto: ContextoSugerencias): Candidato[] {
  const ultima = ruta[ruta.length - 1] ?? null;
  if (ruta.length === 0) return RAIZ;
  if (ruta.length === 1 && ultima === "topology") return TOPOLOGIA;
  if (ruta.includes("labels")) return ETIQUETAS;
  if (ultima === "endpoints" || (ultima === "links" && ruta.length >= 2)) {
    return [...ENLACE, ...sugerenciasEndpoints(contexto)];
  }
  if (ultima === "mgmt") return ["ipv4", "ipv6"].map((nombre) => clave(nombre));
  if (ultima === "nodes") {
    return contexto.topology.nodes.map((nodo) => ({
      label: nodo.name,
      insertText: `${nodo.name}: {}`,
      type: "key" as const,
      detail: nodo.kind,
    }));
  }
  if (ruta.includes("links")) return ENLACE;
  if (ruta.includes("groups")) return ["kind", "image", "type", "labels"].map((n) => clave(n));
  if (ruta.includes("kinds")) return ["image", "type", "labels"].map((n) => clave(n));
  if (ruta.includes("defaults")) return DEFAULTS;
  if (ruta.includes("nodes")) return NODO;
  return [...RAIZ, ...TOPOLOGIA];
}

function valoresPara(
  claveActual: string,
  ruta: string[],
  contexto: ContextoSugerencias,
): Candidato[] {
  switch (claveActual) {
    case "kind":
      return valores(
        [...contexto.kinds.map(nombreKind).filter((n): n is string => n !== null), ...KINDS_BASE],
        "kind",
      );
    case "image":
      return valores(
        [
          ...contexto.images,
          ...contexto.kinds.map(imagenPorDefecto).filter((n): n is string => n !== null),
        ],
        "image",
      );
    case "group":
      return valores(
        [
          ...contexto.topology.groups,
          ...contexto.topology.nodes.map((n) => n.group ?? ""),
        ],
        "group",
      );
    case "endpoints":
      return sugerenciasEndpoints(contexto);
    case "type":
      return valores(
        ruta.includes("links")
          ? ["veth", "macvlan", "bridge"]
          : ["router", "switch", "host", "external"],
        "value",
      );
    case "host-interface":
      return valores(["eth0", "eth1", "eth2", "eth3", "eth4", "eth5"], "value");
    case "mtu":
      return valores(["1500", "9000"], "value");
    case "labels":
      return ETIQUETAS;
    default:
      return [];
  }
}

export function debeAutoAbrir(sugerencias: Sugerencia[], forzar = false): boolean {
  if (forzar) return true;
  const primera = sugerencias[0];
  return Boolean(primera && primera.replaceEnd > primera.replaceStart);
}

export function construirSugerencias(
  yaml: string,
  cursor: number,
  contexto: ContextoSugerencias,
): Sugerencia[] {
  const posicion = Math.max(0, Math.min(cursor, yaml.length));
  const inicioLinea = yaml.lastIndexOf("\n", posicion - 1) + 1;
  const textoLinea = yaml.slice(inicioLinea, posicion);
  if (/^\s*#/.test(textoLinea)) return [];

  const ruta = rutaEn(yaml, posicion);
  const pareja = claveValor(textoLinea);
  const nodoVacio =
    pareja !== null && pareja.valor.trim() === "" && ruta[ruta.length - 1] === "nodes";
  const sugiriendoEndpoints = pareja?.clave === "endpoints" || ruta.includes("endpoints");
  const sinEscapes = textoLinea.replace(/\\./g, "");
  const simples = (sinEscapes.match(/'/g) ?? []).length;
  const dobles = (sinEscapes.match(/"/g) ?? []).length;
  if (!sugiriendoEndpoints && (simples % 2 === 1 || dobles % 2 === 1)) return [];

  const encontrado = textoLinea.match(/[A-Za-z0-9_.\-/:@]+$/);
  const token = nodoVacio && pareja
    ? (pareja.valor.match(/[A-Za-z0-9_.\-]*$/)?.[0] ?? "")
    : (encontrado?.[0] ?? "");
  const replaceStart = posicion - token.length;
  if (textoLinea.slice(0, replaceStart).includes("#")) return [];
  const claveConValor =
    !nodoVacio &&
    pareja &&
    !(
      ruta.includes("endpoints") &&
      !["endpoints", "type", "host-interface", "mtu", "label"].includes(pareja.clave)
    )
      ? pareja
      : null;

  const rutaEfectiva = nodoVacio && pareja ? [...ruta, pareja.clave] : ruta;
  const candidatos = claveConValor
    ? valoresPara(claveConValor.clave, ruta, contexto)
    : clavesPara(rutaEfectiva, contexto);

  const prefijo = token.toLowerCase();
  const vistos = new Set<string>();
  const filtrados = candidatos.filter((candidato) => {
    if (!candidato.label.toLowerCase().startsWith(prefijo)) return false;
    if (vistos.has(candidato.label)) return false;
    vistos.add(candidato.label);
    return true;
  });

  const indentacion = (textoLinea.match(/^\s*/)?.[0].length ?? 0) + 2;
  return filtrados
    .sort(
      (a, b) =>
        (a.type === "key" ? 0 : 1) - (b.type === "key" ? 0 : 1) ||
        a.label.localeCompare(b.label),
    )
    .slice(0, 12)
    .map((candidato) => ({
      ...candidato,
      insertText: nodoVacio ? `\n${" ".repeat(indentacion)}${candidato.insertText}` : candidato.insertText,
      replaceStart,
      replaceEnd: posicion,
    }));
}
