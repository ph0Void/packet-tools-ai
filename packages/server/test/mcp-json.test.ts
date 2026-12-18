import { describe, expect, it } from "vitest";
import {
  LIMITE_ALIAS_TOOL,
  aliasDeTool,
  detectarFormato,
  parseMcpConfigJson,
  sanitizarNombreTool,
  slugDeDraft,
} from "@/mcp/jsonConfig";

const CLAUDE = JSON.stringify({
  mcpServers: {
    filesystem: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\datos"],
      env: { API_TOKEN: "secreto-de-prueba" },
    },
    "remoto-sse": { type: "sse", url: "https://mcp.ejemplo.com/sse" },
  },
});

const SUELTO = JSON.stringify({
  name: "Contexto de red",
  url: "http://localhost:7999/mcp",
  headers: { Authorization: "Bearer abc123" },
  description: "Servidor HTTP de pruebas",
});

const ARRAY = JSON.stringify([
  { name: "Servidor A", command: "node", args: ["a.js"] },
  { name: "Servidor B", url: "https://b.ejemplo.com/mcp" },
]);

describe("detectarFormato", () => {
  it("reconoce los tres formatos del importador", () => {
    expect(detectarFormato(JSON.parse(CLAUDE))).toBe("claude");
    expect(detectarFormato(JSON.parse(SUELTO))).toBe("single");
    expect(detectarFormato(JSON.parse(ARRAY))).toBe("array");
  });

  it("marca como desconocido lo que no declara ni 'command' ni 'url'", () => {
    expect(detectarFormato({ foo: 1 })).toBe("desconocido");
    expect(detectarFormato("texto")).toBe("desconocido");
    expect(detectarFormato(null)).toBe("desconocido");
  });
});

describe("parseMcpConfigJson", () => {
  it("parsea el formato de Claude Desktop / VSCode y toma el nombre de la clave", () => {
    const { drafts, errores } = parseMcpConfigJson(CLAUDE);
    expect(errores).toEqual([]);
    expect(drafts).toHaveLength(2);

    const [filesystem, remoto] = drafts;
    expect(filesystem.name).toBe("filesystem");
    expect(filesystem.transport).toBe("STDIO");
    expect(filesystem.command).toBe("npx");
    expect(filesystem.args).toEqual([
      "-y",
      "@modelcontextprotocol/server-filesystem",
      "C:\\datos",
    ]);
    expect(remoto.name).toBe("remoto-sse");
    expect(remoto.transport).toBe("SSE");
    expect(remoto.url).toBe("https://mcp.ejemplo.com/sse");
  });

  it("conserva el 'env' con secretos tal cual: el cifrado es del servicio", () => {
    const { drafts } = parseMcpConfigJson(CLAUDE);
    expect(drafts[0].env).toEqual({ API_TOKEN: "secreto-de-prueba" });
    expect(drafts[0].autoLoad).toBe(false);
    expect(drafts[0].autoApprove).toBe(false);
  });

  it("parsea un servidor suelto y respeta 'headers'", () => {
    const { drafts, errores } = parseMcpConfigJson(SUELTO);
    expect(errores).toEqual([]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      name: "Contexto de red",
      transport: "HTTP",
      url: "http://localhost:7999/mcp",
      headers: { Authorization: "Bearer abc123" },
      description: "Servidor HTTP de pruebas",
    });
  });

  it("parsea el array de servidores", () => {
    const { drafts, errores } = parseMcpConfigJson(ARRAY);
    expect(errores).toEqual([]);
    expect(drafts.map((draft) => [draft.name, draft.transport])).toEqual([
      ["Servidor A", "STDIO"],
      ["Servidor B", "HTTP"],
    ]);
  });

  it("rechaza un JSON malformado sin lanzar", () => {
    const resultado = parseMcpConfigJson("{ mcpServers: ");
    expect(resultado.drafts).toEqual([]);
    expect(resultado.errores[0]).toMatch(/JSON no es válido/);
  });

  it("rechaza un draft sin 'command' ni 'url'", () => {
    const { drafts, errores } = parseMcpConfigJson(
      JSON.stringify({ name: "vacío", args: ["--nada"] }),
    );
    expect(drafts).toEqual([]);
    expect(errores.join(" ")).toMatch(/comando|command/u);
  });

  it("rechaza 'command' y 'url' a la vez y una url que no sea http(s)", () => {
    const doble = parseMcpConfigJson(
      JSON.stringify({ name: "doble", command: "node", url: "http://x/mcp" }),
    );
    expect(doble.drafts).toEqual([]);
    expect(doble.errores[0]).toMatch(/a la vez/);

    const ftp = parseMcpConfigJson(
      JSON.stringify({ name: "ftp", url: "ftp://ejemplo.com/mcp" }),
    );
    expect(ftp.drafts).toEqual([]);
    expect(ftp.errores[0]).toMatch(/http/);
  });

  it("detecta dos entradas con el mismo slug en vez de sobrescribirlas", () => {
    const { drafts, errores } = parseMcpConfigJson(
      JSON.stringify([
        { name: "Mi Servidor", command: "node" },
        { name: "mi-servidor", command: "node" },
      ]),
    );
    expect(drafts).toHaveLength(1);
    expect(errores).toHaveLength(1);
    expect(errores[0]).toMatch(/ya está en el JSON/);
  });

  it("infiere stdio con 'type: stdio' y rechaza un transporte desconocido", () => {
    const stdio = parseMcpConfigJson(
      JSON.stringify({ name: "s", type: "stdio", command: "node" }),
    );
    expect(stdio.drafts[0].transport).toBe("STDIO");

    const raro = parseMcpConfigJson(
      JSON.stringify({ name: "r", type: "grpc", url: "http://x/mcp" }),
    );
    expect(raro.drafts).toEqual([]);
    expect(raro.errores[0]).toMatch(/desconocido/);
  });
});

describe("slugDeDraft", () => {
  it("reutiliza el slugify del repo y es estable ante acentos y mayúsculas", () => {
    expect(slugDeDraft({ name: "Contexto de Red" })).toBe("contexto-de-red");
    expect(slugDeDraft({ name: "Contexto de Red" })).toBe(
      slugDeDraft({ name: "contexto   de  red" }),
    );
  });
});

describe("aliasDeTool", () => {
  it("usa el prefijo mcp__<slug>__<tool> con caracteres permitidos", () => {
    expect(aliasDeTool("mi-servidor", "get/network info")).toBe(
      "mcp__mi-servidor__get_network_info",
    );
    expect(sanitizarNombreTool("!!!")).toBe("tool");
  });

  it("recorta a 64 caracteres con hash determinista para nombres de 200", () => {
    const nombre = `herramienta_${"x".repeat(190)}`;
    const alias = aliasDeTool("servidor", nombre);

    expect(alias).toHaveLength(LIMITE_ALIAS_TOOL);
    expect(alias.startsWith("mcp__servidor__herramienta_")).toBe(true);
    expect(aliasDeTool("servidor", nombre)).toBe(alias);
    expect(alias).toMatch(/_[0-9a-f]{6}$/);
  });

  it("no colisiona dos nombres largos con el mismo prefijo", () => {
    const prefijo = "a".repeat(200);
    const primero = aliasDeTool("s", `${prefijo}_uno`);
    const segundo = aliasDeTool("s", `${prefijo}_dos`);

    expect(primero).toHaveLength(LIMITE_ALIAS_TOOL);
    expect(segundo).toHaveLength(LIMITE_ALIAS_TOOL);
    expect(primero).not.toBe(segundo);
  });

  it("expone la colisión que 'sync' debe desambiguar con sufijo", () => {
    expect(aliasDeTool("s", "get/user")).toBe(aliasDeTool("s", "get_user"));
  });
});
