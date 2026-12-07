import type { ProviderBrand, ProviderProtocol } from "./types";

export type CacheStrategy = "anthropic" | "openai-auto" | "google" | "none";

export interface ProviderRegistryEntry {
  protocol: ProviderProtocol;
  label: string;
  defaultBaseUrl?: string;
  requiresApiKey: boolean;
  cacheStrategy: CacheStrategy;
  packageName: string;
  embeddingPackageName?: string;
  factoryPackage?: string;
  factoryName?: string;
  /** `false` = previsto pero sin paquete instalado todavía (la UI no debe ofrecerlo). */
  available?: boolean;
}

export const PROVIDER_REGISTRY: Record<ProviderBrand, ProviderRegistryEntry> = {
  OPENAI: {
    // Chat Completions es el comportamiento histórico y el que entienden los gateways/proxies
    // OpenAI-compatible; `openai-responses` queda como override explícito.
    protocol: "openai-chat",
    label: "OpenAI",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai",
    embeddingPackageName: "@ai-sdk/openai",
  },
  ANTHROPIC: {
    protocol: "anthropic",
    label: "Anthropic",
    requiresApiKey: true,
    cacheStrategy: "anthropic",
    packageName: "@ai-sdk/anthropic",
  },
  GOOGLE: {
    protocol: "google",
    label: "Google",
    requiresApiKey: true,
    cacheStrategy: "google",
    packageName: "@ai-sdk/google",
    embeddingPackageName: "@ai-sdk/google",
  },
  OPENROUTER: {
    protocol: "openai-compatible",
    label: "OpenRouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
    embeddingPackageName: "@ai-sdk/openai-compatible",
  },
  GROK: {
    protocol: "openai-compatible",
    label: "xAI (Grok)",
    defaultBaseUrl: "https://api.x.ai/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
  },
  DEEPSEEK: {
    protocol: "openai-compatible",
    label: "DeepSeek",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
    embeddingPackageName: "@ai-sdk/openai-compatible",
    factoryPackage: "@ai-sdk/deepseek",
    factoryName: "createDeepSeek",
  },
  ZAI: {
    protocol: "openai-compatible",
    label: "Z.ai (GLM)",
    defaultBaseUrl: "https://api.z.ai/api/paas/v4",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
  },
  XIAOMI: {
    protocol: "openai-compatible",
    label: "Xiaomi MiMo",
    defaultBaseUrl: "https://api.xiaomimimo.com/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
  },
  QWEN: {
    protocol: "openai-compatible",
    label: "Qwen (DashScope)",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
    embeddingPackageName: "@ai-sdk/openai-compatible",
    factoryPackage: "@ai-sdk/alibaba",
    factoryName: "createAlibaba",
  },
  MOONSHOT: {
    protocol: "openai-compatible",
    label: "Moonshot (Kimi)",
    defaultBaseUrl: "https://api.moonshot.ai/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
    factoryPackage: "@ai-sdk/moonshotai",
    factoryName: "createMoonshotAI",
  },
  META: {
    protocol: "openai-compatible",
    label: "Meta Llama",
    defaultBaseUrl: "https://api.llama.com/compat/v1",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/openai-compatible",
  },
  OLLAMA: {
    protocol: "openai-compatible",
    label: "Ollama",
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresApiKey: false,
    cacheStrategy: "none",
    packageName: "@ai-sdk/openai-compatible",
    embeddingPackageName: "@ai-sdk/openai-compatible",
  },
  LMSTUDIO: {
    protocol: "openai-compatible",
    label: "LM Studio",
    defaultBaseUrl: "http://localhost:1234/v1",
    requiresApiKey: false,
    cacheStrategy: "none",
    packageName: "@ai-sdk/openai-compatible",
    embeddingPackageName: "@ai-sdk/openai-compatible",
  },
  CUSTOM: {
    protocol: "openai-compatible",
    label: "Custom",
    requiresApiKey: false,
    cacheStrategy: "none",
    packageName: "@ai-sdk/openai-compatible",
    embeddingPackageName: "@ai-sdk/openai-compatible",
  },
  AZURE: {
    protocol: "azure",
    label: "Azure OpenAI",
    requiresApiKey: true,
    cacheStrategy: "openai-auto",
    packageName: "@ai-sdk/azure",
    available: false,
  },
  BEDROCK: {
    protocol: "bedrock",
    label: "Amazon Bedrock",
    requiresApiKey: false,
    cacheStrategy: "none",
    packageName: "@ai-sdk/amazon-bedrock",
    embeddingPackageName: "@ai-sdk/amazon-bedrock",
    available: false,
  },
  VERTEX: {
    protocol: "vertex",
    label: "Google Vertex",
    requiresApiKey: false,
    cacheStrategy: "google",
    packageName: "@ai-sdk/google-vertex",
    embeddingPackageName: "@ai-sdk/google-vertex",
    available: false,
  },
};

const BRANDS = Object.keys(PROVIDER_REGISTRY) as ProviderBrand[];
export const PROTOCOLS: ProviderProtocol[] = [
  "openai-chat",
  "openai-responses",
  "openai-compatible",
  "anthropic",
  "google",
  "azure",
  "bedrock",
  "vertex",
];

export function normalizeBrand(value: string | null | undefined): ProviderBrand {
  const key = (value ?? "").trim().toUpperCase();
  return (BRANDS.find((brand) => brand === key) ?? "CUSTOM") as ProviderBrand;
}

export function registryEntry(brand: ProviderBrand): ProviderRegistryEntry {
  return PROVIDER_REGISTRY[brand];
}

export function protocolForBrand(brand: ProviderBrand): ProviderProtocol {
  return PROVIDER_REGISTRY[brand].protocol;
}

export function normalizeProtocol(
  value: string | null | undefined,
  brand: ProviderBrand,
): ProviderProtocol {
  const key = (value ?? "").trim().toLowerCase();
  return PROTOCOLS.find((protocol) => protocol === key) ?? protocolForBrand(brand);
}
