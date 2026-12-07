import { buildSystemPrompt } from "../Model";
import { SERIAL_PORT_PROMPT } from "./Promt";
import { SERIAL_PORT_TOOLS } from "./Tool";
import { createSpecialistAgent } from "../ai/specialists";

export async function createSerialPortAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  return createSpecialistAgent(
    {
      name: "serial_specialist",
      description:
        "Equipos reales accesibles por puerto serie (RS-232/USB-serial): comandos uno a uno sobre la consola del dispositivo.",
      instructions: await buildSystemPrompt(SERIAL_PORT_PROMPT, {
        conHerramientasTerminal: true,
      }),
      tools: SERIAL_PORT_TOOLS,
    },
    modelProviderId,
    role,
  );
}
