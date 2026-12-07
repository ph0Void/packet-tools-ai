import { createLanguageModel } from "@/llm/factory";
import { createLanguageModelWithFallback } from "@/llm/fallback";
import { classifyLlmError } from "@/llm/errors";
import { mustHaveApiKey } from "@/config/ModelProviderConfig";
import { normalizeBrand, normalizeProtocol } from "@/llm/registry";
import { ModelResolver, type ResolvedModel } from "@/llm/resolver";
import { resolveProviderApiKey, resolveProviderHeaders } from "@/llm/secrets";
import type {
  ModelCapabilities,
  ModelRef,
  ProviderConnection,
  ProviderRecord,
} from "@/llm/types";
import { configService } from "@/service/ConfigService";
import { buildTerminalSessionBlock } from "@/agent/terminal/SessionContext";
import { Logger } from "@/utils/Logger";

export async function buildSystemPrompt(
  basePrompt: string,
  opciones: { conHerramientasTerminal?: boolean } = {},
): Promise<string> {
  const globalPrompt = await configService.getGlobalSystemPrompt();
  const promptBase = globalPrompt
    ? `${basePrompt}\n\n## Instrucciones globales del sistema\n${globalPrompt}`
    : basePrompt;
  // `conHerramientasTerminal` decide SOLO la redacción (si el especialista puede usar las
  // tools de terminal); el bloque se inyecta igualmente cuando hay sesión/contexto activo.
  if (opciones.conHerramientasTerminal === undefined) return promptBase;
  const terminalBlock = buildTerminalSessionBlock(opciones.conHerramientasTerminal);
  return terminalBlock ? `${promptBase}\n\n${terminalBlock}` : promptBase;
}

export interface ModelFallbackMeta {
  providerId: string;
  name: string;
  modelName: string;
}

export interface ModelProviderMeta {
  model: ReturnType<typeof createLanguageModelWithFallback>;
  provider: string;
  modelName: string;
  contextWindow: number | null;
  brand: ModelRef["brand"];
  protocol: ModelRef["protocol"];
  capabilities: ModelCapabilities;
  modelRef: ModelRef;
  /** Modelo que atendió la última petición (primario o respaldo). */
  activeRef: { current: ModelRef };
  fallbacks: ModelFallbackMeta[];
}

export async function getModelProvider(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  const { model } = await resolveModelProvider(modelProviderId, role);
  return model;
}

export async function getModelProviderWithMeta(
  modelProviderId?: string,
  role: string = "ADMIN",
): Promise<ModelProviderMeta> {
  return resolveModelProvider(modelProviderId, role);
}

function connectionForRecord(record: ProviderRecord): ProviderConnection {
  const brand = normalizeBrand(record.provider);
  return {
    brand,
    protocol: normalizeProtocol(record.protocol, brand),
    baseUrl: record.baseUrl ?? null,
    apiKey: resolveProviderApiKey(record),
    headers: resolveProviderHeaders(record.headers),
  };
}

async function resolveModelProvider(
  modelProviderId?: string,
  role: string = "ADMIN",
): Promise<ModelProviderMeta> {
  const records = await configService.listModelProvidersForResolution();
  const resolver = new ModelResolver({ listProviders: () => records });

  let resolved: ResolvedModel;
  try {
    resolved = await resolver.resolve({
      providerId: modelProviderId,
      role,
      task: "supervisor",
    });
  } catch {
    throw new Error(
      "No hay ningún proveedor de IA activo configurado. Ve a /dashboard/configuration y crea uno.",
    );
  }

  const primaryRef = resolved.primary;
  const primaryRow = records.find((record) => record.id === primaryRef.providerId);
  if (!primaryRow) {
    throw new Error(
      "No hay ningún proveedor de IA activo configurado. Ve a /dashboard/configuration y crea uno.",
    );
  }
  if (!primaryRow.modelName?.trim()) {
    throw new Error(
      `El proveedor "${primaryRow.name}" no tiene modelName configurado.`,
    );
  }
  if (primaryRef.brand === "CUSTOM" && !primaryRow.baseUrl?.trim()) {
    throw new Error(`El proveedor "${primaryRef.brand}" requiere baseUrl.`);
  }

  const primaryConnection = connectionForRecord(primaryRow);
  if (
    mustHaveApiKey(primaryRow.provider, primaryRow.baseUrl) &&
    !primaryConnection.apiKey
  ) {
    throw new Error(
      `API Key faltante para el proveedor "${primaryRow.name}" (${primaryRow.provider}). Configúrala en /dashboard/configuration.`,
    );
  }

  const model = createLanguageModel(primaryConnection, primaryRef);

  const fallbacks: ModelFallbackMeta[] = [];
  const fallbackModels: Array<ReturnType<typeof createLanguageModel>> = [];
  const fallbackRefs: ModelRef[] = [];
  for (const ref of resolved.fallbacks.slice(0, 1)) {
    const row = records.find((record) => record.id === ref.providerId);
    if (!row || !row.modelName?.trim()) continue;
    if (ref.brand === "CUSTOM" && !row.baseUrl?.trim()) {
      // Igual que el primario exige baseUrl en CUSTOM: un respaldo inválido se ignora.
      Logger.warning({
        message:
          "[LLM_FALLBACK] El proveedor de respaldo CUSTOM no tiene baseUrl; se ignora.",
        data: { providerId: row.id, name: row.name },
      });
      continue;
    }
    try {
      const connection = connectionForRecord(row);
      if (mustHaveApiKey(row.provider, row.baseUrl) && !connection.apiKey) continue;
      fallbackModels.push(createLanguageModel(connection, ref));
      fallbackRefs.push(ref);
      fallbacks.push({
        providerId: row.id,
        name: row.name,
        modelName: row.modelName,
      });
    } catch (error) {
      // Un respaldo mal configurado nunca debe tumbar el turno: se ignora y sigue el primario.
      const llm = classifyLlmError(error);
      Logger.warning({
        message:
          "[LLM_FALLBACK] No se pudo preparar el modelo de respaldo; se ignora y se usa el primario.",
        data: {
          providerId: row.id,
          name: row.name,
          code: llm.code,
          error: llm.message,
        },
      });
    }
  }

  // Modelo que realmente atendió la petición: el coste y los metadatos del turno salen de aquí.
  const activeRef: { current: ModelRef } = { current: primaryRef };

  return {
    model: createLanguageModelWithFallback(model, fallbackModels, (index) => {
      activeRef.current =
        index === 0 ? primaryRef : fallbackRefs[index - 1] ?? primaryRef;
    }),
    provider: primaryRef.brand,
    modelName: primaryRow.modelName,
    contextWindow: primaryRef.contextWindow ?? null,
    brand: primaryRef.brand,
    protocol: primaryRef.protocol,
    capabilities: primaryRef.capabilities,
    modelRef: primaryRef,
    activeRef,
    fallbacks,
  };
}
