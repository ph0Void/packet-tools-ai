import { buildSystemPrompt } from "../Model";
import { knowledgeBaseTools } from "./Tool";
import { KNOWLEDGE_BASE_PROMT } from "./Promt";
import { createSpecialistAgent } from "../ai/specialists";

export async function createKnowledgeAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  return createSpecialistAgent(
    {
      name: "knowledge_specialist",
      description:
        "Base de conocimiento y documentación: RAG interno, documentos de fabricante y búsqueda en internet cuando la base local no basta.",
      instructions: await buildSystemPrompt(KNOWLEDGE_BASE_PROMT),
      tools: knowledgeBaseTools,
      withApproval: false,
    },
    modelProviderId,
    role,
  );
}

export const knowledgeBaseAgent = () => createKnowledgeAgent();
