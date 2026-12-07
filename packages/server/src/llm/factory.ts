import type { LanguageModel } from "ai";
import { LlmError } from "./errors";
import { registryEntry } from "./registry";
import type { ModelRef, ProviderConnection } from "./types";

type ProviderModule = Record<string, unknown>;
type ProviderFactory = (settings: Record<string, unknown>) => (modelId: string) => unknown;

function loadProviderModule(packageName: string): ProviderModule {
  try {
    return require(packageName) as ProviderModule;
  } catch {
    throw new LlmError(
      "UNSUPPORTED",
      `El paquete de proveedor "${packageName}" no está instalado. Ejecuta npm install antes de usar el motor AI SDK.`,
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

function connectionSettings(
  connection: ProviderConnection,
  model: ModelRef,
): { apiKey?: string; baseURL?: string; headers?: Record<string, string> } {
  const entry = registryEntry(model.brand);
  return {
    apiKey: connection.apiKey?.trim() || undefined,
    baseURL: connection.baseUrl?.trim() || entry.defaultBaseUrl,
    headers: connection.headers ?? undefined,
  };
}

export function createLanguageModel(
  connection: ProviderConnection,
  model: ModelRef,
): LanguageModel {
  const entry = registryEntry(model.brand);
  const protocol = model.protocol ?? entry.protocol;
  const settings = connectionSettings(connection, model);

  switch (protocol) {
    case "openai-chat": {
      const module = loadProviderModule("@ai-sdk/openai");
      const create = findFactory(module, ["createOpenAI"], "@ai-sdk/openai");
      const provider = create(settings) as unknown as {
        chat: (id: string) => unknown;
      };
      return provider.chat(model.modelId) as LanguageModel;
    }
    case "openai-responses": {
      const module = loadProviderModule("@ai-sdk/openai");
      const create = findFactory(module, ["createOpenAI"], "@ai-sdk/openai");
      const provider = create(settings);
      return provider(model.modelId) as LanguageModel;
    }
    case "anthropic": {
      const module = loadProviderModule("@ai-sdk/anthropic");
      const create = findFactory(module, ["createAnthropic"], "@ai-sdk/anthropic");
      const provider = create(settings);
      return provider(model.modelId) as LanguageModel;
    }
    case "google": {
      const module = loadProviderModule("@ai-sdk/google");
      const create = findFactory(
        module,
        ["createGoogle", "createGoogleGenerativeAI"],
        "@ai-sdk/google",
      );
      const provider = create(settings);
      return provider(model.modelId) as LanguageModel;
    }
    case "openai-compatible": {
      if (entry.factoryPackage && entry.factoryName) {
        const module = loadProviderModule(entry.factoryPackage);
        const create = findFactory(module, [entry.factoryName], entry.factoryPackage);
        const provider = create(settings);
        return provider(model.modelId) as LanguageModel;
      }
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
      });
      return provider(model.modelId) as LanguageModel;
    }
    case "azure": {
      const module = loadProviderModule("@ai-sdk/azure");
      const create = findFactory(module, ["createAzure"], "@ai-sdk/azure");
      const provider = create(settings);
      return provider(model.modelId) as LanguageModel;
    }
    case "bedrock": {
      const module = loadProviderModule("@ai-sdk/amazon-bedrock");
      const create = findFactory(
        module,
        ["createAmazonBedrock"],
        "@ai-sdk/amazon-bedrock",
      );
      const provider = create(settings);
      return provider(model.modelId) as LanguageModel;
    }
    case "vertex": {
      const module = loadProviderModule("@ai-sdk/google-vertex");
      const create = findFactory(
        module,
        ["createGoogleVertex", "createVertex"],
        "@ai-sdk/google-vertex",
      );
      const provider = create(settings);
      return provider(model.modelId) as LanguageModel;
    }
    default:
      throw new LlmError(
        "UNSUPPORTED",
        `El protocolo "${protocol}" todavía no está soportado por el motor AI SDK.`,
      );
  }
}
