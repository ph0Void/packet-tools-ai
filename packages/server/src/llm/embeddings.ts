import type { EmbeddingModel } from "ai";
import { LlmError } from "./errors";
import { registryEntry } from "./registry";
import type { ModelRef, ProviderConnection } from "./types";

type ProviderModule = Record<string, unknown>;
type ProviderFactory = (settings: Record<string, unknown>) => Record<string, unknown>;

const EMBEDDING_METHODS = ["textEmbeddingModel", "embedding", "embeddingModel"];

function loadProviderModule(packageName: string): ProviderModule {
  try {
    return require(packageName) as ProviderModule;
  } catch {
    throw new LlmError(
      "UNSUPPORTED",
      `El paquete de proveedor "${packageName}" no está instalado. Ejecuta npm install antes de usar embeddings con AI SDK.`,
    );
  }
}

function findFactory(module: ProviderModule, names: string[], packageName: string): ProviderFactory {
  for (const name of names) {
    const candidate = module[name];
    if (typeof candidate === "function") return candidate as ProviderFactory;
  }
  throw new LlmError(
    "UNSUPPORTED",
    `El paquete "${packageName}" no expone la factoría esperada (${names.join(", ")}).`,
  );
}

function embeddingFrom(provider: Record<string, unknown>, modelId: string): EmbeddingModel {
  for (const method of EMBEDDING_METHODS) {
    const fn = provider[method];
    if (typeof fn === "function") {
      return (fn as (id: string) => EmbeddingModel).call(provider, modelId);
    }
  }
  throw new LlmError(
    "UNSUPPORTED",
    `El proveedor no expone un modelo de embeddings para "${modelId}".`,
  );
}

export function createEmbeddingModel(
  connection: ProviderConnection,
  model: ModelRef,
): EmbeddingModel {
  const entry = registryEntry(model.brand);
  const protocol = model.protocol ?? entry.protocol;

  if (protocol === "anthropic") {
    throw new LlmError(
      "UNSUPPORTED",
      "Anthropic no ofrece embeddings nativos. Usa OpenAI, Google, Ollama o un proveedor compatible.",
    );
  }

  const settings = {
    apiKey: connection.apiKey?.trim() || undefined,
    baseURL: connection.baseUrl?.trim() || entry.defaultBaseUrl,
    headers: connection.headers ?? undefined,
  };

  switch (protocol) {
    case "openai-chat":
    case "openai-responses": {
      const module = loadProviderModule("@ai-sdk/openai");
      const create = findFactory(module, ["createOpenAI"], "@ai-sdk/openai");
      return embeddingFrom(create(settings) as Record<string, unknown>, model.modelId);
    }
    case "google":
    case "vertex": {
      const packageName = protocol === "vertex" ? "@ai-sdk/google-vertex" : "@ai-sdk/google";
      const module = loadProviderModule(packageName);
      const create = findFactory(
        module,
        protocol === "vertex" ? ["createGoogleVertex", "createVertex"] : ["createGoogleGenerativeAI", "createGoogle"],
        packageName,
      );
      return embeddingFrom(create(settings) as Record<string, unknown>, model.modelId);
    }
    case "bedrock": {
      const module = loadProviderModule("@ai-sdk/amazon-bedrock");
      const create = findFactory(module, ["createAmazonBedrock"], "@ai-sdk/amazon-bedrock");
      return embeddingFrom(create(settings) as Record<string, unknown>, model.modelId);
    }
    case "openai-compatible": {
      const module = loadProviderModule("@ai-sdk/openai-compatible");
      const create = findFactory(
        module,
        ["createOpenAICompatible"],
        "@ai-sdk/openai-compatible",
      );
      const provider = create({
        name: model.brand.toLowerCase(),
        baseURL: settings.baseURL,
        apiKey: settings.apiKey ?? "not-needed",
        headers: settings.headers,
      }) as Record<string, unknown>;
      return embeddingFrom(provider, model.modelId);
    }
    default:
      throw new LlmError(
        "UNSUPPORTED",
        `El protocolo "${protocol}" no soporta embeddings en esta capa.`,
      );
  }
}
