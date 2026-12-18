import { prismaClient } from "@/prisma/lib/PrismaClient";
import { requestContext } from "@/utils/RequestContext";

/**
 * Helpers compartidos entre el especialista de sistema y las tools de conexión.
 * Viven aquí (y no en `Tool.ts`) para que `agent/connections/Tool.ts` pueda usarlos sin
 * importar el catálogo completo de administración y provocar un ciclo de imports.
 */

export class AdminError extends Error {}

// Única fuente de verdad para los Zod del sistema de administración: tenía DOS listas
// cerradas (listDeviceProviders y createDeviceProvider) que se quedaron sin JUNIPER y sin
// las cinco marcas nuevas, así que el agente no podía registrar un FortiGate ni un H3C.
export const TIPOS_DE_DISPOSITIVO = [
  "PACKET_TRACER",
  "GNS3",
  "EVE_NG",
  "PNETLAB",
  "CONTAINERLAB",
  "CISCO",
  "HUAWEI",
  "JUNIPER",
  "ARUBA",
  "MIKROTIK",
  "FORTIGATE",
  "H3C",
  "PALO_ALTO",
  "ARISTA",
  "VYOS",
  "GENERIC",
] as const;

export const PROTOCOLOS_DE_CONEXION = ["SSH", "TELNET", "SERIAL", "SIMULATION"] as const;

export interface AdminTurn {
  id: string;
  username: string;
  role: string;
  approvalChannel?: {
    emit?: (event: string, data: unknown) => void;
    chatId?: string;
  };
}

export function turno(): AdminTurn | null {
  return (requestContext.getStore() as AdminTurn | undefined) ?? null;
}

export function exigeAdmin(operacion: string): AdminTurn {
  const ctx = turno();
  if (!ctx) throw new AdminError(`No hay contexto de turno para ${operacion}.`);
  if (ctx.role !== "ADMIN") {
    throw new AdminError(
      `Operación '${operacion}' reservada al rol ADMIN (rol actual: ${ctx.role}).`,
    );
  }
  return ctx;
}

export function exigeStaff(operacion: string): AdminTurn {
  const ctx = turno();
  if (!ctx) throw new AdminError(`No hay contexto de turno para ${operacion}.`);
  if (ctx.role !== "ADMIN" && ctx.role !== "STAFF") {
    throw new AdminError(
      `Operación '${operacion}' requiere rol ADMIN o STAFF (rol actual: ${ctx.role}).`,
    );
  }
  return ctx;
}

export async function auditar(params: {
  accion: string;
  objetivo: string;
  resultado: "ok" | "error";
  detalle?: unknown;
}): Promise<void> {
  const ctx = turno();
  const detalle =
    params.detalle === undefined
      ? ""
      : `\n${JSON.stringify(params.detalle, null, 2)}`;
  try {
    await prismaClient.log.create({
      data: {
        level: "ADMIN_ACTION",
        title: `${params.accion} → ${params.objetivo}`,
        content:
          `actor=${ctx?.username ?? "system"} (${ctx?.role ?? "?"}) ` +
          `resultado=${params.resultado}${detalle}`,
        userId: ctx?.id ?? null,
      },
    });
  } catch {
    // La auditoría no puede tumbar la operación: mismo fail-soft que skills.
  }
  // El emit del turno vive en `approvalChannel` (ver RequestContext), no en la raíz del
  // contexto: leerlo de aquí hacía que el evento `admin_action` nunca llegara al chat.
  ctx?.approvalChannel?.emit?.("admin_action", {
    action: params.accion,
    target: params.objetivo,
    result: params.resultado,
  });
}

export function responder<T>(fn: () => Promise<T>): Promise<string> {
  return (async () => {
    try {
      return JSON.stringify(await fn());
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Error inesperado";
      if (error instanceof AdminError) {
        return JSON.stringify({ success: false, error: message });
      }
      throw error;
    }
  })();
}
