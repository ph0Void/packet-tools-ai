import {
  numeroAprobaciones,
  urlModoAutonomo,
} from "@/component/chat/modoAutonomo";
import { backendUrl } from "@/service/client/BackendUrl";

interface EnvelopeModoAutonomo {
  success?: boolean;
  message?: string;
  enabled?: unknown;
  data?: { enabled?: unknown; approved?: unknown } | null;
}

function apiBase(): string {
  return backendUrl();
}

function habilitadoDe(json: EnvelopeModoAutonomo | null): boolean | null {
  const raw = json?.data?.enabled ?? json?.enabled;
  return typeof raw === "boolean" ? raw : null;
}

/**
 * El modo autónomo va directo al backend (como el SSE y las decisiones HITL):
 * el rewrite de Next podría almacenar en caché una respuesta que debe ser inmediata.
 */
export async function consultarModoAutonomo(
  chatId: string,
): Promise<boolean | null> {
  try {
    const res = await fetch(urlModoAutonomo(apiBase(), chatId), {
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as EnvelopeModoAutonomo | null;
    if (json?.success === false) return null;
    return habilitadoDe(json);
  } catch {
    return null;
  }
}

export async function cambiarModoAutonomo(
  chatId: string,
  enabled: boolean,
): Promise<{
  ok: boolean;
  enabled: boolean | null;
  approved: number;
  message: string;
}> {
  try {
    const res = await fetch(urlModoAutonomo(apiBase(), chatId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ enabled }),
    });
    const json = (await res.json().catch(() => null)) as EnvelopeModoAutonomo | null;
    if (!res.ok || json?.success === false) {
      return {
        ok: false,
        enabled: null,
        approved: 0,
        message: json?.message ?? "",
      };
    }
    return {
      ok: true,
      enabled: habilitadoDe(json),
      approved: numeroAprobaciones(json?.data?.approved),
      message: json?.message ?? "",
    };
  } catch {
    return { ok: false, enabled: null, approved: 0, message: "" };
  }
}
