import { tool } from "@/agent/tools/defineTool";
import { z } from "zod";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { equiposPermitidos } from "@/agent/security/TurnScope";
import {
  listDeviceProvidersTool,
  testDeviceProviderConnectionTool,
} from "@/agent/connections/Tool";

// Descubrimiento filtrado por el alcance del turno: en una automatización agéntica con
// equipos, el agente solo puede VER los equipos del job (fail-closed). Así no descubre un
// providerId ajeno y luego choca contra la allowlist al conectar.
function filtroPermitidos(): { id: { in: string[] } } | Record<string, never> {
  const permitidos = equiposPermitidos();
  return permitidos ? { id: { in: permitidos } } : {};
}

const findByNameConnectionTool = tool(
  async ({ name }) => {
    try {
      const providers = await prismaClient.deviceProviders.findMany({
        where: {
          ...filtroPermitidos(),
          name: {
            contains: name,
          },

        },
        select: {
          id: true,
          name: true,
          typeDevice: true,
          protocol: true,
          host: true,
          port: true,
          serialPort: true,
          status: true,
        },
      });
      return JSON.stringify({ success: true, providers });
    } catch (error: any) {
      throw new Error(
        `Error listando los dispositivos proveedores: ${error?.message ?? "desconocido"}`,
      );
    }
  },
  {
    name: "findDeviceByName",
    description:
      "Find registered provider devices by name substring; returns the same fields as listDeviceProviders.",
    schema: z.object({
      name: z.string().describe("Device name to look up"),
    }),
  }
);

// Los especialistas de protocolo solo descubren/prueban conexiones: crear, editar o
// borrar queda en el supervisor y en system_admin_specialist. Así no ampliamos la
// superficie destructiva ni el coste de esquemas de cada especialista.
export const CONNECTION_TOOLS = [
  listDeviceProvidersTool,
  findByNameConnectionTool,
  testDeviceProviderConnectionTool,
];
