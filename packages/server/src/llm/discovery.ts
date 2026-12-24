import { mustHaveApiKey } from "@/config/ModelProviderConfig";
import { findCatalogEntry } from "./catalog";
import { PROVIDER_REGISTRY, normalizeBrand, registryEntry } from "./registry";
import type { ProviderBrand } from "./types";

/**
 * Descubrimiento de modelos contra el endpoint `/models` del proveedor. `fetch` se ejecuta
 * desde el servidor (sin CORS), con timeout y errores tipados. No toca la base de datos.
 */

export type DiscoveredModelType = "CHAT" | "EMBEDDING";

export type DiscoveryInputModality = "text" | "image" | "audio" | "video" | "pdf";

export interface DiscoveredModel {
  id: string;
  name: string;
  type: DiscoveredModelType;
  contextWindow?: number | null;
  inputModalities: DiscoveryInputModality[];
}

export interface DiscoverModelsParams {
  provider: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
}

export type DiscoveryErrorCode =
  | "INVALID_URL"
  | "MISSING_BASE_URL"
  | "MISSING_API_KEY"
  | "AUTH_ERROR"
  | "NOT_FOUND"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "UNEXPECTED_RESPONSE"
  | "RATE_LIMIT"
  | "UNSUPPORTED_PROVIDER";

export class DiscoveryError extends Error {
  public readonly code: DiscoveryErrorCode;
  public readonly status: number;

  constructor(code: DiscoveryErrorCode, status: number, message: string) {
    super(message);
    this.name = "DiscoveryError";
    this.code = code;
    this.status = status;
  }
}

const REQUEST_TIMEOUT_MS = 10_000;
const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_MAX_PAGES = 10;
const ANTHROPIC_MAX_MODELS = 1000;
const ANTHROPIC_PAGE_LIMIT = 1000;

const DEFAULT_BASE_URLS: Partial<Record<ProviderBrand, string>> = {
  OPENAI: "https://api.openai.com/v1",
  GOOGLE: "https://generativelanguage.googleapis.com/v1beta",
  ANTHROPIC: "https://api.anthropic.com/v1",
};

const EMBEDDING_PATTERN = /embed|embedding|bge-|e5-|nomic-embed|text-embedding/i;
const NON_TEXT_PATTERN =
  /whisper|tts|dall-e|moderation|gpt-image|sora|realtime|transcribe|speech/i;
const INPUT_MODALITY_ORDER: DiscoveryInputModality[] = [
  "text",
  "image",
  "audio",
  "video",
  "pdf",
];
const VISION_HEURISTIC = /\b(llava|pixtral|internvl|minicpm-v|vision|multimodal)\b/i;
const VISION_QWEN_HEURISTIC = /qwen[\w.-]*vl/i;
const VISION_GEMMA_HEURISTIC = /gemma-?[34]/i;
const AUDIO_HEURISTIC = /audio/i;
const NETWORK_CODES = [
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
];

function resolveDefaultBaseUrl(brand: ProviderBrand): string | undefined {
  return DEFAULT_BASE_URLS[brand] ?? PROVIDER_REGISTRY[brand].defaultBaseUrl;
}

/**
 * Normaliza la URL base: quita `/` finales y un `/models` final, y añade el sufijo de
 * versión que esperan Google (`/v1beta`) y Anthropic (`/v1`) si el usuario lo omitió.
 */
function normalizeBaseUrl(
  raw: string | null | undefined,
  brand: ProviderBrand,
): string {
  const input = raw?.trim() ?? "";
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new DiscoveryError(
      "INVALID_URL",
      400,
      "La URL base no es válida. Usa una URL http o https.",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DiscoveryError(
      "INVALID_URL",
      400,
      "La URL base no es válida. Usa una URL http o https.",
    );
  }

  let pathname = url.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/models$/i, "");

  if (brand === "GOOGLE" && !/\/v1(beta|alpha)?$/i.test(pathname)) {
    pathname = `${pathname}/v1beta`;
  } else if (brand === "ANTHROPIC" && !/\/v1$/i.test(pathname)) {
    pathname = `${pathname}/v1`;
  }

  return `${url.origin}${pathname === "/" ? "" : pathname}`;
}

function mapNetworkError(error: unknown): DiscoveryError {
  const err = error as {
    name?: string;
    code?: string;
    message?: string;
    cause?: { code?: string; message?: string };
  };
  const name = String(err?.name ?? "");
  if (name === "AbortError" || name === "TimeoutError") {
    return new DiscoveryError(
      "TIMEOUT",
      504,
      "El proveedor no respondió a tiempo (10 s).",
    );
  }
  const message = String(err?.message ?? "");
  const code = String(err?.code ?? err?.cause?.code ?? "").toUpperCase();
  if (
    NETWORK_CODES.includes(code) ||
    /fetch failed|econnrefused|enotfound|socket hang up|network|bad port/i.test(
      message,
    )
  ) {
    return new DiscoveryError(
      "NETWORK_ERROR",
      502,
      "No se pudo conectar con el endpoint configurado.",
    );
  }
  return new DiscoveryError(
    "NETWORK_ERROR",
    502,
    "No se pudo conectar con el endpoint configurado.",
  );
}

function statusError(status: number): DiscoveryError {
  if (status === 401 || status === 403) {
    return new DiscoveryError(
      "AUTH_ERROR",
      status,
      "API Key inválida o sin permisos para el proveedor.",
    );
  }
  if (status === 404) {
    return new DiscoveryError(
      "NOT_FOUND",
      404,
      "El endpoint de modelos no existe en la URL indicada.",
    );
  }
  if (status === 429) {
    return new DiscoveryError(
      "RATE_LIMIT",
      429,
      "El proveedor limitó las peticiones. Inténtalo de nuevo en unos segundos.",
    );
  }
  return new DiscoveryError(
    "UNEXPECTED_RESPONSE",
    502,
    `El proveedor respondió con un estado inesperado (HTTP ${status}).`,
  );
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { method: "GET", headers, signal });
  } catch (error) {
    throw mapNetworkError(error);
  }
  if (!response.ok) throw statusError(response.status);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new DiscoveryError(
      "UNEXPECTED_RESPONSE",
      502,
      "El proveedor respondió con un formato no reconocido.",
    );
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function positiveInt(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.round(parsed);
}

function contextWindowOf(item: Record<string, unknown>): number | null {
  return (
    positiveInt(item.context_length) ??
    positiveInt(item.contextLength) ??
    positiveInt(item.context_window) ??
    positiveInt(item.contextWindow) ??
    positiveInt(item.max_context_length) ??
    null
  );
}

/** Normaliza, deduplica y ordena las modalidades en el orden fijo del contrato. */
function normalizarModalidades(valores: unknown[]): DiscoveryInputModality[] {
  const presentes = new Set<DiscoveryInputModality>();
  for (const valor of valores) {
    if (typeof valor !== "string") continue;
    const clave = valor.trim().toLowerCase();
    if (!clave) continue;
    if (clave === "file" || clave === "document" || clave === "documents") {
      presentes.add("pdf");
    } else if ((INPUT_MODALITY_ORDER as string[]).includes(clave)) {
      presentes.add(clave as DiscoveryInputModality);
    }
  }
  return INPUT_MODALITY_ORDER.filter((modalidad) => presentes.has(modalidad));
}

/**
 * Modalidades declaradas por la metadata del proveedor (OpenRouter y compatibles):
 * `architecture.input_modalities`, `input_modalities`, `inputModalities` y, si faltan,
 * cadenas tipo `"text+image->text"` (solo el lado izquierdo = entrada).
 */
function modalidadesDeMetadata(
  record: Record<string, unknown>,
): DiscoveryInputModality[] {
  const arquitectura = asRecord(record.architecture);
  const fuentes: unknown[] = [
    arquitectura?.input_modalities,
    record.input_modalities,
    record.inputModalities,
  ];
  for (const fuente of fuentes) {
    if (!Array.isArray(fuente)) continue;
    const modalidades = normalizarModalidades(fuente);
    if (modalidades.length > 0) return modalidades;
  }
  for (const cadena of [arquitectura?.modality, record.modality]) {
    if (typeof cadena !== "string" || !cadena.trim()) continue;
    const entrada = cadena.split("->")[0] ?? "";
    const partes = entrada
      .split("+")
      .map((parte) => parte.trim())
      .filter(Boolean);
    const modalidades = normalizarModalidades(partes);
    if (modalidades.length > 0) return modalidades;
  }
  return [];
}

/** Heurística de nombre para modelos con visión/audio que no están en el catálogo. */
function modalidadesPorNombre(modelId: string): DiscoveryInputModality[] {
  const presentes = new Set<DiscoveryInputModality>();
  if (
    VISION_HEURISTIC.test(modelId) ||
    VISION_QWEN_HEURISTIC.test(modelId) ||
    VISION_GEMMA_HEURISTIC.test(modelId)
  ) {
    presentes.add("image");
  }
  if (AUDIO_HEURISTIC.test(modelId)) presentes.add("audio");
  return INPUT_MODALITY_ORDER.filter((modalidad) => presentes.has(modalidad));
}

/**
 * Fallback cuando la metadata no declara modalidades: embeddings siempre `["text"]`;
 * chat usa las capabilities del catálogo (solo la entrada, no los defaults del protocolo),
 * heurísticas de nombre y defaults por marca cuando no hay entrada en el catálogo.
 */
function inferirModalidades(params: {
  id: string;
  type: DiscoveredModelType;
  provider: ProviderBrand;
}): DiscoveryInputModality[] {
  if (params.type === "EMBEDDING") return ["text"];
  const presentes = new Set<DiscoveryInputModality>(["text"]);
  const entrada = findCatalogEntry(params.id);
  if (entrada) {
    const capacidades = entrada.capabilities ?? {};
    if (capacidades.image === true) presentes.add("image");
    if (capacidades.audio === true) presentes.add("audio");
    if (capacidades.video === true) presentes.add("video");
    if (capacidades.pdf === true) presentes.add("pdf");
  } else {
    for (const modalidad of modalidadesPorNombre(params.id)) presentes.add(modalidad);
    if (params.provider === "GOOGLE") {
      for (const modalidad of ["image", "audio", "video", "pdf"] as const) {
        presentes.add(modalidad);
      }
    } else if (params.provider === "ANTHROPIC") {
      presentes.add("image");
      presentes.add("pdf");
    }
  }
  return INPUT_MODALITY_ORDER.filter((modalidad) => presentes.has(modalidad));
}

/** Modalidades finales de un modelo descubierto: metadata primero, inferencia como fallback. */
function modalidadesDelModelo(params: {
  id: string;
  type: DiscoveredModelType;
  provider: ProviderBrand;
  metadata: DiscoveryInputModality[];
}): DiscoveryInputModality[] {
  if (params.type === "EMBEDDING") return ["text"];
  if (params.metadata.length > 0) return params.metadata;
  return inferirModalidades({
    id: params.id,
    type: params.type,
    provider: params.provider,
  });
}

function dedupeAndSort(models: DiscoveredModel[]): DiscoveredModel[] {
  const byId = new Map<string, DiscoveredModel>();
  for (const model of models) {
    if (!model.id || byId.has(model.id)) continue;
    byId.set(model.id, model);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function extractModelItems(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const record = asRecord(body);
  if (!record) return [];
  if (Array.isArray(record.data)) return record.data;
  if (Array.isArray(record.models)) return record.models;
  return [];
}

async function discoverOpenAiCompatible(
  baseUrl: string,
  apiKey: string | null,
  headers: Record<string, string> | null,
  signal: AbortSignal,
  brand: ProviderBrand,
): Promise<DiscoveredModel[]> {
  const requestHeaders: Record<string, string> = { ...(headers ?? {}) };
  if (apiKey) requestHeaders.Authorization = `Bearer ${apiKey}`;

  const body = await fetchJson(`${baseUrl}/models`, requestHeaders, signal);
  const items = extractModelItems(body);
  if (items.length === 0 && body && !Array.isArray(body)) {
    // Un cuerpo no vacío sin lista (p. ej. `{ error: ... }`) es un formato no reconocido.
    const record = asRecord(body);
    if (record && !Array.isArray(record.data) && !Array.isArray(record.models)) {
      throw new DiscoveryError(
        "UNEXPECTED_RESPONSE",
        502,
        "El proveedor respondió con un formato no reconocido.",
      );
    }
  }

  const models: DiscoveredModel[] = [];
  for (const item of items) {
    let id = "";
    let displayName = "";
    let contextWindow: number | null = null;
    let metadata: DiscoveryInputModality[] = [];
    if (typeof item === "string") {
      id = item.trim();
    } else {
      const record = asRecord(item);
      if (!record) continue;
      const rawId =
        typeof record.id === "string"
          ? record.id
          : typeof record.name === "string"
            ? record.name
            : "";
      id = rawId.trim();
      const rawName =
        typeof record.display_name === "string"
          ? record.display_name
          : typeof record.name === "string"
            ? record.name
            : "";
      displayName = rawName.trim();
      contextWindow = contextWindowOf(record);
      metadata = modalidadesDeMetadata(record);
    }
    if (!id) continue;
    if (NON_TEXT_PATTERN.test(id)) continue;
    const type: DiscoveredModelType = EMBEDDING_PATTERN.test(id) ? "EMBEDDING" : "CHAT";
    models.push({
      id,
      name: displayName && displayName !== id ? displayName : id,
      type,
      contextWindow,
      inputModalities: modalidadesDelModelo({ id, type, provider: brand, metadata }),
    });
  }
  return models;
}

async function discoverGoogle(
  baseUrl: string,
  apiKey: string | null,
  headers: Record<string, string> | null,
  signal: AbortSignal,
): Promise<DiscoveredModel[]> {
  const requestHeaders: Record<string, string> = { ...(headers ?? {}) };
  if (apiKey) requestHeaders["x-goog-api-key"] = apiKey;

  const body = await fetchJson(`${baseUrl}/models`, requestHeaders, signal);
  const record = asRecord(body);
  const items = record && Array.isArray(record.models) ? record.models : [];
  if (!record || !Array.isArray(record.models)) {
    throw new DiscoveryError(
      "UNEXPECTED_RESPONSE",
      502,
      "El proveedor respondió con un formato no reconocido.",
    );
  }

  const models: DiscoveredModel[] = [];
  for (const item of items) {
    const entry = asRecord(item);
    if (!entry) continue;
    const rawName = typeof entry.name === "string" ? entry.name : "";
    const id = rawName.replace(/^models\//, "").trim();
    if (!id) continue;

    const methods = Array.isArray(entry.supportedGenerationMethods)
      ? entry.supportedGenerationMethods.filter(
          (method): method is string => typeof method === "string",
        )
      : null;
    const embeddingByIdOrMethod = methods
      ? methods.some((method) => /embed/i.test(method))
      : EMBEDDING_PATTERN.test(id);
    const supportsChat = methods
      ? methods.some((method) => method === "generateContent")
      : !embeddingByIdOrMethod;
    const looksEmbedding = EMBEDDING_PATTERN.test(id);

    let type: DiscoveredModelType;
    if (embeddingByIdOrMethod || looksEmbedding) type = "EMBEDDING";
    else if (supportsChat) type = "CHAT";
    else continue;

    const displayName =
      typeof entry.displayName === "string" ? entry.displayName.trim() : "";
    models.push({
      id,
      name: displayName || id,
      type,
      contextWindow: positiveInt(entry.inputTokenLimit),
      inputModalities: inferirModalidades({ id, type, provider: "GOOGLE" }),
    });
  }
  return models;
}

async function discoverAnthropic(
  baseUrl: string,
  apiKey: string | null,
  headers: Record<string, string> | null,
  signal: AbortSignal,
): Promise<DiscoveredModel[]> {
  const requestHeaders: Record<string, string> = {
    ...(headers ?? {}),
    "anthropic-version": ANTHROPIC_VERSION,
  };
  if (apiKey) requestHeaders["x-api-key"] = apiKey;

  const models: DiscoveredModel[] = [];
  let afterId: string | null = null;

  for (let page = 0; page < ANTHROPIC_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: String(ANTHROPIC_PAGE_LIMIT) });
    if (afterId) query.set("after_id", afterId);
    const body = await fetchJson(
      `${baseUrl}/models?${query.toString()}`,
      requestHeaders,
      signal,
    );
    const record = asRecord(body);
    if (!record || !Array.isArray(record.data)) {
      throw new DiscoveryError(
        "UNEXPECTED_RESPONSE",
        502,
        "El proveedor respondió con un formato no reconocido.",
      );
    }

    let lastId: string | null = null;
    for (const item of record.data) {
      const entry = asRecord(item);
      if (!entry || typeof entry.id !== "string") continue;
      const id = entry.id.trim();
      if (!id) continue;
      lastId = id;
      const displayName =
        typeof entry.display_name === "string" ? entry.display_name.trim() : "";
      models.push({
        id,
        name: displayName || id,
        type: "CHAT",
        contextWindow: contextWindowOf(entry),
        inputModalities: inferirModalidades({
          id,
          type: "CHAT",
          provider: "ANTHROPIC",
        }),
      });
      if (models.length >= ANTHROPIC_MAX_MODELS) break;
    }

    const hasMore = record.has_more === true;
    const nextAfter =
      typeof record.last_id === "string" && record.last_id.trim()
        ? record.last_id.trim()
        : lastId;
    if (
      !hasMore ||
      !nextAfter ||
      nextAfter === afterId ||
      models.length >= ANTHROPIC_MAX_MODELS
    ) {
      break;
    }
    afterId = nextAfter;
  }

  return models;
}

/**
 * URL base efectiva y normalizada de un proveedor: la indicada o la del registro. Lanza
 * `DiscoveryError` (`MISSING_BASE_URL`/`INVALID_URL`) si no hay URL o no es http(s).
 */
export function resolveDiscoveryBaseUrl(
  provider: string,
  raw?: string | null,
): string {
  const brand = normalizeBrand(provider);
  const input = raw?.trim() || resolveDefaultBaseUrl(brand) || "";
  if (!input) {
    throw new DiscoveryError(
      "MISSING_BASE_URL",
      400,
      "Falta la URL base del proveedor. Indícala para descubrir sus modelos.",
    );
  }
  return normalizeBaseUrl(input, brand);
}

export async function discoverModels(
  params: DiscoverModelsParams,
): Promise<{ models: DiscoveredModel[]; baseUrl: string }> {
  const brand = normalizeBrand(params.provider);
  const entry = registryEntry(brand);
  if (entry.available === false) {
    throw new DiscoveryError(
      "UNSUPPORTED_PROVIDER",
      400,
      `El proveedor '${brand}' no está disponible en esta instalación.`,
    );
  }

  const baseUrl = resolveDiscoveryBaseUrl(brand, params.baseUrl);

  const apiKey = params.apiKey?.trim() || null;
  if (!apiKey && mustHaveApiKey(brand, baseUrl)) {
    throw new DiscoveryError(
      "MISSING_API_KEY",
      400,
      "Falta la API Key del proveedor. Indícala para descubrir sus modelos.",
    );
  }

  const headers = params.headers ?? null;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  let models: DiscoveredModel[];
  if (brand === "GOOGLE") {
    models = await discoverGoogle(baseUrl, apiKey, headers, signal);
  } else if (brand === "ANTHROPIC") {
    models = await discoverAnthropic(baseUrl, apiKey, headers, signal);
  } else {
    models = await discoverOpenAiCompatible(baseUrl, apiKey, headers, signal, brand);
  }

  return { models: dedupeAndSort(models), baseUrl };
}
