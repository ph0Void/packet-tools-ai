import { buildSystemPrompt } from "../Model";
import { createSpecialistAgent } from "../ai/specialists";
import { LABS_PROMPT } from "./Promt";
import { LABS_TOOLS } from "./Tool";

export async function createLabsAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  const systemPrompt = await buildSystemPrompt(LABS_PROMPT, {
    conHerramientasTerminal: true,
  });

  return createSpecialistAgent(
    {
      name: "lab_specialist",
      description:
        "Conexiones EVE-NG y PNetLab guardadas en el módulo de Conexiones y laboratorios Containerlab file-based (.clab.yml sobre Linux local, WSL2 o SSH): laboratorios, nodos, energía, consolas, configuraciones, snapshots, YAML, despliegue y enlaces.",
      instructions: systemPrompt,
      tools: LABS_TOOLS,
    },
    modelProviderId,
    role,
  );
}
