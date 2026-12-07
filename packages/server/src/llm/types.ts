export type ProviderBrand =
  | "OPENAI"
  | "ANTHROPIC"
  | "GOOGLE"
  | "OPENROUTER"
  | "GROK"
  | "DEEPSEEK"
  | "ZAI"
  | "XIAOMI"
  | "QWEN"
  | "MOONSHOT"
  | "META"
  | "OLLAMA"
  | "LMSTUDIO"
  | "CUSTOM"
  | "AZURE"
  | "BEDROCK"
  | "VERTEX";

export type ProviderProtocol =
  | "openai-chat"
  | "openai-responses"
  | "openai-compatible"
  | "anthropic"
  | "google"
  | "azure"
  | "bedrock"
  | "vertex";

export type ModelType = "CHAT" | "EMBEDDING";

export type ModelTask = "supervisor" | "specialist" | "fast" | "embedding";

export interface ModelCapabilities {
  text: boolean;
  tools: boolean;
  image: boolean;
  pdf: boolean;
  audio: boolean;
  video: boolean;
  reasoning: boolean;
  promptCaching: boolean;
  webSearch: boolean;
  structuredOutput: boolean;
}

export interface ModelRef {
  providerId: string;
  brand: ProviderBrand;
  protocol: ProviderProtocol;
  modelId: string;
  type: ModelType;
  capabilities: ModelCapabilities;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
  cachedInputPricePerMillion?: number;
  fallbackGroup?: string | null;
  priority?: number;
  isDefault?: boolean;
  permission?: string | null;
}

export interface ProviderConnection {
  brand: ProviderBrand;
  protocol: ProviderProtocol;
  baseUrl?: string | null;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
}

export interface ProviderRecord {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  typeModel: ModelType;
  baseUrl?: string | null;
  apiKey?: string | null;
  apiKeyEncrypted?: string | null;
  headers?: Record<string, string> | null;
  temperature?: number;
  isActive?: boolean;
  protocol?: string | null;
  capabilities?: Partial<ModelCapabilities> | null;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  isDefault?: boolean;
  fallbackGroup?: string | null;
  priority?: number;
  userPermission?: string | null;
}
