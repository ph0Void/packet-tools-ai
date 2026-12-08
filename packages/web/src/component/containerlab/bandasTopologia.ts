import type { ParsedTopology } from "../../service/client/ContainerlabService";
import type { CanvasNode } from "./topology";

export type RolBanda =
  | "superSpine"
  | "spine"
  | "leaf"
  | "hosts"
  | "core"
  | "distribution"
  | "access"
  | "border"
  | "wan"
  | "hub"
  | "spoke";

export type TonoBanda = "primary" | "success" | "info" | "warning";

export interface Banda {
  id: string;
  rol: RolBanda;
  tono: TonoBanda;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const PATRONES: Array<{ rol: RolBanda; tono: TonoBanda; patron: RegExp }> = [
  { rol: "superSpine", tono: "warning", patron: /^(?:super[-\s_]?spine|superspine|sspine)/i },
  { rol: "spine", tono: "primary", patron: /^spine/i },
  { rol: "leaf", tono: "success", patron: /^leaf/i },
  { rol: "hosts", tono: "info", patron: /^(?:host|client|server|pc)/i },
  { rol: "core", tono: "primary", patron: /^core/i },
  { rol: "distribution", tono: "warning", patron: /^(?:dist(?:ribution)?)/i },
  { rol: "access", tono: "success", patron: /^access/i },
  { rol: "border", tono: "warning", patron: /^border/i },
  { rol: "wan", tono: "info", patron: /^wan/i },
  { rol: "hub", tono: "info", patron: /^hub/i },
  { rol: "spoke", tono: "info", patron: /^spoke/i },
];

function rolDe(valor: string | null | undefined): RolBanda | null {
  if (!valor) return null;
  const texto = valor.trim();
  for (const entrada of PATRONES) {
    if (entrada.patron.test(texto)) return entrada.rol;
  }
  return null;
}

function tonoDe(rol: RolBanda): TonoBanda {
  return PATRONES.find((entrada) => entrada.rol === rol)?.tono ?? "primary";
}

export function calcularBandas(
  topology: ParsedTopology,
  nodes: CanvasNode[],
): Banda[] {
  const porId = new Map(topology.nodes.map((nodo) => [nodo.id, nodo]));
  const agrupados = new Map<RolBanda, CanvasNode[]>();

  for (const nodo of nodes) {
    const info = nodo.data.info;
    const declarado = info.group ?? porId.get(nodo.id)?.group ?? null;
    const rol = rolDe(declarado) ?? rolDe(info.name);
    if (!rol) continue;
    const grupo = agrupados.get(rol) ?? [];
    grupo.push(nodo);
    agrupados.set(rol, grupo);
  }

  const bandas: Banda[] = [];
  for (const [rol, miembros] of agrupados) {
    if (miembros.length < 2) continue;
    const minX = Math.min(...miembros.map((n) => n.position.x));
    const minY = Math.min(...miembros.map((n) => n.position.y));
    const maxX = Math.max(...miembros.map((n) => n.position.x));
    const maxY = Math.max(...miembros.map((n) => n.position.y));
    bandas.push({
      id: `banda::${rol}`,
      rol,
      tono: tonoDe(rol),
      count: miembros.length,
      x: minX - 40,
      y: minY - 48,
      width: maxX + 220 - (minX - 40),
      height: maxY + 120 - (minY - 48),
    });
  }

  return bandas.sort((a, b) => a.y - b.y || a.x - b.x);
}
