import { describe, expect, it, vi } from "vitest";
import { createLanguageModelWithFallback } from "@/llm/fallback";
import { LlmError } from "@/llm/errors";

interface FakeModel {
  specificationVersion: "v4";
  provider: string;
  modelId: string;
  supportedUrls: Record<string, RegExp[]>;
  doGenerate: ReturnType<typeof vi.fn>;
  doStream: ReturnType<typeof vi.fn>;
}

function fakeModel(
  modelId: string,
  doGenerate: (params: unknown) => Promise<unknown>,
): FakeModel {
  return {
    specificationVersion: "v4",
    provider: "fake",
    modelId,
    supportedUrls: {},
    doGenerate: vi.fn(doGenerate),
    doStream: vi.fn(async () => ({ stream: "fake" })),
  };
}

function sentinel(modelId: string) {
  return { sentinel: modelId };
}

describe("llm fallback", () => {
  it("reintenta con el fallback ante un error retryable", async () => {
    const primary = fakeModel("primary", async () => {
      throw { status: 503 };
    });
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
    ) as any;

    await expect(wrapped.doGenerate({})).resolves.toEqual(sentinel("fallback"));
    expect(primary.doGenerate).toHaveBeenCalledTimes(1);
    expect(fallback.doGenerate).toHaveBeenCalledTimes(1);
  });

  it("no reintenta ante AUTH y propaga el error original", async () => {
    const primary = fakeModel("primary", async () => {
      throw { status: 401 };
    });
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
    ) as any;

    await expect(wrapped.doGenerate({})).rejects.toMatchObject({ status: 401 });
    expect(primary.doGenerate).toHaveBeenCalledTimes(1);
    expect(fallback.doGenerate).not.toHaveBeenCalled();
  });

  it("cae al respaldo si el primario falla por CONTEXT_LENGTH", async () => {
    const primary = fakeModel("primary", async () => {
      throw new LlmError("CONTEXT_LENGTH", "El contexto supera la ventana del modelo");
    });
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const onSwitch = vi.fn();
    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
      onSwitch,
    ) as any;

    await expect(wrapped.doGenerate({})).resolves.toEqual(sentinel("fallback"));
    expect(primary.doGenerate).toHaveBeenCalledTimes(1);
    expect(fallback.doGenerate).toHaveBeenCalledTimes(1);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch.mock.calls[0][0]).toBe(1);
  });

  it("cae al respaldo si el primario devuelve un APICallError 400 de contexto", async () => {
    const primary = fakeModel("primary", async () => {
      throw {
        name: "AI_APICallError",
        statusCode: 400,
        responseBody: JSON.stringify({
          error: { message: "maximum context length exceeded" },
        }),
      };
    });
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
    ) as any;

    await expect(wrapped.doGenerate({})).resolves.toEqual(sentinel("fallback"));
    expect(primary.doGenerate).toHaveBeenCalledTimes(1);
    expect(fallback.doGenerate).toHaveBeenCalledTimes(1);
  });

  it("se queda pegajoso en el fallback tras un éxito", async () => {
    const primary = fakeModel("primary", async () => {
      throw { status: 503 };
    });
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
    ) as any;

    await wrapped.doGenerate({});
    await wrapped.doGenerate({});

    expect(primary.doGenerate).toHaveBeenCalledTimes(1);
    expect(fallback.doGenerate).toHaveBeenCalledTimes(2);
  });

  it("no lanza otra petición si el turno se canceló entre modelos", async () => {
    const failure = { status: 503 };
    const primary = fakeModel("primary", async () => {
      throw failure;
    });
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
    ) as any;

    const controller = new AbortController();
    controller.abort();

    await expect(
      wrapped.doGenerate({ abortSignal: controller.signal }),
    ).rejects.toBe(failure);
    expect(primary.doGenerate).toHaveBeenCalledTimes(1);
    expect(fallback.doGenerate).not.toHaveBeenCalled();
  });

  it("avisa del cambio de modelo cuando el turno lo sirve otro", async () => {
    let primaryFails = true;
    let fallbackFails = false;
    const primary = fakeModel("primary", async () => {
      if (primaryFails) throw { status: 503 };
      return sentinel("primary");
    });
    const fallback = fakeModel("fallback", async () => {
      if (fallbackFails) throw { status: 503 };
      return sentinel("fallback");
    });

    const onSwitch = vi.fn();
    const wrapped = createLanguageModelWithFallback(
      primary as any,
      [fallback as any],
      onSwitch,
    ) as any;

    // 1) El primario falla y responde el respaldo: cambio al índice 1.
    await expect(wrapped.doGenerate({})).resolves.toEqual(sentinel("fallback"));
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch.mock.calls[0][0]).toBe(1);
    expect(onSwitch.mock.calls[0][1]).toMatchObject({ status: 503 });

    // 2) El respaldo (preferido) falla y vuelve a responder el primario: cambio al índice 0.
    primaryFails = false;
    fallbackFails = true;
    await expect(wrapped.doGenerate({})).resolves.toEqual(sentinel("primary"));
    expect(onSwitch).toHaveBeenCalledTimes(2);
    expect(onSwitch.mock.calls[1][0]).toBe(0);
    expect(onSwitch.mock.calls[1][1]).toMatchObject({ status: 503 });
  });

  it("no avisa del cambio si responde el primario o si el error no es reintentable", async () => {
    const fallback = fakeModel("fallback", async () => sentinel("fallback"));

    const primaryOk = fakeModel("primary", async () => sentinel("primary"));
    const onPrimary = vi.fn();
    const ok = createLanguageModelWithFallback(
      primaryOk as any,
      [fallback as any],
      onPrimary,
    ) as any;
    await expect(ok.doGenerate({})).resolves.toEqual(sentinel("primary"));
    expect(onPrimary).not.toHaveBeenCalled();

    const primaryAuth = fakeModel("primary-auth", async () => {
      throw { status: 401 };
    });
    const onAuth = vi.fn();
    const auth = createLanguageModelWithFallback(
      primaryAuth as any,
      [fallback as any],
      onAuth,
    ) as any;
    await expect(auth.doGenerate({})).rejects.toMatchObject({ status: 401 });
    expect(onAuth).not.toHaveBeenCalled();
    expect(fallback.doGenerate).not.toHaveBeenCalled();
  });

  it("sin fallbacks devuelve el modelo primario sin envolver", () => {
    const primary = fakeModel("primary", async () => sentinel("primary"));
    const wrapped = createLanguageModelWithFallback(primary as any, []);
    expect(wrapped).toBe(primary);
  });
});
