import { tool } from "@/agent/tools/defineTool";
import { z } from "zod";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Prisma } from "@/prisma/generated/client";
import { AiProvider, TypeModel } from "@/prisma/generated/enums";
import { mustHaveApiKey } from "@/config/ModelProviderConfig";
import {
  PROTOCOLS,
  PROVIDER_REGISTRY,
  normalizeProtocol,
  registryEntry,
} from "@/llm/registry";
import { encryptHeaderValues, encryptProviderApiKey } from "@/llm/secrets";
import {
  hasConfiguredApiKey,
  withConnectionCredentials,
  type ProviderConnectionRecord,
} from "@/llm/connections";
import { vectorStoreService } from "@/service/VectorStoreService";
import { emitRealtimeEvent } from "@/sockets/realtime";
import {
  AdminError,
  auditar,
  exigeAdmin,
  exigeStaff,
  responder,
} from "./AdminSupport";

const MASKED_API_KEY = "[configured]";

const VALORES_PROVEEDOR = Object.values(AiProvider) as string[];

interface ModeloRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  typeModel: string;
  baseUrl: string | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  temperature: number;
  protocol: string | null;
  capabilities: unknown;
  isDefault: boolean;
  fallbackGroup: string | null;
  priority: number;
  isActive: boolean;
  userPermission: string;
  apiKey?: string | null;
  apiKeyEncrypted?: string | null;
  connectionId?: string | null;
  connection?: ProviderConnectionRecord | null;
}

const SELECT_MODELO = {
  id: true,
  name: true,
  provider: true,
  modelName: true,
  typeModel: true,
  baseUrl: true,
  contextWindow: true,
  maxOutputTokens: true,
  temperature: true,
  protocol: true,
  capabilities: true,
  isDefault: true,
  fallbackGroup: true,
  priority: true,
  isActive: true,
  userPermission: true,
  apiKeyEncrypted: true,
  connectionId: true,
  connection: {
    select: {
      id: true,
      name: true,
      provider: true,
      baseUrl: true,
      apiKey: true,
      apiKeyEncrypted: true,
    },
  },
} as const;

function resumenModelo(row: ModeloRow) {
  // La conexión (si existe) es la fuente de provider/baseUrl y de la API Key.
  const fusionado = withConnectionCredentials(row);
  return {
    id: row.id,
    name: row.name,
    provider: fusionado.provider,
    modelName: row.modelName,
    typeModel: row.typeModel,
    baseUrl: fusionado.baseUrl,
    contextWindow: row.contextWindow,
    maxOutputTokens: row.maxOutputTokens,
    temperature: row.temperature,
    protocol: row.protocol,
    capabilities: row.capabilities,
    isDefault: row.isDefault,
    fallbackGroup: row.fallbackGroup,
    priority: row.priority,
    isActive: row.isActive,
    userPermission: row.userPermission,
    hasApiKey: hasConfiguredApiKey(fusionado),
    connectionId: row.connectionId ?? row.connection?.id ?? null,
    connectionName: row.connection?.name ?? null,
  };
}

function validarProveedor(valor: string): AiProvider {
  const marca = String(valor ?? "").trim().toUpperCase();
  if (!VALORES_PROVEEDOR.includes(marca)) {
    throw new AdminError(
      `Proveedor '${valor}' no válido. Proveedores válidos: ${VALORES_PROVEEDOR.join(", ")}.`,
    );
  }
  const proveedor = marca as AiProvider;
  const entry = registryEntry(proveedor);
  if (entry.available === false) {
    const disponibles = VALORES_PROVEEDOR.filter(
      (item) => registryEntry(item as AiProvider).available !== false,
    );
    throw new AdminError(
      `El proveedor '${proveedor}' no está disponible en esta instalación. Proveedores válidos: ${disponibles.join(", ")}.`,
    );
  }
  return proveedor;
}

function validarTypeModel(valor: string | undefined, porDefecto: TypeModel): TypeModel {
  if (valor === undefined || valor === null || String(valor).trim() === "") {
    return porDefecto;
  }
  const tipo = String(valor).trim().toUpperCase();
  if (tipo !== TypeModel.CHAT && tipo !== TypeModel.EMBEDDING) {
    throw new AdminError(`typeModel '${valor}' no válido. Usa CHAT o EMBEDDING.`);
  }
  return tipo as TypeModel;
}

function validarProtocolo(
  valor: string | null | undefined,
  marca: AiProvider,
): string | null {
  if (valor === undefined || valor === null) return null;
  const protocolo = String(valor).trim().toLowerCase();
  if (!protocolo) return null;
  if (!(PROTOCOLS as readonly string[]).includes(protocolo)) {
    throw new AdminError(
      `Protocolo '${valor}' no válido. Valores: ${PROTOCOLS.join(", ")}.`,
    );
  }
  return normalizeProtocol(protocolo, marca);
}

function limpiarBaseUrl(valor: string | null | undefined): string | null {
  if (valor === undefined || valor === null) return null;
  return valor.trim() || null;
}

function cifrarHeaders(
  headers: Record<string, string> | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (headers === undefined) return undefined;
  if (headers === null) return Prisma.DbNull;
  if (Object.keys(headers).length === 0) return Prisma.DbNull;
  const cifrados = encryptHeaderValues(headers);
  if (Object.keys(cifrados).length === 0) return undefined;
  return cifrados as Prisma.InputJsonValue;
}

function despuesDeModelo(
  accion: "created" | "updated" | "deleted" | "written",
  id: string,
): void {
  emitRealtimeEvent("models:changed", { action: accion, id });
  try {
    vectorStoreService.resetMemoryStore();
  } catch {
    // El índice en memoria se repone por pereza; un fallo aquí no invalida la mutación.
  }
}

const listModelProvidersTool = tool(
  async () =>
    responder(async () => {
      exigeStaff("listModelProviders");
      const rows = await prismaClient.modelProvider.findMany({
        orderBy: [{ isDefault: "desc" }, { priority: "desc" }, { createdAt: "desc" }],
        select: SELECT_MODELO,
      });
      return {
        success: true,
        count: rows.length,
        models: rows.map((row) => resumenModelo(row as ModeloRow)),
      };
    }),
  {
    name: "listModelProviders",
    description:
      "Lista los proveedores de modelos (LLM/embeddings) registrados con id, nombre, proveedor, modelName, protocolo, ventana, flags y si tienen API Key configurada. Nunca devuelve API Key, ciphertext ni cabeceras. Llamala antes de crear, editar o eliminar para no duplicar.",
    schema: z.object({}),
  },
);

const createModelProviderTool = tool(
  async (args) =>
    responder(async () => {
      exigeAdmin("createModelProvider");
      const proveedor = validarProveedor(args.provider);
      const modelName = args.modelName.trim();
      if (!modelName) throw new AdminError("Falta 'modelName'.");
      const typeModel = validarTypeModel(args.typeModel, TypeModel.CHAT);
      const baseUrl = limpiarBaseUrl(args.baseUrl);
      const protocol = validarProtocolo(args.protocol, proveedor);

      const apiKeyLimpia = typeof args.apiKey === "string" ? args.apiKey.trim() : "";
      const nuevaKey = Boolean(apiKeyLimpia && apiKeyLimpia !== MASKED_API_KEY);
      if (!nuevaKey && mustHaveApiKey(proveedor, baseUrl)) {
        throw new AdminError(
          `Falta apiKey para el proveedor ${proveedor}. Envíala en 'apiKey' (se cifra en reposo).`,
        );
      }
      const key = encryptProviderApiKey(nuevaKey ? apiKeyLimpia : null);

      const headers = cifrarHeaders(args.headers);
      const capabilities =
        args.capabilities === undefined
          ? undefined
          : args.capabilities === null
            ? Prisma.DbNull
            : (args.capabilities as Prisma.InputJsonValue);

      const fila = await prismaClient.$transaction(async (tx) => {
        const creada = await tx.modelProvider.create({
          data: {
            name: args.name.trim(),
            provider: proveedor,
            modelName,
            typeModel,
            baseUrl,
            apiKey: null,
            apiKeyEncrypted: key.apiKeyEncrypted,
            contextWindow: args.contextWindow ?? null,
            maxOutputTokens: args.maxOutputTokens ?? null,
            temperature: args.temperature ?? 0.7,
            protocol,
            ...(capabilities !== undefined ? { capabilities } : {}),
            ...(headers !== undefined ? { headers } : {}),
            isDefault: args.isDefault === true,
            fallbackGroup: args.fallbackGroup?.trim() || null,
            priority: args.priority ?? 0,
            isActive: args.isActive ?? true,
            userPermission: args.userPermission?.trim() || "USER,STAFF,ADMIN",
          },
        });
        if (args.isDefault === true) {
          await tx.modelProvider.updateMany({
            where: { id: { not: creada.id } },
            data: { isDefault: false },
          });
        }
        return creada;
      });

      despuesDeModelo("created", fila.id);
      await auditar({
        accion: "createModelProvider",
        objetivo: fila.name,
        resultado: "ok",
        detalle: { id: fila.id, provider: fila.provider, modelName: fila.modelName },
      });
      return { success: true, created: true, model: resumenModelo(fila as ModeloRow) };
    }),
  {
    name: "createModelProvider",
    description:
      "Registra un proveedor de modelo (CHAT o EMBEDDING) para el agente. Valida el proveedor contra el catálogo disponible, exige modelName y, si el proveedor/baseUrl requiere API Key, exige apiKey (se cifra en reposo y nunca se devuelve). Acepta baseUrl, protocolo, contextWindow, maxOutputTokens, temperature (0-2), capabilities, headers, fallbackGroup, priority, isDefault, isActive y userPermission. isDefault desmarca los demás.",
    schema: z.object({
      name: z.string().min(1).max(200),
      provider: z.string().min(1).max(60),
      modelName: z.string().min(1).max(300),
      typeModel: z.enum(["CHAT", "EMBEDDING"]).optional(),
      baseUrl: z.string().max(500).nullable().optional(),
      apiKey: z.string().max(1000).nullable().optional(),
      contextWindow: z.number().int().min(1).nullable().optional(),
      maxOutputTokens: z.number().int().min(1).nullable().optional(),
      temperature: z.number().min(0).max(2).optional(),
      protocol: z.string().max(60).nullable().optional(),
      capabilities: z.record(z.string(), z.boolean()).nullable().optional(),
      headers: z.record(z.string(), z.string()).nullable().optional(),
      isDefault: z.boolean().optional(),
      fallbackGroup: z.string().max(120).nullable().optional(),
      priority: z.number().int().optional(),
      isActive: z.boolean().optional(),
      userPermission: z.string().max(120).optional(),
    }),
  },
);

const updateModelProviderTool = tool(
  async (args) =>
    responder(async () => {
      exigeAdmin("updateModelProvider");
      const actual = await prismaClient.modelProvider.findUnique({
        where: { id: args.id },
        include: { connection: true },
      });
      if (!actual) {
        throw new AdminError(`Proveedor de modelo '${args.id}' no encontrado.`);
      }

      // En un modelo vinculado, las credenciales y la URL viven en la conexión.
      if (actual.connection) {
        const camposDeConexion = [
          ["provider", args.provider],
          ["baseUrl", args.baseUrl],
          ["apiKey", args.apiKey],
          ["headers", args.headers],
        ] as const;
        const tocados = camposDeConexion
          .filter(([, valor]) => valor !== undefined)
          .map(([campo]) => campo);
        if (tocados.length > 0) {
          throw new AdminError(
            `El modelo '${actual.name}' pertenece a la conexión '${actual.connection.name}'. ` +
              `Edita ${tocados.join(", ")} en la conexión (afecta a todos sus modelos); ` +
              "el modelo solo admite nombre, modelName, typeModel, protocolo, ventana, tokens, temperatura, capabilities, isDefault, fallbackGroup, priority, isActive y userPermission.",
          );
        }
      }

      const fusionado = withConnectionCredentials(actual);
      const proveedor =
        args.provider !== undefined
          ? validarProveedor(args.provider)
          : validarProveedor(fusionado.provider);
      const modelName = args.modelName !== undefined ? args.modelName.trim() : actual.modelName;
      if (!modelName) throw new AdminError("'modelName' no puede quedar vacío.");
      const typeModel =
        args.typeModel !== undefined
          ? validarTypeModel(args.typeModel, actual.typeModel as TypeModel)
          : validarTypeModel(actual.typeModel, TypeModel.CHAT);
      const baseUrl =
        args.baseUrl !== undefined ? limpiarBaseUrl(args.baseUrl) : fusionado.baseUrl;
      const protocol =
        args.protocol !== undefined
          ? validarProtocolo(args.protocol, proveedor)
          : actual.protocol;

      const apiKeyEntrante =
        typeof args.apiKey === "string" ? args.apiKey.trim() : "";
      const reemplazaKey = Boolean(
        args.apiKey !== undefined &&
          args.apiKey !== null &&
          apiKeyEntrante &&
          apiKeyEntrante !== MASKED_API_KEY,
      );
      const key = reemplazaKey
        ? encryptProviderApiKey(apiKeyEntrante)
        : {
            apiKeyEncrypted: fusionado.apiKeyEncrypted,
            apiKey: fusionado.apiKey,
          };
      if (!key.apiKeyEncrypted && !key.apiKey && mustHaveApiKey(proveedor, baseUrl)) {
        throw new AdminError(
          `Falta apiKey para el proveedor ${proveedor}. Envía una apiKey nueva o conserva la guardada.`,
        );
      }

      const headers = cifrarHeaders(args.headers);
      const capabilities =
        args.capabilities === undefined
          ? undefined
          : args.capabilities === null
            ? Prisma.DbNull
            : (args.capabilities as Prisma.InputJsonValue);

      const fila = await prismaClient.$transaction(async (tx) => {
        const actualizada = await tx.modelProvider.update({
          where: { id: actual.id },
          data: {
            ...(args.name !== undefined ? { name: args.name.trim() } : {}),
            ...(args.provider !== undefined ? { provider: proveedor } : {}),
            ...(args.modelName !== undefined ? { modelName } : {}),
            ...(args.typeModel !== undefined ? { typeModel } : {}),
            ...(args.baseUrl !== undefined ? { baseUrl } : {}),
            ...(reemplazaKey
              ? { apiKeyEncrypted: key.apiKeyEncrypted, apiKey: null }
              : {}),
            ...(args.contextWindow !== undefined
              ? { contextWindow: args.contextWindow }
              : {}),
            ...(args.maxOutputTokens !== undefined
              ? { maxOutputTokens: args.maxOutputTokens }
              : {}),
            ...(args.temperature !== undefined
              ? { temperature: args.temperature }
              : {}),
            ...(args.protocol !== undefined ? { protocol } : {}),
            ...(capabilities !== undefined ? { capabilities } : {}),
            ...(headers !== undefined ? { headers } : {}),
            ...(args.isDefault !== undefined ? { isDefault: args.isDefault } : {}),
            ...(args.fallbackGroup !== undefined
              ? { fallbackGroup: args.fallbackGroup?.trim() || null }
              : {}),
            ...(args.priority !== undefined ? { priority: args.priority } : {}),
            ...(args.isActive !== undefined ? { isActive: args.isActive } : {}),
            ...(args.userPermission !== undefined
              ? { userPermission: args.userPermission.trim() || "USER,STAFF,ADMIN" }
              : {}),
          },
        });
        if (args.isDefault === true) {
          await tx.modelProvider.updateMany({
            where: { id: { not: actualizada.id } },
            data: { isDefault: false },
          });
        }
        return actualizada;
      });

      despuesDeModelo("updated", fila.id);
      await auditar({
        accion: "updateModelProvider",
        objetivo: fila.name,
        resultado: "ok",
        detalle: { id: fila.id, provider: fila.provider, modelName: fila.modelName },
      });
      return {
        success: true,
        updated: true,
        model: resumenModelo({
          ...(fila as ModeloRow),
          connectionId: fila.connectionId ?? null,
          connection: actual.connection,
        }),
      };
    }),
  {
    name: "updateModelProvider",
    description:
      "Actualiza un proveedor de modelo existente (id) cambiando solo los campos indicados: name, provider, modelName, typeModel, baseUrl, apiKey (nueva reemplaza; omitida o '[configured]' conserva), contextWindow, maxOutputTokens, temperature, protocol, capabilities, headers, isDefault, fallbackGroup, priority, isActive y userPermission. Si el modelo pertenece a una conexión de proveedor, provider/baseUrl/apiKey/headers se editan en la conexión y aquí se rechazan. Valida que el proveedor/baseUrl final siga teniendo API Key si la requiere y nunca devuelve secretos.",
    schema: z.object({
      id: z.string().min(1),
      name: z.string().min(1).max(200).optional(),
      provider: z.string().min(1).max(60).optional(),
      modelName: z.string().min(1).max(300).optional(),
      typeModel: z.enum(["CHAT", "EMBEDDING"]).optional(),
      baseUrl: z.string().max(500).nullable().optional(),
      apiKey: z.string().max(1000).nullable().optional(),
      contextWindow: z.number().int().min(1).nullable().optional(),
      maxOutputTokens: z.number().int().min(1).nullable().optional(),
      temperature: z.number().min(0).max(2).optional(),
      protocol: z.string().max(60).nullable().optional(),
      capabilities: z.record(z.string(), z.boolean()).nullable().optional(),
      headers: z.record(z.string(), z.string()).nullable().optional(),
      isDefault: z.boolean().optional(),
      fallbackGroup: z.string().max(120).nullable().optional(),
      priority: z.number().int().optional(),
      isActive: z.boolean().optional(),
      userPermission: z.string().max(120).optional(),
    }),
  },
);

const deleteModelProviderTool = tool(
  async ({ id }) =>
    responder(async () => {
      exigeAdmin("deleteModelProvider");
      const actual = await prismaClient.modelProvider.findUnique({
        where: { id },
        select: { id: true, name: true, provider: true, modelName: true },
      });
      if (!actual) {
        throw new AdminError(`Proveedor de modelo '${id}' no encontrado.`);
      }
      await prismaClient.modelProvider.delete({ where: { id } });
      despuesDeModelo("deleted", id);
      await auditar({
        accion: "deleteModelProvider",
        objetivo: actual.name,
        resultado: "ok",
        detalle: { id, provider: actual.provider, modelName: actual.modelName },
      });
      return { success: true, deletedId: id };
    }),
  {
    name: "deleteModelProvider",
    description:
      "Elimina permanentemente un proveedor de modelo registrado (por id). Es destructivo: requiere rol ADMIN y confirmación del usuario. No borra documentos de la base de conocimiento.",
    schema: z.object({ id: z.string().min(1) }),
  },
);

export const MODEL_PROVIDER_ADMIN_TOOLS = [
  listModelProvidersTool,
  createModelProviderTool,
  updateModelProviderTool,
  deleteModelProviderTool,
] as const;

export const MODEL_PROVIDER_ADMIN_TOOLS_STAFF = MODEL_PROVIDER_ADMIN_TOOLS.filter(
  (t) => t.name === "listModelProviders",
);
