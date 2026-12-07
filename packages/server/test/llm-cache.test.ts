import { afterEach, describe, expect, it } from "vitest";
import { envConfig } from "@/config/EnvConfig";
import {
  anthropicCachedInstructions,
  instructionsForModel,
  shouldUseAnthropicCache,
} from "@/llm/cache";
import { defaultCapabilities } from "@/llm/catalog";
import type { ModelRef } from "@/llm/types";

function ref(overrides: Partial<ModelRef>): ModelRef {
  return {
    providerId: "",
    brand: "OPENAI",
    protocol: "openai-responses",
    modelId: "gpt-4o",
    type: "CHAT",
    capabilities: defaultCapabilities("openai-responses"),
    ...overrides,
  };
}

const originalCaching = envConfig.AGENT_PROMPT_CACHING;

afterEach(() => {
  envConfig.AGENT_PROMPT_CACHING = originalCaching;
});

describe("llm prompt caching", () => {
  it("marca el system message de Anthropic como ephemeral", () => {
    const message = anthropicCachedInstructions("instrucciones");
    expect(message.role).toBe("system");
    expect(message.content).toBe("instrucciones");
    expect((message as any).providerOptions).toEqual({
      anthropic: { cacheControl: { type: "ephemeral" } },
    });
  });

  it("solo cachea explícitamente Anthropic habilitado", () => {
    expect(
      shouldUseAnthropicCache(
        ref({
          brand: "ANTHROPIC",
          protocol: "anthropic",
          capabilities: defaultCapabilities("anthropic"),
        }),
      ),
    ).toBe(true);
    expect(shouldUseAnthropicCache(ref({}))).toBe(false);
  });

  it("devuelve el string plano para OpenAI o cuando el caching está deshabilitado", () => {
    expect(instructionsForModel(ref({}), "texto")).toBe("texto");

    envConfig.AGENT_PROMPT_CACHING = false;
    expect(
      instructionsForModel(
        ref({
          brand: "ANTHROPIC",
          protocol: "anthropic",
          capabilities: defaultCapabilities("anthropic"),
        }),
        "texto",
      ),
    ).toBe("texto");
  });
});
