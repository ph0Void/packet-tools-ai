import { Prisma, Role, TypeModel } from "@/prisma/generated/client";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Logger } from "@/utils/Logger";
import {
  MASKED_SECRET,
  hasConfiguredApiKey,
  withConnectionCredentials,
} from "@/llm/connections";
import { selectModelRefs } from "@/llm/resolver";
import { providerAllowsRole } from "@/llm/roles";
import type { ProviderRecord } from "@/llm/types";
import { emitRealtimeEvent } from "@/sockets/realtime";
import {
  establecerCacheLogsDeAgente,
  invalidarCacheLogsDeAgente,
} from "@/agent/deep/agentLog";

/** Proyección pública de un ModelProvider: nunca apiKey, apiKeyEncrypted, headers ni connection. */
function toPublicModelProvider(row: unknown): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  delete copy.apiKey;
  delete copy.apiKeyEncrypted;
  delete copy.headers;
  const connection = copy.connection as { name?: string | null } | null | undefined;
  copy.connectionName = connection?.name ?? null;
  delete copy.connection;
  return copy;
}

class ConfigService {

  async getSystemConfiguration(userId: string) {
    try {
      const user = await prismaClient.user.findUnique({
        where: {
          id: userId,
        },
      });

      if (!user) {
        throw new Error("Usuario no encontrado.");
      }

      // Interno: no se expone por HTTP. Se filtra por rol en JS porque `contains` de Prisma
      // no entiende listas ("ADMIN" también casa con "SUPERADMIN").
      let config = await prismaClient.configuration.findFirst({
        include: {
          modelProviders: {
            where: { isActive: true },
            include: { connection: true },
          },
        },
      });

      if (!config) {
        config = await prismaClient.configuration.create({
          data: {
            systemPrompt: "Eres un asistente de red útil y profesional.",
          },
          include: {
            modelProviders: { include: { connection: true } },
          },
        });
      }

      const modelProviders = config.modelProviders
        .filter((provider) =>
          providerAllowsRole(provider.userPermission, user.role),
        )
        .map((provider) =>
          toPublicModelProvider(withConnectionCredentials(provider)),
        );
      return { ...config, modelProviders };
    } catch (error: any) {
      Logger.error({
        message: "Error al obtener la configuración del sistema.",
        data: error.message,
      });
      throw new Error("No se pudo obtener la configuración del sistema.");
    }
  }

  async getGlobalSystemPrompt(): Promise<string> {
    try {
      const config = await prismaClient.configuration.findFirst();
      return config?.systemPrompt?.trim() ?? "";
    } catch (error: any) {
      Logger.error({
        message: "Error al obtener el prompt global del sistema.",
        data: error.message,
      });
      return "";
    }
  }

  async getAvailableModelsForUser(userId: string) {
    try {
      const user = await prismaClient.user.findUnique({
        where: {
          id: userId,
        },
      });

      if (!user) {
        throw new Error("Usuario no encontrado.");
      }

      const rows = await prismaClient.modelProvider.findMany({
        where: {
          isActive: true,
          typeModel: TypeModel.CHAT,
        },
        include: { connection: true },
      });
      return rows
        .map((row) => withConnectionCredentials(row))
        .filter((row) => providerAllowsRole(row.userPermission, user.role))
        .map((row) => ({
          ...toPublicModelProvider(row),
          ...(hasConfiguredApiKey(row) ? { apiKey: MASKED_SECRET } : {}),
        }));
    } catch (error: any) {
      Logger.error({
        message: "Error al obtener proveedores de modelos.",
        data: error.message,
      });
      return [];
    }
  }

  async findModelProviderById(modelProviderId?: string, role: string = "ADMIN") {
    try {
      let providerConfig = null;

      if (modelProviderId) {
        const encontrado = await prismaClient.modelProvider.findUnique({
          where: { id: modelProviderId },
          include: { connection: true },
        });
        const found = encontrado ? withConnectionCredentials(encontrado) : null;

        if (
          found &&
          found.typeModel === TypeModel.CHAT &&
          found.isActive &&
          providerAllowsRole(found.userPermission, role)
        ) {
          providerConfig = found;
        }
      }

      if (!providerConfig) {
        const candidates = await prismaClient.modelProvider.findMany({
          where: { isActive: true, typeModel: TypeModel.CHAT },
          orderBy: { createdAt: "desc" },
          include: { connection: true },
        });
        const fusionados = candidates.map((candidate) =>
          withConnectionCredentials(candidate),
        );
        providerConfig =
          fusionados.find((candidate) =>
            providerAllowsRole(candidate.userPermission, role),
          ) ?? null;
      }

      return providerConfig;
    } catch (error: any) {
      Logger.error({
        message: "Error al obtener el proveedor del modelo.",
        data: error.message,
      });
      return null;
    }
  }

  async getAllModelProviders(userId: string) {
    try {
      const user = await prismaClient.user.findUnique({
        where: {
          id: userId,
        },
      });

      if (!user) {
        throw new Error("Usuario no encontrado.");
      }

      const rows = await prismaClient.modelProvider.findMany({
        include: { connection: true },
      });
      return rows.map((row) => toPublicModelProvider(withConnectionCredentials(row)));
    } catch (error: any) {
      Logger.error({
        message: "Error al obtener proveedores de modelos.",
        data: error.message,
      });
      return [];
    }
  }

  /**
   * Fuente interna del resolver: todas las filas activas, sin enmascarar secretos.
   * No se expone por HTTP.
   */
  async listModelProvidersForResolution(): Promise<ProviderRecord[]> {
    const rows = await prismaClient.modelProvider.findMany({
      where: { isActive: true },
      include: { connection: true },
    });
    return rows.map((raw) => {
      // La conexión (si existe) aporta provider/baseUrl/secretos/cabeceras.
      const row = withConnectionCredentials(raw);
      return {
        id: row.id,
        name: row.name,
        provider: row.provider,
        modelName: row.modelName,
        typeModel: row.typeModel,
        baseUrl: row.baseUrl,
        apiKey: row.apiKey,
        apiKeyEncrypted: row.apiKeyEncrypted,
        // JSON crudo a propósito: Model.ts descifra solo la fila seleccionada, así una
        // cabecera corrupta no rompe la resolución de todas las filas.
        headers: (row.headers as Record<string, string> | null) ?? null,
        temperature: row.temperature,
        isActive: row.isActive,
        protocol: row.protocol,
        capabilities: (row.capabilities as ProviderRecord["capabilities"]) ?? null,
        contextWindow: row.contextWindow,
        maxOutputTokens: row.maxOutputTokens,
        isDefault: row.isDefault,
        fallbackGroup: row.fallbackGroup,
        priority: row.priority,
        userPermission: row.userPermission,
      };
    });
  }

  async findEmbeddingModelProvider() {
    try {
      const records = await this.listModelProvidersForResolution();
      const [best] = selectModelRefs(records, { task: "embedding", role: "ADMIN" });
      if (!best) return null;
      const row = await prismaClient.modelProvider.findUnique({
        where: { id: best.providerId },
        include: { connection: true },
      });
      return row ? withConnectionCredentials(row) : null;
    } catch (error: any) {
      Logger.error({
        message: "Error al resolver el proveedor de embeddings.",
        data: error.message,
      });
      return null;
    }
  }

  async saveModelProvider(data: Prisma.ModelProviderCreateInput) {
    try {
      const fila = await prismaClient.modelProvider.create({
        data,
      });
      emitRealtimeEvent("models:changed", { action: "created", id: fila.id });
      return fila;
    } catch (error: any) {
      Logger.error({
        message: "Error al guardar el proveedor del modelo.",
        data: error.message,
      });
      throw new Error("No se pudo guardar el proveedor del modelo.");
    }
  }

  async updateModelProvider(
    idModel: string,
    data: Prisma.ModelProviderUpdateInput,
  ) {
    try {
      const fila = await prismaClient.modelProvider.update({
        where: { id: idModel },
        data,
      });
      emitRealtimeEvent("models:changed", { action: "updated", id: fila.id });
      return fila;
    } catch (error) {
      console.error("Error al actualizar el proveedor del modelo:", error);
      throw error;
    }
  }

  async deleteModelProvider(idModel: string) {
    try {
      const fila = await prismaClient.modelProvider.delete({
        where: { id: idModel },
      });
      emitRealtimeEvent("models:changed", { action: "deleted", id: fila.id });
      return fila;
    } catch (error) {
      console.error("Error al eliminar el proveedor del modelo:", error);
      throw error;
    }
  }

  async updateConfiguration(configId: string, systemPrompt: string) {
    try {
      return await prismaClient.configuration.update({
        where: { id: configId },
        data: { systemPrompt },
      });
    } catch (error: any) {
      Logger.error({
        message: "Error al actualizar la configuración del sistema.",
        data: error.message,
      });
      throw new Error("No se pudo actualizar la configuración del sistema.");
    }
  }

  async getAgentLogsEnabled(): Promise<boolean> {
    try {
      const config = await prismaClient.configuration.findFirst({
        select: { agentLogsEnabled: true },
      });
      return config?.agentLogsEnabled ?? true;
    } catch (error: any) {
      Logger.error({
        message: "Error al obtener agentLogsEnabled.",
        data: error.message,
      });
      return true;
    }
  }

  async setAgentLogsEnabled(valor: boolean): Promise<boolean> {
    try {
      const existing = await prismaClient.configuration.findFirst({
        select: { id: true },
      });
      if (existing) {
        await prismaClient.configuration.update({
          where: { id: existing.id },
          data: { agentLogsEnabled: valor },
        });
      } else {
        await prismaClient.configuration.create({
          data: { agentLogsEnabled: valor },
        });
      }
      invalidarCacheLogsDeAgente();
      establecerCacheLogsDeAgente(valor);
      return valor;
    } catch (error: any) {
      Logger.error({
        message: "Error al actualizar agentLogsEnabled.",
        data: error.message,
      });
      throw new Error("No se pudo actualizar la configuración de la traza del agente.");
    }
  }
}

export const configService = new ConfigService();
