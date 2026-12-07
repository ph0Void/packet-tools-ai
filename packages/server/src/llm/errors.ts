export type LlmErrorCode =
  | "AUTH"
  | "RATE_LIMIT"
  | "TIMEOUT"
  | "CONTEXT_LENGTH"
  | "UNSUPPORTED"
  | "BAD_REQUEST"
  | "PROVIDER"
  | "ABORT";

export interface LlmErrorContext {
  provider?: string | null;
  model?: string | null;
  status?: number;
  retryAfterMs?: number;
}

const RETRYABLE: ReadonlySet<LlmErrorCode> = new Set<LlmErrorCode>([
  "RATE_LIMIT",
  "TIMEOUT",
  "PROVIDER",
]);

const MAX_DETAIL_CHARS = 300;

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly provider?: string | null;
  readonly model?: string | null;

  constructor(code: LlmErrorCode, message: string, context: LlmErrorContext = {}) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.status = context.status;
    this.retryAfterMs = context.retryAfterMs;
    this.provider = context.provider ?? null;
    this.model = context.model ?? null;
  }
}

export function isLlmError(value: unknown): value is LlmError {
  return value instanceof LlmError;
}

export function shouldRetry(error: unknown): boolean {
  const llm = asLlmError(error);
  return RETRYABLE.has(llm.code);
}

export function retryDelayMs(error: unknown, attempt: number): number {
  const llm = asLlmError(error);
  if (typeof llm.retryAfterMs === "number" && llm.retryAfterMs >= 0) {
    return llm.retryAfterMs;
  }
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(30000, 500 * 2 ** (safeAttempt - 1));
}

export function httpStatusOf(error: unknown, depth = 0): number | undefined {
  if (!error || typeof error !== "object" || depth > 4) return undefined;
  const record = error as Record<string, unknown>;
  for (const field of ["status", "statusCode"]) {
    const value = record[field];
    if (typeof value === "number" && value >= 100 && value <= 599) return value;
  }
  const response = record.response as Record<string, unknown> | undefined;
  if (response && typeof response.status === "number") return response.status;
  return httpStatusOf(record.cause, depth + 1);
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { name?: unknown }).name === "AbortError";
}

/** AI SDK usa `TimeoutError` (y mensajes tipo "timeout of 120000ms exceeded") para timeouts. */
export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { name?: unknown }).name === "TimeoutError") return true;
  const message = messageOf(error).toLowerCase();
  return (
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("tiempo de espera")
  );
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return (error.message || error.name || "error").slice(0, MAX_DETAIL_CHARS);
  }
  if (typeof error === "string") return error.slice(0, MAX_DETAIL_CHARS);
  try {
    return JSON.stringify(error).slice(0, MAX_DETAIL_CHARS);
  } catch {
    return "error desconocido";
  }
}

function classifyStatus(status: number | undefined): LlmErrorCode | null {
  if (status === undefined) return null;
  if (status === 401 || status === 403) return "AUTH";
  if (status === 408 || status === 409 || status === 429) return "RATE_LIMIT";
  if (status === 400 || status === 404 || status === 422) return "BAD_REQUEST";
  if (status >= 500) return "PROVIDER";
  return null;
}

function looksLikeContextLength(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("context length") ||
    lower.includes("context window") ||
    lower.includes("maximum context") ||
    lower.includes("too many tokens")
  );
}

function looksLikeAuth(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("invalid api key") ||
    lower.includes("incorrect api key") ||
    lower.includes("unauthorized") ||
    lower.includes("api key missing") ||
    lower.includes("user not found")
  );
}

export function classifyLlmError(
  error: unknown,
  context: LlmErrorContext = {},
): LlmError {
  if (error instanceof LlmError) return error;

  // Un timeout del proveedor es transitorio y debe poder caer al respaldo; solo la
  // cancelación del usuario (AbortError) es ABORT.
  if (isTimeoutError(error)) {
    return new LlmError("TIMEOUT", "El proveedor no respondió a tiempo.", {
      ...context,
      status: context.status,
    });
  }

  if (isAbortError(error)) {
    return new LlmError("ABORT", "La petición al proveedor se canceló.", {
      ...context,
      status: context.status,
    });
  }

  const message = messageOf(error);
  const lower = message.toLowerCase();
  const status = context.status ?? httpStatusOf(error);

  if (looksLikeContextLength(message)) {
    return new LlmError(
      "CONTEXT_LENGTH",
      "El contexto supera la ventana del modelo. Acorta el historial o usa un modelo con más contexto.",
      { ...context, status },
    );
  }

  const byStatus = classifyStatus(status);
  if (byStatus) {
    return new LlmError(byStatus, message || "El proveedor rechazó la petición.", {
      ...context,
      status,
    });
  }

  if (looksLikeAuth(message) || lower.includes("401") || lower.includes("403")) {
    return new LlmError("AUTH", message || "Autenticación rechazada por el proveedor.", {
      ...context,
      status,
    });
  }

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return new LlmError("TIMEOUT", "El proveedor no respondió a tiempo.", {
      ...context,
      status,
    });
  }

  if (lower.includes("unsupported") || lower.includes("not supported")) {
    return new LlmError("UNSUPPORTED", message, { ...context, status });
  }

  return new LlmError("PROVIDER", message || "El proveedor devolvió un error.", {
    ...context,
    status,
  });
}

export function asLlmError(error: unknown, context: LlmErrorContext = {}): LlmError {
  return error instanceof LlmError ? error : classifyLlmError(error, context);
}

export function toSafeMessage(error: unknown): string {
  const llm = asLlmError(error);
  return `${llm.code}: ${llm.message}`;
}
