import { buildSystemPrompt } from "../Model";
import { SSH_PROMPT } from "./Promt";
import { SSH_TOOLS } from "./Tool";
import { createSpecialistAgent } from "../ai/specialists";

export async function createSshAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  return createSpecialistAgent(
    {
      name: "ssh_specialist",
      description:
        "Equipos reales accesibles por SSH: ejecutar comandos de configuración o diagnóstico sobre la consola abierta del dispositivo.",
      instructions: await buildSystemPrompt(SSH_PROMPT, {
        conHerramientasTerminal: true,
      }),
      tools: SSH_TOOLS,
    },
    modelProviderId,
    role,
  );
}
