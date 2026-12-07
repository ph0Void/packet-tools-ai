import { describe, expect, it } from "vitest";
import {
  capabilitiesForModel,
  catalogContext,
  catalogPricing,
  defaultCapabilities,
  findCatalogEntry,
} from "@/llm/catalog";
import {
  normalizeBrand,
  normalizeProtocol,
  protocolForBrand,
  registryEntry,
} from "@/llm/registry";

describe("llm registry", () => {
  it("normaliza marcas conocidas y cae a CUSTOM", () => {
    expect(normalizeBrand("openai")).toBe("OPENAI");
    expect(normalizeBrand(" DeepSeek ")).toBe("DEEPSEEK");
    expect(normalizeBrand("no-existe")).toBe("CUSTOM");
    expect(normalizeBrand(null)).toBe("CUSTOM");
  });

  it("deriva el protocolo por marca y respeta overrides válidos", () => {
    expect(protocolForBrand("ANTHROPIC")).toBe("anthropic");
    expect(protocolForBrand("GROK")).toBe("openai-compatible");
    expect(normalizeProtocol("anthropic", "OPENAI")).toBe("anthropic");
    expect(normalizeProtocol("desconocido", "OPENAI")).toBe("openai-chat");
    expect(normalizeProtocol(null, "OLLAMA")).toBe("openai-compatible");
  });

  it("OpenAI usa Chat Completions por defecto y Responses como override", () => {
    expect(protocolForBrand("OPENAI")).toBe("openai-chat");
    expect(normalizeProtocol("openai-responses", "OPENAI")).toBe("openai-responses");
  });

  it("expone la URL por defecto y la exigencia de API key", () => {
    expect(registryEntry("OLLAMA").defaultBaseUrl).toBe("http://localhost:11434/v1");
    expect(registryEntry("OLLAMA").requiresApiKey).toBe(false);
    expect(registryEntry("OPENAI").requiresApiKey).toBe(true);
  });
});

describe("llm catalog y capabilities", () => {
  it("aplica capacidades del protocolo y del modelo", () => {
    const gpt = capabilitiesForModel("openai-responses", "gpt-4o");
    expect(gpt.tools).toBe(true);
    expect(gpt.image).toBe(true);
    expect(gpt.promptCaching).toBe(true);

    const custom = defaultCapabilities("openai-compatible");
    expect(custom.image).toBe(false);
    expect(custom.tools).toBe(true);
  });

  it("permite override explícito de capacidades", () => {
    const caps = capabilitiesForModel("openai-compatible", "modelo-desconocido", {
      image: true,
      pdf: true,
    });
    expect(caps.image).toBe(true);
    expect(caps.pdf).toBe(true);
  });

  it("resuelve contexto del catálogo", () => {
    expect(findCatalogEntry("claude-sonnet")?.contextWindow).toBe(200000);
    expect(catalogContext("gpt-4o").contextWindow).toBe(128000);
    expect(catalogContext("modelo-desconocido").contextWindow).toBeUndefined();
  });

  it("expone precios orientativos de entrada y salida", () => {
    const pricing = catalogPricing("gpt-4o");
    expect(typeof pricing.inputPricePerMillion).toBe("number");
    expect(typeof pricing.outputPricePerMillion).toBe("number");
    expect(pricing.inputPricePerMillion).toBeGreaterThan(0);
    expect(pricing.outputPricePerMillion).toBeGreaterThan(0);
  });
});
