import { afterAll, describe, expect, it } from "vitest";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { envConfig } from "@/config/EnvConfig";
import { slugify } from "@/agent/skills/slug";
import { cargarToolsMcp, resolverServidoresMcp } from "@/agent/deep/mcpTurn";
import { agentToolsFromSnapshots } from "@/mcp/McpToolAdapter";
import { politicaDeToolMcp } from "@/mcp/policies";
import { buildTools } from "@/agent/ai/tools";
import { requestContext } from "@/utils/RequestContext";
import type {
  McpServidorSnapshot,
  McpToolConServidor,
  McpTransport,
} from "@/mcp/types";
import { adminBearer, publicApi } from "./helpers";

const servidoresCreados: string[] = [];

function sufijo(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function crearServidor(nombre: string, transport: McpTransport = "HTTP") {
  const fila = await prismaClient.mcpServer.create({
    data: {
      slug: slugify(nombre),
      name: nombre,
      transport,
      ...(transport === "STDIO"
        ? { command: "node", args: ["server.js"] }
        : { url: "http://127.0.0.1:9/mcp" }),
    },
  });
  servidoresCreados.push(fila.id);
  return fila;
}

afterAll(async () => {
  if (servidoresCreados.length > 0) {
    await prismaClient.mcpServer.deleteMany({ where: { id: { in: servidoresCreados } } });
  }
});

describe("banderas de configuración MCP", () => {
  it("MCP_ENABLED=false: /api/mcp responde 503 en todas sus rutas y el turno no carga nada", async () => {
    const servidor = await crearServidor(`Flag Apagado ${sufijo()}`);
    await prismaClient.mcpTool.create({
      data: {
        mcpServerId: servidor.id,
        name: "get_topology",
        alias: `mcp__${servidor.slug}__get_topology`,
        inputSchema: { type: "object", properties: {} },
      },
    });
    const bearer = await adminBearer();
    const previo = envConfig.MCP_ENABLED;
    envConfig.MCP_ENABLED = false;
    try {
      const respuestas = [
        await publicApi().get("/api/mcp").set("Authorization", bearer),
        await publicApi().get(`/api/mcp/${servidor.id}`).set("Authorization", bearer),
        await publicApi()
          .post("/api/mcp")
          .set("Authorization", bearer)
          .send({ name: `Flag Post ${sufijo()}`, url: "http://127.0.0.1:9/mcp" }),
        await publicApi()
          .put(`/api/mcp/${servidor.id}`)
          .set("Authorization", bearer)
          .send({ name: "Cambio prohibido" }),
        await publicApi().delete(`/api/mcp/${servidor.id}`).set("Authorization", bearer),
        await publicApi()
          .post("/api/mcp/preview")
          .set("Authorization", bearer)
          .send({ json: "{}" }),
        await publicApi()
          .post("/api/mcp/import")
          .set("Authorization", bearer)
          .send({ json: "[]" }),
        await publicApi()
          .patch("/api/mcp/tools/tool_inexistente")
          .set("Authorization", bearer)
          .send({ enabled: false }),
        await publicApi().post(`/api/mcp/${servidor.id}/test`).set("Authorization", bearer),
        await publicApi().post(`/api/mcp/${servidor.id}/sync`).set("Authorization", bearer),
      ];
      for (const res of respuestas) {
        expect(res.status).toBe(503);
        expect(res.body.success).toBe(false);
        expect(res.body.message).toContain("MCP_ENABLED=false");
      }

      expect(await resolverServidoresMcp({ menciones: [servidor.slug] })).toEqual({
        slugs: [],
        errores: [],
      });
      const mcp = await cargarToolsMcp([servidor.slug]);
      expect(mcp.servidores).toEqual([]);
      expect(mcp.tools).toEqual([]);
      expect(mcp.errores).toEqual([]);
      expect(mcp.policies).toEqual({});
    } finally {
      envConfig.MCP_ENABLED = previo;
    }
  });

  it("MCP_ALLOW_STDIO=false: crear o cambiar a stdio da 403 incluso a ADMIN", async () => {
    const bearer = await adminBearer();
    const previo = envConfig.MCP_ALLOW_STDIO;
    envConfig.MCP_ALLOW_STDIO = false;
    try {
      const crear = await publicApi()
        .post("/api/mcp")
        .set("Authorization", bearer)
        .send({ name: `Flag Stdio ${sufijo()}`, command: "node", args: ["server.js"] });
      expect(crear.status).toBe(403);
      expect(crear.body.message).toContain("MCP_ALLOW_STDIO=false");

      const http = await publicApi()
        .post("/api/mcp")
        .set("Authorization", bearer)
        .send({
          name: `Flag Http ${sufijo()}`,
          transport: "HTTP",
          url: "http://127.0.0.1:9/mcp",
        });
      expect(http.status).toBe(201);
      servidoresCreados.push(http.body.data.id);

      const cambiar = await publicApi()
        .put(`/api/mcp/${http.body.data.id}`)
        .set("Authorization", bearer)
        .send({ transport: "STDIO", command: "node" });
      expect(cambiar.status).toBe(403);
      expect(cambiar.body.message).toContain("MCP_ALLOW_STDIO=false");

      const importar = await publicApi()
        .post("/api/mcp/import")
        .set("Authorization", bearer)
        .send({ json: JSON.stringify([{ name: `Flag Import ${sufijo()}`, command: "node" }]) });
      expect(importar.status).toBe(403);
      expect(importar.body.message).toContain("MCP_ALLOW_STDIO=false");
    } finally {
      envConfig.MCP_ALLOW_STDIO = previo;
    }
  });

  it("MCP_ENABLED_IN_CRON: solo permite mcp__* fuera del chat cuando está a true", async () => {
    const servidor: McpServidorSnapshot = {
      id: "srv_flag_cron",
      slug: "flag-cron",
      name: "Flag cron",
      description: null,
      transport: "HTTP",
      autoLoad: false,
      autoApprove: false,
      enabled: true,
      status: "UNKNOWN",
    };
    const entrada: McpToolConServidor = {
      servidor,
      tool: {
        id: "tool_flag_cron",
        mcpServerId: servidor.id,
        name: "get_net",
        alias: "mcp__flag-cron__get_net",
        description: "Topología",
        inputSchema: { type: "object", properties: {} },
        readOnlyHint: true,
        destructiveHint: false,
        enabled: true,
      },
    };
    const [herramienta] = agentToolsFromSnapshots([entrada], {
      pool: {
        llamarTool: async () => ({
          content: [{ type: "text", text: "ok-cron" }],
          isError: false,
        }),
      },
    });
    const built = buildTools([herramienta], {
      role: "ADMIN",
      withApproval: false,
      policies: { [herramienta.name]: politicaDeToolMcp(entrada) },
    });
    const ejecutarCron = () =>
      requestContext.run(
        { id: "usuario-prueba", username: "prueba", role: "ADMIN", origin: "cron" },
        () => built.tools[herramienta.name].execute({}, { toolCallId: "flag-cron" } as any),
      );

    const previo = envConfig.MCP_ENABLED_IN_CRON;
    try {
      envConfig.MCP_ENABLED_IN_CRON = false;
      expect(String(await ejecutarCron())).toContain("[MCP_BLOQUEADO]");

      envConfig.MCP_ENABLED_IN_CRON = true;
      const salida = String(await ejecutarCron());
      expect(salida).not.toContain("[MCP_BLOQUEADO]");
      expect(salida).toContain("ok-cron");
    } finally {
      envConfig.MCP_ENABLED_IN_CRON = previo;
    }
  });

  it("MCP_ALLOW_STDIO=false bloquea ejecutar un servidor stdio ya guardado", async () => {
    const servidor = await crearServidor(`Flag Stdio Ejecucion ${sufijo()}`, "STDIO");
    const entradaMcp: McpToolConServidor = {
      servidor: {
        id: servidor.id,
        slug: servidor.slug,
        name: servidor.name,
        description: null,
        transport: "STDIO",
        autoLoad: false,
        autoApprove: false,
        enabled: true,
        status: "UNKNOWN",
      },
      tool: {
        id: "tool_stdio_ejecucion",
        mcpServerId: servidor.id,
        name: "run",
        alias: `mcp__${servidor.slug}__run`,
        description: null,
        inputSchema: { type: "object", properties: {} },
        readOnlyHint: true,
        destructiveHint: false,
        enabled: true,
      },
    };

    const [herramienta] = agentToolsFromSnapshots([entradaMcp]);
    const built = buildTools([herramienta], {
      role: "ADMIN",
      withApproval: false,
      policies: { [herramienta.name]: politicaDeToolMcp(entradaMcp) },
    });

    const previo = envConfig.MCP_ALLOW_STDIO;
    envConfig.MCP_ALLOW_STDIO = false;
    try {
      const salida = await requestContext.run(
        { id: "usuario-prueba", username: "prueba", role: "ADMIN", origin: "chat" },
        () => built.tools[herramienta.name].execute({}, { toolCallId: "flag-stdio" } as any),
      );
      expect(String(salida)).toContain("[HERRAMIENTA_FALLIDA]");
      expect(String(salida)).toContain("MCP_ALLOW_STDIO=false");
    } finally {
      envConfig.MCP_ALLOW_STDIO = previo;
    }
  });

  it("con MCP_ENABLED_IN_CRON=false un turno de cron no carga bloque ni tools", async () => {
    const servidor = await crearServidor(`Flag Cron Turno ${sufijo()}`);
    await prismaClient.mcpTool.create({
      data: {
        mcpServerId: servidor.id,
        name: "get_topology",
        alias: `mcp__${servidor.slug}__get_topology`,
        inputSchema: { type: "object", properties: {} },
        readOnlyHint: true,
      },
    });

    const previo = envConfig.MCP_ENABLED_IN_CRON;
    envConfig.MCP_ENABLED_IN_CRON = false;
    try {
      const evento: Array<{ nombre: string; datos: unknown }> = [];
      const cron = await requestContext.run(
        { id: "usuario-prueba", username: "prueba", role: "ADMIN", origin: "cron" },
        () => cargarToolsMcp([servidor.slug], { emit: (nombre, datos) => evento.push({ nombre, datos }) }),
      );
      expect(cron.tools).toEqual([]);
      expect(cron.servidores).toEqual([]);
      expect(cron.policies).toEqual({});
      expect(cron.errores).toEqual([]);
      expect(evento).toEqual([]);

      const chat = await cargarToolsMcp([servidor.slug]);
      expect(chat.tools).toHaveLength(1);
      expect(chat.servidores).toHaveLength(1);
    } finally {
      envConfig.MCP_ENABLED_IN_CRON = previo;
    }
  });
});
