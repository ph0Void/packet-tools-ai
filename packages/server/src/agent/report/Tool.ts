import { tool } from "@/agent/tools/defineTool";
import z from "zod";
import {
  markdownToBlocks,
  renderReport,
  ReportLimitError,
  ReportRenderError,
  ReportValidationError,
  type ReportSpec,
} from "@/report";
import { envConfig } from "@/config/EnvConfig";
import { crearInforme, ReportDemasiadoGrandeError } from "@/service/ReportService";
import { requestContext } from "@/utils/RequestContext";
import { Logger } from "@/utils/Logger";

const MS_POR_DIA = 24 * 60 * 60 * 1000;

function fallo(error: string): string {
  return JSON.stringify({ success: false, error });
}

/**
 * Convierte el Markdown del especialista en un informe real (PDF/DOCX), lo guarda en disco
 * vía `ReportService` y emite `report_ready` para que el turno pinte la tarjeta y persista
 * el segmento. Una sola llamada por informe: el agente no parte el documento en trozos.
 */
export const reportCreateDocumentTool = tool(
  async ({ title, format, markdown, subtitle, author, organization, date, filename }) => {
    const ctx = requestContext.getStore();
    if (!ctx) {
      return fallo("No hay contexto de turno: no se puede generar el informe.");
    }
    if (ctx.role !== "ADMIN" && ctx.role !== "STAFF") {
      return fallo(
        `[BLOQUEADO_ROL] Generar informes está reservado a ADMIN y STAFF (rol actual: ${ctx.role}).`,
      );
    }

    try {
      const bloques = markdownToBlocks(markdown);
      if (bloques.length === 0) {
        return fallo(
          "El Markdown no produjo contenido utilizable: escribe títulos, párrafos, listas, tablas o bloques de código antes de crear el informe.",
        );
      }

      const spec: ReportSpec = {
        specVersion: "1",
        meta: {
          title,
          ...(subtitle ? { subtitle } : {}),
          ...(author ? { author } : {}),
          ...(organization ? { organization } : {}),
          ...(date ? { date } : {}),
        },
        blocks: bloques,
      };

      const render = await renderReport(spec, { format });

      // `filename` es la pista de nombre de descarga; el título del documento sigue siendo `title`.
      const titulo = (filename ?? title).slice(0, 160);
      const informe = await crearInforme({
        userId: ctx.id,
        chatId: ctx.approvalChannel?.chatId ?? null,
        title: titulo,
        format: format.toUpperCase(),
        buffer: render.buffer,
        expiresAt: new Date(Date.now() + envConfig.REPORT_RETENTION_DAYS * MS_POR_DIA),
      });

      ctx.approvalChannel?.emit("report_ready", {
        reportId: informe.id,
        title: informe.title,
        format: informe.format,
        sizeBytes: informe.sizeBytes,
        chatId: informe.chatId,
      });

      return JSON.stringify({
        success: true,
        reportId: informe.id,
        title: informe.title,
        format: informe.format,
        sizeBytes: informe.sizeBytes,
        downloadUrl: `/api/reports/${informe.id}/download`,
        instruction:
          "Responde en 1-2 frases confirmando que la tarjeta del informe está lista y qué contiene. No repitas el documento ni pegues el Markdown.",
      });
    } catch (error) {
      if (error instanceof ReportDemasiadoGrandeError) {
        return fallo(
          `El informe generado ocupa ${error.sizeBytes} bytes y el máximo es de ${error.limite} bytes. Reduce el contenido o divídelo en varios informes.`,
        );
      }
      if (error instanceof ReportLimitError) {
        return fallo(
          `El informe excede un límite del motor (${error.code}: ${error.details.actual} > ${error.details.limit}). Acorta el texto, las tablas o la lista de elementos.`,
        );
      }
      if (error instanceof ReportValidationError) {
        return fallo(`El contenido no forma un informe válido: ${error.message}`);
      }
      if (error instanceof ReportRenderError) {
        return fallo(`No se pudo renderizar el informe (${error.code}): ${error.message}`);
      }

      const detalle = error instanceof Error ? error.message : String(error);
      Logger.error({
        message: "[report_create_document] Error generando el informe",
        data: detalle,
      });
      return fallo(`No se pudo generar el informe: ${detalle}`);
    }
  },
  {
    name: "report_create_document",
    description:
      "Create one downloadable report (PDF or DOCX) from Markdown and show it to the user as a card in the chat. Write the full document in a single call: headings, paragraphs, lists, pipe tables and fenced code blocks are converted to report blocks. Call it once per report and then answer the user briefly.",
    schema: z.object({
      title: z.string().min(1).max(160).describe("Document title"),
      format: z
        .enum(["pdf", "docx"])
        .optional()
        .default("pdf")
        .describe("Output format: pdf (default) or docx"),
      markdown: z
        .string()
        .min(1)
        .max(200_000)
        .describe("Full document body in Markdown"),
      subtitle: z.string().max(500).optional().describe("Optional subtitle"),
      author: z.string().max(500).optional().describe("Optional author"),
      organization: z.string().max(500).optional().describe("Optional organization"),
      date: z.string().max(100).optional().describe("Optional date shown in the cover"),
      filename: z
        .string()
        .max(160)
        .optional()
        .describe("Optional download file name; defaults to the title"),
    }),
  },
);
