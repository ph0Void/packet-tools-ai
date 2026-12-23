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
      // `ingest_document_to_chroma` es mutating y debe pasar por la puerta de rol/HITL
      // de withApproval; las tools readonly (búsqueda/web/fetch) siguen ejecutándose directas.
      withApproval: true,
    },
    modelProviderId,
    role,
  );
}

export const knowledgeBaseAgent = () => createKnowledgeAgent();
