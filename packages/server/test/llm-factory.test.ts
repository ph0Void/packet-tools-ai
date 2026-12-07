import { describe, expect, it } from "vitest";
import { defaultCapabilities } from "@/llm/catalog";
import { createEmbeddingModel } from "@/llm/embeddings";
import { LlmError } from "@/llm/errors";
import { createLanguageModel } from "@/llm/factory";
import { protocolForBrand } from "@/llm/registry";
import type { ModelRef, ProviderBrand, ProviderProtocol } from "@/llm/types";

function ref(
  brand: ProviderBrand,
  protocol: ProviderProtocol,
  modelId: string,
): ModelRef {
  return {
    providerId: "",
    brand,
    protocol,
    modelId,
    type: "CHAT",
    capabilities: defaultCapabilities(protocol),
  };
}

function connection(brand: ProviderBrand, protocol: ProviderProtocol) {
  return { brand, protocol, apiKey: "sk-test", baseUrl: null, headers: null };
}

describe("llm factory", () => {
  it("por defecto OpenAI usa Chat Completions", () => {
    const protocol = protocolForBrand("OPENAI");
    expect(protocol).toBe("openai-chat");

    const openai = createLanguageModel(
      connection("OPENAI", protocol),
      ref("OPENAI", protocol, "gpt-4o"),
    ) as any;
    expect(openai.specificationVersion).toBe("v4");
    expect(openai.provider).toBe("openai.chat");
    expect(openai.modelId).toBe("gpt-4o");
  });

  it("openai-responses queda como override explícito", () => {
    const openai = createLanguageModel(
      connection("OPENAI", "openai-responses"),
      ref("OPENAI", "openai-responses", "gpt-4o"),
    ) as any;
    expect(openai.specificationVersion).toBe("v4");
    expect(openai.provider).toBe("openai.responses");
    expect(openai.modelId).toBe("gpt-4o");
  });

  it("crea modelos v4 para Anthropic y Google", () => {
    const anthropic = createLanguageModel(
      connection("ANTHROPIC", "anthropic"),
      ref("ANTHROPIC", "anthropic", "claude-sonnet-4-5"),
    ) as any;
    expect(anthropic.specificationVersion).toBe("v4");
    expect(anthropic.provider).toBe("anthropic.messages");
    expect(anthropic.modelId).toBe("claude-sonnet-4-5");

    const google = createLanguageModel(
      connection("GOOGLE", "google"),
      ref("GOOGLE", "google", "gemini-2.5-pro"),
    ) as any;
    expect(google.specificationVersion).toBe("v4");
    expect(google.provider).toBe("google.generative-ai");
    expect(google.modelId).toBe("gemini-2.5-pro");
  });

  it("usa la factory oficial para marcas openai-compatible y la genérica para el resto", () => {
    const grok = createLanguageModel(
      connection("GROK", "openai-compatible"),
      ref("GROK", "openai-compatible", "grok-4"),
    ) as any;
    expect(grok.specificationVersion).toBe("v4");
    expect(grok.provider).toBe("grok.chat");

    const zai = createLanguageModel(
      { ...connection("ZAI", "openai-compatible"), baseUrl: "https://api.z.ai/api/paas/v4" },
      ref("ZAI", "openai-compatible", "glm-4.6"),
    ) as any;
    expect(zai.specificationVersion).toBe("v4");
    expect(zai.provider).toBe("zai.chat");
    expect(zai.modelId).toBe("glm-4.6");
  });

  it("crea embeddings de OpenAI y rechaza Anthropic", () => {
    const embedding = createEmbeddingModel(
      connection("OPENAI", "openai-chat"),
      { ...ref("OPENAI", "openai-chat", "text-embedding-3-small"), type: "EMBEDDING" },
    ) as any;
    expect(embedding.specificationVersion).toBe("v4");
    expect(embedding.provider).toBe("openai.embedding");
    expect(embedding.modelId).toBe("text-embedding-3-small");

    expect(() =>
      createEmbeddingModel(
        connection("ANTHROPIC", "anthropic"),
        { ...ref("ANTHROPIC", "anthropic", "claude"), type: "EMBEDDING" },
      ),
    ).toThrow(LlmError);

    try {
      createEmbeddingModel(
        connection("ANTHROPIC", "anthropic"),
        { ...ref("ANTHROPIC", "anthropic", "claude"), type: "EMBEDDING" },
      );
    } catch (error) {
      expect((error as LlmError).code).toBe("UNSUPPORTED");
    }
  });
});
