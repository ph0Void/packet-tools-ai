import { SshClient } from "@/client/SshClient";
import { TelnetClient } from "@/client/TelnetClient";
import { SerialPortClient } from "@/client/SerialPortClient";
import { ejecutarYEsperar } from "@/client/PacketTracerConsola";
import { envConfig } from "@/config/EnvConfig";
import { Logger } from "@/utils/Logger";

export const MAX_COMANDOS_STANDARD = 30;

export const MAX_SALIDA_STANDARD = 8000;

// Marcas que una ejecución STANDARD no sabe comandar: no hay forma de abrir una sesión de
// consola contra un nodo GNS3 desde el backend.
export const TIPOS_NO_SOPORTADOS_STANDARD = ["GNS3"] as const;

export interface ProveedorDeJob {
  id: string;
  name: string;
  protocol: string | null;
  typeDevice: string | null;
}

export interface JobStandard {
  id: string;
  name: string;
  payload: string | null;
  equipos: ProveedorDeJob[];
}

export interface ResultadoEquipo {
  deviceId: string;
  name: string;
  ok: boolean;
  salida?: string;
  error?: string;
  duracionMs: number;
}

export interface ResultadoComandos {
  ok: boolean;
  salida: string;
  error?: string;
  equipos: ResultadoEquipo[];
}

function recortar(texto: string, tope: number = MAX_SALIDA_STANDARD): string {
  const limpio = String(texto ?? "");
  if (limpio.length <= tope) return limpio;
  return `${limpio.slice(0, tope)}… [salida recortada: ${limpio.length} caracteres]`;
}

function mensajeDe(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "error desconocido");
}

export function extraerComandos(payload: string | null): string[] {
  const bruto = String(payload ?? "").trim();
  if (!bruto) return [];

  if (bruto.startsWith("{") || bruto.startsWith("[")) {
    try {
      const dato = JSON.parse(bruto);
      if (Array.isArray(dato)) {
        return dato.map((item) => String(item).trim()).filter(Boolean);
      }
      if (dato && typeof dato === "object") {
        const contenedor = dato as Record<string, unknown>;
        const fuente = contenedor.commands ?? contenedor.comandos ?? contenedor.command;
        if (Array.isArray(fuente)) {
          return fuente.map((item) => String(item).trim()).filter(Boolean);
        }
        if (typeof fuente === "string") {
          return fuente.split("\n").map((linea) => linea.trim()).filter(Boolean);
        }
      }
    } catch {

    }
  }

  return bruto.split("\n").map((linea) => linea.trim()).filter(Boolean);
}

/** La marca de un job STANDARD es el `typeDevice` exacto: PACKET_TRACER no se agrupa con CISCO. */
export function marcasDe(equipos: ProveedorDeJob[]): string[] {
  return [...new Set(equipos.map((equipo) => String(equipo.typeDevice ?? "")))];
}

export function tipoSoportadoStandard(typeDevice: string | null): boolean {
  return !(TIPOS_NO_SOPORTADOS_STANDARD as readonly string[]).includes(
    String(typeDevice ?? ""),
  );
}

interface EjecucionDeEquipo {
  promesa: Promise<{ ok?: boolean; salida: string }>;
  cerrar: () => Promise<void>;
}

async function prepararEjecucion(
  proveedor: ProveedorDeJob,
  comandos: string[],
): Promise<EjecucionDeEquipo> {
  switch (proveedor.protocol) {
    case "SSH": {
      const cliente = await SshClient.fromProviderId(proveedor.id);
      const cerrar = async () => {
        await cliente.disconnect().catch(() => undefined);
      };
      const promesa = (async () => {
        try {
          await cliente.connect();
          return { salida: await cliente.executeCommands(comandos) };
        } finally {
          await cerrar();
        }
      })();
      return { promesa, cerrar };
    }
    case "TELNET": {
      const cliente = await TelnetClient.fromProviderId(proveedor.id);
      const cerrar = async () => {
        await cliente.disconnect().catch(() => undefined);
      };
      const promesa = (async () => {
        try {
          return { salida: await cliente.executeCommands(comandos) };
        } finally {
          await cerrar();
        }
      })();
      return { promesa, cerrar };
    }
    case "SERIAL": {
      const cliente = await SerialPortClient.fromProviderId(proveedor.id);
      const cerrar = async () => {
        await cliente.disconnect().catch(() => undefined);
      };
      const promesa = (async () => {
        try {
          const partes: string[] = [];
          for (const comando of comandos) {
            partes.push(await cliente.executeCommand(comando));
          }
          return { salida: partes.join("\n") };
        } finally {
          await cerrar();
        }
      })();
      return { promesa, cerrar };
    }
    case "SIMULATION": {
      if (proveedor.typeDevice === "GNS3") {
        throw new Error(
          "Las automatizaciones STANDARD sobre nodos GNS3 todavía no ejecutan comandos: " +
            "no hay forma de abrir una sesión de consola contra un nodo de GNS3 desde el backend. " +
            "Usa una automatización INTELLIGENT (el agente sí sabe operar la topología) " +
            "o un dispositivo con SSH/Telnet/serie.",
        );
      }
      if (proveedor.typeDevice !== "PACKET_TRACER") {
        throw new Error(
          `Protocolo SIMULATION con tipo de dispositivo '${String(proveedor.typeDevice)}' sin ejecución de comandos automática.`,
        );
      }
      return {
        promesa: ejecutarPacketTracer(proveedor.name, comandos),
        cerrar: async () => undefined,
      };
    }
    default:
      throw new Error(
        `Protocolo '${String(proveedor.protocol)}' no soportado por las automatizaciones STANDARD.`,
      );
  }
}

async function ejecutarPacketTracer(
  nombreDispositivo: string,
  comandos: string[],
): Promise<{ ok: boolean; salida: string }> {
  const ciclo = await ejecutarYEsperar(nombreDispositivo, comandos, {});
  const detalle = ciclo.results
    .map((fila) => `> ${fila.command}\n${fila.output ?? ""}`)
    .join("\n");
  const resumen = `Resumen: ${ciclo.resumen.ok}/${ciclo.resumen.total} correctos, ${ciclo.resumen.errors} con error.`;
  const salida = [detalle, resumen].filter(Boolean).join("\n");

  const ok = !ciclo.fallo && !ciclo.timedOut && ciclo.resumen.errors === 0;
  return { ok, salida: ciclo.fallo ? `${salida}\n${ciclo.fallo}` : salida };
}

/**
 * Carrera contra el plazo del equipo. El temporizador se limpia siempre para que un equipo
 * rápido no deje timers vivos hasta el siguiente turno del event loop.
 */
async function conPlazo<T>(
  promesa: Promise<T>,
  limiteMs: number,
  nombreEquipo: string,
): Promise<T> {
  if (!Number.isFinite(limiteMs) || limiteMs <= 0) return promesa;

  let temporizador: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promesa,
      new Promise<never>((_, rechazar) => {
        temporizador = setTimeout(
          () =>
            rechazar(
              new Error(
                `El equipo '${nombreEquipo}' superó el tiempo máximo por equipo (${limiteMs} ms, CRON_DEVICE_TIMEOUT_MS).`,
              ),
            ),
          limiteMs,
        );
      }),
    ]);
  } finally {
    if (temporizador) clearTimeout(temporizador);
  }
}

function resumenDeFallos(resultados: ResultadoEquipo[]): string {
  const fallidos = resultados.filter((resultado) => !resultado.ok);
  const detalle = fallidos
    .map((resultado) => `'${resultado.name}': ${resultado.error ?? "sin detalle"}`)
    .join("; ");
  return `Fallaron ${fallidos.length} de ${resultados.length} equipo(s): ${detalle}`;
}

/**
 * Ejecuta los comandos del payload, en orden, sobre CADA equipo del job.
 *
 * Un fallo (o un plazo vencido) nunca detiene a los demás: se anota en su resultado, se
 * cierra su conexión y se sigue con el siguiente. La validación de marca se repite aquí
 * porque un equipo puede cambiar de `typeDevice` después de crear la automatización.
 */
export async function ejecutarComandosDeJob(
  job: JobStandard,
): Promise<ResultadoComandos> {
  const comandos = extraerComandos(job.payload);
  if (comandos.length === 0) {
    return {
      ok: false,
      salida: "",
      equipos: [],
      error:
        "STANDARD sin comandos en payload: el payload debe traer los comandos " +
        '(un array, un JSON {"commands":[…]} o texto plano con saltos de línea).',
    };
  }
  if (comandos.length > MAX_COMANDOS_STANDARD) {
    return {
      ok: false,
      salida: "",
      equipos: [],
      error: `El payload trae ${comandos.length} comandos y el máximo por ejecución es ${MAX_COMANDOS_STANDARD}.`,
    };
  }

  const equipos = job.equipos ?? [];
  if (equipos.length === 0) {
    return {
      ok: false,
      salida: "",
      equipos: [],
      error:
        "La automatización no tiene equipos asignados. Una topología no sirve: tiene muchos " +
        "dispositivos. Asigna al menos un equipo a la automatización.",
    };
  }

  const marcas = marcasDe(equipos);
  if (marcas.length > 1) {
    return {
      ok: false,
      salida: "",
      equipos: [],
      error:
        "Los equipos de la automatización ya no son de la misma marca " +
        `(${marcas.join(", ")}): una ejecución STANDARD comparte los mismos comandos para todos.`,
    };
  }

  const noSoportado = equipos.find((equipo) => !tipoSoportadoStandard(equipo.typeDevice));
  if (noSoportado) {
    return {
      ok: false,
      salida: "",
      equipos: [],
      error:
        `El equipo '${noSoportado.name}' es de tipo '${String(noSoportado.typeDevice)}', ` +
        "que no está soportado por las automatizaciones STANDARD (GNS3 no ejecuta comandos).",
    };
  }

  Logger.info({
    message: `[CRON_COMMAND_RUNNER] '${job.name}' (${job.id}) ejecuta ${comandos.length} comando(s) sobre ${equipos.length} equipo(s).`,
    data: { equipos: equipos.map((equipo) => equipo.name) },
  });

  const resultados: ResultadoEquipo[] = [];
  const limiteMs = envConfig.CRON_DEVICE_TIMEOUT_MS;

  for (const equipo of equipos) {
    const inicio = Date.now();
    let ejecucion: EjecucionDeEquipo | null = null;
    try {
      ejecucion = await prepararEjecucion(equipo, comandos);
      // Si el plazo vence, la promesa original sigue viva: se marca como manejada para que
      // su rechazo tardío no sea un `unhandledRejection`.
      ejecucion.promesa.catch(() => undefined);

      const resultado = await conPlazo(ejecucion.promesa, limiteMs, equipo.name);
      const salida = recortar(resultado.salida);

      resultados.push({
        deviceId: equipo.id,
        name: equipo.name,
        ok: resultado.ok ?? salida.trim().length > 0,
        salida,
        duracionMs: Date.now() - inicio,
      });
    } catch (error) {
      if (ejecucion) await ejecucion.cerrar();
      resultados.push({
        deviceId: equipo.id,
        name: equipo.name,
        ok: false,
        error: mensajeDe(error),
        duracionMs: Date.now() - inicio,
      });
    }
  }

  const ok = resultados.every((resultado) => resultado.ok);
  const salida = resultados
    .map((resultado) =>
      [
        `## ${resultado.name}`,
        resultado.ok ? resultado.salida ?? "" : `Error: ${resultado.error ?? "sin detalle"}`,
      ].join("\n"),
    )
    .join("\n\n");

  return {
    ok,
    salida,
    equipos: resultados,
    ...(ok ? {} : { error: resumenDeFallos(resultados) }),
  };
}
