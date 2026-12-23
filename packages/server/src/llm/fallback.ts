import { wrapLanguageModel, type LanguageModel } from "ai";
import { Logger } from "@/utils/Logger";
import { asLlmError, classifyLlmError, LlmError, shouldRetry } from "./errors";

interface ModelLike {
  provider?: string;
  modelId?: string;
  doGenerate?(params: unknown): PromiseLike<unknown>;
  doStream?(params: unknown): PromiseLike<unknown>;
}

function asModel(model: LanguageModel): ModelLike | null {
  return typeof model === "object" && model !== null ? (model as ModelLike) : null;
}

function label(model: LanguageModel): string {
  const modelo = asModel(model);
  if (!modelo) return String(model);
  return `${modelo.provider ?? "provider"}/${modelo.modelId ?? "model"}`;
}

function logSwitch(from: LanguageModel, to: LanguageModel, error: unknown): void {
  const code = classifyLlmError(error).code;
  Logger.warning({
    message: `[LLM_FALLBACK] ${label(from)} falló (${code}); se reintenta con ${label(to)}.`,
  });
}

export function createLanguageModelWithFallback(
  primary: LanguageModel,
  fallbacks: LanguageModel[],
  onSwitch?: (toIndex: number, error: unknown) => void,
): LanguageModel {
  const models = [primary, ...fallbacks].slice(0, 2);
  if (models.length === 1) return primary;

  let preferred = 0;

  const chooseOrder = (): number[] => {
    const order: number[] = [];
    for (let offset = 0; offset < models.length; offset += 1) {
      order.push((preferred + offset) % models.length);
    }
    return order;
  };

  const attempt = async (
    operation: "generate" | "stream",
    params: unknown,
    doPrimary: () => PromiseLike<unknown>,
  ): Promise<unknown> => {
    const signal = (params as { abortSignal?: AbortSignal } | null | undefined)
      ?.abortSignal;
    // `order` es la secuencia real de candidatos; el "último" es de la orden, no del array:
    // si el preferido es el respaldo, un fallo suyo todavía puede intentar el primario.
    const order = chooseOrder();
    let lastError: unknown;
    for (const [position, index] of order.entries()) {
      // Si el turno se canceló entre modelos, no se lanza otra petición al proveedor.
      if (position > 0 && signal?.aborted) {
        throw (
          lastError ??
          new LlmError(
            "ABORT",
            "La petición se canceló; no se reintenta con el modelo de respaldo.",
          )
        );
      }
      const candidate = models[index];
      const candidato = asModel(candidate);
      try {
        const result =
          operation === "generate"
            ? candidato?.doGenerate
              ? await candidato.doGenerate(params)
              : await doPrimary()
            : candidato?.doStream
              ? await candidato.doStream(params)
              : await doPrimary();
        // Avisa cuando el modelo que responde no es el preferido hasta ahora (ida y vuelta
        // incluida). `preferred` arranca en 0: el primer éxito del primario no avisa.
        if (index !== preferred) onSwitch?.(index, lastError);
        preferred = index;
        return result;
      } catch (error) {
        lastError = error;
        // CONTEXT_LENGTH no es retryable por sí mismo (mismo modelo fallaría igual),
        // pero un respaldo configurado puede tener más ventana: se permite caer a él.
        const errorLlm = asLlmError(error);
        if (
          (!shouldRetry(error) && errorLlm.code !== "CONTEXT_LENGTH") ||
          position === order.length - 1
        ) {
          break;
        }
        logSwitch(candidate, models[order[position + 1]], error);
      }
    }
    throw lastError;
  };

  const middleware = {
    specificationVersion: "v4" as const,
    wrapGenerate: async ({ doGenerate, params }: any) =>
      attempt("generate", params, doGenerate),
    wrapStream: async ({ doStream, params }: any) =>
      attempt("stream", params, doStream),
  };

  return wrapLanguageModel({
    model: primary as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: middleware as Parameters<typeof wrapLanguageModel>[0]["middleware"],
  }) as LanguageModel;
}
