import { buildSystemPrompt } from "../Model";
import { GNS3_PROMPT } from "./Promt";
import { GNS3_TOOLS_ADMIN } from "./Tool";
import { createSpecialistAgent } from "../ai/specialists";
import { requestContext } from "@/utils/RequestContext";

interface Gns3TargetContext {
  name?: string | null;
  host?: string | null;
  typeDevice?: string | null;
}

function buildGns3ContextBlocks(connection?: Gns3TargetContext | null): string {
  const blocks: string[] = [];

  if (connection) {
    blocks.push(
      [
        "## Servidor GNS3 objetivo",
        `- Nombre: ${connection.name ?? "(sin nombre)"}`,
        `- Host: ${connection.host ?? "(host no configurado)"}`,
        `- Tipo: ${connection.typeDevice ?? "GNS3"}`,
        "- Las herramientas resuelven la URL y las credenciales de este servidor automáticamente: no pidas usuario ni contraseña.",
      ].join("\n"),
    );
  }

  const active =
    (requestContext.getStore() as { gns3ProjectId?: string | null } | undefined)
      ?.gns3ProjectId ?? null;
  if (active) {
    blocks.push(
      [
        "## Proyecto GNS3 activo",
        `Proyecto activo persistido: ${active}. Úsalo por defecto en 'getGns3Project', 'listGns3Nodes', 'listGns3Links', 'createGns3Node', 'connectGns3Nodes', 'controlGns3NodePower', 'sendGns3ConsoleCommands' y 'openGns3Console' sin volver a preguntar por el 'projectId'.`,
      ].join("\n"),
    );
  }

  return blocks.join("\n\n");
}

export async function createGns3Agent(
  modelProviderId?: string,
  role: string = "ADMIN",
  connection?: Gns3TargetContext | null,
) {
  const systemPrompt = await buildSystemPrompt(GNS3_PROMPT, {
    conHerramientasTerminal: true,
  });
  const contextBlocks = buildGns3ContextBlocks(connection);

  return createSpecialistAgent(
    {
      name: "gns3_specialist",
      description:
        "Laboratorios GNS3: proyectos, nodos, enlaces, snapshots, plantillas, capturas, consola de nodos y exportación/importación de proyectos.",
      instructions: contextBlocks
        ? `${systemPrompt}\n\n${contextBlocks}`
        : systemPrompt,
      tools: GNS3_TOOLS_ADMIN,
    },
    modelProviderId,
    role,
  );
}
