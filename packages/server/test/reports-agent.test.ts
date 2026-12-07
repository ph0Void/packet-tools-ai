import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { envConfig } from "@/config/EnvConfig";
import { requestContext } from "@/utils/RequestContext";
import { reportCreateDocumentTool } from "@/agent/report/Tool";
import { REPORT_AGENT_TOOLS } from "@/agent/report/Agent";
import { directorioInformes } from "@/service/ReportService";
import { getToolPolicy } from "@/agent/security/ToolPolicy";
import { resolverRutaDeAdjunto } from "@/api/router/adjuntos";
import { createTestUser, ensureTestAdmin } from "./helpers";

const MARKDOWN = `# Informe de red

## Resumen

La red tiene dos routers y un switch.

## Equipos

| Equipo | Rol | IP |
|---|---|---|
| R1 | Borde | 10.0.0.1 |
| R2 | Núcleo | 10.0.0.2 |

## Comandos

\`\`\`
show ip interface brief
\`\`\`
`;

let dirOriginal = "";
let dirTemporal = "";
let adminId = "";
let userId = "";
let chatId = "";
const idsCreados: string[] = [];
let eventos: Array<{ evento: string; data: Record<string, unknown> }> = [];

interface Turno {
  id: string;
  username: string;
  role: string;
}

function turnoDe(usuario: Turno): Turno {
  return usuario;
}

async function ejecutarTool(
  usuario: Turno,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const salida = await requestContext.run(
    {
      ...turnoDe(usuario),
      approvalChannel: {
        chatId,
        emit: (evento: string, data: unknown) => {
          eventos.push({ evento, data: (data ?? {}) as Record<string, unknown> });
        },
      },
    } as never,
    () => reportCreateDocumentTool.invoke(args) as Promise<string>,
  );
  return JSON.parse(String(salida)) as Record<string, unknown>;
}

async function idPorUsuario(username: string): Promise<string> {
  const fila = await prismaClient.user.findUnique({
    where: { username },
    select: { id: true },
  });
  if (!fila) throw new Error(`No existe el usuario ${username}`);
  return fila.id;
}

beforeAll(async () => {
  const admin = await ensureTestAdmin();
  const usuario = await createTestUser("USER");
  dirOriginal = envConfig.REPORTS_DIR;
  dirTemporal = await fs.mkdtemp(path.join(os.tmpdir(), "packet-report-agent-"));
  envConfig.REPORTS_DIR = dirTemporal;
  adminId = await idPorUsuario(admin.username);
  userId = await idPorUsuario(usuario.username);
  const chat = await prismaClient.chat.create({
    data: { userId: adminId, title: "Chat de informes (vitest)" },
  });
  chatId = chat.id;
});

afterAll(async () => {
  await prismaClient.report.deleteMany({ where: { id: { in: idsCreados } } });
  if (chatId) await prismaClient.chat.deleteMany({ where: { id: chatId } });
  envConfig.REPORTS_DIR = dirOriginal;
  await fs.rm(dirTemporal, { recursive: true, force: true });
});

describe("superficie de tools del especialista de informes", () => {
  it("incluye generateNetworkReport y report_create_document", () => {
    const nombres = REPORT_AGENT_TOOLS.map((tool) => tool.name);

    expect(nombres).toContain("report_create_document");
    expect(nombres).toContain("generateNetworkReport");
    expect(nombres).toContain("search_knowledge_base");
    expect(new Set(nombres).size).toBe(nombres.length);
    expect(nombres).toContain(reportCreateDocumentTool.name);
  });

  it("el informe de red es de solo lectura y no exige aprobación", () => {
    const informe = REPORT_AGENT_TOOLS.find(
      (tool) => tool.name === "generateNetworkReport",
    );
    expect(informe).toBeDefined();
    expect(getToolPolicy("generateNetworkReport").access).toBe("readonly");
    expect(getToolPolicy("generateNetworkReport").autoApprove).not.toBe(true);
  });
});

describe("report_create_document", () => {
  it("crea el informe con rol ADMIN y emite report_ready", async () => {
    eventos = [];
    const salida = await ejecutarTool(
      { id: adminId, username: "vitest_suite_admin", role: "ADMIN" },
      { title: "Informe de red", format: "pdf", markdown: MARKDOWN },
    );

    expect(salida.success).toBe(true);
    const reportId = String(salida.reportId);
    idsCreados.push(reportId);
    expect(salida.downloadUrl).toBe(`/api/reports/${reportId}/download`);
    expect(salida.format).toBe("PDF");
    expect(String(salida.instruction)).toContain("No repitas");

    const emitido = eventos.find((e) => e.evento === "report_ready");
    expect(emitido).toBeDefined();
    expect(emitido!.data.reportId).toBe(reportId);
    expect(emitido!.data.chatId).toBe(chatId);
    expect(emitido!.data.format).toBe("PDF");

    const fila = await prismaClient.report.findUnique({ where: { id: reportId } });
    expect(fila).not.toBeNull();
    expect(fila!.userId).toBe(adminId);
    expect(fila!.chatId).toBe(chatId);
    expect(fila!.status).toBe("READY");
    expect(fila!.mimeType).toBe("application/pdf");
    expect(fila!.expiresAt).not.toBeNull();
    const dias = (fila!.expiresAt!.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(Math.round(dias)).toBe(envConfig.REPORT_RETENTION_DAYS);

    const archivo = resolverRutaDeAdjunto(directorioInformes(), fila!.storagePath);
    expect(archivo).not.toBeNull();
    const bytes = await fs.readFile(archivo!);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("con rol USER devuelve [BLOQUEADO_ROL] y no crea nada", async () => {
    eventos = [];
    const antes = await prismaClient.report.count({ where: { userId } });

    const salida = await ejecutarTool(
      { id: userId, username: "test_user", role: "USER" },
      { title: "Informe prohibido", format: "pdf", markdown: MARKDOWN },
    );

    expect(salida.success).toBe(false);
    expect(String(salida.error)).toContain("[BLOQUEADO_ROL]");
    expect(eventos).toHaveLength(0);
    const despues = await prismaClient.report.count({ where: { userId } });
    expect(despues).toBe(antes);
  });

  it("un markdown sin contenido devuelve error controlado", async () => {
    eventos = [];
    const salida = await ejecutarTool(
      { id: adminId, username: "vitest_suite_admin", role: "ADMIN" },
      { title: "Vacío", format: "pdf", markdown: "   \n\n\t  " },
    );

    expect(salida.success).toBe(false);
    expect(String(salida.error)).toContain("no produjo contenido");
    expect(eventos).toHaveLength(0);
  });

  it("un informe por encima de REPORT_MAX_BYTES devuelve success:false", async () => {
    const limiteOriginal = envConfig.REPORT_MAX_BYTES;
    envConfig.REPORT_MAX_BYTES = 64;
    try {
      const antes = await prismaClient.report.count({ where: { userId: adminId } });
      const salida = await ejecutarTool(
        { id: adminId, username: "vitest_suite_admin", role: "ADMIN" },
        { title: "Demasiado grande", format: "pdf", markdown: MARKDOWN },
      );

      expect(salida.success).toBe(false);
      expect(String(salida.error)).toContain("máximo");
      const despues = await prismaClient.report.count({ where: { userId: adminId } });
      expect(despues).toBe(antes);
    } finally {
      envConfig.REPORT_MAX_BYTES = limiteOriginal;
    }
  });

  it("genera DOCX cuando se pide ese formato", async () => {
    eventos = [];
    const salida = await ejecutarTool(
      { id: adminId, username: "vitest_suite_admin", role: "ADMIN" },
      { title: "Informe Word", format: "docx", markdown: MARKDOWN },
    );

    expect(salida.success).toBe(true);
    const reportId = String(salida.reportId);
    idsCreados.push(reportId);
    const fila = await prismaClient.report.findUnique({ where: { id: reportId } });
    expect(fila!.format).toBe("DOCX");
    expect(fila!.mimeType).toContain("wordprocessingml");
    expect(eventos.find((e) => e.evento === "report_ready")?.data.format).toBe("DOCX");
  });
});
