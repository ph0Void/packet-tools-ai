import type { EmbeddingModel, LanguageModel } from "ai";
import { envConfig } from "@/config/EnvConfig";
import {
  capabilitiesForModel,
  catalogContext,
  catalogPricing,
} from "@/llm/catalog";
import { createEmbeddingModel } from "@/llm/embeddings";
import { createLanguageModel } from "@/llm/factory";
import { normalizeBrand, normalizeProtocol, registryEntry } from "@/llm/registry";
import { resolveProviderHeaders } from "@/llm/secrets";
import type {
  ModelCapabilities,
  ModelRef,
  ModelType,
  ProviderConnection,
} from "@/llm/types";

interface ModelProvider {
  provider: string;
  model: string;
  apiKey: string;
  temperature?: number;
  baseUrl?: string;
  protocol?: string;
  capabilities?: Partial<ModelCapabilities>;
  headers?: Record<string, string>;
  contextWindow?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  maxRetries?: number;
}

const SIN_REINTENTO = new Set([400, 401, 402, 403, 404, 405, 406, 407, 409, 413, 422]);

function isLocalUrl(url: string | null | undefined): boolean {
  const value = String(url ?? "");
  return value.includes("localhost") || value.includes("127.0.0.1");
}

export function proveedorAbierto(provider: string | undefined | null) {
  if (!provider) return undefined;
  const brand = normalizeBrand(provider);
  const entry = registryEntry(brand);
  // Sin URL por defecto no hay proveedor "abierto" (OPENAI/ANTHROPIC/GOOGLE usan su base fija).
  if (!entry.defaultBaseUrl) return undefined;
  return { baseURL: entry.defaultBaseUrl, nombre: entry.label };
}

export function mustHaveApiKey(provider: string, baseUrl?: string | null): boolean {
  const brand = normalizeBrand(provider);
  if (brand === "OLLAMA" || brand === "LMSTUDIO") return false;
  if (brand === "CUSTOM") return !isLocalUrl(baseUrl);
  return registryEntry(brand).requiresApiKey;
}

function buildModelRef(
  data: Partial<ModelProvider>,
  modelId: string,
  type: ModelType,
): { ref: ModelRef; connection: ProviderConnection } {
  const brand = normalizeBrand(data.provider);
  const protocol = normalizeProtocol(data.protocol, brand);
  const context = catalogContext(modelId);
  const pricing = catalogPricing(modelId);
  const ref: ModelRef = {
    providerId: "",
    brand,
    protocol,
    modelId,
    type,
    capabilities: capabilitiesForModel(protocol, modelId, data.capabilities),
    contextWindow: data.contextWindow ?? context.contextWindow,
    maxOutputTokens: data.maxOutputTokens ?? context.maxOutputTokens,
    inputPricePerMillion: pricing.inputPricePerMillion,
    outputPricePerMillion: pricing.outputPricePerMillion,
    cachedInputPricePerMillion: pricing.cachedInputPricePerMillion,
  };
  const connection: ProviderConnection = {
    brand,
    protocol,
    baseUrl: data.baseUrl?.trim() || null,
    apiKey: data.apiKey?.trim() || null,
    headers: resolveProviderHeaders(data.headers),
  };
  return { ref, connection };
}

function requireKey(data: Partial<ModelProvider>, nombre: string): string {
  if (!data.apiKey?.trim()) {
    throw new Error(
      `API Key faltante para el proveedor "${nombre}". Configúrala en /dashboard/configuration.`,
    );
  }
  return data.apiKey;
}

export function getModelTextProvider(data: Partial<ModelProvider>): LanguageModel {
  const modelId = data.model?.trim();
  if (!modelId) {
    throw new Error("El proveedor no tiene modelName configurado.");
  }

  const { ref, connection } = buildModelRef(data, modelId, "CHAT");
  const entry = registryEntry(ref.brand);
  if (ref.brand === "CUSTOM" && !connection.baseUrl) {
    throw new Error(`El proveedor "${ref.brand}" requiere baseUrl.`);
  }
  if (mustHaveApiKey(ref.brand, connection.baseUrl ?? entry.defaultBaseUrl)) {
    requireKey(data, entry.label);
  }
  return createLanguageModel(connection, ref);
}

export function getModelEmbeddingProvider(data: Partial<ModelProvider>): EmbeddingModel {
  const modelId = data.model?.trim();
  if (!modelId) {
    throw new Error("El proveedor de embeddings no tiene modelName configurado.");
  }

  const { ref, connection } = buildModelRef(data, modelId, "EMBEDDING");
  const entry = registryEntry(ref.brand);
  if (ref.brand === "CUSTOM" && !connection.baseUrl) {
    throw new Error(`El proveedor de embeddings "${ref.brand}" requiere baseUrl.`);
  }
  if (mustHaveApiKey(ref.brand, connection.baseUrl ?? entry.defaultBaseUrl)) {
    requireKey(data, entry.label);
  }
  return createEmbeddingModel(connection, ref);
}

export function isRetryableStatus(status: number | undefined): boolean {
  if (status === undefined) return true;
  return !SIN_REINTENTO.has(status);
}

export function providerTimeoutMs(): number {
  return envConfig.AGENT_PROVIDER_TIMEOUT_MS;
}

export function providerMaxRetries(): number {
  return envConfig.AGENT_PROVIDER_MAX_RETRIES;
}
