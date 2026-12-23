import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { requestContext, type RequestUser } from "@/utils/RequestContext";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { MCP_ADMIN_TOOLS } from "@/agent/systemAdmin/McpTools";
import { MODEL_PROVIDER_ADMIN_TOOLS } from "@/agent/systemAdmin/ModelProviderTools";
import { emitRealtimeEvent, setRealtimeServer } from "@/sockets/realtime";
import { slugify } from "@/agent/skills/slug";
import { createTestUser, removeTestUser } from "./helpers";

interface InvokableTool {
  name: string;
  invoke: (input: Record<string, unknown>) => Promise<string>;
}

function findTool(catalogo: readonly unknown[], name: string): InvokableTool {
  const tool = (catalogo as InvokableTool[]).find((item) => item.name === name);
  if (!tool) throw new Error(`Tool no encontrada: ${name}`);
  return tool;
}

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIJO_MCP = `vitest-mcp-${RUN_ID}`;
const PREFIJO_MODELO = `vitest-model-${RUN_ID}`;

let adminUser: { id: string; username: string };
let staffUser: { id: string; username: string };
const createdUsernames: string[] = [];
let defaultModelIdsPrevios: string[] = [];

function contextoPara(role: "ADMIN" | "STAFF", usuario: { id: string; username: string }): RequestUser {
  return {
    id: usuario.id,
    username: usuario.username,
    role,
    approvalChannel: { chatId: "chat-test", emit: () => {} },
  };
}

async function invocar(
  catalogo: readonly unknown[],
  role: "ADMIN" | "STAFF",
  toolName: string,
  args: Record<string, unknown>,
): Promise<any> {
  const usuario = role === "ADMIN" ? adminUser : staffUser;
  const tool = findTool(catalogo, toolName);
  const salida = await requestContext.run(contextoPara(role, usuario), () =>
    tool.invoke(args),
  );
  return JSON.parse(salida);
}

function invocarMcp(role: "ADMIN" | "STAFF", toolName: string, args: Record<string, unknown>) {
  return invocar(MCP_ADMIN_TOOLS, role, toolName, args);
}

function invocarModelo(role: "ADMIN" | "STAFF", toolName: string, args: Record<string, unknown>) {
  return invocar(MODEL_PROVIDER_ADMIN_TOOLS, role, toolName, args);
}

async function limpiarDatosDePrueba(): Promise<void> {
  await prismaClient.mcpServer.deleteMany({
    where: { name: { contains: RUN_ID } },
  });
  await prismaClient.modelProvider.deleteMany({
    where: { name: { contains: RUN_ID } },
  });
  const userIds = [adminUser?.id, staffUser?.id].filter((id): id is string => Boolean(id));
  if (userIds.length > 0) {
    await prismaClient.log.deleteMany({
      where: { level: "ADMIN_ACTION", userId: { in: userIds } },
    });
  }
  if (defaultModelIdsPrevios.length > 0) {
    await prismaClient.modelProvider.updateMany({
      where: { id: { in: defaultModelIdsPrevios } },
      data: { isDefault: true },
    });
  }
}

beforeAll(async () => {
  const previos = await prismaClient.modelProvider.findMany({
    where: { isDefault: true },
    select: { id: true },
  });
  defaultModelIdsPrevios = previos.map((row) => row.id);

  const admin = await createTestUser("ADMIN");
  const staff = await createTestUser("STAFF");
  createdUsernames.push(admin.username, staff.username);

  const adminRow = await prismaClient.user.findUniqueOrThrow({
    where: { username: admin.username },
    select: { id: true, username: true },
  });
  const staffRow = await prismaClient.user.findUniqueOrThrow({
    where: { username: staff.username },
    select: { id: true, username: true },
  });
  adminUser = adminRow;
  staffUser = staffRow;
});

afterEach(async () => {
  setRealtimeServer(null as never);
  await limpiarDatosDePrueba();
});

afterAll(async () => {
  setRealtimeServer(null as never);
  await limpiarDatosDePrueba();
  for (const username of createdUsernames) await removeTestUser(username);
});

describe("realtime: emitRealtimeEvent", () => {
  it("emite solo a sockets autenticados y es no-op sin server", () => {
    const emitAutenticado = vi.fn();
    const emitAnonimo = vi.fn();
    const fakeServer = {
      sockets: {
        sockets: new Map([
          ["a", { data: { user: { id: "u" } }, emit: emitAutenticado }],
          ["b", { data: {}, emit: emitAnonimo }],
        ]),
      },
    };

    expect(() => emitRealtimeEvent("mcp:changed", { id: "sin-server" })).not.toThrow();

    setRealtimeServer(fakeServer as never);
    emitRealtimeEvent("mcp:changed", { id: "x" });

    expect(emitAutenticado).toHaveBeenCalledTimes(1);
    expect(emitAutenticado).toHaveBeenCalledWith("mcp:changed", { id: "x" });
    expect(emitAnonimo).not.toHaveBeenCalled();

    setRealtimeServer(null as never);
    emitRealtimeEvent("models:changed", { id: "y" });
    expect(emitAutenticado).toHaveBeenCalledTimes(1);
  });
});

describe("tools MCP del system_admin", () => {
  it("createMcpServer desde JSON HTTP guarda la fila, audita y no expone secretos", async () => {
    const name = `${PREFIJO_MCP} Prueba MCP`;
    const url = "https://mcp.example.test/mcp";
    const res = await invocarMcp("ADMIN", "createMcpServer", {
      json: JSON.stringify({
        name,
        transport: "HTTP",
        url,
        description: "Servidor de prueba con descripción",
      }),
      sync: false,
    });

    expect(res.success).toBe(true);
    expect(res.created).toBe(true);
    expect(res.sync).toBeNull();
    expect(res.server.name).toBe(name);
    expect(res.server.description).toBe("Servidor de prueba con descripción");
    expect(res.server.url).toBe(url);
    expect(res.server.toolCount).toBe(0);
    const crudo = JSON.stringify(res);
    expect(crudo).not.toContain("envEncrypted");
    expect(crudo).not.toContain("headersEncrypted");

    const row = await prismaClient.mcpServer.findUniqueOrThrow({
      where: { id: res.server.id },
    });
    expect(row.slug).toBe(slugify(name));
    expect(row.description).toBe("Servidor de prueba con descripción");
    expect(row.url).toBe(url);
    expect(row.transport).toBe("HTTP");
    expect(row.createdById).toBe(adminUser.id);

    const log = await prismaClient.log.findFirst({
      where: {
        level: "ADMIN_ACTION",
        userId: adminUser.id,
        title: { contains: `createMcpServer → ${name}` },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(log).not.toBeNull();
    expect(log!.userId).toBe(adminUser.id);
  });

  it("listMcpServers incluye el servidor con toolCount 0 y sin secretos", async () => {
    const name = `${PREFIJO_MCP} Listado`;
    const creado = await invocarMcp("ADMIN", "createMcpServer", {
      name,
      transport: "HTTP",
      url: "https://mcp.example.test/listado",
      sync: false,
    });
    expect(creado.success).toBe(true);

    const listado = await invocarMcp("STAFF", "listMcpServers", {});
    expect(listado.success).toBe(true);
    const encontrado = listado.servers.find(
      (server: { id: string }) => server.id === creado.server.id,
    );
    expect(encontrado).toBeDefined();
    expect(encontrado.toolCount).toBe(0);
    const crudo = JSON.stringify(listado);
    expect(crudo).not.toContain("envEncrypted");
    expect(crudo).not.toContain("headersEncrypted");
  });

  it("updateMcpServer cambia descripción y flags con sync:false", async () => {
    const name = `${PREFIJO_MCP} Actualizar`;
    const creado = await invocarMcp("ADMIN", "createMcpServer", {
      name,
      transport: "HTTP",
      url: "https://mcp.example.test/actualizar",
      sync: false,
    });
    expect(creado.success).toBe(true);

    const actualizado = await invocarMcp("STAFF", "updateMcpServer", {
      id: creado.server.id,
      description: "Descripción nueva",
      autoLoad: true,
      enabled: false,
      sync: false,
    });

    expect(actualizado.success).toBe(true);
    expect(actualizado.updated).toBe(true);
    expect(actualizado.server.description).toBe("Descripción nueva");
    expect(actualizado.server.autoLoad).toBe(true);
    expect(actualizado.server.enabled).toBe(false);

    const row = await prismaClient.mcpServer.findUniqueOrThrow({
      where: { id: creado.server.id },
    });
    expect(row.description).toBe("Descripción nueva");
    expect(row.autoLoad).toBe(true);
    expect(row.enabled).toBe(false);
  });

  it("STAFF no puede borrar ni crear STDIO; ADMIN sí borra", async () => {
    const name = `${PREFIJO_MCP} Roles`;
    const creado = await invocarMcp("ADMIN", "createMcpServer", {
      name,
      transport: "HTTP",
      url: "https://mcp.example.test/roles",
      sync: false,
    });
    expect(creado.success).toBe(true);

    const borradoStaff = await invocarMcp("STAFF", "deleteMcpServer", {
      id: creado.server.id,
    });
    expect(borradoStaff.success).toBe(false);
    expect(String(borradoStaff.error)).toContain("ADMIN");
    expect(
      await prismaClient.mcpServer.findUnique({ where: { id: creado.server.id } }),
    ).not.toBeNull();

    const stdioName = `${PREFIJO_MCP} STDIO staff`;
    const stdioStaff = await invocarMcp("STAFF", "createMcpServer", {
      name: stdioName,
      transport: "STDIO",
      command: "node",
      args: ["server.js"],
      sync: false,
    });
    expect(stdioStaff.success).toBe(false);
    expect(String(stdioStaff.error)).toContain("ADMIN");
    expect(
      await prismaClient.mcpServer.count({ where: { name: stdioName } }),
    ).toBe(0);

    const borradoAdmin = await invocarMcp("ADMIN", "deleteMcpServer", {
      id: creado.server.id,
    });
    expect(borradoAdmin.success).toBe(true);
    expect(borradoAdmin.deletedId).toBe(creado.server.id);
    expect(
      await prismaClient.mcpServer.findUnique({ where: { id: creado.server.id } }),
    ).toBeNull();
  });

  it("rechaza JSON con dos servidores o sin nombre y no crea filas", async () => {
    const antes = await prismaClient.mcpServer.count({
      where: { name: { contains: RUN_ID } },
    });

    const dos = await invocarMcp("ADMIN", "createMcpServer", {
      json: JSON.stringify({
        mcpServers: {
          [`${PREFIJO_MCP} A`]: { url: "https://a.example.test/mcp" },
          [`${PREFIJO_MCP} B`]: { url: "https://b.example.test/mcp" },
        },
      }),
      sync: false,
    });
    expect(dos.success).toBe(false);
    expect(String(dos.error)).toContain("exactamente un servidor");

    const sinNombreJson = await invocarMcp("ADMIN", "createMcpServer", {
      json: JSON.stringify({
        transport: "HTTP",
        url: "https://sin-nombre.example.test/mcp",
      }),
      sync: false,
    });
    expect(sinNombreJson.success).toBe(false);

    const sinNombreCampos = await invocarMcp("ADMIN", "createMcpServer", {
      transport: "HTTP",
      url: "https://sin-nombre-campos.example.test/mcp",
      sync: false,
    });
    expect(sinNombreCampos.success).toBe(false);

    const despues = await prismaClient.mcpServer.count({
      where: { name: { contains: RUN_ID } },
    });
    expect(despues).toBe(antes);
  });
});

describe("tools de proveedores de modelos del system_admin", () => {
  const SECRETO = "sk-secret-123456789";
  const SECRETO_NUEVO = "sk-nueva-987654321";
  const SECRETO_HEADER = "header-secret-98765";

  it("createModelProvider cifra apiKey y headers, no los devuelve y audita", async () => {
    const name = `${PREFIJO_MODELO} OpenAI`;
    const res = await invocarModelo("ADMIN", "createModelProvider", {
      name,
      provider: "OPENAI",
      modelName: "gpt-test",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
      headers: { "X-Test-Secret": SECRETO_HEADER },
      isActive: true,
    });

    expect(res.success).toBe(true);
    expect(res.created).toBe(true);
    expect(res.model.name).toBe(name);
    expect(res.model.hasApiKey).toBe(true);
    expect(res.model.apiKey).toBeUndefined();
    expect(res.model.apiKeyEncrypted).toBeUndefined();
    expect(res.model.headers).toBeUndefined();
    const crudo = JSON.stringify(res);
    expect(crudo).not.toContain(SECRETO);
    expect(crudo).not.toContain(SECRETO_HEADER);
    expect(crudo).not.toContain("apiKeyEncrypted");
    expect(crudo).not.toContain('"headers"');

    const row = await prismaClient.modelProvider.findUniqueOrThrow({
      where: { id: res.model.id },
    });
    expect(row.apiKey).toBeNull();
    expect(row.apiKeyEncrypted).toBeTruthy();
    expect(row.apiKeyEncrypted).not.toBe(SECRETO);
    expect(row.apiKeyEncrypted).not.toContain(SECRETO);
    expect(JSON.stringify(row.headers ?? null)).not.toContain(SECRETO_HEADER);

    const log = await prismaClient.log.findFirst({
      where: {
        level: "ADMIN_ACTION",
        userId: adminUser.id,
        title: { contains: `createModelProvider → ${name}` },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(log).not.toBeNull();
    expect(log!.userId).toBe(adminUser.id);
  });

  it("listModelProviders incluye el modelo para STAFF sin filtrar secretos", async () => {
    const name = `${PREFIJO_MODELO} Listado`;
    const creado = await invocarModelo("ADMIN", "createModelProvider", {
      name,
      provider: "OPENAI",
      modelName: "gpt-list",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
    });
    expect(creado.success).toBe(true);

    const listado = await invocarModelo("STAFF", "listModelProviders", {});
    expect(listado.success).toBe(true);
    const encontrado = listado.models.find(
      (model: { id: string }) => model.id === creado.model.id,
    );
    expect(encontrado).toBeDefined();
    expect(encontrado.hasApiKey).toBe(true);
    const crudo = JSON.stringify(listado);
    expect(crudo).not.toContain(SECRETO);
    expect(crudo).not.toContain("apiKeyEncrypted");
    expect(crudo).not.toContain('"headers"');
  });

  it("updateModelProvider conserva la key omitida o enmascarada y la cambia con una nueva", async () => {
    const name = `${PREFIJO_MODELO} Update`;
    const creado = await invocarModelo("ADMIN", "createModelProvider", {
      name,
      provider: "OPENAI",
      modelName: "gpt-update",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
    });
    expect(creado.success).toBe(true);
    const id = creado.model.id as string;
    const cifradoInicial = (
      await prismaClient.modelProvider.findUniqueOrThrow({ where: { id } })
    ).apiKeyEncrypted;
    expect(cifradoInicial).toBeTruthy();

    const sinKey = await invocarModelo("ADMIN", "updateModelProvider", {
      id,
      name: `${name} renombrado`,
    });
    expect(sinKey.success).toBe(true);
    expect(sinKey.model.name).toBe(`${name} renombrado`);
    const trasOmitir = await prismaClient.modelProvider.findUniqueOrThrow({
      where: { id },
    });
    expect(trasOmitir.apiKeyEncrypted).toBe(cifradoInicial);

    const enmascarada = await invocarModelo("ADMIN", "updateModelProvider", {
      id,
      apiKey: "[configured]",
    });
    expect(enmascarada.success).toBe(true);
    const trasMascara = await prismaClient.modelProvider.findUniqueOrThrow({
      where: { id },
    });
    expect(trasMascara.apiKeyEncrypted).toBe(cifradoInicial);

    const conNueva = await invocarModelo("ADMIN", "updateModelProvider", {
      id,
      apiKey: SECRETO_NUEVO,
    });
    expect(conNueva.success).toBe(true);
    const crudo = JSON.stringify(conNueva);
    expect(crudo).not.toContain(SECRETO_NUEVO);
    expect(crudo).not.toContain("apiKeyEncrypted");
    const trasNueva = await prismaClient.modelProvider.findUniqueOrThrow({
      where: { id },
    });
    expect(trasNueva.apiKeyEncrypted).toBeTruthy();
    expect(trasNueva.apiKeyEncrypted).not.toBe(cifradoInicial);
    expect(trasNueva.apiKeyEncrypted).not.toContain(SECRETO_NUEVO);
    expect(trasNueva.apiKey).toBeNull();
  });

  it("dos modelos con isDefault:true dejan solo al último como predeterminado", async () => {
    const primero = await invocarModelo("ADMIN", "createModelProvider", {
      name: `${PREFIJO_MODELO} Default A`,
      provider: "OPENAI",
      modelName: "gpt-a",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
      isDefault: true,
    });
    expect(primero.success).toBe(true);

    const segundo = await invocarModelo("ADMIN", "createModelProvider", {
      name: `${PREFIJO_MODELO} Default B`,
      provider: "OPENAI",
      modelName: "gpt-b",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
      isDefault: true,
    });
    expect(segundo.success).toBe(true);

    const rowA = await prismaClient.modelProvider.findUniqueOrThrow({
      where: { id: primero.model.id },
    });
    const rowB = await prismaClient.modelProvider.findUniqueOrThrow({
      where: { id: segundo.model.id },
    });
    expect(rowA.isDefault).toBe(false);
    expect(rowB.isDefault).toBe(true);
  });

  it("STAFF no puede crear modelos pero sí listarlos y ADMIN los elimina", async () => {
    const name = `${PREFIJO_MODELO} STAFF`;
    const intentoStaff = await invocarModelo("STAFF", "createModelProvider", {
      name,
      provider: "OPENAI",
      modelName: "gpt-staff",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
    });
    expect(intentoStaff.success).toBe(false);
    expect(String(intentoStaff.error)).toContain("ADMIN");
    expect(await prismaClient.modelProvider.count({ where: { name } })).toBe(0);

    const listadoStaff = await invocarModelo("STAFF", "listModelProviders", {});
    expect(listadoStaff.success).toBe(true);

    const creado = await invocarModelo("ADMIN", "createModelProvider", {
      name: `${PREFIJO_MODELO} Borrar`,
      provider: "OPENAI",
      modelName: "gpt-delete",
      baseUrl: "https://api.openai.com/v1",
      apiKey: SECRETO,
    });
    expect(creado.success).toBe(true);

    const borrado = await invocarModelo("ADMIN", "deleteModelProvider", {
      id: creado.model.id,
    });
    expect(borrado.success).toBe(true);
    expect(borrado.deletedId).toBe(creado.model.id);
    expect(
      await prismaClient.modelProvider.findUnique({ where: { id: creado.model.id } }),
    ).toBeNull();
  });

  it("exige apiKey para un proveedor que la requiere y no crea la fila", async () => {
    const name = `${PREFIJO_MODELO} Sin key`;
    const res = await invocarModelo("ADMIN", "createModelProvider", {
      name,
      provider: "OPENAI",
      modelName: "gpt-no-key",
      baseUrl: "https://api.openai.com/v1",
    });
    expect(res.success).toBe(false);
    expect(String(res.error)).toContain("apiKey");
    expect(await prismaClient.modelProvider.count({ where: { name } })).toBe(0);
  });
});
