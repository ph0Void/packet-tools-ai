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
const MAX_PROVIDER_DETAIL_CHARS = 400;
export const MAX_RAW_CHARS = 8192;

/** Patrones de credenciales que nunca deben llegar al SSE, BD ni logs. */
const PATRONES_SECRETOS: ReadonlyArray<[RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]"],
  [/(\bBearer\s+)[^\s"',;]+/gi, "$1[redacted]"],
  [/(\bhttps?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[redacted]@"],
  [
    /([?&](?:api[_-]?key|apikey|key|token|access_token|secret|password|auth)=)[^&\s"'#]+/gi,
    "$1[redacted]",
  ],
  [
    /(\b(?:api[_-]?key|apikey|authorization|token|secret)\b["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',;&}]+/gi,
    "$1[redacted]",
  ],
];

export function redactarSecretos(texto: string): string {
  if (typeof texto !== "string" || texto.length === 0) return texto;
  return PATRONES_SECRETOS.reduce(
    (resultado, [patron, reemplazo]) => resultado.replace(patron, reemplazo),
    texto,
  );
}

export interface ProviderErrorInfo {
  status?: number;
  attempts?: number;
  message?: string;
  detail?: string;
}

interface ParteProveedor {
  provider?: string;
  code?: number;
  message?: string;
}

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

export function httpStatusOf(
  error: unknown,
  depth = 0,
  seen?: WeakSet<object>,
): number | undefined {
  if (!error || typeof error !== "object" || depth > 10) return undefined;
  const visited = seen ?? new WeakSet<object>();
  if (visited.has(error)) return undefined;
  visited.add(error);
  const record = error as Record<string, unknown>;
  for (const field of ["status", "statusCode"]) {
    const value = record[field];
    if (typeof value === "number" && value >= 100 && value <= 599) return value;
  }
  const response = record.response;
  if (response && typeof response === "object") {
    const status = (response as Record<string, unknown>).status;
    if (typeof status === "number" && status >= 100 && status <= 599) return status;
  }
  const candidates: unknown[] = [];
  if (record.cause !== undefined) candidates.push(record.cause);
  if (record.lastError !== undefined) candidates.push(record.lastError);
  if (Array.isArray(record.errors) && record.errors.length > 0) {
    candidates.push(record.errors[record.errors.length - 1]);
  }
  for (const candidate of candidates) {
    const status = httpStatusOf(candidate, depth + 1, visited);
    if (status !== undefined) return status;
  }
  return undefined;
}

function recorreErrores(
  error: unknown,
  profundidad: number,
  vistos: WeakSet<object>,
  coincide: (valor: Record<string, unknown>) => boolean,
): boolean {
  if (!error || typeof error !== "object") return false;
  if (profundidad > 10 || vistos.has(error)) return false;
  vistos.add(error);
  const record = error as Record<string, unknown>;
  if (coincide(record)) return true;
  if (record.cause !== undefined) {
    if (recorreErrores(record.cause, profundidad + 1, vistos, coincide)) return true;
  }
  if (record.lastError !== undefined) {
    if (recorreErrores(record.lastError, profundidad + 1, vistos, coincide)) {
      return true;
    }
  }
  if (Array.isArray(record.errors) && record.errors.length > 0) {
    const ultimo = record.errors[record.errors.length - 1];
    if (recorreErrores(ultimo, profundidad + 1, vistos, coincide)) return true;
  }
  return false;
}

export function isAbortError(error: unknown): boolean {
  return recorreErrores(
    error,
    0,
    new WeakSet<object>(),
    (valor) => valor.name === "AbortError",
  );
}

/** AI SDK usa `TimeoutError` (y mensajes tipo "timeout of 120000ms exceeded") para timeouts. */
export function isTimeoutError(error: unknown): boolean {
  return recorreErrores(error, 0, new WeakSet<object>(), (valor) => {
    if (valor.name === "TimeoutError") return true;
    const message = messageOf(valor).toLowerCase();
    return (
      message.includes("timeout") ||
      message.includes("timed out") ||
      message.includes("tiempo de espera")
    );
  });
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

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null;
}

function textoNoVacio(valor: unknown): string | undefined {
  if (typeof valor !== "string") return undefined;
  const limpio = valor.slice(0, MAX_RAW_CHARS).trim();
  return limpio ? limpio : undefined;
}

function numeroStatus(valor: unknown): number | undefined {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : undefined;
}

function parsearPosibleJson(texto: string): unknown {
  const acotado = texto.slice(0, MAX_RAW_CHARS);
  const limpio = acotado.trim();
  if (
    !(
      (limpio.startsWith("{") && limpio.endsWith("}")) ||
      (limpio.startsWith("[") && limpio.endsWith("]"))
    )
  ) {
    return acotado;
  }
  try {
    return JSON.parse(limpio) as unknown;
  } catch {
    return acotado;
  }
}

function esMensajeGenerico(mensaje: string | undefined): boolean {
  if (!mensaje) return true;
  const normalizado = mensaje
    .trim()
    .toLowerCase()
    .replace(/[.\s]+$/, "");
  return (
    normalizado === "provider returned error" ||
    normalizado === "error" ||
    normalizado === "unknown error" ||
    normalizado === "bad gateway" ||
    normalizado === "service unavailable" ||
    normalizado === "internal server error"
  );
}

function elegirMensaje(candidatos: Array<string | undefined>): string | undefined {
  const validos = candidatos.filter((candidato): candidato is string => Boolean(candidato));
  return validos.find((candidato) => !esMensajeGenerico(candidato)) ?? validos[0];
}

function extraerMensajeDePayload(payload: unknown, depth = 0): string | undefined {
  if (depth > 10 || payload === null || payload === undefined) return undefined;
  if (typeof payload === "string") {
    const acotado = payload.slice(0, MAX_RAW_CHARS);
    const parsed = parsearPosibleJson(acotado);
    if (parsed !== acotado) return extraerMensajeDePayload(parsed, depth + 1);
    return textoNoVacio(acotado);
  }
  if (Array.isArray(payload)) {
    for (const item of payload.slice(0, 20)) {
      const mensaje = extraerMensajeDePayload(item, depth + 1);
      if (mensaje) return mensaje;
    }
    return undefined;
  }
  if (!esObjeto(payload)) return undefined;
  if (payload.error !== undefined) {
    const mensajeError = extraerMensajeDePayload(payload.error, depth + 1);
    if (mensajeError) return mensajeError;
  }
  return (
    textoNoVacio(payload.message) ??
    textoNoVacio(payload.detail) ??
    (payload.raw !== undefined ? extraerMensajeDeRaw(payload.raw, depth + 1) : undefined)
  );
}

function extraerMensajeDeRaw(raw: unknown, depth = 0): string | undefined {
  if (depth > 10 || raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") {
    const acotado = raw.slice(0, MAX_RAW_CHARS);
    const parsed = parsearPosibleJson(acotado);
    if (parsed !== acotado) return extraerMensajeDePayload(parsed, depth + 1);
    return textoNoVacio(acotado);
  }
  return extraerMensajeDePayload(raw, depth + 1);
}

function partesDeObjetoDeError(
  errorObj: Record<string, unknown>,
  depth: number,
): ParteProveedor[] {
  if (depth > 10) return [];
  const metadata = esObjeto(errorObj.metadata) ? errorObj.metadata : undefined;
  const proveedor =
    textoNoVacio(metadata?.provider_name) ?? textoNoVacio(errorObj.provider_name);
  const raw = metadata?.raw ?? errorObj.raw;
  const mensaje = elegirMensaje([
    extraerMensajeDeRaw(raw, depth + 1),
    textoNoVacio(errorObj.message),
    textoNoVacio(errorObj.detail),
  ]);
  const partes: ParteProveedor[] = [];
  if (proveedor || mensaje) partes.push({ provider: proveedor, message: mensaje });
  const previos = metadata?.previous_errors ?? errorObj.previous_errors;
  if (Array.isArray(previos)) {
    for (const previo of previos) {
      partes.push(...partesDeErrorPrevio(previo, depth + 1));
    }
  }
  return partes;
}

function partesDeErrorPrevio(previo: unknown, depth: number): ParteProveedor[] {
  if (depth > 10 || previo === null || previo === undefined) return [];
  if (typeof previo === "string") {
    const mensaje = extraerMensajeDeRaw(previo.slice(0, MAX_RAW_CHARS), depth + 1);
    return mensaje ? [{ message: mensaje }] : [];
  }
  if (Array.isArray(previo)) {
    return previo.flatMap((item) => partesDeErrorPrevio(item, depth + 1));
  }
  if (!esObjeto(previo)) return [];
  if (previo.error !== undefined) {
    if (esObjeto(previo.error)) {
      return partesDeObjetoDeError(previo.error, depth + 1);
    }
    const mensaje = extraerMensajeDePayload(previo.error, depth + 1);
    return mensaje ? [{ message: mensaje }] : [];
  }
  const metadata = esObjeto(previo.metadata) ? previo.metadata : undefined;
  const proveedor =
    textoNoVacio(previo.provider_name) ?? textoNoVacio(metadata?.provider_name);
  const codigo = numeroStatus(previo.code) ?? numeroStatus(metadata?.code);
  const raw = previo.raw ?? metadata?.raw;
  const mensaje = elegirMensaje([
    extraerMensajeDeRaw(raw, depth + 1),
    textoNoVacio(previo.message),
    textoNoVacio(previo.detail),
  ]);
  const partes: ParteProveedor[] = [];
  if (proveedor || codigo !== undefined || mensaje) {
    partes.push({ provider: proveedor, code: codigo, message: mensaje });
  }
  const previos = metadata?.previous_errors ?? previo.previous_errors;
  if (Array.isArray(previos)) {
    for (const item of previos) {
      partes.push(...partesDeErrorPrevio(item, depth + 1));
    }
  }
  return partes;
}

function partesDePayload(payload: unknown, depth: number): ParteProveedor[] {
  if (depth > 10 || payload === null || payload === undefined) return [];
  if (typeof payload === "string") {
    const acotado = payload.slice(0, MAX_RAW_CHARS);
    const parsed = parsearPosibleJson(acotado);
    if (parsed !== acotado) return partesDePayload(parsed, depth + 1);
    const mensaje = textoNoVacio(acotado);
    return mensaje ? [{ message: mensaje }] : [];
  }
  if (Array.isArray(payload)) {
    const partes: ParteProveedor[] = [];
    for (const item of payload.slice(-5)) {
      partes.push(...partesDePayload(item, depth + 1));
    }
    return partes;
  }
  if (!esObjeto(payload)) return [];
  if (payload.error !== undefined) {
    if (esObjeto(payload.error)) {
      return partesDeObjetoDeError(payload.error, depth + 1);
    }
    const mensaje = extraerMensajeDePayload(payload.error, depth + 1);
    const partes: ParteProveedor[] = mensaje ? [{ message: mensaje }] : [];
    const metadata = esObjeto(payload.metadata) ? payload.metadata : undefined;
    if (Array.isArray(metadata?.previous_errors)) {
      for (const previo of metadata.previous_errors) {
        partes.push(...partesDeErrorPrevio(previo, depth + 1));
      }
    }
    return partes;
  }
  if (
    payload.message !== undefined ||
    payload.detail !== undefined ||
    payload.raw !== undefined ||
    payload.provider_name !== undefined
  ) {
    return partesDeErrorPrevio(payload, depth + 1);
  }
  return [];
}

function formatearParteProveedor(parte: ParteProveedor): string | undefined {
  const mensaje = parte.message?.trim();
  const proveedor = parte.provider?.trim();
  if (!mensaje && !proveedor && parte.code === undefined) return undefined;
  let prefijo = "";
  if (proveedor) {
    prefijo =
      parte.code !== undefined ? `${proveedor} (${parte.code}): ` : `${proveedor}: `;
  } else if (parte.code !== undefined) {
    prefijo = `HTTP ${parte.code}: `;
  }
  const texto = `${prefijo}${mensaje ?? ""}`.trim();
  return texto || undefined;
}

function truncarDetalleProveedor(detalle: string): string {
  // Redactar y acotar el cuerpo crudo ANTES de colapsar espacios: evita recorrer
  // con una regex cuerpos de varios MB y no filtra claves tras el recorte.
  const acotado = redactarSecretos(detalle).slice(0, MAX_RAW_CHARS);
  const limpio = acotado.replace(/\s+/g, " ").trim();
  if (limpio.length <= MAX_PROVIDER_DETAIL_CHARS) return limpio;
  let corte = limpio.lastIndexOf("; ", MAX_PROVIDER_DETAIL_CHARS);
  if (corte < Math.floor(MAX_PROVIDER_DETAIL_CHARS * 0.5)) {
    corte = MAX_PROVIDER_DETAIL_CHARS;
  }
  const antes = limpio.slice(0, corte);
  const ultimoEspacio = antes.lastIndexOf(" ");
  const tokenFinal = antes.slice(ultimoEspacio + 1);
  if (/^https?:\/\//i.test(tokenFinal)) {
    const inicioUrl = ultimoEspacio + 1;
    const resto = limpio.slice(corte);
    const finRelativo = resto.search(/[\s;]/);
    const finUrl = finRelativo === -1 ? limpio.length : corte + finRelativo;
    corte =
      finUrl - inicioUrl <= MAX_PROVIDER_DETAIL_CHARS * 2 ? finUrl : inicioUrl;
  }
  const recorte = limpio.slice(0, corte).replace(/[;:,\s]+$/, "");
  return `${recorte}…`;
}

function esBinario(valor: unknown): boolean {
  return (
    valor instanceof ArrayBuffer ||
    (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(valor))
  );
}

function recopilarPartesProveedor(
  error: unknown,
  depth: number,
  vistos: WeakSet<object>,
  salida: ParteProveedor[],
): void {
  if (depth > 10 || error === null || error === undefined) return;
  if (typeof error === "string") {
    const mensaje = extraerMensajeDeRaw(error.slice(0, MAX_RAW_CHARS), depth + 1);
    if (mensaje) salida.push({ message: mensaje });
    return;
  }
  if (!esObjeto(error)) return;
  if (vistos.has(error)) return;
  vistos.add(error);
  if (error.responseBody !== undefined && error.responseBody !== null) {
    salida.push(...partesDePayload(error.responseBody, depth + 1));
  }
  if (error.data !== undefined && error.data !== null && !esBinario(error.data)) {
    salida.push(...partesDePayload(error.data, depth + 1));
  }
  recopilarPartesProveedor(error.cause, depth + 1, vistos, salida);
  recopilarPartesProveedor(error.lastError, depth + 1, vistos, salida);
  if (Array.isArray(error.errors) && error.errors.length > 0) {
    recopilarPartesProveedor(
      error.errors[error.errors.length - 1],
      depth + 1,
      vistos,
      salida,
    );
  }
}

function extraerDetalleProveedor(error: unknown): string | undefined {
  const partes: ParteProveedor[] = [];
  recopilarPartesProveedor(error, 0, new WeakSet<object>(), partes);
  const formateadas: string[] = [];
  const vistos = new Set<string>();
  for (const parte of partes) {
    const texto = formatearParteProveedor(parte);
    if (!texto) continue;
    const clave = texto.toLowerCase();
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    formateadas.push(texto);
  }
  if (formateadas.length === 0) return undefined;
  return truncarDetalleProveedor(formateadas.join("; "));
}

function ultimoError(
  error: unknown,
  depth = 0,
  vistos = new WeakSet<object>(),
): unknown {
  if (depth > 10 || !esObjeto(error)) return error;
  if (vistos.has(error)) return error;
  vistos.add(error);
  if (error.lastError !== undefined && error.lastError !== null) {
    return ultimoError(error.lastError, depth + 1, vistos);
  }
  if (Array.isArray(error.errors) && error.errors.length > 0) {
    return ultimoError(error.errors[error.errors.length - 1], depth + 1, vistos);
  }
  return error;
}

function contarIntentos(
  error: unknown,
  depth = 0,
  vistos = new WeakSet<object>(),
): number | undefined {
  if (depth > 10 || !esObjeto(error)) return undefined;
  if (vistos.has(error)) return undefined;
  vistos.add(error);
  if (Array.isArray(error.errors) && error.errors.length > 0) {
    return error.errors.length;
  }
  if (error.lastError !== undefined) {
    return contarIntentos(error.lastError, depth + 1, vistos);
  }
  return undefined;
}

export function providerErrorInfo(error: unknown): ProviderErrorInfo {
  if (!esObjeto(error)) return {};
  const record = error as Record<string, unknown>;
  const intentos =
    contarIntentos(error) ??
    (record.lastError !== undefined ? contarIntentos(record.lastError) : undefined);
  const base = ultimoError(error);
  const baseRecord = esObjeto(base) ? base : undefined;
  const messageCrudo =
    textoNoVacio(baseRecord?.message) ?? textoNoVacio(record.message);
  const message = messageCrudo ? redactarSecretos(messageCrudo) : undefined;
  const status = httpStatusOf(error);
  const detailCrudo = extraerDetalleProveedor(error);
  const detail = detailCrudo ? redactarSecretos(detailCrudo) : undefined;
  const info: ProviderErrorInfo = {};
  if (status !== undefined) info.status = status;
  if (intentos !== undefined) info.attempts = intentos;
  if (message) info.message = message;
  if (detail) info.detail = detail;
  return info;
}

export function isProviderError(
  error: unknown,
  depth = 0,
  vistos = new WeakSet<object>(),
): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof LlmError) return true;
  if (depth > 10 || vistos.has(error)) return false;
  vistos.add(error);
  const record = error as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name : "";
  if (
    name.startsWith("AI_") ||
    name === "RetryError" ||
    name === "TimeoutError"
  ) {
    return true;
  }
  if (record.lastError !== undefined && record.lastError !== null) return true;
  if (Array.isArray(record.errors) && record.errors.length > 0) return true;
  if (record.responseBody !== undefined && record.responseBody !== null) return true;
  const data = record.data;
  if (esObjeto(data) && data.error !== undefined && data.error !== null) return true;
  if (record.cause !== undefined) {
    return isProviderError(record.cause, depth + 1, vistos);
  }
  return false;
}

function agregarDetalleConGuion(texto: string, detalle: string | undefined): string {
  if (!detalle) return texto;
  if (texto.toLowerCase().includes(detalle.toLowerCase())) return texto;
  return `${texto} — ${detalle}`;
}

function agregarDetalleUsuario(texto: string, detalle: string | undefined): string {
  if (!detalle) return texto;
  if (texto.toLowerCase().includes(detalle.toLowerCase())) return texto;
  return `${texto} Detalle: ${detalle}`;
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
    const info = providerErrorInfo(error);
    return new LlmError(
      "TIMEOUT",
      agregarDetalleConGuion("El proveedor no respondió a tiempo.", info.detail),
      {
        ...context,
        status: context.status ?? info.status,
      },
    );
  }

  if (isAbortError(error)) {
    return new LlmError("ABORT", "La petición al proveedor se canceló.", {
      ...context,
      status: context.status,
    });
  }

  const info = providerErrorInfo(error);
  const mensajeOriginal = messageOf(error);
  const detalle = info.detail;
  const mensajeBase = info.message ?? mensajeOriginal;
  const mensajeConDetalle =
    detalle && mensajeBase.toLowerCase() !== detalle.toLowerCase()
      ? `${mensajeBase} — ${detalle}`
      : mensajeBase;
  const textoBusqueda = [mensajeOriginal, info.message, detalle]
    .filter((parte): parte is string => Boolean(parte))
    .join("\n");
  const lower = textoBusqueda.toLowerCase();
  const status = context.status ?? info.status ?? httpStatusOf(error);

  if (looksLikeContextLength(textoBusqueda)) {
    return new LlmError(
      "CONTEXT_LENGTH",
      agregarDetalleConGuion(
        "El contexto supera la ventana del modelo. Acorta el historial o usa un modelo con más contexto.",
        detalle,
      ),
      { ...context, status },
    );
  }

  const byStatus = classifyStatus(status);
  if (byStatus) {
    return new LlmError(byStatus, mensajeConDetalle || "El proveedor rechazó la petición.", {
      ...context,
      status,
    });
  }

  if (looksLikeAuth(textoBusqueda) || lower.includes("401") || lower.includes("403")) {
    return new LlmError("AUTH", mensajeConDetalle || "Autenticación rechazada por el proveedor.", {
      ...context,
      status,
    });
  }

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return new LlmError(
      "TIMEOUT",
      agregarDetalleConGuion("El proveedor no respondió a tiempo.", detalle),
      {
        ...context,
        status,
      },
    );
  }

  if (lower.includes("unsupported") || lower.includes("not supported")) {
    return new LlmError("UNSUPPORTED", mensajeConDetalle, { ...context, status });
  }

  return new LlmError("PROVIDER", mensajeConDetalle || "El proveedor devolvió un error.", {
    ...context,
    status,
  });
}

export function formatLlmErrorForUser(
  error: unknown,
  context: LlmErrorContext = {},
): string {
  if (error instanceof LlmError) return redactarSecretos(error.message);
  if (!isProviderError(error)) return redactarSecretos(messageOf(error));

  const info = providerErrorInfo(error);
  const llm = classifyLlmError(error, context);
  const detail =
    info.detail ??
    (error instanceof LlmError && llm.message.includes(" — ")
      ? llm.message.slice(llm.message.indexOf(" — ") + 3)
      : undefined);
  const status = context.status ?? info.status ?? llm.status;
  const attempts = info.attempts;
  const textoCompleto = [
    error instanceof Error ? error.message : "",
    info.message ?? "",
    detail ?? "",
    llm.message,
  ]
    .join(" ")
    .toLowerCase();
  const sufijoEstado = status !== undefined ? ` (HTTP ${status})` : "";
  const sufijoTentativas =
    attempts !== undefined && attempts > 1 ? ` tras ${attempts} intentos` : "";
  const esModeloNoEncontrado =
    textoCompleto.includes("model") &&
    (textoCompleto.includes("not found") ||
      textoCompleto.includes("does not exist") ||
      textoCompleto.includes("no such model"));

  let mensaje: string;
  if (llm.code === "CONTEXT_LENGTH") {
    mensaje =
      "El contexto supera la ventana del modelo. Acorta el historial o usa un modelo con más contexto.";
  } else if (llm.code === "AUTH") {
    const authStatus =
      status === 401 || status === 403
        ? status
        : textoCompleto.includes("401")
          ? 401
          : textoCompleto.includes("403")
            ? 403
            : undefined;
    if (authStatus === 401) {
      mensaje =
        "API Key inválida o expirada (HTTP 401). Revisa la API Key del proveedor en /dashboard/configuration.";
    } else if (authStatus === 403) {
      mensaje =
        "El proveedor rechazó la petición (HTTP 403). Verifica la API Key y la URL del modelo en /dashboard/configuration.";
    } else {
      mensaje =
        "Autenticación rechazada por el proveedor. Revisa la API Key en /dashboard/configuration.";
    }
  } else if (esModeloNoEncontrado) {
    mensaje =
      'Modelo no encontrado en el proveedor. Verifica el "modelName" en /dashboard/configuration.';
  } else {
    switch (llm.code) {
      case "RATE_LIMIT":
        mensaje = `El proveedor de IA limitó las peticiones${sufijoEstado}${sufijoTentativas}. Espera unos instantes y reintenta, o cambia a otro modelo/proveedor en /dashboard/configuration.`;
        break;
      case "TIMEOUT":
        mensaje =
          "El proveedor no respondió a tiempo. Reintenta o cambia a otro modelo/proveedor en /dashboard/configuration.";
        break;
      case "UNSUPPORTED":
        mensaje = llm.message;
        break;
      case "BAD_REQUEST":
        mensaje = `El proveedor rechazó la petición${sufijoEstado}. Revisa el modelo y sus capacidades en /dashboard/configuration.`;
        break;
      case "PROVIDER":
        mensaje = `El proveedor de IA devolvió un error${sufijoEstado}${sufijoTentativas}. Es un fallo temporal: reintenta en unos instantes o cambia a otro modelo/proveedor en /dashboard/configuration.`;
        break;
      case "ABORT":
        mensaje = llm.message || "La petición se canceló.";
        break;
      default:
        mensaje = llm.message;
        break;
    }
  }

  return redactarSecretos(agregarDetalleUsuario(mensaje, detail));
}

export function asLlmError(error: unknown, context: LlmErrorContext = {}): LlmError {
  return error instanceof LlmError ? error : classifyLlmError(error, context);
}

export function toSafeMessage(error: unknown): string {
  const llm = asLlmError(error);
  return redactarSecretos(`${llm.code}: ${llm.message}`);
}
