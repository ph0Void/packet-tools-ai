import { buildSystemPrompt } from "../Model";
import { SYSTEM_ADMIN_PROMPT } from "./Promt";
import {
  SYSTEM_ADMIN_TOOLS_ADMIN,
  SYSTEM_ADMIN_TOOLS_STAFF,
} from "./Tool";
import { SKILL_TOOLS, SKILL_TOOLS_STAFF } from "../skills/tools";
import { createSpecialistAgent } from "../ai/specialists";

export async function createSystemAdminAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  const isAdmin = role === "ADMIN";
  const tools = [
    ...(isAdmin ? SYSTEM_ADMIN_TOOLS_ADMIN : SYSTEM_ADMIN_TOOLS_STAFF),
    ...(isAdmin ? SKILL_TOOLS : SKILL_TOOLS_STAFF),
  ];

  return createSpecialistAgent(
    {
      name: "system_admin_specialist",
      description:
        "Administración de la propia plataforma: skills (crear, editar, listar y eliminar playbooks), tareas programadas (cronjobs), conexiones/dispositivos, servidores MCP, proveedores de modelos (LLM/embeddings), configuración global y contadores del sistema.",
      instructions: await buildSystemPrompt(SYSTEM_ADMIN_PROMPT),
      tools,
    },
    modelProviderId,
    role,
  );
}
