import { tool } from "@/agent/tools/defineTool";
import { z } from "zod";
import { envConfig } from "@/config/EnvConfig";
import { redactarSecretos } from "@/llm/errors";
import {
  McpError,
  actualizarServidor,
  crearServidor,
  draftDesdeEntrada,
  eliminarServidor,
  esUrlHttp,
  listarServidores,
  obtenerServidor,
  obtenerServidorPorSlug,
  parseMcpConfigJson,
  probarServidor,
  sincronizarServidor,
  type ActualizarServidorEntrada,
  type McpServerDraft,
  type McpServidorConTools,
  type ResultadoSincronizacionMcp,
} from "@/mcp";
import {
  AdminError,
  auditar,
  exigeAdmin,
  exigeStaff,
  responder,
} from "./AdminSupport";

function exigirMcpHabilitado(): void {
  if (!envConfig.MCP_ENABLED) {
    throw new AdminError("El módulo MCP está desactivado (MCP_ENABLED=false).");
  }
}

function exigirStdioPermitido(transport: string, role: string): void {
  if (transport !== "STDIO") return;
  if (role !== "ADMIN") {
    throw new AdminError("El transporte STDIO solo lo puede configurar un ADMIN.");
  }
  if (!envConfig.MCP_ALLOW_STDIO) {
    throw new AdminError(
      "El transporte STDIO está desactivado (MCP_ALLOW_STDIO=false). Usa HTTP o SSE.",
    );
  }
}

async function conMcp<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof McpError) throw new AdminError(error.message);
    throw error;
  }
}

async function resolverServidor(ref: string): Promise<McpServidorConTools> {
  const valor = String(ref ?? "").trim();
  if (!valor) {
    throw new AdminError("Indica el id, slug o nombre del servidor MCP.");
  }
  const porId = await obtenerServidor(valor);
  if (porId) return porId;
  const porSlug = await obtenerServidorPorSlug(valor);
  if (porSlug) return porSlug;

  const minusculas = valor.toLowerCase();
  const servidores = await listarServidores();
  const porNombre = servidores.find(
    (fila) =>
      fila.name.trim().toLowerCase() === minusculas ||
      fila.slug.trim().toLowerCase() === minusculas,
  );
  if (porNombre) return porNombre;

  throw new AdminError(
    `No existe el servidor MCP '${valor}'. Usa listMcpServers para ver los servidores registrados.`,
  );
}

function resumen(fila: McpServidorConTools) {
  return {
    id: fila.id,
    slug: fila.slug,
    name: fila.name,
    description: fila.description,
    transport: fila.transport,
    url: fila.url,
    command: fila.command,
    args: fila.args,
    autoLoad: fila.autoLoad,
    autoApprove: fila.autoApprove,
    enabled: fila.enabled,
    status: fila.status,
    lastError: fila.lastError ? redactarSecretos(fila.lastError) : fila.lastError,
    toolCount: fila.tools.length,
    tools: fila.tools.map((t) => ({
      name: t.name,
      alias: t.alias,
      enabled: t.enabled,
      readOnlyHint: t.readOnlyHint,
      destructiveHint: t.destructiveHint,
    })),
  };
}

async function recargarResumen(id: string, respaldo: Awaited<ReturnType<typeof crearServidor>>) {
  const recargado = await obtenerServidor(id);
  return resumen(recargado ?? { ...respaldo, tools: [] });
}

function redactarMensajeResultado<T extends { message: string }>(resultado: T): T {
  return { ...resultado, message: redactarSecretos(resultado.message) };
}

const TRANSPORTES_MCP = ["STDIO", "HTTP", "SSE"] as const;

const listMcpServersTool = tool(
  async () =>
    responder(async () => {
      exigeStaff("listMcpServers");
      exigirMcpHabilitado();
      const filas = await listarServidores();
      return {
        success: true,
        count: filas.length,
        servers: filas.map(resumen),
      };
    }),
  {
    name: "listMcpServers",
    description:
      "Lista los servidores MCP registrados (id, slug, nombre, transporte, estado, autoLoad/autoApprove y herramientas) sin exponer secretos. Llamala antes de editar, probar, sincronizar o eliminar un servidor para obtener su id/slug real.",
    schema: z.object({}),
  },
);

const createMcpServerTool = tool(
  async (args) =>
    responder(async () => {
      const ctx = exigeStaff("createMcpServer");
      exigirMcpHabilitado();

      let draft: McpServerDraft;
      if (typeof args.json === "string" && args.json.trim()) {
        const analizado = parseMcpConfigJson(args.json);
        if (analizado.errores.length > 0) {
          throw new AdminError(
            `El JSON de servidores MCP no es válido: ${analizado.errores.join("; ")}`,
          );
        }
        if (analizado.drafts.length !== 1) {
          throw new AdminError(
            `createMcpServer necesita exactamente un servidor MCP en 'json' (se detectaron ${analizado.drafts.length}). Registra uno por llamada.`,
          );
        }
        // Fallback documentado: si el JSON no declara args/env/headers, se toman los
        // campos sueltos de nivel superior; el transporte decidirá luego qué aplica.
        draft = {
          ...analizado.drafts[0],
          args: args.args ?? analizado.drafts[0].args,
          env: analizado.drafts[0].env ?? args.env,
          headers: analizado.drafts[0].headers ?? args.headers,
        };
      } else {
        const nombre = typeof args.name === "string" ? args.name.trim() : "";
        if (!nombre) {
          throw new AdminError(
            "Falta 'name' del servidor MCP (o envía 'json' con su configuración).",
          );
        }
        try {
          draft = draftDesdeEntrada(nombre, {
            description: args.description,
            transport: args.transport,
            url: args.url,
            command: args.command,
            args: args.args,
            env: args.env,
            headers: args.headers,
            autoLoad: args.autoLoad,
            autoApprove: args.autoApprove,
          });
        } catch (error) {
          throw new AdminError(error instanceof Error ? error.message : String(error));
        }
      }

      exigirStdioPermitido(draft.transport, ctx.role);

      const fila = await conMcp(() =>
        crearServidor(
          {
            name: draft.name,
            description: draft.description ?? null,
            transport: draft.transport,
            url: draft.url ?? null,
            command: draft.command ?? null,
            args: draft.args ?? null,
            env: draft.transport === "STDIO" ? draft.env ?? null : null,
            headers: draft.transport === "STDIO" ? null : draft.headers ?? null,
            autoLoad: draft.autoLoad ?? args.autoLoad ?? false,
            autoApprove: draft.autoApprove ?? args.autoApprove ?? false,
            enabled: args.enabled !== false,
          },
          ctx.id,
        ),
      );

      let sync: ResultadoSincronizacionMcp | null = null;
      if (args.sync !== false) {
        try {
          sync = redactarMensajeResultado(await sincronizarServidor(fila.id));
        } catch (error) {
          sync = {
            ok: false,
            tools: 0,
            ms: 0,
            message: redactarSecretos(
              error instanceof Error ? error.message : String(error),
            ),
          };
        }
      }

      const server = await recargarResumen(fila.id, fila);
      await auditar({
        accion: "createMcpServer",
        objetivo: fila.name,
        resultado: "ok",
        detalle: {
          id: fila.id,
          slug: fila.slug,
          transport: fila.transport,
          syncOk: sync?.ok ?? null,
        },
      });

      return { success: true, created: true, server, sync };
    }),
  {
    name: "createMcpServer",
    description:
      "Registra un servidor MCP externo desde la petición del usuario. Acepta campos sueltos (name, transport STDIO/HTTP/SSE, url o command+args, env/headers, autoLoad, autoApprove, enabled) o 'json' con los formatos de configuración aceptados (Claude {mcpServers}, array u objeto único; exactamente un servidor). Si 'sync' no es false, sincroniza sus herramientas al crearlo. STDIO soporta cualquier lenguaje instalado (Python, Node, Go, Java, uv/uvx, ejecutables locales…) mediante command+args+env; solo lo puede configurar ADMIN y exige MCP_ALLOW_STDIO. Nunca devuelve secretos.",
    schema: z.object({
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(500).optional(),
      transport: z.enum(TRANSPORTES_MCP).optional(),
      url: z.string().max(2000).optional(),
      command: z
        .string()
        .max(500)
        .optional()
        .describe(
          "Transporte STDIO: ejecutable a lanzar (python, py, npx, node, uv, uvx, java, go, etc.; usa ruta absoluta si no está en PATH)",
        ),
      args: z
        .array(z.string())
        .optional()
        .describe(
          "Transporte STDIO: argumentos del comando, un elemento por argumento (p. ej. ['-m','mi_servidor'] o ['server.py'])",
        ),
      env: z.record(z.string(), z.string()).optional(),
      headers: z.record(z.string(), z.string()).optional(),
      autoLoad: z.boolean().optional(),
      autoApprove: z.boolean().optional(),
      enabled: z.boolean().optional(),
      json: z.string().max(200_000).optional(),
      sync: z.boolean().optional(),
    }),
  },
);

const updateMcpServerTool = tool(
  async (args) =>
    responder(async () => {
      const ctx = exigeStaff("updateMcpServer");
      exigirMcpHabilitado();
      const existente = await resolverServidor(args.id);

      const transportFinal = args.transport ?? existente.transport;
      exigirStdioPermitido(transportFinal, ctx.role);

      if (
        typeof args.url === "string" &&
        args.url.trim() &&
        transportFinal !== "STDIO" &&
        !esUrlHttp(args.url.trim())
      ) {
        throw new AdminError(
          "La 'url' del servidor MCP debe ser una URL http:// o https://.",
        );
      }

      const tocoConexion =
        args.transport !== undefined ||
        args.url !== undefined ||
        args.command !== undefined ||
        args.args !== undefined ||
        args.env !== undefined ||
        args.headers !== undefined ||
        args.removeEnvKeys !== undefined ||
        args.removeHeaderKeys !== undefined;

      const cambios: ActualizarServidorEntrada = {};
      if (args.name !== undefined) cambios.name = args.name;
      if (args.description !== undefined) cambios.description = args.description;
      if (args.transport !== undefined) cambios.transport = args.transport;
      if (args.url !== undefined) cambios.url = args.url;
      if (args.command !== undefined) cambios.command = args.command;
      if (args.args !== undefined) cambios.args = args.args;
      if (args.env !== undefined) cambios.env = args.env;
      if (args.headers !== undefined) cambios.headers = args.headers;
      if (args.removeEnvKeys !== undefined) cambios.removeEnvKeys = args.removeEnvKeys;
      if (args.removeHeaderKeys !== undefined) cambios.removeHeaderKeys = args.removeHeaderKeys;
      if (args.autoLoad !== undefined) cambios.autoLoad = args.autoLoad;
      if (args.autoApprove !== undefined) cambios.autoApprove = args.autoApprove;
      if (args.enabled !== undefined) cambios.enabled = args.enabled;

      const actualizado = await conMcp(() =>
        actualizarServidor(existente.id, cambios),
      );

      let sync: ResultadoSincronizacionMcp | null = null;
      if (args.sync === true || (args.sync !== false && tocoConexion)) {
        try {
          sync = redactarMensajeResultado(await sincronizarServidor(actualizado.id));
        } catch (error) {
          sync = {
            ok: false,
            tools: 0,
            ms: 0,
            message: redactarSecretos(
              error instanceof Error ? error.message : String(error),
            ),
          };
        }
      }

      const server = await recargarResumen(actualizado.id, actualizado);
      await auditar({
        accion: "updateMcpServer",
        objetivo: actualizado.name,
        resultado: "ok",
        detalle: {
          id: actualizado.id,
          slug: actualizado.slug,
          transport: actualizado.transport,
          syncOk: sync?.ok ?? null,
        },
      });

      return {
        success: true,
        updated: true,
        server,
        ...(sync ? { sync } : {}),
      };
    }),
  {
    name: "updateMcpServer",
    description:
      "Actualiza un servidor MCP existente (id/slug/nombre) cambiando solo los campos indicados. Permite name, description, transport, url, command, args, env, headers (mapa completo o removeEnvKeys/removeHeaderKeys) y flags autoLoad/autoApprove/enabled. Si se toca la conexión o sync=true, sincroniza las herramientas. STDIO solo ADMIN y con MCP_ALLOW_STDIO. Nunca devuelve secretos.",
    schema: z.object({
      id: z.string().min(1).describe("Id, slug o nombre del servidor MCP"),
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(500).nullable().optional(),
      transport: z.enum(TRANSPORTES_MCP).optional(),
      url: z.string().max(2000).optional(),
      command: z
        .string()
        .max(500)
        .optional()
        .describe(
          "Transporte STDIO: ejecutable a lanzar (python, py, npx, node, uv, uvx, java, go, etc.; usa ruta absoluta si no está en PATH)",
        ),
      args: z
        .array(z.string())
        .optional()
        .describe(
          "Transporte STDIO: argumentos del comando, un elemento por argumento (p. ej. ['-m','mi_servidor'] o ['server.py'])",
        ),
      env: z.record(z.string(), z.string()).optional(),
      headers: z.record(z.string(), z.string()).optional(),
      removeEnvKeys: z.array(z.string()).optional(),
      removeHeaderKeys: z.array(z.string()).optional(),
      autoLoad: z.boolean().optional(),
      autoApprove: z.boolean().optional(),
      enabled: z.boolean().optional(),
      sync: z.boolean().optional(),
    }),
  },
);

const deleteMcpServerTool = tool(
  async ({ id }) =>
    responder(async () => {
      exigeAdmin("deleteMcpServer");
      exigirMcpHabilitado();
      const fila = await resolverServidor(id);
      await conMcp(() => eliminarServidor(fila.id));
      await auditar({
        accion: "deleteMcpServer",
        objetivo: fila.name,
        resultado: "ok",
        detalle: { id: fila.id, slug: fila.slug },
      });
      return {
        success: true,
        deletedId: fila.id,
        slug: fila.slug,
        name: fila.name,
      };
    }),
  {
    name: "deleteMcpServer",
    description:
      "Elimina permanentemente un servidor MCP registrado (id/slug/nombre). Es destructivo: requiere rol ADMIN y confirmación del usuario. No borra nada de otros sistemas externos.",
    schema: z.object({
      id: z.string().min(1).describe("Id, slug o nombre del servidor MCP"),
    }),
  },
);

const testMcpServerTool = tool(
  async ({ id }) =>
    responder(async () => {
      exigeStaff("testMcpServer");
      exigirMcpHabilitado();
      const fila = await resolverServidor(id);
      const result = redactarMensajeResultado(
        await conMcp(() => probarServidor(fila.id)),
      );
      return { success: true, result };
    }),
  {
    name: "testMcpServer",
    description:
      "Prueba la conexión real con un servidor MCP registrado (id/slug/nombre) y devuelve sus herramientas y latencia, sin exponer secretos. Es de solo lectura.",
    schema: z.object({
      id: z.string().min(1).describe("Id, slug o nombre del servidor MCP"),
    }),
  },
);

const syncMcpServerTool = tool(
  async ({ id }) =>
    responder(async () => {
      exigeStaff("syncMcpServer");
      exigirMcpHabilitado();
      const fila = await resolverServidor(id);
      const result = redactarMensajeResultado(
        await conMcp(() => sincronizarServidor(fila.id)),
      );
      await auditar({
        accion: "syncMcpServer",
        objetivo: fila.name,
        resultado: result.ok ? "ok" : "error",
        detalle: { id: fila.id, tools: result.tools, ok: result.ok },
      });
      return { success: true, sync: result };
    }),
  {
    name: "syncMcpServer",
    description:
      "Sincroniza el catálogo de herramientas de un servidor MCP existente (id/slug/nombre) y devuelve ok/tools/ms/message. Un fallo remoto se informa en sync.ok=false sin romper el turno. Es reversible.",
    schema: z.object({
      id: z.string().min(1).describe("Id, slug o nombre del servidor MCP"),
    }),
  },
);

export const MCP_ADMIN_TOOLS = [
  listMcpServersTool,
  createMcpServerTool,
  updateMcpServerTool,
  deleteMcpServerTool,
  testMcpServerTool,
  syncMcpServerTool,
] as const;

export const MCP_ADMIN_TOOLS_STAFF = MCP_ADMIN_TOOLS.filter(
  (t) => t.name !== "deleteMcpServer",
);
