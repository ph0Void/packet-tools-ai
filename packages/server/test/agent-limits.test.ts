import { describe, expect, it } from "vitest";
import { envConfig } from "@/config/EnvConfig";
import { resolverMaxOutputTokens } from "@/agent/ai/limits";

describe("AGENT_STEP_TIMEOUT_MS", () => {
  it("se recorta entre el plazo del proveedor y el del turno", () => {
    const minimo = Math.min(
      envConfig.AGENT_PROVIDER_TIMEOUT_MS,
      envConfig.AGENT_TURN_TIMEOUT_MS,
    );
    expect(envConfig.AGENT_STEP_TIMEOUT_MS).toBeGreaterThanOrEqual(minimo);
    expect(envConfig.AGENT_STEP_TIMEOUT_MS).toBeLessThanOrEqual(
      envConfig.AGENT_TURN_TIMEOUT_MS,
    );
  });
});

describe("resolverMaxOutputTokens", () => {
  it("usa el tope configurado cuando el modelo no declara máximo", () => {
    expect(resolverMaxOutputTokens(undefined)).toBe(envConfig.AGENT_MAX_OUTPUT_TOKENS);
    expect(resolverMaxOutputTokens(null)).toBe(envConfig.AGENT_MAX_OUTPUT_TOKENS);
    expect(resolverMaxOutputTokens(0)).toBe(envConfig.AGENT_MAX_OUTPUT_TOKENS);
  });

  it("nunca pide más que el máximo del modelo (Math.min)", () => {
    expect(resolverMaxOutputTokens(1)).toBe(1);
    expect(resolverMaxOutputTokens(Number.MAX_SAFE_INTEGER)).toBe(
      envConfig.AGENT_MAX_OUTPUT_TOKENS,
    );
  });
});
