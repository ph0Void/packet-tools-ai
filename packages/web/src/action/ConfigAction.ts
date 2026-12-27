"use server";

import { revalidatePath } from "next/cache";
import {
  addConnectionModels,
  createProviderConnection,
  deleteModelProvider,
  deleteModelProviderById,
  deleteProviderConnection,
  discoverModels,
  getAvailableModels,
  getConfig,
  getModelProviders,
  getProviderConnections,
  saveModelProvider,
  testModelProvider,
  updateAgentLogsEnabled,
  updateModelProviderPartial,
  updateProviderConnection,
  updateSystemPrompt,
  type ConnectionModelInput,
  type DiscoverModelsInput,
  type ModelProviderPatchInput,
  type ProviderConnectionInput,
  type ProviderConnectionUpdateInput,
  type TestModelProviderInput,
} from "@/service/ConfigService";
import { getServerDictionary } from "@/i18n/server";
import type { FormState } from "@/types/actions";

export type FormConfigState = FormState;

export async function getSystemConfigAction(): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const result = await getConfig();

  if (!result.success || !result.data) {
    return {
      success: false,
      message: result.message || t.forms.notAuthorized,
      data: null,
    };
  }

  return {
    success: true,
    message: t.forms.config.fetched,
    data: result.data,
  };
}

export async function getAvailableModelsAction(): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const result = await getAvailableModels();

  if (!result.success) {
    return {
      success: false,
      message: result.message || t.forms.config.modelsFetchError,
      data: [],
    };
  }

  return { success: true, message: t.forms.config.modelsFetched, data: result.data ?? [] };
}

export async function getAllModelProvidersAction(): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const result = await getModelProviders();

  if (!result.success) {
    return {
      success: false,
      message: result.message || t.forms.config.providersFetchError,
      data: [],
    };
  }

  return {
    success: true,
    message: t.forms.config.providersFetched,
    data: result.data ?? [],
  };
}

export async function saveModelProviderAction(
  prevState: FormConfigState,
  formData: FormData,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const messages = t.forms.config;

  try {
    const id = formData.get("id") as string;
    const name = (formData.get("name") as string)?.trim();
    const provider = formData.get("provider") as string;
    const modelName = (formData.get("modelName") as string)?.trim();
    const typeModel = formData.get("typeModel") as string;
    const baseUrl = formData.get("baseUrl") as string;
    const apiKey = formData.get("apiKey") as string;
    const temperature = formData.get("temperature")
      ? Number(formData.get("temperature"))
      : 0.7;
    const isActive = formData.get("isActive") !== "false";
    const userPermission =
      (formData.get("userPermission") as string) || "USER,STAFF,ADMIN";

    if (!name || !modelName) {
      return {
        success: false,
        message: messages.providerRequired,
      };
    }

    const result = await saveModelProvider({
      ...(id ? { id } : {}),
      name,
      provider: provider || "CUSTOM",
      modelName,
      ...(typeModel ? { typeModel } : {}),
      baseUrl: baseUrl || undefined,
      apiKey: apiKey || undefined,
      temperature:
        Number.isFinite(temperature) && temperature >= 0
          ? temperature
          : 0.7,
      isActive,
      userPermission,
    });

    if (!result.success) {
      return { success: false, message: result.message };
    }

    revalidatePath("/dashboard/configuration");
    return {
      success: true,
      message: messages.providerSaved,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en saveModelProviderAction:", error);
    return { success: false, message: messages.providerSaveError };
  }
}

export async function testModelProviderAction(
  prevState: FormConfigState,
  payload: TestModelProviderInput,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  void prevState;

  try {
    const result = await testModelProvider(payload);

    if (!result.success) {
      return { success: false, message: result.message };
    }

    return {
      success: true,
      message: result.message || t.forms.config.connectionOk,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en testModelProviderAction:", error);
    return { success: false, message: t.forms.config.connectionError };
  }
}

export async function deleteModelProviderAction(
  idModel: string,
): Promise<FormConfigState> {
  const t = await getServerDictionary();

  try {
    const result = await deleteModelProvider(idModel);

    if (!result.success) {
      return { success: false, message: result.message };
    }

    revalidatePath("/dashboard/configuration");
    return { success: true, message: t.forms.config.providerDeleted };
  } catch (error) {
    console.error("Error en deleteModelProviderAction:", error);
    return { success: false, message: t.forms.config.providerDeleteError };
  }
}

export async function updateSystemPromptAction(
  prevState: FormConfigState,
  formData: FormData,
): Promise<FormConfigState> {
  const t = await getServerDictionary();

  try {
    const systemPrompt = String(formData.get("systemPrompt") ?? "").trim();

    if (!systemPrompt) {
      return {
        ...prevState,
        success: false,
        message: t.forms.config.systemPromptRequired,
      };
    }

    const result = await updateSystemPrompt(systemPrompt);

    if (!result.success) {
      return { ...prevState, success: false, message: result.message };
    }

    revalidatePath("/dashboard/configuration");
    return {
      success: true,
      message: t.forms.config.systemPromptUpdated,
    };
  } catch (error) {
    console.error("Error en updateSystemPromptAction:", error);
    return {
      ...prevState,
      success: false,
      message: t.forms.config.configUpdateError,
    };
  }
}

export async function updateAgentLogsEnabledAction(
  enabled: boolean,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const messages = t.forms.config;

  try {
    const result = await updateAgentLogsEnabled(enabled);

    if (!result.success) {
      return {
        success: false,
        message: result.message || messages.agentLogsToggleError,
      };
    }

    revalidatePath("/dashboard/configuration");
    return {
      success: true,
      message:
        result.message ||
        (enabled ? messages.agentLogsEnabled : messages.agentLogsDisabled),
      data: result.data,
    };
  } catch (error) {
    console.error("Error en updateAgentLogsEnabledAction:", error);
    return {
      success: false,
      message: messages.agentLogsChangeError,
    };
  }
}

// ── Conexiones de proveedor: las mutaciones revalidan ambas rutas ──

function revalidarRutasProveedores() {
  revalidatePath("/dashboard/configuration");
  revalidatePath("/dashboard/providers");
}

export async function getProviderConnectionsAction(): Promise<FormConfigState> {
  const t = await getServerDictionary();
  try {
    const result = await getProviderConnections();
    if (!result.success || !result.data) {
      return {
        success: false,
        message: result.message || t.forms.config.connectionsFetchError,
        data: { connections: [], orphanModels: [] },
      };
    }
    return {
      success: true,
      message: t.forms.config.connectionsFetched,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en getProviderConnectionsAction:", error);
    return {
      success: false,
      message: t.forms.config.connectionsFetchError,
      data: { connections: [], orphanModels: [] },
    };
  }
}

export async function discoverModelsAction(
  prevState: FormConfigState,
  payload: DiscoverModelsInput,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  void prevState;
  try {
    const result = await discoverModels(payload);
    if (!result.success || !result.data) {
      // El mensaje del backend (401/timeout/URL inválida…) llega tal cual: es accionable.
      return {
        success: false,
        message: result.message || t.forms.config.discoverError,
        data: null,
      };
    }
    return {
      success: true,
      message: result.message || t.forms.config.modelsDiscovered,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en discoverModelsAction:", error);
    return { success: false, message: t.forms.config.discoverError, data: null };
  }
}

export async function createProviderConnectionAction(
  prevState: FormConfigState,
  payload: ProviderConnectionInput,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const messages = t.forms.config;
  void prevState;
  try {
    if (!payload.name?.trim() || !payload.provider) {
      return { success: false, message: messages.connectionRequired };
    }
    const result = await createProviderConnection(payload);
    if (!result.success) {
      return { success: false, message: result.message || messages.connectionSaveError };
    }
    revalidarRutasProveedores();
    return {
      success: true,
      message: messages.connectionSaved,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en createProviderConnectionAction:", error);
    return { success: false, message: messages.connectionSaveError };
  }
}

export async function updateProviderConnectionAction(
  prevState: FormConfigState,
  payload: { id: string } & ProviderConnectionUpdateInput,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const messages = t.forms.config;
  void prevState;
  try {
    const { id, ...input } = payload;
    if (!id) {
      return { success: false, message: messages.connectionRequired };
    }
    const result = await updateProviderConnection(id, input);
    if (!result.success) {
      return { success: false, message: result.message || messages.connectionUpdateError };
    }
    revalidarRutasProveedores();
    return {
      success: true,
      message: messages.connectionUpdated,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en updateProviderConnectionAction:", error);
    return { success: false, message: messages.connectionUpdateError };
  }
}

export async function deleteProviderConnectionAction(
  id: string,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  try {
    const result = await deleteProviderConnection(id);
    if (!result.success) {
      return { success: false, message: result.message || t.forms.config.connectionDeleteError };
    }
    revalidarRutasProveedores();
    return {
      success: true,
      message: t.forms.config.connectionDeleted,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en deleteProviderConnectionAction:", error);
    return { success: false, message: t.forms.config.connectionDeleteError };
  }
}

export async function addConnectionModelsAction(
  prevState: FormConfigState,
  payload: { id: string; models: ConnectionModelInput[] },
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const messages = t.forms.config;
  void prevState;
  try {
    if (!payload.id || !payload.models?.length) {
      return { success: false, message: messages.modelsRequired };
    }
    const result = await addConnectionModels(payload.id, payload.models);
    if (!result.success) {
      return { success: false, message: result.message || messages.modelsAddError };
    }
    revalidarRutasProveedores();
    return {
      success: true,
      message: messages.modelsAdded,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en addConnectionModelsAction:", error);
    return { success: false, message: messages.modelsAddError };
  }
}

export async function updateModelProviderPartialAction(
  prevState: FormConfigState,
  payload: { id: string } & ModelProviderPatchInput,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  const messages = t.forms.config;
  void prevState;
  try {
    const { id, ...input } = payload;
    if (!id) {
      return { success: false, message: messages.modelRequired };
    }
    const result = await updateModelProviderPartial(id, input);
    if (!result.success) {
      return { success: false, message: result.message || messages.modelUpdateError };
    }
    revalidarRutasProveedores();
    return {
      success: true,
      message: messages.modelUpdated,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en updateModelProviderPartialAction:", error);
    return { success: false, message: messages.modelUpdateError };
  }
}

export async function deleteModelProviderByIdAction(
  id: string,
): Promise<FormConfigState> {
  const t = await getServerDictionary();
  try {
    const result = await deleteModelProviderById(id);
    if (!result.success) {
      return { success: false, message: result.message || t.forms.config.modelDeleteError };
    }
    revalidarRutasProveedores();
    return {
      success: true,
      message: t.forms.config.modelDeleted,
      data: result.data,
    };
  } catch (error) {
    console.error("Error en deleteModelProviderByIdAction:", error);
    return { success: false, message: t.forms.config.modelDeleteError };
  }
}
