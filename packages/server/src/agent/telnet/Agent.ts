import { buildSystemPrompt } from "../Model";
import { TELNET_PROMPT } from "./Promt";
import { TELNET_TOOLS } from "./Tool";
import { createSpecialistAgent } from "../ai/specialists";

export async function createTelnetAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  return createSpecialistAgent(
    {
      name: "telnet_specialist",
      description:
        "Equipos reales accesibles por Telnet (legacy): ejecutar comandos sobre la consola del dispositivo.",
      instructions: await buildSystemPrompt(TELNET_PROMPT, {
        conHerramientasTerminal: true,
      }),
      tools: TELNET_TOOLS,
    },
    modelProviderId,
    role,
  );
}
