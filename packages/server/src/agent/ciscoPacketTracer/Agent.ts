import { buildSystemPrompt } from "../Model";
import { CISCO_PACKET_TRACER_TOOLS_ADMIN, CISCO_TOOLS_USER } from "./Tool";
import { CISCO_PACKET_TRACER_PROMPT } from "./Promt";
import { createSpecialistAgent } from "../ai/specialists";

export async function createCiscoPacketTracerAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  const tools =
    role === "ADMIN" || role === "STAFF"
      ? CISCO_PACKET_TRACER_TOOLS_ADMIN
      : CISCO_TOOLS_USER;

  return createSpecialistAgent(
    {
      name: "packet_tracer_specialist",
      description:
        "Topologías y dispositivos en Cisco Packet Tracer: crear/editar redes, añadir módulos, enlaces, configurar IP de PC e IOS, simular PDUs y diagnosticar conectividad.",
      instructions: await buildSystemPrompt(CISCO_PACKET_TRACER_PROMPT),
      tools,
      readCache: true,
    },
    modelProviderId,
    role,
  );
}
