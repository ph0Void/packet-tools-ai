import type { ModelCapabilities, ProviderProtocol } from "./types";

export interface CatalogEntry {
  match: string;
  capabilities?: Partial<ModelCapabilities>;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
  cachedInputPricePerMillion?: number;
}

const BASE_CAPABILITIES: ModelCapabilities = {
  text: true,
  tools: true,
  image: false,
  pdf: false,
  audio: false,
  video: false,
  reasoning: false,
  promptCaching: false,
  webSearch: false,
  structuredOutput: true,
};

const PROTOCOL_CAPABILITIES: Record<ProviderProtocol, Partial<ModelCapabilities>> = {
  "openai-chat": {
    image: true,
    pdf: true,
    reasoning: true,
    promptCaching: true,
    webSearch: true,
  },
  "openai-responses": {
    image: true,
    pdf: true,
    reasoning: true,
    promptCaching: true,
    webSearch: true,
  },
  "openai-compatible": {},
  anthropic: {
    image: true,
    pdf: true,
    reasoning: true,
    promptCaching: true,
  },
  google: {
    image: true,
    pdf: true,
    audio: true,
    video: true,
    reasoning: true,
    promptCaching: true,
    webSearch: true,
  },
  azure: {
    image: true,
    pdf: true,
    reasoning: true,
    promptCaching: true,
  },
  bedrock: {
    image: true,
  },
  vertex: {
    image: true,
    pdf: true,
    audio: true,
    video: true,
    reasoning: true,
    promptCaching: true,
    webSearch: true,
  },
};

// Precios aproximados y SOLO indicativos (USD por millón de tokens), basados en tarifas
// públicas tipo estándar. Cambian con frecuencia: verifícalos contra el proveedor y
// actualízalos antes de tomar decisiones de coste. El coste de un chat es orientativo.
const CATALOG: CatalogEntry[] = [
  {
    match: "gpt-5",
    capabilities: { image: true, pdf: true, reasoning: true, promptCaching: true },
    contextWindow: 400000,
    maxOutputTokens: 128000,
    inputPricePerMillion: 1.25,
    outputPricePerMillion: 10,
    cachedInputPricePerMillion: 0.125,
  },
  {
    match: "gpt-4.1",
    capabilities: { image: true, pdf: true, promptCaching: true },
    contextWindow: 1047576,
    maxOutputTokens: 32768,
    inputPricePerMillion: 2,
    outputPricePerMillion: 8,
    cachedInputPricePerMillion: 0.5,
  },
  {
    match: "gpt-4o",
    capabilities: { image: true, pdf: true, promptCaching: true },
    contextWindow: 128000,
    maxOutputTokens: 16384,
    inputPricePerMillion: 2.5,
    outputPricePerMillion: 10,
    cachedInputPricePerMillion: 1.25,
  },
  {
    match: "o4",
    capabilities: { image: true, pdf: true, reasoning: true, promptCaching: true },
    contextWindow: 200000,
    maxOutputTokens: 100000,
    inputPricePerMillion: 1.1,
    outputPricePerMillion: 4.4,
    cachedInputPricePerMillion: 0.275,
  },
  {
    match: "o3",
    capabilities: { image: true, pdf: true, reasoning: true, promptCaching: true },
    contextWindow: 200000,
    maxOutputTokens: 100000,
    inputPricePerMillion: 2,
    outputPricePerMillion: 8,
    cachedInputPricePerMillion: 0.5,
  },
  {
    match: "claude",
    capabilities: { image: true, pdf: true, reasoning: true, promptCaching: true },
    contextWindow: 200000,
    maxOutputTokens: 64000,
    inputPricePerMillion: 3,
    outputPricePerMillion: 15,
    cachedInputPricePerMillion: 0.3,
  },
  {
    match: "gemini",
    capabilities: {
      image: true,
      pdf: true,
      audio: true,
      video: true,
      reasoning: true,
      promptCaching: true,
      webSearch: true,
    },
    contextWindow: 1000000,
    maxOutputTokens: 65536,
    inputPricePerMillion: 1.25,
    outputPricePerMillion: 10,
    cachedInputPricePerMillion: 0.31,
  },
  {
    match: "deepseek",
    capabilities: { reasoning: true, promptCaching: true },
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.27,
    outputPricePerMillion: 1.1,
    cachedInputPricePerMillion: 0.07,
  },
  {
    match: "qwen",
    capabilities: { reasoning: true, promptCaching: true },
    contextWindow: 131072,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.4,
    outputPricePerMillion: 1.2,
    cachedInputPricePerMillion: 0.1,
  },
  {
    match: "kimi",
    capabilities: { reasoning: true },
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.6,
    outputPricePerMillion: 2.5,
    cachedInputPricePerMillion: 0.15,
  },
  {
    match: "moonshot",
    capabilities: { reasoning: true },
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.6,
    outputPricePerMillion: 2.5,
    cachedInputPricePerMillion: 0.15,
  },
  {
    match: "glm",
    capabilities: { reasoning: true },
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.6,
    outputPricePerMillion: 2.2,
    cachedInputPricePerMillion: 0.11,
  },
  {
    match: "grok",
    capabilities: { image: true, reasoning: true },
    contextWindow: 131072,
    maxOutputTokens: 8192,
    inputPricePerMillion: 3,
    outputPricePerMillion: 15,
    cachedInputPricePerMillion: 0.75,
  },
  {
    match: "llama",
    capabilities: { image: true },
    contextWindow: 128000,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.3,
    outputPricePerMillion: 0.6,
    cachedInputPricePerMillion: 0.05,
  },
  {
    match: "mistral",
    contextWindow: 131072,
    maxOutputTokens: 8192,
    inputPricePerMillion: 0.4,
    outputPricePerMillion: 2,
    cachedInputPricePerMillion: 0.1,
  },
  {
    // Sin precios: el coste de un modelo de embeddings se calcula por token de entrada.
    match: "nomic-embed",
    capabilities: { text: true, tools: false, structuredOutput: false },
    contextWindow: 8192,
  },
];

export function listCatalogEntries(): CatalogEntry[] {
  return CATALOG.map((entry) => ({ ...entry }));
}

export function defaultCapabilities(protocol: ProviderProtocol): ModelCapabilities {
  return { ...BASE_CAPABILITIES, ...PROTOCOL_CAPABILITIES[protocol] };
}

export function mergeCapabilities(
  base: ModelCapabilities,
  override?: Partial<ModelCapabilities> | null,
): ModelCapabilities {
  if (!override) return { ...base };
  return { ...base, ...override };
}

export function findCatalogEntry(modelId: string): CatalogEntry | undefined {
  const normalized = (modelId ?? "").trim().toLowerCase();
  if (!normalized) return undefined;
  return CATALOG.find((entry) => normalized.includes(entry.match));
}

export function capabilitiesForModel(
  protocol: ProviderProtocol,
  modelId: string,
  override?: Partial<ModelCapabilities> | null,
): ModelCapabilities {
  const entry = findCatalogEntry(modelId);
  const base = defaultCapabilities(protocol);
  const withCatalog = mergeCapabilities(base, entry?.capabilities ?? null);
  return mergeCapabilities(withCatalog, override ?? null);
}

export function catalogPricing(modelId: string): {
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
  cachedInputPricePerMillion?: number;
} {
  const entry = findCatalogEntry(modelId);
  return {
    inputPricePerMillion: entry?.inputPricePerMillion,
    outputPricePerMillion: entry?.outputPricePerMillion,
    cachedInputPricePerMillion: entry?.cachedInputPricePerMillion,
  };
}

export function catalogContext(modelId: string): {
  contextWindow?: number;
  maxOutputTokens?: number;
} {
  const entry = findCatalogEntry(modelId);
  return {
    contextWindow: entry?.contextWindow,
    maxOutputTokens: entry?.maxOutputTokens,
  };
}

