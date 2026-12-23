import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildSummary } from "@/agent/ai/approval";
import { redactarEntradaTool } from "@/agent/ai/redact";
import { TOOL_POLICIES } from "@/agent/security/ToolPolicy";
import { HERRAMIENTAS_DE_PACKET_TRACER } from "@/agent/security/TurnScope";
import {
  CISCO_PACKET_TRACER_TOOLS_ADMIN,
  CISCO_TOOLS_USER,
} from "@/agent/ciscoPacketTracer/Tool";
import { SKILL_TOOLS } from "@/agent/skills/tools";
import { invalidateSkillsCache } from "@/agent/skills/loader";
import { requestContext, type RequestUser } from "@/utils/RequestContext";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { createTestUser, removeTestUser } from "./helpers";

const createdUsers: string[] = [];
const createdUserIds = new Set<string>();
const createdSkillIds: string[] = [];
const createdKnowledgeIds: string[] = [];

interface InvokableTool {
  name: string;
  invoke: (input: Record<string, unknown>) => Promise<string>;
}

function skillTool(name: string): InvokableTool {
  const found = SKILL_TOOLS.find((tool) => tool.name === name);
  if (!found) throw new Error(`Tool de skills no encontrada: ${name}`);
  return found as unknown as InvokableTool;
}

afterEach(async () => {
  if (createdSkillIds.length > 0) {
    await prismaClient.skillBase.deleteMany({
      where: { id: { in: createdSkillIds.splice(0) } },
    });
  }
  if (createdKnowledgeIds.length > 0) {
    await prismaClient.knowledgeBase.deleteMany({
      where: { id: { in: createdKnowledgeIds.splice(0) } },
    });
  }
  if (createdUserIds.size > 0) {
    await prismaClient.log.deleteMany({
      where: {
        level: "ADMIN_ACTION",
        userId: { in: [...createdUserIds] },
      },
    });
  }
  invalidateSkillsCache();
});

afterAll(async () => {
  for (const username of createdUsers) await removeTestUser(username);
});

describe("redacción de entrada de tools (claves sin distinguir mayúsculas)", () => {
  it("redacta Password, API_KEY y Authorization y conserva el resto", () => {
    const salida = redactarEntradaTool({
      Password: "x",
      API_KEY: "y",
      Authorization: "Bearer z",
      normal: "ok",
    });

    expect(salida.Password).toBe("[redactado]");
    expect(salida.API_KEY).toBe("[redactado]");
    expect(salida.Authorization).toBe("[redactado]");
    expect(salida.normal).toBe("ok");
  });
});

describe("resumen HITL para tools MCP", () => {
  it("buildSummary redacta token y password y conserva query", () => {
    const resumen = buildSummary(
      "mcp__x__y",
      { access: "mutating", kind: "mcp", label: "MCP" },
      [],
      null,
      { token: "secreto123", password: "pw", query: "hola" },
    );

    expect(resumen).not.toContain("secreto123");
    expect(resumen).not.toContain("pw");
    expect(resumen).toContain("[redactado]");
    expect(resumen).toContain("hola");
  });
});

describe("políticas y alcance de tools de Packet Tracer", () => {
  it("todas las tools ADMIN de Packet Tracer tienen política explícita", () => {
    for (const tool of CISCO_PACKET_TRACER_TOOLS_ADMIN) {
      expect(
        Object.prototype.hasOwnProperty.call(TOOL_POLICIES, tool.name),
        `sin política explícita: ${tool.name}`,
      ).toBe(true);
    }
  });

  it("CISCO_TOOLS_USER solo contiene tools readonly y sin autoApprove", () => {
    for (const tool of CISCO_TOOLS_USER) {
      const policy = TOOL_POLICIES[tool.name];
      expect(policy, `sin política: ${tool.name}`).toBeDefined();
      expect(policy.access, tool.name).toBe("readonly");
      expect(policy.autoApprove, tool.name).toBeFalsy();
    }
  });

  it("mcuProject y configureCloudConnection son mutating y solo quedan en ADMIN", () => {
    const adminNames = CISCO_PACKET_TRACER_TOOLS_ADMIN.map((tool) => tool.name);
    const userNames = CISCO_TOOLS_USER.map((tool) => tool.name);

    for (const name of ["mcuProject", "configureCloudConnection"]) {
      expect(adminNames).toContain(name);
      expect(userNames).not.toContain(name);
      expect(TOOL_POLICIES[name]).toMatchObject({ access: "mutating" });
    }
  });

  it("getDeviceApi, getIotState y getCloudInfo son readonly", () => {
    for (const name of ["getDeviceApi", "getIotState", "getCloudInfo"]) {
      expect(TOOL_POLICIES[name]).toBeDefined();
      expect(TOOL_POLICIES[name].access).toBe("readonly");
    }
  });

  it("HERRAMIENTAS_DE_PACKET_TRACER incluye las nuevas tools y excluye conexión/RAG", () => {
    for (const name of [
      "getDeviceApi",
      "getIotState",
      "mcuProject",
      "getCloudInfo",
      "configureCloudConnection",
    ]) {
      expect(HERRAMIENTAS_DE_PACKET_TRACER.has(name), name).toBe(true);
    }

    const adminNames = CISCO_PACKET_TRACER_TOOLS_ADMIN.map((tool) => tool.name);
    const deConexionYRag = [
      "listDeviceProviders",
      "findDeviceByName",
      "testDeviceProviderConnection",
      "search_knowledge_base",
    ];
    for (const name of deConexionYRag) {
      expect(adminNames, `debe estar en ADMIN: ${name}`).toContain(name);
      expect(HERRAMIENTAS_DE_PACKET_TRACER.has(name), `no es PT: ${name}`).toBe(false);
    }
  });
});

describe("tools de skills usan requestContext.id como autor", () => {
  it("createSkill y createKnowledgeDocument guardan createdById y loguean userId con ctx.id", async () => {
    const user = await createTestUser("USER");
    createdUsers.push(user.username);
    const row = await prismaClient.user.findUniqueOrThrow({
      where: { username: user.username },
      select: { id: true },
    });
    createdUserIds.add(row.id);

    const sufijo = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const skillTitle = `Skill auditoría ${sufijo}`;
    const docTitle = `Documento auditoría ${sufijo}`;
    const contexto: RequestUser = {
      id: row.id,
      username: user.username,
      role: "ADMIN",
      approvalChannel: { chatId: "audit-test", emit: () => {} },
    };

    const skillRespuesta = JSON.parse(
      await requestContext.run(contexto, () =>
        skillTool("createSkill").invoke({
          title: skillTitle,
          description: "Regresión de autoría",
          content: "Pasos de prueba",
        }),
      ),
    ) as { success: boolean; created: boolean; skill: { id: string } };

    expect(skillRespuesta.success).toBe(true);
    expect(skillRespuesta.created).toBe(true);
    createdSkillIds.push(skillRespuesta.skill.id);

    const skillRow = await prismaClient.skillBase.findUniqueOrThrow({
      where: { id: skillRespuesta.skill.id },
    });
    expect(skillRow.createdById).toBe(row.id);

    const logSkill = await prismaClient.log.findFirst({
      where: {
        level: "ADMIN_ACTION",
        title: { contains: "createSkill skill" },
        userId: row.id,
      },
      orderBy: { createdAt: "desc" },
    });
    expect(logSkill).not.toBeNull();
    expect(logSkill!.userId).toBe(row.id);
    expect(logSkill!.content).toContain(`actor=${user.username}`);

    const docRespuesta = JSON.parse(
      await requestContext.run(contexto, () =>
        skillTool("createKnowledgeDocument").invoke({
          title: docTitle,
          content: "Contenido de regresión",
        }),
      ),
    ) as { success: boolean; created: boolean; document: { id: string } };

    expect(docRespuesta.success).toBe(true);
    createdKnowledgeIds.push(docRespuesta.document.id);

    const docRow = await prismaClient.knowledgeBase.findUniqueOrThrow({
      where: { id: docRespuesta.document.id },
    });
    expect(docRow.createdById).toBe(row.id);

    const logDoc = await prismaClient.log.findFirst({
      where: {
        level: "ADMIN_ACTION",
        title: { contains: "createKnowledgeDocument skill" },
        userId: row.id,
      },
      orderBy: { createdAt: "desc" },
    });
    expect(logDoc).not.toBeNull();
    expect(logDoc!.userId).toBe(row.id);
  });
});
