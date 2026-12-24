import type {
  ConnectionModelInput,
  DiscoveredModel,
  DiscoveryInputModality,
} from "@/service/ConfigService";

export type TipoModeloDescubierto = "CHAT" | "EMBEDDING";

/** Selección por id de modelo → tipo elegido en la lista de descubrimiento. */
export type SeleccionDescubierta = Record<string, TipoModeloDescubierto>;

/** Orden canónico de las modalidades de entrada para pintarlas siempre igual. */
export const MODALIDADES_ENTRADA: DiscoveryInputModality[] = [
  "text",
  "image",
  "audio",
  "video",
  "pdf",
];

/**
 * Normaliza las modalidades del backend (payloads antiguos sin el campo incluidos):
 * filtra desconocidas, deduplica, ordena canónicamente y, si no queda ninguna
 * válida, cae a `["text"]` — todo modelo de chat/embeddings acepta texto.
 */
export function normalizarModalidadesEntrada(
  raw: unknown,
): DiscoveryInputModality[] {
  const candidatas: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? [raw]
      : [];
  const validas = new Set<DiscoveryInputModality>();
  for (const valor of candidatas) {
    if (typeof valor !== "string") continue;
    const normalizada = valor.trim().toLowerCase() as DiscoveryInputModality;
    if (
      (MODALIDADES_ENTRADA as DiscoveryInputModality[]).includes(normalizada)
    ) {
      validas.add(normalizada);
    }
  }
  const ordenadas = MODALIDADES_ENTRADA.filter((m) => validas.has(m));
  return ordenadas.length > 0 ? ordenadas : ["text"];
}

/** Filtra por id/nombre sin distinguir mayúsculas; la búsqueda vacía muestra todo. */
export function filtrarModelosDescubiertos(
  modelos: DiscoveredModel[],
  busqueda: string,
): DiscoveredModel[] {
  const texto = busqueda.trim().toLowerCase();
  if (!texto) return modelos;
  return modelos.filter(
    (m) =>
      m.id.toLowerCase().includes(texto) ||
      m.name.toLowerCase().includes(texto),
  );
}

/** Modelos visibles que se pueden seleccionar (los ya agregados nunca). */
export function seleccionablesVisibles(
  modelos: DiscoveredModel[],
): DiscoveredModel[] {
  return modelos.filter((m) => !m.alreadyAdded);
}

export function conmutarSeleccion(
  seleccion: SeleccionDescubierta,
  modelo: DiscoveredModel,
): SeleccionDescubierta {
  if (modelo.alreadyAdded) return seleccion;
  const siguiente = { ...seleccion };
  if (modelo.id in siguiente) {
    delete siguiente[modelo.id];
  } else {
    siguiente[modelo.id] = modelo.type;
  }
  return siguiente;
}

/**
 * Seleccionar/deseleccionar todos opera solo sobre los visibles (ya filtrados):
 * si todos los seleccionables visibles están elegidos, los quita; si no, los suma.
 */
export function alternarSeleccionVisible(
  seleccion: SeleccionDescubierta,
  visibles: DiscoveredModel[],
): SeleccionDescubierta {
  const candidatos = seleccionablesVisibles(visibles);
  if (candidatos.length === 0) return seleccion;
  const todosElegidos = candidatos.every((m) => m.id in seleccion);
  const siguiente = { ...seleccion };
  if (todosElegidos) {
    for (const m of candidatos) delete siguiente[m.id];
  } else {
    for (const m of candidatos) siguiente[m.id] = seleccion[m.id] ?? m.type;
  }
  return siguiente;
}

export function cambiarTipoSeleccion(
  seleccion: SeleccionDescubierta,
  id: string,
  tipo: TipoModeloDescubierto,
  modelo?: DiscoveredModel,
): SeleccionDescubierta {
  if (modelo?.alreadyAdded) return seleccion;
  // Sin modelo tampoco se inventa selección: solo se retoca el tipo de un id elegido.
  if (!(id in seleccion)) return seleccion;
  return { ...seleccion, [id]: tipo };
}

export function contarSeleccionados(seleccion: SeleccionDescubierta): number {
  return Object.keys(seleccion).length;
}

/** Convierte la selección de la lista en el payload de creación/alta en lote. */
export function seleccionAInputs(
  modelos: DiscoveredModel[],
  seleccion: SeleccionDescubierta,
): ConnectionModelInput[] {
  const porId = new Map(modelos.map((m) => [m.id, m]));
  return Object.entries(seleccion)
    .flatMap(([id, typeModel]) => {
      const modelo = porId.get(id);
      if (!modelo || modelo.alreadyAdded) return [];
      return [
        {
          modelName: modelo.id,
          name: modelo.name || modelo.id,
          typeModel,
          contextWindow: modelo.contextWindow ?? null,
          isActive: true,
        } satisfies ConnectionModelInput,
      ];
    })
    .sort((a, b) => a.modelName.localeCompare(b.modelName));
}
