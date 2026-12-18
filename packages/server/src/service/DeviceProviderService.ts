import {
  Prisma,
  TypeDevice,
  ConnectionProtocol,
} from "@/prisma/generated/client";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import {
  MODOS_CONTAINERLAB,
  invalidateContainerlabProfile,
} from "@/labs/containerlab/profile";
import { Logger } from "@/utils/Logger";

const CAMPOS_PERFIL = ["wslDistro", "containerlabBin", "dockerBin", "labsRoot"] as const;

/** Valida el perfil de una conexión Containerlab antes de escribir; `null` = correcto. */
function validarPerfilContainerlab(data: {
  typeDevice?: string | null;
  containerlabMode?: string | null;
}): string | null {
  const tipo = String(data.typeDevice ?? "").trim().toUpperCase();
  if (tipo !== "CONTAINERLAB") return null;
  const modo = String(data.containerlabMode ?? "").trim().toLowerCase();
  if (!modo) return null;
  return (MODOS_CONTAINERLAB as readonly string[]).includes(modo)
    ? null
    : `Modo Containerlab no válido: '${modo}'. Usa auto, local, wsl o ssh.`;
}

/**
 * Normaliza el perfil Containerlab de un payload de escritura: protocolo SIMULATION, modo en
 * minúsculas y cadenas vacías como `null` (nunca el default del esquema).
 */
function normalizarPerfilContainerlab<T extends object>(
  payload: T,
  tipoActual?: string | null,
): T {
  const registro = payload as Record<string, unknown>;
  const tipo = String(registro.typeDevice ?? tipoActual ?? "").trim().toUpperCase();
  if (tipo !== "EVE_NG" && tipo !== "PNETLAB" && tipo !== "CONTAINERLAB") return payload;
  registro.protocol = "SIMULATION";
  if (tipo !== "CONTAINERLAB") return payload;
  if ("containerlabMode" in registro) {
    const modo = String(registro.containerlabMode ?? "").trim().toLowerCase();
    registro.containerlabMode = modo || null;
  }
  for (const campo of CAMPOS_PERFIL) {
    if (campo in registro) {
      const valor = String(registro[campo] ?? "").trim();
      registro[campo] = valor || null;
    }
  }
  if ("isDefault" in registro) registro.isDefault = registro.isDefault === true;
  return payload;
}

class DeviceProviderService {
  async getAllTypesDevices() {
    return TypeDevice;
  }

  async getAllProtocols() {
    return ConnectionProtocol;
  }

  async getAll() {
    try {
      const devices = await prismaClient.deviceProviders.findMany({
        include: { topology: true },
        orderBy: { updatedAt: "desc" },
      });
      return {
        success: true,
        message: "Dispositivos obtenidos",
        data: devices,
      };
    } catch (error) {
      Logger.error({
        message: `[DEVICE_PROVIDER_SERVICE] Error consultando dispositivos`,
        data: error,
      });
      return {
        success: false,
        message: "Error al consultar los dispositivos",
        data: null,
      };
    }
  }

  async getById(id: string) {
    try {
      const device = await prismaClient.deviceProviders.findUnique({
        where: { id },
        include: { topology: true },
      });
      return { success: true, message: "Dispositivo encontrado", data: device };
    } catch (error) {
      Logger.error({
        message: `[DEVICE_PROVIDER_SERVICE] Error consultando dispositivo`,
        data: error,
      });
      return {
        success: false,
        message: "Error al consultar el dispositivo",
        data: null,
      };
    }
  }

  async create(data: Prisma.DeviceProvidersUncheckedCreateInput) {
    try {
      const problema = validarPerfilContainerlab(data);
      if (problema) {
        return { success: false, message: problema, data: null };
      }
      const payload = normalizarPerfilContainerlab({ ...data }, data.typeDevice);
      const predeterminado = (payload as Record<string, unknown>).isDefault === true;
      const device = await prismaClient.$transaction(async (tx) => {
        // Un solo `CONTAINERLAB` puede ser el predeterminado.
        if (predeterminado) {
          await tx.deviceProviders.updateMany({
            where: { typeDevice: "CONTAINERLAB", protocol: "SIMULATION", isDefault: true },
            data: { isDefault: false },
          });
        }
        return tx.deviceProviders.create({ data: payload });
      });
      invalidateContainerlabProfile();

      Logger.info({
        message: `[DEVICE_PROVIDER_SERVICE] Dispositivo registrado`,
        data: {
          id: device.id,
          name: device.name,
          type: device.typeDevice,
          date: device.createdAt,
        },
      });

      return {
        success: true,
        message: "Dispositivo creado exitosamente",
        data: device,
      };
    } catch (error) {
      Logger.error({
        message: `[DEVICE_PROVIDER_SERVICE] Error creando dispositivo`,
        data: error,
      });
      return {
        success: false,
        message: "Error al crear el dispositivo",
        data: null,
      };
    }
  }

  async update(id: string, data: Prisma.DeviceProvidersUncheckedUpdateInput) {
    try {
      const actual = await prismaClient.deviceProviders.findUnique({
        where: { id },
        select: { typeDevice: true },
      });
      const tipo = data.typeDevice ?? actual?.typeDevice;
      const problema = validarPerfilContainerlab({
        typeDevice: typeof tipo === "string" ? tipo : null,
        containerlabMode:
          typeof data.containerlabMode === "string" ? data.containerlabMode : null,
      });
      if (problema) {
        return { success: false, message: problema, data: null };
      }
      const payload = normalizarPerfilContainerlab(
        { ...data },
        typeof tipo === "string" ? tipo : null,
      );
      const predeterminado = (payload as Record<string, unknown>).isDefault === true;
      const device = await prismaClient.$transaction(async (tx) => {
        if (predeterminado) {
          await tx.deviceProviders.updateMany({
            where: {
              typeDevice: "CONTAINERLAB",
              protocol: "SIMULATION",
              isDefault: true,
              NOT: { id },
            },
            data: { isDefault: false },
          });
        }
        return tx.deviceProviders.update({ where: { id }, data: payload });
      });
      invalidateContainerlabProfile();

      Logger.info({
        message: `[DEVICE_PROVIDER_SERVICE] Dispositivo actualizado`,
        data: {
          id: device.id,
          name: device.name,
          type: device.typeDevice,
          date: device.updatedAt,
        },
      });

      return {
        success: true,
        message: "Dispositivo actualizado exitosamente",
        data: device,
      };
    } catch (error) {
      Logger.error({
        message: `[DEVICE_PROVIDER_SERVICE] Error actualizando dispositivo`,
        data: error,
      });
      return {
        success: false,
        message: "Error al actualizar el dispositivo",
        data: null,
      };
    }
  }

  async delete(id: string) {
    try {
      const device = await prismaClient.deviceProviders.delete({
        where: { id },
      });
      invalidateContainerlabProfile();
      return {
        success: true,
        message: "Dispositivo eliminado exitosamente",
        data: device,
      };
    } catch (error) {
      Logger.error({
        message: `[DEVICE_PROVIDER_SERVICE] Error eliminando dispositivo`,
        data: error,
      });
      return {
        success: false,
        message: "Error al eliminar el dispositivo",
        data: null,
      };
    }
  }
}

export const deviceProviderService = new DeviceProviderService();
