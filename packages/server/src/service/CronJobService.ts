import { prismaClient } from "@/prisma/lib/PrismaClient";
import { CronJobType, Role } from "@/prisma/generated/enums";
import { envConfig } from "@/config/EnvConfig";
import { Logger } from "@/utils/Logger";
import {
  cancelarJob,
  calcularProximaEjecucion,
  reprogramarJob,
} from "@/service/JobScheduler";
import {
  marcasDe,
  tipoSoportadoStandard,
  type ProveedorDeJob,
} from "@/service/CronCommandRunner";

/** Tope duro de equipos por automatización (decisión de producto, no configurable). */
export const MAX_EQUIPOS_POR_JOB = 20;

/** Mismo presupuesto que un mensaje de usuario del agente, para prompt y payload. */
const MAX_TEXTO = envConfig.AGENT_USER_MESSAGE_CHARS;

export interface CronJobData {
  name: string;
  description?: string | null;
  prompt?: string | null;
  cronExpression?: string | null;
  actionType?: CronJobType;
  scheduledAt?: Date | null;
  payload?: string | null;
  isActive?: boolean;
  topologyId?: string | null;
  /** Equipos del job (ids de DeviceProviders), en orden de ejecución. */
  devices?: string[] | null;
  /** Alias legacy: equivale a `devices: [id]`. */
  deviceProviderId?: string | null;
  userId?: string | null;
}
export type CronJobUpdateData = Partial<CronJobData>;

const SIN_PROGRAMACION =
  "La tarea necesita una expresión CRON válida o una fecha de ejecución única (scheduledAt).";
const FECHA_NO_FUTURA = "La fecha de ejecución debe ser futura.";

// Se seleccionan solo los campos que el contrato de /api/jobs publica por equipo.
const INCLUDE_EQUIPOS = {
  topology: true,
  deviceProvider: true,
  devices: {
    include: {
      deviceProvider: {
        select: { id: true, name: true, typeDevice: true, protocol: true },
      },
    },
    orderBy: { orden: "asc" as const },
  },
};

type Validacion =
  | { ok: true; nextRun: Date | null }
  | { ok: false; message: string };

type ValidacionEquipos =
  | { ok: true; ids: string[] }
  | { ok: false; message: string };

function validarCron(cronExpression: string): Date | null | string {
  const fecha = calcularProximaEjecucion({
    id: "validacion",
    name: "validacion",
    cronExpression,
    scheduledAt: null,
    isActive: true,
  });
  if (fecha) return fecha;
  return "Expresión CRON inválida.";
}

function validarProgramacion(
  cronExpression: string | null,
  scheduledAt: Date | null,
  exigirFutura = true,
): Validacion {
  const expresion = cronExpression?.trim() || null;
  if (expresion) {
    const fecha = validarCron(expresion);
    if (typeof fecha === "string") return { ok: false, message: fecha };
    return { ok: true, nextRun: fecha };
  }

  if (scheduledAt instanceof Date && !Number.isNaN(scheduledAt.getTime())) {
    if (exigirFutura && scheduledAt.getTime() <= Date.now()) {
      return { ok: false, message: FECHA_NO_FUTURA };
    }
    return { ok: true, nextRun: scheduledAt };
  }

  return { ok: false, message: SIN_PROGRAMACION };
}

function normalizarIds(valor: readonly string[] | null | undefined): string[] {
  return (valor ?? []).map((id) => String(id ?? "").trim()).filter(Boolean);
}

/**
 * `devices` manda; `deviceProviderId` es el alias legacy de un solo equipo. `undefined`
 * significa "no se tocó" (en `update` se conserva lo que ya había).
 */
function resolverEquipos(data: {
  devices?: string[] | null;
  deviceProviderId?: string | null;
}): string[] | undefined {
  if (data.devices !== undefined) return normalizarIds(data.devices);
  if (data.deviceProviderId !== undefined) {
    const id = String(data.deviceProviderId ?? "").trim();
    return id ? [id] : [];
  }
  return undefined;
}

function validarTextos(data: {
  prompt?: string | null;
  payload?: string | null;
}): string | null {
  if (data.prompt != null && data.prompt.length > MAX_TEXTO) {
    return `El prompt supera el máximo de ${MAX_TEXTO} caracteres.`;
  }
  if (data.payload != null && data.payload.length > MAX_TEXTO) {
    return `El payload supera el máximo de ${MAX_TEXTO} caracteres.`;
  }
  return null;
}

async function validarEquipos(
  actionType: CronJobType,
  ids: string[],
): Promise<ValidacionEquipos> {
  const unicos = [...new Set(ids)];
  if (unicos.length !== ids.length) {
    return { ok: false, message: "La lista de equipos no puede contener ids duplicados." };
  }
  if (ids.length > MAX_EQUIPOS_POR_JOB) {
    return {
      ok: false,
      message: `Una automatización admite como máximo ${MAX_EQUIPOS_POR_JOB} equipos (recibidos ${ids.length}).`,
    };
  }

  if (ids.length === 0) {
    if (actionType === "STANDARD") {
      return {
        ok: false,
        message:
          "Una automatización STANDARD necesita al menos un equipo: indica 'devices' con los ids de los equipos a comandar.",
      };
    }
    return { ok: true, ids };
  }

  const proveedores = await prismaClient.deviceProviders.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, typeDevice: true, protocol: true },
  });
  const porId = new Map(proveedores.map((proveedor) => [proveedor.id, proveedor]));

  const faltante = ids.find((id) => !porId.has(id));
  if (faltante) {
    return { ok: false, message: `El equipo '${faltante}' no existe.` };
  }

  if (actionType === "STANDARD") {
    const equipos = ids.map((id) => porId.get(id)!);
    const marcas = marcasDe(equipos);
    if (marcas.length > 1) {
      return {
        ok: false,
        message:
          "Todos los equipos de una automatización STANDARD deben ser de la misma marca " +
          `(typeDevice); recibidas: ${marcas.join(", ")}.`,
      };
    }
    const noSoportado = equipos.find((equipo) => !tipoSoportadoStandard(equipo.typeDevice));
    if (noSoportado) {
      return {
        ok: false,
        message:
          `La marca '${String(noSoportado.typeDevice)}' del equipo '${noSoportado.name}' ` +
          "no está soportada por las automatizaciones STANDARD (GNS3 no ejecuta comandos).",
      };
    }
  }

  return { ok: true, ids };
}

/**
 * Forma pública de un job: `devices` con sus datos y `deviceProviderId` como alias del
 * primer equipo (compatibilidad de lectura con el cliente antiguo).
 */
function conEquipos<T extends { devices: Array<{ deviceProvider: ProveedorDeJob | null }> }>(
  job: T,
): Omit<T, "devices"> & { devices: ProveedorDeJob[]; deviceProviderId: string | null } {
  const equipos = job.devices
    .map((pivote) => pivote.deviceProvider)
    .filter((equipo): equipo is ProveedorDeJob => Boolean(equipo));
  const { devices: _pivotes, ...resto } = job;
  return { ...resto, devices: equipos, deviceProviderId: equipos[0]?.id ?? null };
}

class CronJobService {
  async findAllByUser(userId: string) {
    try {
      const cronJobs = await prismaClient.cronJob.findMany({
        where: { userId },
        include: INCLUDE_EQUIPOS,
        orderBy: { createdAt: "desc" },
      });
      return {
        success: true,
        message: "Tareas programadas obtenidas",
        data: cronJobs.map(conEquipos),
      };
    } catch (error) {
      console.error("Error consultando tareas por usuario:", error);
      return {
        success: false,
        message: "Error consultando las tareas programadas",
        data: null,
      };
    }
  }

  async findAll() {
    try {
      const cronJobs = await prismaClient.cronJob.findMany({
        include: {
          user: { select: { id: true, username: true, role: true } },
          ...INCLUDE_EQUIPOS,
        },
        orderBy: { createdAt: "desc" },
      });
      return {
        success: true,
        message: "Todas las tareas programadas obtenidas",
        data: cronJobs.map(conEquipos),
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error consultando todas las tareas`,
        data: error,
      });
      return {
        success: false,
        message: "Error al obtener las tareas",
        data: null,
      };
    }
  }

  async findAllVisible(user: { id: string; role: string }) {
    try {
      const cronJobs = await prismaClient.cronJob.findMany({
        where: user.role === Role.ADMIN || user.role === Role.STAFF ? {} : { userId: user.id },
        include: INCLUDE_EQUIPOS,
        orderBy: { createdAt: "desc" },
      });
      return {
        success: true,
        message: "Trabajos obtenidos",
        data: cronJobs.map(conEquipos),
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error listando los trabajos visibles`,
        data: error,
      });
      return {
        success: false,
        message: "Error al obtener los trabajos",
        data: null,
      };
    }
  }

  async findVisibleById(id: string, user: { id: string; role: string }) {
    try {
      const cronJob = await prismaClient.cronJob.findFirst({
        where: {
          id,
          ...(user.role === Role.ADMIN || user.role === Role.STAFF
            ? {}
            : { userId: user.id }),
        },
        include: INCLUDE_EQUIPOS,
      });
      return {
        success: true,
        message: "Trabajo obtenido",
        data: cronJob ? conEquipos(cronJob) : null,
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error consultando el trabajo '${id}'`,
        data: error,
      });
      return {
        success: false,
        message: "Error al consultar el trabajo",
        data: null,
      };
    }
  }

  async findById(id: string) {
    try {
      const cronJob = await prismaClient.cronJob.findUnique({
        where: { id },
        include: INCLUDE_EQUIPOS,
      });
      return {
        success: true,
        message: "Tarea obtenida correctamente",
        data: cronJob ? conEquipos(cronJob) : null,
      };
    } catch (error) {
      console.error("Error consultando la tarea:", error);
      return {
        success: false,
        message: "Error al consultar la tarea",
        data: null,
      };
    }
  }

  async create(data: CronJobData) {
    try {
      const cronExpression = data.cronExpression?.trim() || null;
      const scheduledAt = data.scheduledAt ?? null;
      const isActive = data.isActive ?? true;
      const actionType = data.actionType ?? CronJobType.STANDARD;

      const validacion = validarProgramacion(cronExpression, scheduledAt);
      if (!validacion.ok) {
        return { success: false, message: validacion.message, data: null };
      }

      const limite = validarTextos(data);
      if (limite) return { success: false, message: limite, data: null };

      const equipos = resolverEquipos(data) ?? [];
      const validacionEquipos = await validarEquipos(actionType, equipos);
      if (!validacionEquipos.ok) {
        return { success: false, message: validacionEquipos.message, data: null };
      }

      // `deviceProviderId` es solo el alias legacy de entrada: se desestructura para que no
      // viaje dentro de `resto` hasta Prisma. La columna se fija siempre al primer equipo
      // resuelto (o null).
      const { devices: _devices, deviceProviderId: _alias, ...resto } = data;

      const cronJob = await prismaClient.cronJob.create({
        data: {
          ...resto,
          actionType,
          cronExpression,
          scheduledAt,
          isActive,

          nextRun: isActive ? validacion.nextRun : null,
          status: isActive ? "PENDING" : "CANCEL",
          // Columna legacy: se sincroniza con el primer equipo solo para lectura.
          deviceProviderId: validacionEquipos.ids[0] ?? null,
          // Tuvo equipos al crear = turno agéntico restringido a ellos desde ya.
          restrictToDevices: validacionEquipos.ids.length > 0,
          ...(validacionEquipos.ids.length > 0
            ? {
                devices: {
                  create: validacionEquipos.ids.map((deviceProviderId, orden) => ({
                    deviceProviderId,
                    orden,
                  })),
                },
              }
            : {}),
        },
        include: INCLUDE_EQUIPOS,
      });

      await reprogramarJob(cronJob.id);

      return {
        success: true,
        message: "Tarea programada creada correctamente",
        data: conEquipos(cronJob),
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error creando tarea programada`,
        data: error,
      });
      return {
        success: false,
        message: "Error al crear la tarea programada",
        data: null,
      };
    }
  }

  async update(idCron: string, data: CronJobUpdateData) {
    try {
      const actual = await prismaClient.cronJob.findUnique({
        where: { id: idCron },
        include: INCLUDE_EQUIPOS,
      });
      if (!actual) {
        return { success: false, message: "Tarea no encontrada.", data: null };
      }

      const tocaCron = data.cronExpression !== undefined;
      const tocaFecha = data.scheduledAt !== undefined;
      const tocaActivo = data.isActive !== undefined;

      let cronExpression = tocaCron ? data.cronExpression?.trim() || null : actual.cronExpression;

      let scheduledAt = tocaCron ? null : tocaFecha ? data.scheduledAt ?? null : actual.scheduledAt;
      if (tocaFecha && data.scheduledAt) cronExpression = null;

      const isActive = tocaActivo ? Boolean(data.isActive) : actual.isActive;

      const actionType = data.actionType ?? actual.actionType;
      const equiposPedidos = resolverEquipos(data);
      const idsEquipos = equiposPedidos ?? actual.devices.map((pivote) => pivote.deviceProviderId);

      const validacionEquipos = await validarEquipos(actionType, idsEquipos);
      if (!validacionEquipos.ok) {
        return { success: false, message: validacionEquipos.message, data: null };
      }

      const limite = validarTextos({
        prompt: data.prompt !== undefined ? data.prompt : actual.prompt,
        payload: data.payload !== undefined ? data.payload : actual.payload,
      });
      if (limite) return { success: false, message: limite, data: null };

      // Mismo criterio que en `create`: el alias legacy no viaja dentro de `resto`.
      const { devices: _devices, deviceProviderId: _alias, ...resto } = data;

      // El flag solo cambia si el payload trae equipos: ids no vacíos → restringido;
      // lista vacía explícita (`devices: []` o `deviceProviderId: ""`) → deja de estarlo.
      // Si no trae ninguno de los dos, se conserva lo que ya había.
      const restriccion =
        equiposPedidos === undefined ? undefined : equiposPedidos.length > 0;

      const datos = {
        ...resto,
        actionType,
        // Columna legacy sincronizada con el primer equipo (compatibilidad de lectura).
        deviceProviderId: validacionEquipos.ids[0] ?? null,
        ...(restriccion === undefined ? {} : { restrictToDevices: restriccion }),
        ...(equiposPedidos !== undefined
          ? {
              devices: {
                deleteMany: {},
                create: validacionEquipos.ids.map((deviceProviderId, orden) => ({
                  deviceProviderId,
                  orden,
                })),
              },
            }
          : {}),
      };

      if (!isActive) {
        const desactivada = await prismaClient.cronJob.update({
          where: { id: idCron },
          data: {
            ...datos,
            isActive: false,
            status: "CANCEL",
            nextRun: null,
          },
          include: INCLUDE_EQUIPOS,
        });
        await reprogramarJob(idCron);
        return {
          success: true,
          message: "Tarea programada actualizada",
          data: conEquipos(desactivada),
        };
      }

      const validacion = validarProgramacion(cronExpression, scheduledAt);
      if (!validacion.ok) {
        return { success: false, message: validacion.message, data: null };
      }

      const actualizada = await prismaClient.cronJob.update({
        where: { id: idCron },
        data: {
          ...datos,
          cronExpression,
          scheduledAt,
          isActive: true,
          nextRun: validacion.nextRun,
          status: "PENDING",
        },
        include: INCLUDE_EQUIPOS,
      });

      await reprogramarJob(idCron);

      return {
        success: true,
        message: "Tarea programada actualizada",
        data: conEquipos(actualizada),
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error actualizando tarea programada`,
        data: error,
      });

      return {
        success: false,
        message: "Error al actualizar la tarea programada",
        data: null,
      };
    }
  }

  async delete(idCronJob: string) {
    try {
      const cronJob = await prismaClient.cronJob.delete({
        where: { id: idCronJob },
      });

      cancelarJob(idCronJob);
      Logger.info({
        message: `[CRON_JOB_SERVICE] Tarea programada eliminada`,
        data: cronJob,
      });
      return {
        success: true,
        message: "Tarea programada eliminada",
        data: cronJob,
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error eliminando tarea programada`,
        data: error,
      });
      return {
        success: false,
        message: "Error al eliminar la tarea programada",
        data: null,
      };
    }
  }

  async toggleStatus(idCronJob: string, isActive: boolean) {
    try {
      const actual = await prismaClient.cronJob.findUnique({
        where: { id: idCronJob },
        include: INCLUDE_EQUIPOS,
      });
      if (!actual) {
        return { success: false, message: "Tarea no encontrada.", data: null };
      }

      if (!isActive) {
        const desactivada = await prismaClient.cronJob.update({
          where: { id: idCronJob },
          data: { isActive: false, status: "CANCEL", nextRun: null },
          include: INCLUDE_EQUIPOS,
        });
        await reprogramarJob(idCronJob);
        return {
          success: true,
          message: "Estado de la tarea actualizado",
          data: conEquipos(desactivada),
        };
      }

      const validacion = validarProgramacion(actual.cronExpression, actual.scheduledAt, false);
      if (!validacion.ok) {
        return { success: false, message: validacion.message, data: null };
      }
      if (!validacion.nextRun) {
        return { success: false, message: SIN_PROGRAMACION, data: null };
      }
      if (validacion.nextRun.getTime() <= Date.now()) {
        return {
          success: false,
          message:
            `No se puede activar: la ejecución única ya venció (${validacion.nextRun.toISOString()}). ` +
            "Vuelve a programarla con una fecha futura o conviértela en una tarea recurrente.",
          data: null,
        };
      }

      const activada = await prismaClient.cronJob.update({
        where: { id: idCronJob },
        data: {
          isActive: true,
          status: "PENDING",
          nextRun: validacion.nextRun,
        },
        include: INCLUDE_EQUIPOS,
      });
      await reprogramarJob(idCronJob);
      return {
        success: true,
        message: "Estado de la tarea actualizado",
        data: conEquipos(activada),
      };
    } catch (error) {
      Logger.error({
        message: `[CRON_JOB_SERVICE] Error cambiando estado de la tarea`,
        data: error,
      });
      return {
        success: false,
        message: "Error al cambiar el estado de la tarea",
        data: null,
      };
    }
  }
}

export const cronJobService = new CronJobService();
