import { describe, expect, it } from "vitest";
import {
  LlmError,
  classifyLlmError,
  isLlmError,
  retryDelayMs,
  shouldRetry,
} from "@/llm/errors";

describe("llm errors", () => {
  it("clasifica por estado HTTP", () => {
    expect(classifyLlmError({ status: 401 }).code).toBe("AUTH");
    expect(classifyLlmError({ status: 403 }).code).toBe("AUTH");
    expect(classifyLlmError({ status: 429 }).code).toBe("RATE_LIMIT");
    expect(classifyLlmError({ status: 400 }).code).toBe("BAD_REQUEST");
    expect(classifyLlmError({ status: 503 }).code).toBe("PROVIDER");
  });

  it("clasifica contexto excedido antes que el estado", () => {
    const error = classifyLlmError({ status: 400, message: "maximum context length exceeded" });
    expect(error.code).toBe("CONTEXT_LENGTH");
  });

  it("detecta abortos", () => {
    expect(classifyLlmError({ name: "AbortError" }).code).toBe("ABORT");
  });

  it("clasifica los timeouts como TIMEOUT reintentable, no como aborto", () => {
    const timeoutError = classifyLlmError({ name: "TimeoutError" });
    expect(timeoutError.code).toBe("TIMEOUT");
    expect(shouldRetry(timeoutError)).toBe(true);

    expect(classifyLlmError({ message: "timeout of 120000ms exceeded" }).code).toBe("TIMEOUT");
    expect(classifyLlmError({ message: "La petición timed out" }).code).toBe("TIMEOUT");
    expect(classifyLlmError({ name: "AbortError" }).code).toBe("ABORT");
  });

  it("solo reintenta códigos transitorios y respeta Retry-After", () => {
    expect(shouldRetry(new LlmError("RATE_LIMIT", "429"))).toBe(true);
    expect(shouldRetry(new LlmError("TIMEOUT", "timeout"))).toBe(true);
    expect(shouldRetry(new LlmError("PROVIDER", "500"))).toBe(true);
    expect(shouldRetry(new LlmError("AUTH", "401"))).toBe(false);
    expect(shouldRetry(new LlmError("BAD_REQUEST", "400"))).toBe(false);
    expect(shouldRetry(new LlmError("CONTEXT_LENGTH", "context"))).toBe(false);

    const withHeader = new LlmError("RATE_LIMIT", "429", { retryAfterMs: 1500 });
    expect(retryDelayMs(withHeader, 1)).toBe(1500);
    expect(retryDelayMs(new LlmError("PROVIDER", "500"), 3)).toBe(2000);
  });

  it("preserva instancias de LlmError y no filtra la clave", () => {
    const original = new LlmError("AUTH", "API Key inválida");
    const classified = classifyLlmError(original);
    expect(isLlmError(classified)).toBe(true);
    expect(classified).toBe(original);
  });
});
