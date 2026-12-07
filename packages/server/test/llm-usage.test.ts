import { describe, expect, it } from "vitest";
import { estimateCostUsd, normalizeUsage } from "@/llm/usage";

describe("llm usage", () => {
  it("normaliza tokens y completa el total", () => {
    const usage = normalizeUsage({
      inputTokens: 10.4,
      outputTokens: 5.6,
      cachedInputTokens: 3,
      reasoningTokens: 2,
    });
    expect(usage).toEqual({
      inputTokens: 10,
      outputTokens: 6,
      cachedInputTokens: 3,
      reasoningTokens: 2,
      totalTokens: 16,
    });
    expect(normalizeUsage(null).totalTokens).toBe(0);
  });

  it("calcula el coste con precios por millón y caché", () => {
    const usage = normalizeUsage({
      inputTokens: 1000,
      outputTokens: 500,
      cachedInputTokens: 200,
    });
    const cost = estimateCostUsd(usage, {
      inputPricePerMillion: 3,
      outputPricePerMillion: 15,
      cachedInputPricePerMillion: 0.3,
    });
    expect(cost).toBeCloseTo(0.00996, 8);
  });

  it("devuelve null si el modelo no tiene precios", () => {
    const usage = normalizeUsage({ inputTokens: 1000, outputTokens: 500 });
    expect(estimateCostUsd(usage, {})).toBeNull();
    expect(
      estimateCostUsd(usage, { inputPricePerMillion: 3 }),
    ).toBeNull();
  });
});
