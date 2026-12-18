"use server";

import { revalidatePath } from "next/cache";
import { getServerDictionary } from "@/i18n/server";
import { interp } from "@/i18n/interp";
import type { FormState } from "@/types/actions";
import {
  createMcpServer,
  createMcpServerFromJson,
  deleteMcpServer,
  getMcpServer,
  getMcpServers,
  importMcp,
  previewMcp,
  setMcpToolEnabled,
  syncMcpServer,
  testMcpServer,
  updateMcpServer,
  type McpServer,
  type McpServerInput,
  type McpTool,
  type McpTransport,
  type PreviewResultado,
  type ResultadoImportacion,
  type ResultadoPrueba,
  type ResultadoSync,
} from "@/service/McpService";

export type FormMcpState<T = McpServer[]> = FormState<T>;

const RUTA_MCP = "/dashboard/mcp";

const TRANSPORTES: readonly McpTransport[] = ["STDIO", "HTTP", "SSE"];

/** Valor con el que el backend marca un secreto ya guardado: nunca se reenvía. */
const CONFIGURADO = "[configured]";

function esBooleano(valor: FormDataEntryValue | null): boolean {
  return String(valor ?? "") === "true";
}

function esUrlHttp(valor: string): boolean {
  try {
    const url = new URL(valor);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Claves repetidas que el formulario marca para borrar de un mapa guardado. */
function leerClaves(formData: FormData, campo: string): string[] {
  return formData
    .getAll(campo)
    .map((v) => String(v).trim())
    .filter((clave) => clave.length > 0);
}

/**
 * Reconstruye un mapa K/V desde los inputs repetidos del formulario.
 * Una fila sin valor nuevo (vacía o con "[configured]") se omite a propósito:
 * el backend fusiona el mapa y conserva el secreto actual en vez de borrarlo.
 */
function leerPares(
  formData: FormData,
  campoClave: string,
  campoValor: string,
): Record<string, string> | undefined {
  const claves = formData.getAll(campoClave).map((v) => String(v).trim());
  const valores = formData.getAll(campoValor).map((v) => String(v));
  const resultado: Record<string, string> = {};
  claves.forEach((clave, indice) => {
    const valor = valores[indice] ?? "";
    if (clave && valor.trim() && valor !== CONFIGURADO) {
      resultado[clave] = valor;
    }
  });
  return Object.keys(resultado).length > 0 ? resultado : undefined;
}

export async function getMcpServersAction(): Promise<FormMcpState> {
  const t = await getServerDictionary();
  const result = await getMcpServers();

  if (!result.success) {
    return {
      success: false,
      message: result.message || t.mcp.messages.fetchError,
      data: [],
    };
  }

  return { success: true, message: result.message, data: result.data ?? [] };
}

export async function getMcpServerAction(
  id: string,
): Promise<FormMcpState<McpServer>> {
  const t = await getServerDictionary();
  const result = await getMcpServer(id);

  if (!result.success || !result.data) {
    return {
      success: false,
      message: result.message || t.mcp.messages.fetchOneError,
    };
  }

  return { success: true, message: result.message, data: result.data };
}

export async function saveMcpAction(
  prevState: FormMcpState<McpServer>,
  formData: FormData,
): Promise<FormMcpState<McpServer>> {
  const t = await getServerDictionary();
  const messages = t.mcp.messages;

  try {
    const id = String(formData.get("id") ?? "").trim();
    const name = String(formData.get("name") ?? "").trim();
    const description = String(formData.get("description") ?? "").trim();
    const transportCrudo = String(formData.get("transport") ?? "")
      .trim()
      .toUpperCase();
    const transport = TRANSPORTES.find((item) => item === transportCrudo);
    const url = String(formData.get("url") ?? "").trim();
    const command = String(formData.get("command") ?? "").trim();
    const args = String(formData.get("args") ?? "")
      .split(/\r?\n/)
      .map((linea) => linea.trim())
      .filter((linea) => linea.length > 0);

    if (!name) {
      return { success: false, message: messages.nameRequired };
    }
    if (!transport) {
      return { success: false, message: messages.transportInvalid };
    }

    // En edición, una `url`/`command` no tocada se OMITE del payload: la
    // guardada puede venir enmascarada (`https://[configured]@…`) y reenviarla
    // tal cual rompería la conexión; omitirla la conserva en el backend.
    const conservarUrl = Boolean(id) && !esBooleano(formData.get("urlEditada"));
    const conservarCommand =
      Boolean(id) && !esBooleano(formData.get("commandEditada"));

    if (transport === "STDIO" && !conservarCommand && !command) {
      return { success: false, message: messages.commandRequired };
    }
    if (transport !== "STDIO" && !conservarUrl && !url) {
      return { success: false, message: messages.urlRequired };
    }
    if (transport !== "STDIO" && !conservarUrl && !esUrlHttp(url)) {
      return { success: false, message: messages.urlInvalid };
    }

    const limpiarEnv = esBooleano(formData.get("limpiarEnv"));
    const limpiarHeaders = esBooleano(formData.get("limpiarHeaders"));
    const removeEnvKeys = leerClaves(formData, "removeEnvKeys");
    const removeHeaderKeys = leerClaves(formData, "removeHeaderKeys");

    const input: McpServerInput =
      transport === "STDIO"
        ? {
            name,
            description: description || null,
            transport,
            ...(conservarCommand ? {} : { command }),
            args,
            // `null` borra el mapa entero; si no, el mapa se fusiona y las
            // filas retiradas viajan como claves a eliminar.
            ...(limpiarEnv
              ? { env: null }
              : {
                  env: leerPares(formData, "envKey", "envValue"),
                  ...(removeEnvKeys.length > 0 ? { removeEnvKeys } : {}),
                }),
            autoLoad: esBooleano(formData.get("autoLoad")),
            autoApprove: esBooleano(formData.get("autoApprove")),
            enabled: esBooleano(formData.get("enabled")),
          }
        : {
            name,
            description: description || null,
            transport,
            ...(conservarUrl ? {} : { url }),
            ...(limpiarHeaders
              ? { headers: null }
              : {
                  headers: leerPares(formData, "headersKey", "headersValue"),
                  ...(removeHeaderKeys.length > 0 ? { removeHeaderKeys } : {}),
                }),
            autoLoad: esBooleano(formData.get("autoLoad")),
            autoApprove: esBooleano(formData.get("autoApprove")),
            enabled: esBooleano(formData.get("enabled")),
          };

    const result = id
      ? await updateMcpServer(id, input)
      : await createMcpServer(input);

    if (!result.success || !result.data) {
      return {
        success: false,
        message:
          result.message ||
          (id ? messages.updateFailed : messages.createFailed),
      };
    }

    revalidatePath(RUTA_MCP);
    return {
      success: true,
      message: interp(id ? messages.updated : messages.created, {
        slug: result.data.slug,
      }),
      data: result.data,
    };
  } catch (error) {
    console.error("Error en saveMcpAction:", error);
    return {
      success: false,
      message: String(formData.get("id") ?? "").trim()
        ? messages.updateError
        : messages.createError,
    };
  }
}

export async function importMcpAction(
  prevState: FormMcpState<ResultadoImportacion>,
  formData: FormData,
): Promise<FormMcpState<ResultadoImportacion>> {
  const t = await getServerDictionary();
  const json = String(formData.get("json") ?? "");

  if (!json.trim()) {
    return { success: false, message: t.mcp.messages.jsonRequired };
  }

  const result = await importMcp(json);

  if (!result.success || !result.data) {
    return {
      success: false,
      message: result.message || t.mcp.json.importFailed,
    };
  }

  revalidatePath(RUTA_MCP);
  return {
    success: true,
    message: interp(t.mcp.json.importOk, {
      created: result.data.creados,
      conflicts: result.data.conflictos.length,
      errors: result.data.errores.length,
    }),
    data: result.data,
  };
}

export async function previewMcpAction(
  json: string,
): Promise<FormMcpState<PreviewResultado>> {
  const t = await getServerDictionary();

  if (!json.trim()) {
    return { success: false, message: t.mcp.messages.jsonRequired };
  }

  const result = await previewMcp(json);

  // Con el JSON vacío de servidores el backend responde 400 pero con
  // `data: { servidores: [], errores }`: se conserva para mostrar los errores.
  if (!result.data) {
    return {
      success: false,
      message: result.message || t.mcp.json.previewFailed,
    };
  }

  return {
    success: result.success,
    message: result.message || t.mcp.json.previewFailed,
    data: result.data,
  };
}

/**
 * Crea UN servidor desde el JSON pegado. `POST /api/mcp` rechaza (400) un
 * JSON de varios servidores y remite a `/import`, así que el lote no pasa
 * por aquí: la pestaña JSON decide según la vista previa.
 */
export async function createMcpFromJsonAction(
  json: string,
): Promise<FormMcpState<McpServer>> {
  const t = await getServerDictionary();

  if (!json.trim()) {
    return { success: false, message: t.mcp.messages.jsonRequired };
  }

  const result = await createMcpServerFromJson(json);

  if (!result.success || !result.data) {
    return {
      success: false,
      message: result.message || t.mcp.messages.createFailed,
    };
  }

  revalidatePath(RUTA_MCP);
  return {
    success: true,
    message: interp(t.mcp.messages.created, { slug: result.data.slug }),
    data: result.data,
  };
}

export async function testMcpAction(
  id: string,
): Promise<FormMcpState<ResultadoPrueba>> {
  const t = await getServerDictionary();
  const result = await testMcpServer(id);

  if (!result.success || !result.data) {
    return {
      success: false,
      message: result.message || t.mcp.toasts.testFailed,
    };
  }

  revalidatePath(RUTA_MCP);
  return {
    success: result.data.ok,
    message: result.data.message || t.mcp.toasts.testFailed,
    data: result.data,
  };
}

export async function syncMcpAction(
  id: string,
): Promise<FormMcpState<ResultadoSync>> {
  const t = await getServerDictionary();
  const result = await syncMcpServer(id);

  if (!result.success || !result.data) {
    return {
      success: false,
      message: result.message || t.mcp.toasts.syncFailed,
    };
  }

  revalidatePath(RUTA_MCP);
  return {
    success: true,
    message: result.message || t.mcp.toasts.syncOk.replace("{count}", String(result.data.tools)),
    data: result.data,
  };
}

export async function deleteMcpAction(
  id: string,
): Promise<FormMcpState> {
  const t = await getServerDictionary();
  const result = await deleteMcpServer(id);

  if (!result.success) {
    return {
      success: false,
      message: result.message || t.mcp.messages.deleteFailed,
    };
  }

  revalidatePath(RUTA_MCP);
  return {
    success: true,
    message: result.message || t.mcp.messages.deleted,
  };
}

export async function setMcpToolEnabledAction(
  toolId: string,
  enabled: boolean,
): Promise<FormMcpState<McpTool>> {
  const t = await getServerDictionary();
  const result = await setMcpToolEnabled(toolId, enabled);

  if (!result.success) {
    return {
      success: false,
      message: result.message || t.mcp.messages.toolToggleFailed,
    };
  }

  revalidatePath(RUTA_MCP);
  return {
    success: true,
    message: enabled ? t.mcp.messages.toolEnabled : t.mcp.messages.toolDisabled,
    data: result.data ?? undefined,
  };
}
