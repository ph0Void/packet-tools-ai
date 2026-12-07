import { capabilitiesForModel, catalogContext, catalogPricing } from "./catalog";
import { LlmError } from "./errors";
import { normalizeBrand, normalizeProtocol } from "./registry";
import { providerAllowsRole } from "./roles";
import type {
  ModelRef,
  ModelTask,
  ModelType,
  ProviderRecord,
} from "./types";

export interface ModelProviderSource {
  listProviders(): Promise<ProviderRecord[]> | ProviderRecord[];
}

export interface ResolveModelRequest {
  providerId?: string | null;
  chatProviderId?: string | null;
  role?: string | null;
  task?: ModelTask;
}

export interface ResolvedModel {
  primary: ModelRef;
  fallbacks: ModelRef[];
}

function typeForTask(task: ModelTask | undefined): ModelType {
  return task === "embedding" ? "EMBEDDING" : "CHAT";
}

function allowedForRole(record: ProviderRecord, role: string | null | undefined): boolean {
  return providerAllowsRole(record.userPermission, role ?? "ADMIN");
}

export function toModelRef(record: ProviderRecord): ModelRef {
  const brand = normalizeBrand(record.provider);
  const protocol = normalizeProtocol(record.protocol, brand);
  const pricing = catalogPricing(record.modelName);
  const context = catalogContext(record.modelName);
  return {
    providerId: record.id,
    brand,
    protocol,
    modelId: record.modelName,
    type: record.typeModel,
    capabilities: capabilitiesForModel(protocol, record.modelName, record.capabilities),
    contextWindow: record.contextWindow ?? context.contextWindow,
    maxOutputTokens: record.maxOutputTokens ?? context.maxOutputTokens,
    inputPricePerMillion: pricing.inputPricePerMillion,
    outputPricePerMillion: pricing.outputPricePerMillion,
    cachedInputPricePerMillion: pricing.cachedInputPricePerMillion,
    fallbackGroup: record.fallbackGroup ?? null,
    priority: record.priority ?? 0,
    isDefault: record.isDefault ?? false,
    permission: record.userPermission ?? null,
  };
}

function orderCandidates(records: ProviderRecord[]): ProviderRecord[] {
  return [...records].sort((a, b) => {
    const byPriority = (b.priority ?? 0) - (a.priority ?? 0);
    if (byPriority !== 0) return byPriority;
    if (Boolean(b.isDefault) !== Boolean(a.isDefault)) return b.isDefault ? 1 : -1;
    return a.id.localeCompare(b.id);
  });
}

export function selectModelRecords(
  records: ProviderRecord[],
  request: ResolveModelRequest = {},
): ProviderRecord[] {
  const type = typeForTask(request.task);
  const pool = records.filter(
    (record) =>
      record.typeModel === type &&
      record.isActive !== false &&
      allowedForRole(record, request.role),
  );
  if (pool.length === 0) return [];

  const preferred: ProviderRecord[] = [];
  const push = (record: ProviderRecord | undefined) => {
    if (!record) return;
    if (preferred.some((item) => item.id === record.id)) return;
    preferred.push(record);
  };

  if (request.providerId) {
    push(pool.find((record) => record.id === request.providerId));
  }
  if (request.chatProviderId) {
    push(pool.find((record) => record.id === request.chatProviderId));
  }
  push(pool.find((record) => record.isDefault === true));
  for (const record of orderCandidates(pool)) push(record);

  return preferred;
}

export function selectModelRefs(
  records: ProviderRecord[],
  request: ResolveModelRequest = {},
): ModelRef[] {
  return selectModelRecords(records, request).map(toModelRef);
}

export class ModelResolver {
  constructor(private readonly source: ModelProviderSource) {}

  async resolve(request: ResolveModelRequest = {}): Promise<ResolvedModel> {
    const records = await this.source.listProviders();
    const refs = selectModelRefs(records, request);
    if (refs.length === 0) {
      throw new LlmError(
        "UNSUPPORTED",
        "No hay ningún modelo activo disponible para este rol y tarea.",
      );
    }
    const [primary, ...rest] = refs;
    const group = (primary.fallbackGroup ?? "").trim();
    // Sin grupo no hay respaldos: usar cualquier proveedor activo como respaldo podría
    // enviar tráfico a un modelo que el operador no eligió para este grupo.
    let fallbacks: ModelRef[] = [];
    if (group) {
      fallbacks = rest.filter((ref) => (ref.fallbackGroup ?? "").trim() === group);
      // Un agente necesita tools: un respaldo sin ellas rompería la delegación.
      if (primary.type === "CHAT" && primary.capabilities.tools) {
        fallbacks = fallbacks.filter((ref) => ref.capabilities.tools);
      }
    }
    return { primary, fallbacks };
  }
}
