import { describe, expect, it } from "vitest";
import {
  LlmError,
  classifyLlmError,
  formatLlmErrorForUser,
  httpStatusOf,
  isLlmError,
  isProviderError,
  providerErrorInfo,
  redactarSecretos,
  retryDelayMs,
  shouldRetry,
  toSafeMessage,
} from "@/llm/errors";
import { codigoDeErrorStream } from "@/api/router/continuation";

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

describe("errores de proveedor con RetryError y body OpenRouter", () => {
  function errorOpenRouter() {
    const cuerpo = {
      error: {
        message: "Provider returned error",
        code: 503,
        metadata: {
          raw: JSON.stringify({
            error: { message: "content safety screening is temporarily unavailable" },
          }),
          provider_name: "Nvidia",
          previous_errors: [
            {
              code: 429,
              message: "Provider returned error",
              provider_name: "Google AI Studio",
              raw: "google/gemma-4-31b-it:free is temporarily rate-limited upstream...",
            },
          ],
        },
      },
    };
    const apiCallError = {
      name: "AI_APICallError",
      statusCode: 503,
      message: "Provider returned error",
      responseBody: JSON.stringify(cuerpo),
    };
    return {
      name: "AI_RetryError",
      message: "Failed after 3 attempts. Last error: Provider returned error",
      lastError: apiCallError,
      errors: [apiCallError, apiCallError, apiCallError],
    };
  }

  it("clasifica como PROVIDER con status 503", () => {
    const clasificado = classifyLlmError(errorOpenRouter());
    expect(clasificado.code).toBe("PROVIDER");
    expect(clasificado.status).toBe(503);
  });

  it("providerErrorInfo extrae intentos y detalle de todos los proveedores", () => {
    const info = providerErrorInfo(errorOpenRouter());
    expect(info.attempts).toBe(3);
    expect(info.status).toBe(503);
    expect(info.detail).toContain("Nvidia");
    expect(info.detail).toContain("Google AI Studio");
    expect(info.detail).toContain("rate-limited upstream");
  });

  it("formatLlmErrorForUser arma el mensaje en español con estado, intentos y detalle", () => {
    const mensaje = formatLlmErrorForUser(errorOpenRouter());
    expect(mensaje).toContain("HTTP 503");
    expect(mensaje).toContain("3 intentos");
    expect(mensaje).toContain("Nvidia");
    expect(mensaje).toContain("Google AI Studio");
    expect(mensaje).toContain("Detalle:");
  });
});

describe("redacción de secretos en errores de proveedor", () => {
  const SECRETO = "sk-or-v1-SUPERSECRET1234567890";

  it("redactarSecretos cubre claves, Bearer, userinfo y query params", () => {
    expect(redactarSecretos(`Invalid API key ${SECRETO}`)).toBe(
      "Invalid API key [redacted]",
    );
    expect(redactarSecretos("Fallo con Bearer abc.def-ghi_123")).toBe(
      "Fallo con Bearer [redacted]",
    );
    expect(redactarSecretos("https://user:pass@host/v1/models")).toBe(
      "https://[redacted]@host/v1/models",
    );
    expect(redactarSecretos("https://host/v1?api_key=secret123&x=1")).toBe(
      "https://host/v1?api_key=[redacted]&x=1",
    );
    expect(redactarSecretos("apiKey=super-secreta")).toBe("apiKey=[redacted]");
  });

  it("Authorization con Bearer deja un único marcador sin duplicarlo", () => {
    const salida = redactarSecretos("Authorization: Bearer abc123.def-456");
    expect(salida).toBe("Authorization: [redacted]");
    expect(salida.split("[redacted]")).toHaveLength(2);
  });

  it("providerErrorInfo, formatLlmErrorForUser y toSafeMessage no filtran la clave", () => {
    const error = {
      name: "AI_APICallError",
      statusCode: 401,
      message: `Invalid API key ${SECRETO}`,
      responseBody: JSON.stringify({
        error: { message: `Invalid API key ${SECRETO} — Bearer abcdef123456` },
      }),
    };

    const info = providerErrorInfo(error);
    expect(JSON.stringify(info)).not.toContain(SECRETO);
    expect(JSON.stringify(info)).not.toContain("abcdef123456");
    expect(info.detail).toContain("[redacted]");

    const paraUsuario = formatLlmErrorForUser(error);
    expect(paraUsuario).not.toContain(SECRETO);
    expect(paraUsuario).not.toContain("abcdef123456");
    expect(paraUsuario).toContain("[redacted]");

    const seguro = toSafeMessage(error);
    expect(seguro).not.toContain(SECRETO);
    expect(seguro).not.toContain("abcdef123456");
    expect(seguro).toContain("[redacted]");
  });
});

describe("isProviderError y errores locales", () => {
  it("un error local con cause.data.code P2002 no es error de proveedor", () => {
    const local = new Error("Fallo al guardar el chat", {
      cause: { data: { code: "P2002" } },
    });
    expect(isProviderError(local)).toBe(false);
    expect(formatLlmErrorForUser(local)).toBe("Fallo al guardar el chat");
  });

  it("LlmError UNSUPPORTED es error de proveedor y conserva su mensaje", () => {
    const error = new LlmError("UNSUPPORTED", "El paquete X no está instalado");
    expect(isProviderError(error)).toBe(true);
    expect(formatLlmErrorForUser(error)).toBe("El paquete X no está instalado");
  });

  it("detecta contexto excedido oculto en responseBody aunque el mensaje superior sea genérico", () => {
    const error = {
      name: "AI_APICallError",
      statusCode: 400,
      message: "Provider returned error",
      responseBody: JSON.stringify({
        error: { message: "maximum context length exceeded" },
      }),
    };
    expect(classifyLlmError(error).code).toBe("CONTEXT_LENGTH");
  });

  it("un LlmError ABORT dentro de cause se clasifica como cancelled", () => {
    const error = new Error("La petición se canceló", {
      cause: new LlmError("ABORT", "La petición al proveedor se canceló."),
    });
    expect(codigoDeErrorStream(error)).toBe("cancelled");
  });

  it("httpStatusOf ignora estados fuera de 100..599", () => {
    expect(httpStatusOf({ response: { status: 700 } })).toBeUndefined();
    expect(httpStatusOf({ status: 503 })).toBe(503);
  });
});

describe("detección recursiva de timeout y abort en errores envueltos", () => {
  it("RetryError con lastError TimeoutError se clasifica como TIMEOUT", () => {
    const retry = {
      name: "AI_RetryError",
      message: "Failed after 2 attempts",
      lastError: { name: "TimeoutError", message: "timeout of 120000ms exceeded" },
    };
    expect(classifyLlmError(retry).code).toBe("TIMEOUT");
  });

  it("RetryError con último errors[] AbortError se clasifica como ABORT", () => {
    const retry = {
      name: "AI_RetryError",
      message: "Failed after 2 attempts",
      errors: [{ status: 503 }, { name: "AbortError", message: "The operation was aborted" }],
    };
    expect(classifyLlmError(retry).code).toBe("ABORT");
  });

  it("APICallError 503 con cause genérica sigue siendo PROVIDER", () => {
    const error = {
      name: "AI_APICallError",
      statusCode: 503,
      cause: new Error("socket hang up"),
    };
    expect(classifyLlmError(error).code).toBe("PROVIDER");
  });
});
