import { Router, type Response } from "express";
import { z } from "zod";
import { authMiddleware } from "@/middleware/auth.middleware";
import { requireRoles } from "@/middleware/role.middleware";
import { envConfig } from "@/config/EnvConfig";
import { Role } from "@/prisma/generated/enums";
import {
  McpError,
  actualizarServidor,
  crearDesdeDrafts,
  crearServidor,
  definirToolHabilitada,
  eliminarServidor,
  esUrlHttp,
  listarServidores,
  obtenerServidor,
  parseMcpConfigJson,
  probarServidor,
  redactarUrlEnTexto,
  secretosEnmascarados,
  sincronizarServidor,
  slugDeDraft,
  urlPublica,
  type ActualizarServidorEntrada,
  type CodigoErrorMcp,
  type CrearServidorEntrada,
  type McpServidorConTools,
  type McpServerDraft,
  type McpTransport,
  type ResultadoPruebaMcp,
  type ResultadoSincronizacionMcp,
  type SecretosEnmascarados,
} from "@/mcp";

const router = Router();

router.use(authMiddleware);

// El módulo apagado responde 503 (no 404): el recurso existe, está desactivado por
// configuración. Se distingue así de un id inexistente, que sigue siendo 404 uniforme.
router.use((_req, res, next) => {
  if (!envConfig.MCP_ENABLED) {
    res.status(503).json({
      success: false,
      message: "El módulo MCP está desactivado (MCP_ENABLED=false).",
      data: null,
    });
    return;
  }
  next();
});

const MARCA_SECRETO = "[configured]";

const ESTADO_POR_CODIGO: Record<CodigoErrorMcp, number> = {
  NO_ENCONTRADO: 404,
  TOOL_NO_ENCONTRADA: 404,
  DUPLICADO: 409,
  CONFIG: 400,
  CONEXION: 502,
  TIMEOUT: 502,
  SIN_RESOLUTOR: 502,
};

const transporteSchema = z.enum(["STDIO", "HTTP", "SSE"]);
const mapaSecretos = z.record(z.string().max(120), z.string().max(4000));

/**
 * SSRF: la `url` solo puede ser `http:`/`https:`. `z.string().url()` acepta `file:`,
 * `gopher:` o `javascript:`, así que el esquema se valida con `new URL()` y se refuerza en
 * `McpService.validarConexion` (segunda barrera para import/test/futuros llamadores).
 */
const urlSchema = z
  .string()
  .trim()
  .max(2000)
  .url("La 'url' no es válida")
  .refine((valor) => esUrlHttp(valor), {
    message: "La 'url' debe empezar por http:// o https://",
  })
  .nullish();

/** Un `command` vacío o con caracteres de control no es un ejecutable válido. */
const commandSchema = z
  .string()
  .trim()
  .min(1, "El 'command' no puede estar vacío")
  .max(1000)
  .refine((valor) => !/[\u0000-\u001f\u007f]/.test(valor), {
    message: "El 'command' no admite caracteres de control",
  })
  .nullish();

const camposServidor = {
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullish(),
  transport: transporteSchema.optional(),
  url: urlSchema,
  command: commandSchema,
  args: z.array(z.string().max(1000)).max(100).nullish(),
  env: mapaSecretos.nullish(),
  headers: mapaSecretos.nullish(),
  autoLoad: z.boolean().optional(),
  autoApprove: z.boolean().optional(),
  enabled: z.boolean().optional(),
};

const cuerpoCrear = z
  .object({
    ...camposServidor,
    json: z.string().min(1).max(200_000).optional(),
  })
  .refine((valor) => Boolean(valor.json) || Boolean(valor.name), {
    message: "Indica 'name' o pega un 'json'.",
    path: ["name"],
  });

const cuerpoActualizar = z.object({
  ...camposServidor,
  json: z.string().min(1).max(200_000).optional(),
  removeEnvKeys: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  removeHeaderKeys: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
});

const cuerpoJson = z.object({ json: z.string().min(1).max(200_000) });

const cuerpoTool = z.object({ enabled: z.boolean() });

function mensajeDeError(error: unknown, url?: string | null): string {
  const crudo =
    error instanceof McpError
      ? error.message
      : error instanceof Error && error.message.trim()
        ? error.message.trim()
        : String(error ?? "error desconocido");
  return redactarUrlEnTexto(crudo, url).slice(0, 300);
}

function responderMcpError(res: Response, error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  const estado = ESTADO_POR_CODIGO[error.codigo] ?? 400;
  res.status(estado).json({ success: false, message: error.message, data: null });
  return true;
}

function noEncontrado(res: Response, mensaje = "Servidor MCP no encontrado"): void {
  res.status(404).json({ success: false, message: mensaje, data: null });
}

function toDto(
  fila: McpServidorConTools,
  secretos: SecretosEnmascarados | undefined,
  resumidas = false,
) {
  return {
    id: fila.id,
    slug: fila.slug,
    name: fila.name,
    description: fila.description,
    transport: fila.transport,
    url: fila.url,
    command: fila.command,
    args: Array.isArray(fila.args)
      ? fila.args.filter((valor): valor is string => typeof valor === "string")
      : [],
    env: secretos?.env ?? null,
    headers: secretos?.headers ?? null,
    autoLoad: fila.autoLoad,
    autoApprove: fila.autoApprove,
    enabled: fila.enabled,
    status: fila.status,
    lastError: fila.lastError,
    lastCheckedAt: fila.lastCheckedAt,
    syncedAt: fila.syncedAt,
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
    createdById: fila.createdById,
    toolCount: fila.tools.length,
    tools: fila.tools.map((tool) => ({
      id: tool.id,
      name: tool.name,
      alias: tool.alias,
      description: tool.description,
      readOnlyHint: tool.readOnlyHint,
      destructiveHint: tool.destructiveHint,
      enabled: tool.enabled,
      syncedAt: tool.syncedAt,
      ...(resumidas ? {} : { inputSchema: tool.inputSchema }),
    })),
  };
}

/**
 * El borrador del importador nunca devuelve los secretos pegados: solo sus claves, y la
 * `url` pasa por `urlPublica()` (igual que el DTO de los servidores guardados), para que
 * `preview` no filtre el `userinfo` ni un `?token=`.
 */
function draftSeguro(draft: McpServerDraft) {
  const claves = (mapa: Record<string, string> | undefined) =>
    mapa
      ? Object.fromEntries(Object.keys(mapa).map((clave) => [clave, MARCA_SECRETO]))
      : undefined;
  const env = claves(draft.env);
  const headers = claves(draft.headers);
  return {
    ...draft,
    slug: slugDeDraft(draft),
    ...(draft.url !== undefined ? { url: urlPublica(draft.url) } : {}),
    ...(env ? { env } : {}),
    ...(headers ? { headers } : {}),
  };
}

function entradaDesdeDraft(draft: McpServerDraft): CrearServidorEntrada {
  return {
    name: draft.name,
    description: draft.description ?? null,
    transport: draft.transport,
    url: draft.url ?? null,
    command: draft.command ?? null,
    args: draft.args ?? null,
    env: draft.env ?? null,
    headers: draft.headers ?? null,
    autoLoad: draft.autoLoad,
    autoApprove: draft.autoApprove,
  };
}

function entradaDesdeCuerpo(body: z.infer<typeof cuerpoCrear>): CrearServidorEntrada {
  const transport: McpTransport = body.transport ?? (body.command ? "STDIO" : "HTTP");
  return {
    name: (body.name ?? "").trim(),
    description: body.description ?? null,
    transport,
    url: body.url ?? null,
    command: body.command ?? null,
    args: body.args ?? null,
    env: body.env ?? null,
    headers: body.headers ?? null,
    autoLoad: body.autoLoad,
    autoApprove: body.autoApprove,
    enabled: body.enabled,
  };
}

/** stdio ejecuta procesos hijo: crear o pasar a stdio queda reservado a ADMIN. */
function exigeAdmin(role: string, transportes: readonly McpTransport[]): boolean {
  return role !== Role.ADMIN && transportes.includes("STDIO");
}

/** `MCP_ALLOW_STDIO=false` rechaza stdio incluso para ADMIN, al crear o al cambiar a él. */
function rechazarSiStdio(res: Response, transportes: readonly McpTransport[]): boolean {
  if (!transportes.includes("STDIO") || envConfig.MCP_ALLOW_STDIO) return false;
  res.status(403).json({
    success: false,
    message: "El transporte stdio está desactivado (MCP_ALLOW_STDIO=false). Use HTTP o SSE.",
    data: null,
  });
  return true;
}

async function dtoDe(id: string, resumidas = false) {
  const fila = await obtenerServidor(id);
  if (!fila) return null;
  const secretos = await secretosEnmascarados([id]);
  return toDto(fila, secretos.get(id), resumidas);
}

router.get("/", async (req, res, next) => {
  try {
    const resumidas = ["1", "true"].includes(String(req.query.resumidas ?? ""));
    const filas = await listarServidores();
    const secretos = await secretosEnmascarados(filas.map((fila) => fila.id));
    res.json({
      success: true,
      message: "Servidores MCP obtenidos",
      data: filas.map((fila) => toDto(fila, secretos.get(fila.id), resumidas)),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/preview", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const body = cuerpoJson.parse(req.body ?? {});
    const { drafts, errores } = parseMcpConfigJson(body.json);
    if (drafts.length === 0) {
      res.status(400).json({
        success: false,
        message: errores[0] ?? "El JSON no declara ningún servidor MCP",
        data: { servidores: [], errores },
      });
      return;
    }
    res.json({
      success: true,
      message: errores.length > 0 ? "Revisa los errores del JSON" : "JSON válido",
      data: { servidores: drafts.map(draftSeguro), errores },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/import", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const body = cuerpoJson.parse(req.body ?? {});
    const { drafts, errores } = parseMcpConfigJson(body.json);
    if (drafts.length === 0) {
      res.status(400).json({
        success: false,
        message: errores[0] ?? "El JSON no declara ningún servidor importable",
        data: { creados: 0, conflictos: [], errores },
      });
      return;
    }
    if (rechazarSiStdio(res, drafts.map((draft) => draft.transport))) return;
    if (exigeAdmin(req.user!.role, drafts.map((draft) => draft.transport))) {
      res.status(403).json({
        success: false,
        message: "El transporte stdio solo lo puede configurar un ADMIN",
        data: null,
      });
      return;
    }

    const resultado = await crearDesdeDrafts(drafts, req.user!.id);
    resultado.errores.unshift(...errores);
    res.json({
      success: true,
      message: `${resultado.creados} servidor(es) importado(s)`,
      data: resultado,
    });
  } catch (error) {
    if (responderMcpError(res, error)) return;
    next(error);
  }
});

router.patch("/tools/:toolId", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const body = cuerpoTool.parse(req.body ?? {});
    const tool = await definirToolHabilitada(String(req.params.toolId), body.enabled);
    if (!tool) {
      noEncontrado(res, "Herramienta MCP no encontrada");
      return;
    }
    res.json({ success: true, message: "Herramienta MCP actualizada", data: tool });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const dto = await dtoDe(String(req.params.id));
    if (!dto) {
      noEncontrado(res);
      return;
    }
    res.json({ success: true, message: "Servidor MCP obtenido", data: dto });
  } catch (error) {
    next(error);
  }
});

router.post("/", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const body = cuerpoCrear.parse(req.body ?? {});

    let entrada: CrearServidorEntrada;
    if (body.json) {
      const { drafts, errores } = parseMcpConfigJson(body.json);
      if (errores.length > 0) {
        res.status(400).json({
          success: false,
          message: errores.join(" "),
          data: { errores },
        });
        return;
      }
      if (drafts.length !== 1) {
        res.status(400).json({
          success: false,
          message: "El JSON declara más de un servidor: usa POST /api/mcp/import",
          data: null,
        });
        return;
      }
      entrada = entradaDesdeDraft(drafts[0]);
    } else {
      entrada = entradaDesdeCuerpo(body);
    }

    if (rechazarSiStdio(res, [entrada.transport])) return;
    if (exigeAdmin(req.user!.role, [entrada.transport])) {
      res.status(403).json({
        success: false,
        message: "El transporte stdio solo lo puede configurar un ADMIN",
        data: null,
      });
      return;
    }

    const fila = await crearServidor(entrada, req.user!.id);
    const dto = await dtoDe(fila.id);
    res.status(201).json({ success: true, message: "Servidor MCP creado", data: dto });
  } catch (error) {
    if (responderMcpError(res, error)) return;
    next(error);
  }
});

router.put("/:id", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const body = cuerpoActualizar.parse(req.body ?? {});
    const existente = await obtenerServidor(id);
    if (!existente) {
      noEncontrado(res);
      return;
    }

    let cambios: ActualizarServidorEntrada;
    let transportFinal: McpTransport;
    if (body.json) {
      const { drafts, errores } = parseMcpConfigJson(body.json);
      if (errores.length > 0) {
        res.status(400).json({
          success: false,
          message: errores.join(" "),
          data: { errores },
        });
        return;
      }
      if (drafts.length !== 1) {
        res.status(400).json({
          success: false,
          message: "El JSON declara más de un servidor: edítalos uno a uno",
          data: null,
        });
        return;
      }
      cambios = entradaDesdeDraft(drafts[0]);
      transportFinal = cambios.transport ?? existente.transport;
    } else {
      cambios = {};
      if (body.name !== undefined) cambios.name = body.name;
      if (body.description !== undefined) cambios.description = body.description ?? null;
      if (body.transport !== undefined) cambios.transport = body.transport;
      if (body.url !== undefined) cambios.url = body.url ?? null;
      if (body.command !== undefined) cambios.command = body.command ?? null;
      if (body.args !== undefined) cambios.args = body.args ?? null;
      if (body.env !== undefined) cambios.env = body.env ?? null;
      if (body.headers !== undefined) cambios.headers = body.headers ?? null;
      if (body.autoLoad !== undefined) cambios.autoLoad = body.autoLoad;
      if (body.autoApprove !== undefined) cambios.autoApprove = body.autoApprove;
      if (body.enabled !== undefined) cambios.enabled = body.enabled;
      transportFinal = body.transport ?? existente.transport;
    }

    if (body.removeEnvKeys !== undefined) cambios.removeEnvKeys = body.removeEnvKeys;
    if (body.removeHeaderKeys !== undefined) cambios.removeHeaderKeys = body.removeHeaderKeys;

    if (rechazarSiStdio(res, [transportFinal])) return;
    if (exigeAdmin(req.user!.role, [transportFinal])) {
      res.status(403).json({
        success: false,
        message: "Cambiar a stdio solo lo puede hacer un ADMIN",
        data: null,
      });
      return;
    }

    await actualizarServidor(id, cambios);
    res.json({ success: true, message: "Servidor MCP actualizado", data: await dtoDe(id) });
  } catch (error) {
    if (responderMcpError(res, error)) return;
    next(error);
  }
});

router.delete("/:id", requireRoles(Role.ADMIN), async (req, res, next) => {
  try {
    await eliminarServidor(String(req.params.id));
    res.json({ success: true, message: "Servidor MCP eliminado", data: null });
  } catch (error) {
    if (responderMcpError(res, error)) return;
    next(error);
  }
});

router.post("/:id/test", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const existente = await obtenerServidor(id);
    if (!existente) {
      noEncontrado(res);
      return;
    }

    let resultado: ResultadoPruebaMcp;
    try {
      resultado = await probarServidor(id);
    } catch (error) {
      resultado = {
        ok: false,
        tools: [],
        ms: 0,
        message: mensajeDeError(error, existente.url),
      };
    }

    const sincronizar = ["1", "true"].includes(String(req.query.sync ?? ""));
    let sync: ResultadoSincronizacionMcp | null = null;
    if (resultado.ok && sincronizar) {
      try {
        sync = await sincronizarServidor(id);
      } catch (error) {
        sync = {
          ok: false,
          tools: 0,
          ms: 0,
          message: mensajeDeError(error, existente.url),
        };
      }
    }

    res.json({
      success: true,
      message: resultado.message,
      data: { ...resultado, ...(sync ? { sync } : {}) },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/sync", requireRoles(Role.ADMIN, Role.STAFF), async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const existente = await obtenerServidor(id);
    if (!existente) {
      noEncontrado(res);
      return;
    }

    const resultado = await sincronizarServidor(id);
    if (!resultado.ok) {
      res.status(502).json({ success: false, message: resultado.message, data: resultado });
      return;
    }
    res.json({ success: true, message: resultado.message, data: resultado });
  } catch (error) {
    if (responderMcpError(res, error)) return;
    next(error);
  }
});

export default router;
