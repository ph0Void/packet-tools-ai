import { buildSystemPrompt } from "../Model";
import { generateNetworkReportTool } from "../ciscoPacketTracer/Tool";
import { searchKnowledgeBaseTool } from "../knowledge/Tool";
import { REPORT_PROMT } from "./Promt";
import { reportCreateDocumentTool } from "./Tool";
import { createSpecialistAgent } from "../ai/specialists";

export const REPORT_AGENT_TOOLS = [
  reportCreateDocumentTool,
  searchKnowledgeBaseTool,
  generateNetworkReportTool,
];

export async function createReportAgent(
  modelProviderId?: string,
  role: string = "ADMIN",
) {
  return createSpecialistAgent(
    {
      name: "report_specialist",
      description:
        "Informes descargables (PDF/DOCX): redacta el documento en Markdown, investiga la red antes de escribirlo y lo entrega como tarjeta en el chat.",
      instructions: await buildSystemPrompt(REPORT_PROMT),
      tools: REPORT_AGENT_TOOLS,
      withApproval: false,
    },
    modelProviderId,
    role,
  );
}

export const reportAgent = () => createReportAgent();
