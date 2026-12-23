import { z } from "zod";
import { Role, TypeModel } from "@/prisma/generated/enums";
import { Router } from "express";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { authMiddleware } from "@/middleware/auth.middleware";
import { requireRoles } from "@/middleware/role.middleware";
import { getModelEmbeddingProvider, getModelTextProvider } from "@/config/ModelProviderConfig";
import { listCatalogEntries } from "@/llm/catalog";
import {
  PROTOCOLS,
  PROVIDER_REGISTRY,
  normalizeBrand,
  normalizeProtocol,
  registryEntry,
} from "@/llm/registry";
import { providerAllowsRole } from "@/llm/roles";
import { toModelRef } from "@/llm/resolver";
import { resolveProviderApiKey, resolveProviderHeaders } from "@/llm/secrets";
import type { ProviderRecord } from "@/llm/types";
import { embed, generateText } from "ai";
import { configService } from "@/service/ConfigService";
import { vectorStoreService } from "@/service/VectorStoreService";
import { emitRealtimeEvent } from "@/sockets/realtime";
import { resourceRouter } from "./ResourceRouter";

const router = Router();
const input = z.object({ systemPrompt: z.string() });

const TEST_TIMEOUT_MS = 15000;
const DISCOVERY_TIMEOUT_MS = 10_000;
const MASKED_API_KEY = "[configured]";
function mapTestError(error: unknown, modelName: string): string {
  const err = error as any;
  if (err?.__connectionTestTimeout) return "La prueba excedió el tiempo de espera (15 s).";

  const message = typeof err?.message === "string" ? err.message : String(error ?? "");
  const lower = message.toLowerCase();
  const status = Number(err?.status ?? err?.statusCode ?? err?.response?.status ?? 0);
  const code = String(err?.code ?? err?.cause?.code ?? err?.cause?.cause?.code ?? "").toUpperCase();

  if (
    ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(code) ||
    lower.includes("econnrefused") ||
    lower.includes("fetch failed") ||
    lower.includes("failed to fetch") ||
    lower.includes("connection refused") ||
    lower.includes("socket hang up") ||
    lower.includes("cannot connect to api") ||
    lower.includes("bad port")
  ) {
    return "No se pudo conectar con el endpoint configurado.";
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes("unauthorized") ||
    lower.includes("invalid api key") ||
    lower.includes("incorrect api key") ||
    lower.includes("api key not valid") ||
    lower.includes("forbidden") ||
    lower.includes("permission denied")
  ) {
    return "API Key inválida o sin permisos para el proveedor.";
  }

  if (status === 404 || lower.includes("not found") || lower.includes("does not exist") || lower.includes("no such model") || lower.includes("model_not_found")) {
    return `El modelo "${modelName}" no existe o no está disponible.`;
  }

  if (lower.includes("api key") || lower.includes("apikey") || lower.includes("api_key")) {
    return message;
  }

  return message || "No se pudo completar la prueba de conexión.";
}

router.post("/models/test", authMiddleware, requireRoles(Role.ADMIN), async (req, res) => {
  const body = (req.body ?? {}) as Record<string, any>;
  const provider = typeof body.provider === "string" ? body.provider.trim() : "";
  const modelName = typeof body.modelName === "string" ? body.modelName.trim() : "";
  if (!provider) return res.status(400).json({ success: false, message: "El campo provider es obligatorio." });
  if (!modelName) return res.status(400).json({ success: false, message: "El campo modelName es obligatorio." });

  const typeModel = String(body.typeModel ?? "CHAT").toUpperCase() === "EMBEDDING" ? "EMBEDDING" : "CHAT";
  const rawApiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";

  let stored: {
    apiKey: string | null;
    apiKeyEncrypted: string | null;
    baseUrl: string | null;
    temperature: number;
    headers: unknown;
  } | null = null;
  if (!rawApiKey || rawApiKey === MASKED_API_KEY) {
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      return res.status(400).json({
        success: false,
        message: "Falta la API Key: envía una apiKey o el id de un proveedor guardado para reutilizar sus credenciales.",
      });
    }
    stored = await prismaClient.modelProvider.findUnique({
      where: { id },
      select: {
        apiKey: true,
        apiKeyEncrypted: true,
        baseUrl: true,
        temperature: true,
        headers: true,
      },
    });
    if (!stored) return res.status(404).json({ success: false, message: "No se encontró el proveedor guardado con el id indicado." });
  }

  let apiKey: string;
  let storedHeaders: Record<string, string> = {};
  try {
    apiKey =
      rawApiKey && rawApiKey !== MASKED_API_KEY
        ? rawApiKey
        : stored
          ? resolveProviderApiKey(stored) ?? ""
          : "";
    // También aquí: una cabecera cifrada con otra LLM_SECRET_KEY debe dar 400, no 500.
    if (stored) storedHeaders = resolveProviderHeaders(stored.headers) ?? {};
  } catch {
    return res.status(400).json({
      success: false,
      message: "No se pudieron descifrar las credenciales guardadas del proveedor.",
    });
  }
  const baseUrl = typeof body.baseUrl === "string" && body.baseUrl.trim() ? body.baseUrl.trim() : stored?.baseUrl ?? undefined;
  const temperature = typeof body.temperature === "number" ? body.temperature : stored?.temperature ?? 0.7;

  // Cabeceras: las guardadas (descifradas) y, si vienen, las del cuerpo. La máscara se ignora
  // para conservar la guardada. Nunca se devuelven en la respuesta.
  const bodyHeaders: Record<string, string> = {};
  if (body.headers !== undefined && body.headers !== null) {
    if (typeof body.headers !== "object" || Array.isArray(body.headers)) {
      return res.status(400).json({
        success: false,
        message: "El campo headers debe ser un objeto de cabeceras.",
      });
    }
    for (const [key, value] of Object.entries(body.headers as Record<string, unknown>)) {
      if (typeof value !== "string") {
        return res.status(400).json({
          success: false,
          message: "Las cabeceras de headers deben tener valores de texto.",
        });
      }
      const plain = value.trim();
      if (plain && plain !== MASKED_API_KEY) bodyHeaders[key] = plain;
    }
  }
  const mergedHeaders: Record<string, string> = {
    ...storedHeaders,
    ...bodyHeaders,
  };
  const headers = Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined;

  const startedAt = Date.now();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  try {

    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        const error: any = new Error("Tiempo de espera agotado");
        error.__connectionTestTimeout = true;
        reject(error);
      }, TEST_TIMEOUT_MS);
    });

    const probe = (async () => {
      if (typeModel === "EMBEDDING") {
        const embeddings = getModelEmbeddingProvider({
          provider,
          model: modelName,
          apiKey,
          baseUrl,
          temperature,
          headers,
        });
        await embed({ model: embeddings, value: "ping" });
      } else {
        const chat = getModelTextProvider({
          provider,
          model: modelName,
          apiKey,
          baseUrl,
          temperature,
          headers,
        });
        await generateText({ model: chat, prompt: "ping", maxOutputTokens: 16 });
      }
    })();

    await Promise.race([probe, timeout]);

    const latencyMs = Date.now() - startedAt;
    return res.json({
      success: true,
      message: `Conexión correcta (${latencyMs} ms).`,
      data: { ok: true, latencyMs, provider, model: modelName },
    });
  } catch (error) {

    return res.status(400).json({ success: false, message: mapTestError(error, modelName) });
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
});

router.get("/llm/catalog", authMiddleware, requireRoles(Role.ADMIN), (_req, res) => {
  const brands = Object.entries(PROVIDER_REGISTRY).map(([brand, entry]) => ({
    brand,
    protocol: entry.protocol,
    label: entry.label,
    defaultBaseUrl: entry.defaultBaseUrl ?? null,
    requiresApiKey: entry.requiresApiKey,
    cacheStrategy: entry.cacheStrategy,
    available: entry.available !== false,
  }));
  const catalog = listCatalogEntries().map((entry) => ({
    match: entry.match,
    capabilities: entry.capabilities ?? {},
    contextWindow: entry.contextWindow ?? null,
    maxOutputTokens: entry.maxOutputTokens ?? null,
    prices: {
      inputPerMillion: entry.inputPricePerMillion ?? null,
      outputPerMillion: entry.outputPricePerMillion ?? null,
      cachedInputPerMillion: entry.cachedInputPricePerMillion ?? null,
    },
  }));
  res.json({
    success: true,
    message: "Catálogo LLM",
    data: { brands, protocols: PROTOCOLS, catalog },
  });
});

router.get("/llm/models", authMiddleware, requireRoles(Role.ADMIN, Role.STAFF, Role.USER), async (req, res, next) => {
  try {
    const role = req.user!.role as string;
    const models = await prismaClient.modelProvider.findMany({
      where: {
        isActive: true,
        typeModel: TypeModel.CHAT,
      },
      orderBy: [{ isDefault: "desc" }, { priority: "desc" }, { createdAt: "desc" }],
    });
    const data = models
      .filter((row) => providerAllowsRole(row.userPermission, role))
      .map((row) => {
        const ref = toModelRef(row as unknown as ProviderRecord);
        return {
          id: row.id,
          name: row.name,
          provider: row.provider,
          brand: ref.brand,
          protocol: ref.protocol,
          modelName: row.modelName,
          contextWindow: ref.contextWindow ?? null,
          maxOutputTokens: ref.maxOutputTokens ?? null,
          capabilities: ref.capabilities,
          inputPricePerMillion: ref.inputPricePerMillion ?? null,
          outputPricePerMillion: ref.outputPricePerMillion ?? null,
          cachedInputPricePerMillion: ref.cachedInputPricePerMillion ?? null,
          isDefault: row.isDefault,
          fallbackGroup: row.fallbackGroup,
          priority: row.priority,
          userPermission: row.userPermission,
        };
      });
    res.json({ success: true, message: "Modelos LLM", data });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/llm/providers/:id/refresh",
  authMiddleware,
  requireRoles(Role.ADMIN),
  (_req, res) => {
    vectorStoreService.resetMemoryStore();
    res.json({
      success: true,
      message: "Índice vectorial reiniciado",
      data: { success: true },
    });
  },
);

router.get(
  "/llm/providers/:id/models",
  authMiddleware,
  requireRoles(Role.ADMIN),
  async (req, res, next) => {
    try {
      const row = await prismaClient.modelProvider.findUnique({
        where: { id: String(req.params.id) },
        select: {
          provider: true,
          baseUrl: true,
          apiKey: true,
          apiKeyEncrypted: true,
          headers: true,
        },
      });
      if (!row) {
        return res.status(404).json({
          success: false,
          message: "Proveedor no encontrado",
          data: { models: [], discovered: false },
        });
      }

      const brand = normalizeBrand(row.provider);
      const baseUrl = row.baseUrl?.trim() || registryEntry(brand).defaultBaseUrl;
      if (!baseUrl) {
        return res.status(400).json({
          success: false,
          message: "El proveedor no tiene baseUrl ni una URL por defecto para descubrir modelos.",
          data: { models: [], discovered: false, error: "baseUrl ausente" },
        });
      }

      let target: URL;
      try {
        target = new URL(baseUrl);
      } catch {
        return res.status(400).json({
          success: false,
          message: "La baseUrl del proveedor no es una URL válida.",
          data: { models: [], discovered: false, error: "baseUrl inválida" },
        });
      }
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        return res.status(400).json({
          success: false,
          message: "La baseUrl del proveedor debe usar http o https.",
          data: { models: [], discovered: false, error: "protocolo no permitido" },
        });
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
      try {
        // Dentro del try: una clave rotada o corrupta cae en el error controlado, no en un 500.
        const apiKey = resolveProviderApiKey(row);
        const storedHeaders = resolveProviderHeaders(row.headers) ?? {};
        const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
          headers: {
            ...storedHeaders,
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          signal: controller.signal,
        });
        if (!response.ok) {
          return res.json({
            success: true,
            message: "Descubrimiento de modelos falló",
            data: {
              models: [],
              discovered: false,
              error: `El proveedor respondió HTTP ${response.status}.`,
            },
          });
        }
        const body = (await response.json()) as unknown;
        const list = Array.isArray(body)
          ? body
          : Array.isArray((body as { data?: unknown }).data)
            ? ((body as { data: unknown[] }).data)
            : [];
        const models = list
          .map((item) =>
            typeof item === "string"
              ? item
              : typeof (item as { id?: unknown }).id === "string"
                ? ((item as { id: string }).id)
                : null,
          )
          .filter((id): id is string => Boolean(id));
        return res.json({
          success: true,
          message: "Modelos descubiertos",
          data: { models, discovered: true },
        });
      } catch (error) {
        const message =
          error instanceof Error && error.name === "AbortError"
            ? "El descubrimiento excedió el tiempo de espera (10 s)."
            : "No se pudo consultar el endpoint /models del proveedor.";
        return res.json({
          success: true,
          message: "Descubrimiento de modelos falló",
          data: { models: [], discovered: false, error: message },
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      next(error);
    }
  },
);

router.use(
  "/models",
  resourceRouter("modelProvider", {
    roles: [Role.ADMIN],

    afterWrite: () => {
      vectorStoreService.resetMemoryStore();
      emitRealtimeEvent("models:changed", { action: "written" });
    },
  }),
);

const DEFAULT_PROMPT = "Eres un asistente de red útil y profesional.";

router.get("/available-models", authMiddleware, async (req, res, next) => {
  try {
    const role = req.user!.role as string;
    const models = await prismaClient.modelProvider.findMany({
      where: {
        isActive: true,
        typeModel: TypeModel.CHAT,
      },
      orderBy: { createdAt: "desc" },
    });

    // Proyección explícita: nunca `headers` ni `apiKeyEncrypted` a un usuario no ADMIN.
    const data = models
      .filter((row) => providerAllowsRole(row.userPermission, role))
      .map((row) => {
        const ref = toModelRef(row as unknown as ProviderRecord);
        const hasKey = Boolean(row.apiKeyEncrypted || row.apiKey);
        return {
          id: row.id,
          name: row.name,
          provider: row.provider,
          modelName: row.modelName,
          typeModel: row.typeModel,
          baseUrl: row.baseUrl,
          contextWindow: ref.contextWindow ?? null,
          maxOutputTokens: ref.maxOutputTokens ?? null,
          protocol: normalizeProtocol(row.protocol, ref.brand),
          capabilities: ref.capabilities,
          isDefault: row.isDefault,
          fallbackGroup: row.fallbackGroup,
          priority: row.priority,
          userPermission: row.userPermission,
          isActive: row.isActive,
          ...(hasKey ? { apiKey: MASKED_API_KEY } : {}),
        };
      });
    res.json({ success: true, message: "Modelos disponibles", data });
  } catch (error) {
    next(error);
  }
});

router.get("/", authMiddleware, async (_req, res, next) => {
  try {
    let config = await prismaClient.configuration.findFirst();
    if (!config) {
      config = await prismaClient.configuration.create({ data: { systemPrompt: DEFAULT_PROMPT } });
    } else if (config.systemPrompt == null) {

      config = await prismaClient.configuration.update({
        where: { id: config.id },
        data: { systemPrompt: DEFAULT_PROMPT },
      });
    }
    res.json({
      success: true,
      message: "Configuración obtenida",
      data: {
        id: config.id,
        systemPrompt: config.systemPrompt,

        agentLogsEnabled: config.agentLogsEnabled ?? true,
      },
    });
  } catch (error) {
    next(error);
  }
});

const logsInput = z.object({ agentLogsEnabled: z.boolean() });

router.put("/logs", authMiddleware, requireRoles(Role.ADMIN), async (req, res, next) => {
  try {
    const value = logsInput.parse(req.body);
    const agentLogsEnabled = await configService.setAgentLogsEnabled(value.agentLogsEnabled);
    res.json({
      success: true,
      message: agentLogsEnabled
        ? "Traza del agente activada"
        : "Traza del agente desactivada",
      data: { agentLogsEnabled },
    });
  } catch (error) {
    next(error);
  }
});

router.put("/", authMiddleware, requireRoles(Role.ADMIN), async (req, res, next) => {
  try {
    const value = input.parse(req.body);
    const existing = await prismaClient.configuration.findFirst();
    const data = existing
      ? await prismaClient.configuration.update({ where: { id: existing.id }, data: { systemPrompt: value.systemPrompt } })
      : await prismaClient.configuration.create({ data: { systemPrompt: value.systemPrompt } });
    res.json({ success: true, message: "Configuración actualizada", data });
  } catch (error) {
    next(error);
  }
});

export default router;
