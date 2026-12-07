/**
 * Reglas de selección de equipos de una automatización. Módulo puro: sin
 * `document`, sin i18n y sin React. La UI traduce los motivos.
 *
 * Espeja el contrato del servidor: en una automatización STANDARD todos los
 * equipos comparten el mismo `typeDevice` exacto (PACKET_TRACER no se agrupa
 * con CISCO) y GNS3 no admite comandos manuales. En INTELLIGENT cualquier
 * combinación de marcas es válida, incluso sin equipos.
 */

/** Tope de equipos por automatización. Debe coincidir con el servidor. */
export const MAX_EQUIPOS_JOB = 20;

export type ActionTypeJob = "STANDARD" | "INTELLIGENT";

export interface EquipoJob {
  id: string;
  name: string;
  typeDevice: string;
  protocol: string;
}

export type MotivoSeleccionEquipos =
  | "sinEquipos"
  | "marcaMixta"
  | "tipoNoSoportado"
  | "demasiados"
  | "duplicado";

/**
 * `ids` son los equipos que deben viajar al servidor: nunca incluye un id que
 * ya no existe, así que es la única fuente de verdad del payload.
 */
export type ResultadoSeleccionEquipos =
  | { ok: true; ids: string[] }
  | { ok: false; motivo: MotivoSeleccionEquipos };

export interface RestriccionesManual {
  marcaPermitida: string | null;
  marcasBloqueadas: string[];
  tiposOcultos: string[];
}

/** Ids de la selección que ya no existen en la lista de equipos. */
export function descartarSeleccionColgante(
  equipos: readonly EquipoJob[],
  seleccion: readonly string[],
): string[] {
  const existentes = new Set(equipos.map((equipo) => equipo.id));
  return seleccion.filter((id) => existentes.has(id));
}

/** Equipos elegidos, en el orden de la selección y sin repetidos. */
export function equiposSeleccionados(
  equipos: readonly EquipoJob[],
  seleccion: readonly string[],
): EquipoJob[] {
  const porId = new Map(equipos.map((equipo) => [equipo.id, equipo]));
  const vistos = new Set<string>();
  const elegidos: EquipoJob[] = [];
  for (const id of seleccion) {
    const equipo = porId.get(id);
    if (!equipo || vistos.has(id)) continue;
    vistos.add(id);
    elegidos.push(equipo);
  }
  return elegidos;
}

/**
 * Espejo de `motivoDispositivoNoSoportado` (comandosStandard.ts) sin i18n ni
 * `document`: SSH/Telnet/serie y SIMULATION + Packet Tracer; GNS3 no.
 */
export function admiteComandosManual(equipo: EquipoJob): boolean {
  const protocolo = String(equipo.protocol ?? "");
  const tipo = String(equipo.typeDevice ?? "");
  if (protocolo === "SSH" || protocolo === "TELNET" || protocolo === "SERIAL") {
    return true;
  }
  return protocolo === "SIMULATION" && tipo === "PACKET_TRACER";
}

/**
 * Restricciones de la selección en modo manual: la primera marca elegida es la
 * única permitida, y se ocultan los tipos sin ningún equipo que admita
 * comandos manuales (GNS3).
 */
export function restriccionesManual(
  equipos: readonly EquipoJob[],
  seleccion: readonly string[],
): RestriccionesManual {
  const elegidos = equiposSeleccionados(equipos, seleccion);
  const marcaPermitida = elegidos[0]?.typeDevice ?? null;

  const todasLasMarcas = new Set(equipos.map((equipo) => equipo.typeDevice));
  const marcasBloqueadas =
    marcaPermitida === null
      ? []
      : [...todasLasMarcas].filter((marca) => marca !== marcaPermitida);

  const tiposOcultos = [...todasLasMarcas].filter(
    (marca) =>
      !equipos.some(
        (equipo) =>
          equipo.typeDevice === marca && admiteComandosManual(equipo),
      ),
  );

  return { marcaPermitida, marcasBloqueadas, tiposOcultos };
}

export function validarEquiposJob({
  actionType,
  equipos,
  seleccion,
}: {
  actionType: ActionTypeJob;
  equipos: readonly EquipoJob[];
  seleccion: readonly string[];
}): ResultadoSeleccionEquipos {
  const vistos = new Set<string>();
  for (const id of seleccion) {
    if (vistos.has(id)) return { ok: false, motivo: "duplicado" };
    vistos.add(id);
  }

  const existentes = descartarSeleccionColgante(equipos, seleccion);
  if (existentes.length > MAX_EQUIPOS_JOB) {
    return { ok: false, motivo: "demasiados" };
  }

  if (actionType === "INTELLIGENT") return { ok: true, ids: existentes };

  if (existentes.length === 0) return { ok: false, motivo: "sinEquipos" };

  const elegidos = equiposSeleccionados(equipos, existentes);
  if (elegidos.some((equipo) => !admiteComandosManual(equipo))) {
    return { ok: false, motivo: "tipoNoSoportado" };
  }

  const marcas = new Set(elegidos.map((equipo) => equipo.typeDevice));
  if (marcas.size > 1) return { ok: false, motivo: "marcaMixta" };

  return { ok: true, ids: existentes };
}
