import { describe, expect, it, vi } from "vitest";
import { asSchema, type FlexibleSchema } from "ai";
import { z } from "zod";
import { buildTools } from "@/agent/ai/tools";
import { tool as defineAgentTool, type AgentTool } from "@/agent/tools/defineTool";
import { McpClientPool } from "@/mcp/McpClientPool";
import { agentToolsFromSnapshots } from "@/mcp/McpToolAdapter";
import { politicaDeToolMcp, politicasDeToolsMcp } from "@/mcp/policies";
import type {
  McpRespuestaTool,
  McpServidorSnapshot,
  McpToolConServidor,
  McpToolSnapshot,
} from "@/mcp/types";

const SERVIDOR: McpServidorSnapshot = {
  id: "srv_1",
  slug: "contexto-red",
  name: "Contexto red",
  description: null,
  transport: "HTTP",
  autoLoad: false,
  autoApprove: false,
  enabled: true,
  status: "ONLINE",
};

function tool(cambios: Partial<McpToolSnapshot> = {}): McpToolSnapshot {
  return {
    id: "tool_1",
    mcpServerId: "srv_1",
    name: "get_topology",
    alias: "mcp__contexto-red__get_topology",
    description: "Devuelve la topología",
    inputSchema: { type: "object", properties: { depth: { type: "number" } } },
    readOnlyHint: true,
    destructiveHint: false,
    enabled: true,
    ...cambios,
  };
}

function entrada(cambios: Partial<McpToolSnapshot> = {}, servidor = SERVIDOR): McpToolConServidor {
  return { tool: tool(cambios), servidor };
}

/** Esquema tal como lo recibe el proveedor: `Schema` del SDK, no JSON Schema crudo. */
function esquemaReal(herramienta: AgentTool) {
  return asSchema(herramienta.schema as FlexibleSchema<unknown>);
}

/** Camino real del turno: `buildTools` entrega el `schema` a `aiTool` y `asSchema` lo convierte. */
function esquemaDelTurno(herramienta: AgentTool) {
  const built = buildTools([herramienta], { role: "ADMIN", withApproval: false });
  const construida = built.tools[herramienta.name];
  expect(construida).toBeDefined();
  return asSchema(construida.inputSchema);
}

describe("agentToolsFromSnapshots", () => {
  it("usa el alias persistido y el JSON Schema del servidor", () => {
    const [herramienta] = agentToolsFromSnapshots([entrada()]);
    expect(herramienta.name).toBe("mcp__contexto-red__get_topology");
    expect(esquemaReal(herramienta).jsonSchema).toMatchObject({ type: "object" });
    expect(herramienta.description).toBe("Devuelve la topología");
  });

  it("normaliza la respuesta y propaga 'isError' sin lanzar", async () => {
    const llamarTool = vi.fn(async (): Promise<McpRespuestaTool> => ({
      content: [{ type: "text", text: "roto" }],
      isError: true,
    }));
    const [herramienta] = agentToolsFromSnapshots([entrada()], { pool: { llamarTool } });

    const resultado = (await herramienta.execute({ depth: 2 })) as McpRespuestaTool;
    expect(llamarTool).toHaveBeenCalledWith("contexto-red", "get_topology", { depth: 2 });
    expect(resultado.isError).toBe(true);
    expect(resultado.content).toEqual([{ type: "text", text: "roto" }]);
  });

  it("lanza al pool para que buildTools lo convierta en [HERRAMIENTA_FALLIDA]", async () => {
    const llamarTool = vi.fn(async () => {
      throw new Error("sin conexión");
    });
    const [herramienta] = agentToolsFromSnapshots([entrada()], { pool: { llamarTool } });

    await expect(herramienta.execute({})).rejects.toThrow(/sin conexión/);
  });

  it("ignora tools deshabilitadas o de servidores deshabilitados", () => {
    expect(agentToolsFromSnapshots([entrada({ enabled: false })])).toHaveLength(0);
    expect(
      agentToolsFromSnapshots([entrada({}, { ...SERVIDOR, enabled: false })]),
    ).toHaveLength(0);
  });

  it("cae a un esquema de objeto vacío si la fila no trae 'inputSchema'", () => {
    const [herramienta] = agentToolsFromSnapshots([entrada({ inputSchema: null })]);
    expect(esquemaReal(herramienta).jsonSchema).toMatchObject({
      type: "object",
      properties: {},
    });
  });
});

describe("conversión del turno (buildTools → asSchema)", () => {
  it("una tool MCP entrega un schema convertible y asSchema no lanza", () => {
    const [herramienta] = agentToolsFromSnapshots([entrada()]);
    const esquema = esquemaDelTurno(herramienta);

    expect(esquema).toHaveProperty("jsonSchema");
    expect(esquema).toHaveProperty("validate");
    expect(esquema.jsonSchema).toMatchObject({ type: "object" });
  });

  it("el esquema vacío de una tool MCP sin 'inputSchema' también convierte", () => {
    const [herramienta] = agentToolsFromSnapshots([entrada({ inputSchema: null })]);
    expect(esquemaDelTurno(herramienta).jsonSchema).toMatchObject({
      type: "object",
      properties: {},
    });
  });

  it("una tool zod nativa sigue convirtiendo por el mismo camino", () => {
    const nativa = defineAgentTool((input) => input, {
      name: "write_todos",
      description: "Plan de tareas",
      schema: z.object({ todos: z.array(z.string()) }),
    });

    const esquema = esquemaDelTurno(nativa);
    expect(esquema).toHaveProperty("jsonSchema");
    expect(esquema.jsonSchema).toMatchObject({ type: "object" });
  });
});

describe("políticas de tools MCP", () => {
  it("readOnlyHint se auto-aprueba y no pide HITL", () => {
    const politica = politicaDeToolMcp(entrada());
    expect(politica.access).toBe("readonly");
    expect(politica.kind).toBe("mcp");
    expect(politica.autoApprove).toBe(true);
    expect(politica.risk).toBeUndefined();
  });

  it("una tool mutante pide aprobación salvo 'autoApprove' del servidor", () => {
    const sinAuto = politicaDeToolMcp(
      entrada({ readOnlyHint: false, name: "create_node", alias: "mcp__contexto-red__create_node" }),
    );
    expect(sinAuto.access).toBe("mutating");
    expect(sinAuto.autoApprove).toBe(false);

    const conAuto = politicaDeToolMcp(
      entrada(
        { readOnlyHint: false, name: "create_node", alias: "mcp__contexto-red__create_node" },
        { ...SERVIDOR, autoApprove: true },
      ),
    );
    expect(conAuto.autoApprove).toBe(true);
  });

  it("destructiveHint nunca se auto-aprueba y se marca 'dangerous'", () => {
    const politica = politicaDeToolMcp(
      entrada({ readOnlyHint: false, destructiveHint: true, name: "drop", alias: "mcp__s__drop" }, {
        ...SERVIDOR,
        autoApprove: true,
      }),
    );
    expect(politica.autoApprove).toBe(false);
    expect(politica.risk).toBe("dangerous");
  });

  it("readOnlyHint + destructiveHint: gana la destructiva (mutating, sin autoApprove)", () => {
    const politica = politicaDeToolMcp(
      entrada({ readOnlyHint: true, destructiveHint: true, name: "drop", alias: "mcp__s__drop" }, {
        ...SERVIDOR,
        autoApprove: true,
      }),
    );
    expect(politica.access).toBe("mutating");
    expect(politica.autoApprove).toBe(false);
    expect(politica.risk).toBe("dangerous");
  });

  it("readOnlyHint sin destructiveHint sigue siendo readonly y auto-aprobado", () => {
    const politica = politicaDeToolMcp(entrada({ readOnlyHint: true, destructiveHint: false }));
    expect(politica.access).toBe("readonly");
    expect(politica.autoApprove).toBe(true);
    expect(politica.risk).toBeUndefined();
  });

  it("indexa por alias las tools habilitadas", () => {
    const mapa = politicasDeToolsMcp([entrada(), entrada({ enabled: false, alias: "mcp__x__off" })]);
    expect(Object.keys(mapa)).toEqual(["mcp__contexto-red__get_topology"]);
  });
});

describe("McpClientPool", () => {
  it("closeAll e invalidar son idempotentes sin conexiones abiertas", async () => {
    const pool = new McpClientPool();
    await expect(pool.closeAll()).resolves.toBeUndefined();
    await expect(pool.closeAll()).resolves.toBeUndefined();
    expect(() => pool.invalidar("no-existe")).not.toThrow();
    expect(pool.estaAbierto("no-existe")).toBe(false);
  });

  it("falla con código claro si nadie registró la resolución de configuración", async () => {
    const pool = new McpClientPool();
    await expect(pool.obtener("cualquiera")).rejects.toMatchObject({
      codigo: "SIN_RESOLUTOR",
    });
  });
});
