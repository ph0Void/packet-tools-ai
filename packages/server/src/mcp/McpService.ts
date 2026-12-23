import { Prisma } from "@/prisma/generated/client";
import type { McpTransport } from "@/prisma/generated/enums";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { slugify } from "@/agent/skills/slug";
import { decryptSecret, encryptSecret } from "@/llm/secrets";
import { mcpClientPool } from "./McpClientPool";
import { emitRealtimeEvent } from "@/sockets/realtime";
import { redactarUrlEnTexto, urlPublica } from "./dto";
import { aliasDeTool, esUrlHttp } from "./jsonConfig";
import {
  McpError,
  type McpConexion,
  type McpEstado,
  type McpServerDraft,
  type McpToolConServidor,
  type McpToolRemoto,
  type McpToolSnapshot,
} from "./types";

/**
 * Única capa de escritura sobre `McpServer`/`McpTool` (mismo patrón que `SkillBaseService`):
 * el router, el importador y el agente pasan por aquí o los caminos divergen.
 *
 * Los blobs cifrados **no** salen de este módulo: los selects públicos los omiten,
 * `cargarConexion()` es la única función que los descifra completos (para el pool) y
 * `secretosEnmascarados()` descifra solo para publicar las claves con el valor enmascarado.
 */

const TRANSPORTES: readonly McpTransport[] = ["STDIO", "HTTP", "SSE"];

const MASCARA_SECRETO = "[configured]";

const SELECT_TOOL = {
  id: true,
  mcpServerId: true,
  name: true,
  alias: true,
  description: true,
  inputSchema: true,
  annotations: true,
  readOnlyHint: true,
  destructiveHint: true,
  enabled: true,
  syncedAt: true,
} as const;

const SELECT_SERVIDOR = {
  id: true,
  slug: true,
  name: true,
  description: true,
  transport: true,
  url: true,
  command: true,
  args: true,
  autoLoad: true,
  autoApprove: true,
  enabled: true,
  status: true,
  lastError: true,
  lastCheckedAt: true,
  syncedAt: true,
  createdAt: true,
  updatedAt: true,
  createdById: true,
} as const;

export type McpServidorRow = Prisma.McpServerGetPayload<{
  select: typeof SELECT_SERVIDOR;
}>;

export type McpServidorConTools = McpServidorRow & {
  tools: Prisma.McpToolGetPayload<{ select: typeof SELECT_TOOL }>[];
};

/**
 * `env`/`headers` en `null` borran el mapa completo y `removeEnvKeys`/`removeHeaderKeys`
 * eliminan claves concretas del mapa cifrado guardado; ambas cosas se aplican **antes** de
 * fusionar los valores nuevos, así que quitar y volver a poner la misma clave en la misma
 * petición deja el valor nuevo.
 */
export interface CrearServidorEntrada {
  name: string;
  description?: string | null;
  transport: McpTransport;
  url?: string | null;
  command?: string | null;
  args?: string[] | null;
  env?: Record<string, string> | null;
  headers?: Record<string, string> | null;
  removeEnvKeys?: string[];
  removeHeaderKeys?: string[];
  autoLoad?: boolean;
  autoApprove?: boolean;
  enabled?: boolean;
}

export type ActualizarServidorEntrada = Partial<Omit<CrearServidorEntrada, "name">> & {
  name?: string;
};

export interface ResultadoPruebaMcp {
  ok: boolean;
  tools: Array<{ name: string; description: string | null; readOnlyHint: boolean; destructiveHint: boolean }>;
  ms: number;
  message: string;
}

export interface ResultadoSincronizacionMcp {
  ok: boolean;
  tools: number;
  ms: number;
  message: string;
}

export interface ResultadoImportacionMcp {
  creados: number;
  conflictos: string[];
  errores: string[];
}

function normalizarTransporte(valor: unknown): McpTransport {
  const texto = String(valor ?? "").trim().toUpperCase();
  const encontrado = TRANSPORTES.find((item) => item === texto);
  if (!encontrado) {
    throw new McpError("CONFIG", `Transporte MCP '${String(valor)}' no válido.`);
  }
  return encontrado;
}

/**
 * Prisma 7 valida el enum al leer: la escritura no puede confiar en SQLite.
 *
 * Segunda barrera de validación (la primera es el zod del router): ninguna vía —importador,
 * `test`, futuros llamadores— puede persistir una URL que no sea `http:`/`https:` ni un
 * `command` vacío o con caracteres de control.
 */
function validarConexion(
  transport: McpTransport,
  url: string | null | undefined,
  command: string | null | undefined,
): void {
  if (transport === "STDIO") {
    if (!command) {
      throw new McpError("CONFIG", "El transporte stdio exige 'command'.");
    }
    if (/[\u0000-\u001f\u007f]/.test(command)) {
      throw new McpError(
        "CONFIG",
        "El 'command' del transporte stdio no admite caracteres de control.",
      );
    }
    return;
  }
  if (!url) {
    throw new McpError("CONFIG", `El transporte ${transport} exige 'url'.`);
  }
  if (!esUrlHttp(url)) {
    throw new McpError(
      "CONFIG",
      "La 'url' del servidor MCP debe ser una URL http:// o https://.",
    );
  }
}

/**
 * Cifra un mapa de secretos. `"[configured]"` significa "no tocar lo guardado" (convención
 * de `safe()`): si todas las entradas vienen enmascaradas se devuelve `undefined`.
 */
function cifrarMapa(valor: Record<string, string> | null | undefined): string | null | undefined {
  if (!valor) return undefined;
  const claves = Object.keys(valor);
  if (claves.length === 0) return null;

  const limpio: Record<string, string> = {};
  for (const [clave, texto] of Object.entries(valor)) {
    const nombre = clave.trim();
    const contenido = String(texto ?? "").trim();
    if (!nombre || !contenido || contenido === MASCARA_SECRETO) continue;
    limpio[nombre] = contenido;
  }
  if (Object.keys(limpio).length === 0) return undefined;
  return encryptSecret(JSON.stringify(limpio));
}

/**
 * Actualiza un mapa de secretos ya guardado: primero elimina `remove*Keys` y después fusiona
 * los valores nuevos (una entrada `"[configured]"` conserva la clave existente). Con
 * `mapa === null` el mapa completo se borra, y si la petición no toca el mapa devuelve
 * `undefined` para no reescribirlo.
 */
function aplicarSecretos(
  actual: string | null,
  mapa: Record<string, string> | null | undefined,
  eliminar: readonly string[] | undefined,
): string | null | undefined {
  const aEliminar = new Set(
    (eliminar ?? []).map((clave) => clave.trim()).filter((clave) => clave.length > 0),
  );
  if (mapa === undefined && aEliminar.size === 0) return undefined;
  if (mapa === null) return null;

  const fusionado: Record<string, string> = { ...(descifrarMapa(actual) ?? {}) };
  for (const clave of aEliminar) delete fusionado[clave];
  for (const [clave, texto] of Object.entries(mapa ?? {})) {
    const nombre = clave.trim();
    const contenido = String(texto ?? "").trim();
    if (!nombre || !contenido || contenido === MASCARA_SECRETO) continue;
    fusionado[nombre] = contenido;
  }
  return Object.keys(fusionado).length > 0
    ? encryptSecret(JSON.stringify(fusionado))
    : null;
}

function descifrarMapa(payload: string | null | undefined): Record<string, string> | undefined {
  if (!payload) return undefined;
  try {
    const crudo = JSON.parse(decryptSecret(payload)) as unknown;
    if (typeof crudo !== "object" || crudo === null || Array.isArray(crudo)) return undefined;
    const mapa: Record<string, string> = {};
    for (const [clave, valor] of Object.entries(crudo as Record<string, unknown>)) {
      if (typeof valor === "string") mapa[clave] = valor;
    }
    return Object.keys(mapa).length > 0 ? mapa : undefined;
  } catch {
    return undefined;
  }
}

function mensajeDeError(error: unknown, url?: string | null): string {
  const crudo =
    error instanceof McpError
      ? error.message
      : error instanceof Error && error.message.trim()
        ? error.message.trim()
        : String(error ?? "error desconocido");
  return redactarUrlEnTexto(crudo, url).slice(0, 300);
}

function esSlugDuplicado(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }
  const target = String((error as { meta?: { target?: unknown } }).meta?.target ?? "");
  // SQLite no siempre rellena `meta.target`: en `McpServer` el único campo único es
  // `slug` (el id es cuid), así que un P2002 en este create solo puede ser ese conflicto.
  return target === "" || target.includes("slug");
}

/**
 * La `url` que sale del servicio va enmascarada: el `userinfo` y los parámetros de query que
 * parezcan secretos solo existen en la fila completa que lee `cargarConexion` para conectar.
 */
function conUrlPublica<T extends McpServidorRow>(fila: T): T {
  return { ...fila, url: urlPublica(fila.url) };
}

export async function listarServidores(): Promise<McpServidorConTools[]> {
  const filas = await prismaClient.mcpServer.findMany({
    select: { ...SELECT_SERVIDOR, tools: { select: SELECT_TOOL, orderBy: { name: "asc" } } },
    orderBy: { name: "asc" },
  });
  return filas.map(conUrlPublica);
}

export async function obtenerServidor(id: string): Promise<McpServidorConTools | null> {
  const fila = await prismaClient.mcpServer.findUnique({
    where: { id },
    select: { ...SELECT_SERVIDOR, tools: { select: SELECT_TOOL, orderBy: { name: "asc" } } },
  });
  return fila ? conUrlPublica(fila) : null;
}

export async function obtenerServidorPorSlug(
  slug: string,
): Promise<McpServidorConTools | null> {
  const fila = await prismaClient.mcpServer.findUnique({
    where: { slug },
    select: { ...SELECT_SERVIDOR, tools: { select: SELECT_TOOL, orderBy: { name: "asc" } } },
  });
  return fila ? conUrlPublica(fila) : null;
}

export async function crearServidor(
  entrada: CrearServidorEntrada,
  actorId?: string | null,
): Promise<McpServidorRow> {
  const transport = normalizarTransporte(entrada.transport);
  const url = entrada.url?.trim() || null;
  const command = entrada.command?.trim() || null;
  validarConexion(transport, url, command);

  try {
    const fila = await prismaClient.mcpServer.create({
      data: {
        slug: slugify(entrada.name),
        name: entrada.name.trim(),
        description: entrada.description?.trim() || null,
        transport,
        url: transport === "STDIO" ? null : url,
        command: transport === "STDIO" ? command : null,
        args: entrada.args && entrada.args.length > 0 ? entrada.args : Prisma.DbNull,
        envEncrypted: cifrarMapa(entrada.env) ?? null,
        headersEncrypted: cifrarMapa(entrada.headers) ?? null,
        autoLoad: entrada.autoLoad === true,
        autoApprove: entrada.autoApprove === true,
        enabled: entrada.enabled !== false,
        createdById: actorId ?? null,
      },
      select: SELECT_SERVIDOR,
    });
    emitRealtimeEvent("mcp:changed", { action: "created", id: fila.id });
    return conUrlPublica(fila);
  } catch (error) {
    if (esSlugDuplicado(error)) {
      throw new McpError(
        "DUPLICADO",
        `Ya existe un servidor MCP con el identificador '${slugify(entrada.name)}'.`,
      );
    }
    throw error;
  }
}

/**
 * La API devuelve la `url` enmascarada (`urlPublica`): si el formulario la reenvía tal cual
 * trae `"[configured]"` y hay que conservar la guardada. Una URL idéntica a la actual o a su
 * versión pública tampoco se reescribe; solo una distinta y limpia reemplaza.
 */
function resolverUrl(actual: string | null, entrante: string | null | undefined): string | null {
  if (entrante === undefined) return actual;
  if (entrante === null) return null;
  const limpia = entrante.trim() || null;
  if (!limpia) return null;
  if (limpia.includes(MASCARA_SECRETO)) return actual;
  if (limpia === actual || limpia === urlPublica(actual)) return actual;
  return limpia;
}

export async function actualizarServidor(
  id: string,
  cambios: ActualizarServidorEntrada,
): Promise<McpServidorRow> {
  const existente = await prismaClient.mcpServer.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      transport: true,
      url: true,
      command: true,
      envEncrypted: true,
      headersEncrypted: true,
    },
  });
  if (!existente) throw new McpError("NO_ENCONTRADO", `No existe el servidor MCP '${id}'.`);

  const transport = cambios.transport
    ? normalizarTransporte(cambios.transport)
    : existente.transport;
  const url = resolverUrl(existente.url, cambios.url);
  const command =
    cambios.command !== undefined ? cambios.command?.trim() || null : existente.command;
  validarConexion(transport, url, command);
  const urlGuardada = transport === "STDIO" ? null : url;

  const env = aplicarSecretos(existente.envEncrypted, cambios.env, cambios.removeEnvKeys);
  const headers = aplicarSecretos(
    existente.headersEncrypted,
    cambios.headers,
    cambios.removeHeaderKeys,
  );

  const fila = await prismaClient.mcpServer.update({
    where: { id },
    data: {
      ...(cambios.name !== undefined ? { name: cambios.name.trim() } : {}),
      ...(cambios.description !== undefined
        ? { description: cambios.description?.trim() || null }
        : {}),
      transport,
      ...(urlGuardada !== existente.url ? { url: urlGuardada } : {}),
      command: transport === "STDIO" ? command : null,
      ...(cambios.args !== undefined
        ? {
            args:
              cambios.args && cambios.args.length > 0
                ? cambios.args
                : Prisma.DbNull,
          }
        : {}),
      ...(env !== undefined ? { envEncrypted: env } : {}),
      ...(headers !== undefined ? { headersEncrypted: headers } : {}),
      ...(cambios.autoLoad !== undefined ? { autoLoad: cambios.autoLoad } : {}),
      ...(cambios.autoApprove !== undefined
        ? { autoApprove: cambios.autoApprove }
        : {}),
      ...(cambios.enabled !== undefined ? { enabled: cambios.enabled } : {}),
    },
    select: SELECT_SERVIDOR,
  });

  invalidarCaches(existente.slug);
  emitRealtimeEvent("mcp:changed", { action: "updated", id: fila.id });
  return conUrlPublica(fila);
}

export async function eliminarServidor(id: string): Promise<McpServidorRow> {
  const existente = await prismaClient.mcpServer.findUnique({
    where: { id },
    select: { id: true, slug: true },
  });
  if (!existente) throw new McpError("NO_ENCONTRADO", `No existe el servidor MCP '${id}'.`);

  invalidarCaches(existente.slug);
  const fila = await prismaClient.mcpServer.delete({ where: { id }, select: SELECT_SERVIDOR });
  emitRealtimeEvent("mcp:changed", { action: "deleted", slug: fila.slug });
  return conUrlPublica(fila);
}

/** El `slug` se asigna una vez: renombrar no invalida un `@mcp:<slug>` ya guardado. */
export async function crearDesdeDrafts(
  drafts: readonly McpServerDraft[],
  actorId?: string | null,
): Promise<ResultadoImportacionMcp> {
  const resultado: ResultadoImportacionMcp = {
    creados: 0,
    conflictos: [],
    errores: [],
  };

  for (const draft of drafts) {
    try {
      await crearServidor(
        {
          name: draft.name,
          description: draft.description,
          transport: draft.transport,
          url: draft.url,
          command: draft.command,
          args: draft.args,
          env: draft.env,
          headers: draft.headers,
          autoLoad: draft.autoLoad,
          autoApprove: draft.autoApprove,
        },
        actorId,
      );
      resultado.creados += 1;
    } catch (error) {
      if (error instanceof McpError && error.codigo === "DUPLICADO") {
        resultado.conflictos.push(draft.name);
        continue;
      }
      resultado.errores.push(`${draft.name}: ${mensajeDeError(error, draft.url ?? null)}`);
    }
  }

  return resultado;
}

/** Configuración descifrada que consume el pool. Nunca se serializa ni se loguea. */
export async function cargarConexion(slug: string): Promise<McpConexion | null> {
  const fila = await prismaClient.mcpServer.findUnique({
    where: { slug },
    select: {
      slug: true,
      transport: true,
      url: true,
      command: true,
      args: true,
      envEncrypted: true,
      headersEncrypted: true,
    },
  });
  if (!fila) return null;

  return {
    slug: fila.slug,
    transport: fila.transport,
    url: fila.url,
    command: fila.command,
    args: Array.isArray(fila.args)
      ? fila.args.filter((valor): valor is string => typeof valor === "string")
      : undefined,
    env: descifrarMapa(fila.envEncrypted),
    headers: descifrarMapa(fila.headersEncrypted),
  };
}

async function marcarEstado(
  id: string,
  estado: McpEstado,
  mensaje: string | null,
): Promise<void> {
  try {
    await prismaClient.mcpServer.update({
      where: { id },
      data: {
        status: estado,
        lastError: mensaje,
        lastCheckedAt: new Date(),
      },
    });
    emitRealtimeEvent("mcp:changed", { action: "status", id });
  } catch {
    // El estado es informativo: no puede convertir una prueba fallida en una excepción.
  }
}

export async function probarServidor(id: string): Promise<ResultadoPruebaMcp> {
  const servidor = await prismaClient.mcpServer.findUnique({
    where: { id },
    select: { id: true, slug: true, url: true },
  });
  if (!servidor) throw new McpError("NO_ENCONTRADO", `No existe el servidor MCP '${id}'.`);

  const inicio = Date.now();
  mcpClientPool.invalidar(servidor.slug);
  try {
    const { tools } = await mcpClientPool.listarTools(servidor.slug);
    await marcarEstado(id, "ONLINE", null);
    return {
      ok: true,
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        readOnlyHint: tool.readOnlyHint,
        destructiveHint: tool.destructiveHint,
      })),
      ms: Date.now() - inicio,
      message: `Conexión correcta: ${tools.length} herramienta(s).`,
    };
  } catch (error) {
    const message = mensajeDeError(error, servidor.url);
    await marcarEstado(id, "ERROR", message);
    return { ok: false, tools: [], ms: Date.now() - inicio, message };
  }
}

/**
 * Upsert del catálogo. Solo borra las tools que ya no existen si la paginación terminó
 * (`completo`), nunca a partir de un listado parcial.
 */
export async function sincronizarServidor(
  id: string,
): Promise<ResultadoSincronizacionMcp> {
  const servidor = await prismaClient.mcpServer.findUnique({
    where: { id },
    select: { id: true, slug: true, url: true },
  });
  if (!servidor) throw new McpError("NO_ENCONTRADO", `No existe el servidor MCP '${id}'.`);

  const inicio = Date.now();
  mcpClientPool.invalidar(servidor.slug);
  try {
    const { tools, completo } = await mcpClientPool.listarTools(servidor.slug);
    const existentes = await prismaClient.mcpTool.findMany({
      where: { mcpServerId: servidor.id },
      select: { name: true, alias: true },
    });
    const aliasPorNombre = new Map(existentes.map((fila) => [fila.name, fila.alias]));
    const usados = new Set<string>();
    const reservados = new Map<string, string>();

    // Primera pasada: el alias persistido de una tool que **sigue existiendo** se reserva
    // antes de desambiguar, de modo que una tool nueva con el mismo alias base no puede
    // arrebatárselo (eso rompería las tarjetas ya guardadas con `_2`).
    for (const remota of tools) {
      if (!remota.name || reservados.has(remota.name)) continue;
      const previo = aliasPorNombre.get(remota.name);
      if (!previo || usados.has(previo)) continue;
      reservados.set(remota.name, previo);
      usados.add(previo);
    }

    const nuevas: Array<{
      name: string;
      alias: string;
      description: string | null;
      inputSchema: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      annotations: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      readOnlyHint: boolean;
      destructiveHint: boolean;
    }> = [];

    for (const remota of tools) {
      if (!remota.name) continue;
      const alias =
        reservados.get(remota.name) ??
        aliasDisponible(servidor.slug, remota, aliasPorNombre, usados);
      usados.add(alias);
      nuevas.push({
        name: remota.name,
        alias,
        description: remota.description,
        inputSchema: (remota.inputSchema ?? Prisma.JsonNull) as
          | Prisma.InputJsonValue
          | typeof Prisma.JsonNull,
        annotations: (remota.annotations ?? Prisma.JsonNull) as
          | Prisma.InputJsonValue
          | typeof Prisma.JsonNull,
        readOnlyHint: remota.readOnlyHint,
        destructiveHint: remota.destructiveHint,
      });
    }

    const ahora = new Date();
    for (const nueva of nuevas) {
      await prismaClient.mcpTool.upsert({
        where: {
          mcpServerId_name: { mcpServerId: servidor.id, name: nueva.name },
        },
        create: { mcpServerId: servidor.id, syncedAt: ahora, ...nueva },
        update: {
          alias: nueva.alias,
          description: nueva.description,
          inputSchema: nueva.inputSchema,
          annotations: nueva.annotations,
          readOnlyHint: nueva.readOnlyHint,
          destructiveHint: nueva.destructiveHint,
          syncedAt: ahora,
        },
      });
    }

    if (completo) {
      await prismaClient.mcpTool.deleteMany({
        where: {
          mcpServerId: servidor.id,
          name: { notIn: nuevas.map((fila) => fila.name) },
        },
      });
    }

    await prismaClient.mcpServer.update({
      where: { id },
      data: {
        status: "ONLINE",
        lastError: null,
        lastCheckedAt: ahora,
        syncedAt: ahora,
      },
    });
    emitRealtimeEvent("mcp:changed", { action: "synced", id });

    return {
      ok: true,
      tools: nuevas.length,
      ms: Date.now() - inicio,
      message: completo
        ? `${nuevas.length} herramienta(s) sincronizada(s).`
        : `${nuevas.length} herramienta(s) sincronizada(s); el listado llegó incompleto y no se borró nada.`,
    };
  } catch (error) {
    const message = mensajeDeError(error, servidor.url);
    await marcarEstado(id, "ERROR", message);
    return { ok: false, tools: 0, ms: Date.now() - inicio, message };
  }
}

/**
 * Desambigua el alias de una tool **nueva** (o de una que perdió su alias persistido): la
 * base es su alias guardado si aún lo tiene, y si está ocupado añade un sufijo numérico
 * estable. La reserva de los alias persistidos ocurre antes, en `sincronizarServidor`.
 * El cap de 64 lo garantiza `aliasDeTool`.
 */
function aliasDisponible(
  slug: string,
  remota: McpToolRemoto,
  aliasPorNombre: Map<string, string>,
  usados: Set<string>,
): string {
  const previo = aliasPorNombre.get(remota.name);
  const base = previo ?? aliasDeTool(slug, remota.name);
  if (!usados.has(base)) return base;

  for (let intento = 2; intento < 100; intento += 1) {
    const sufijo = `_${intento}`;
    const candidato = `${base.slice(0, 64 - sufijo.length)}${sufijo}`;
    if (!usados.has(candidato)) return candidato;
  }
  return aliasDeTool(slug, `${remota.name}_${Date.now() % 1000}`);
}

export async function definirToolHabilitada(
  toolId: string,
  enabled: boolean,
): Promise<McpToolSnapshot | null> {
  const fila = await prismaClient.mcpTool.findUnique({
    where: { id: toolId },
    select: { id: true },
  });
  if (!fila) return null;

  const actualizada = await prismaClient.mcpTool.update({
    where: { id: toolId },
    data: { enabled },
    select: SELECT_TOOL,
  });
  emitRealtimeEvent("mcp:changed", { action: "tool", id: toolId });
  return aSnapshotTool(actualizada);
}

export interface SecretosEnmascarados {
  /** Claves configuradas con el valor sustituido por `"[configured]"`; `null` si no hay. */
  env: Record<string, string> | null;
  headers: Record<string, string> | null;
}

/**
 * Claves de `env`/`headers` sin revelar los valores: la API necesita pintar una fila por
 * clave guardada (y el editor reenviar la máscara), nunca la cadena cifrada ni el secreto.
 * Descifra como `cargarConexion`, pero el blob no sale de este módulo.
 */
export async function secretosEnmascarados(
  ids?: readonly string[],
): Promise<Map<string, SecretosEnmascarados>> {
  const filtro = ids && ids.length > 0 ? { id: { in: [...ids] } } : {};
  const filas = await prismaClient.mcpServer.findMany({
    where: filtro,
    select: { id: true, envEncrypted: true, headersEncrypted: true },
  });

  const mapa = new Map<string, SecretosEnmascarados>();
  for (const fila of filas) {
    const env = enmascararClaves(descifrarMapa(fila.envEncrypted));
    const headers = enmascararClaves(descifrarMapa(fila.headersEncrypted));
    if (!env && !headers) continue;
    mapa.set(fila.id, { env: env ?? null, headers: headers ?? null });
  }
  return mapa;
}

function enmascararClaves(
  mapa: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!mapa) return undefined;
  const claves = Object.keys(mapa);
  if (claves.length === 0) return undefined;
  return Object.fromEntries(claves.map((clave) => [clave, MASCARA_SECRETO]));
}

/** Filas listas para `agentToolsFromSnapshots`/`politicasDeToolsMcp`, leídas sin red. */
export async function cargarToolsPorSlugs(
  slugs: readonly string[],
): Promise<McpToolConServidor[]> {
  if (slugs.length === 0) return [];

  const servidores = await prismaClient.mcpServer.findMany({
    where: { slug: { in: [...slugs] }, enabled: true },
    select: { ...SELECT_SERVIDOR, tools: { select: SELECT_TOOL } },
  });

  const entradas: McpToolConServidor[] = [];
  for (const servidor of servidores) {
    const snapshot = {
      id: servidor.id,
      slug: servidor.slug,
      name: servidor.name,
      description: servidor.description,
      transport: servidor.transport,
      autoLoad: servidor.autoLoad,
      autoApprove: servidor.autoApprove,
      enabled: servidor.enabled,
      status: servidor.status,
    };
    for (const tool of servidor.tools) {
      if (!tool.enabled) continue;
      entradas.push({ tool: aSnapshotTool(tool), servidor: snapshot });
    }
  }
  return entradas;
}

function aSnapshotTool(
  fila: Prisma.McpToolGetPayload<{ select: typeof SELECT_TOOL }>,
): McpToolSnapshot {
  return {
    id: fila.id,
    mcpServerId: fila.mcpServerId,
    name: fila.name,
    alias: fila.alias,
    description: fila.description,
    inputSchema:
      typeof fila.inputSchema === "object" && fila.inputSchema !== null
        ? (fila.inputSchema as McpToolSnapshot["inputSchema"])
        : null,
    readOnlyHint: fila.readOnlyHint,
    destructiveHint: fila.destructiveHint,
    enabled: fila.enabled,
  };
}

/**
 * Invalidación tras crear/editar/borrar: el pool cierra el cliente del slug y el turno
 * siguiente vuelve a leer el snapshot de la base (la caché de turno vive en fase 4).
 */
export function invalidarCaches(slug?: string): void {
  if (slug) {
    mcpClientPool.invalidar(slug);
    return;
  }
  mcpClientPool.invalidarTodo();
}

mcpClientPool.registrarResolutor(cargarConexion);
