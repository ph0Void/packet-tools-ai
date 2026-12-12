import crypto from "node:crypto";
import { z } from "zod";
import { slugify } from "@/agent/skills/slug";
import type { McpServerDraft } from "./types";

/**
 * Parser del importador JSON. Módulo **puro**: no toca Prisma, ni la red, ni el sistema de
 * archivos, para poder probarlo sin base de datos.
 */

export type McpFormatoJson = "claude" | "single" | "array" | "desconocido";

/** Cap mínimo común entre OpenAI y Anthropic para el nombre de una tool. */
export const LIMITE_ALIAS_TOOL = 64;

const RE_URL_HTTP = /^https?:\/\//i;
const RE_CARACTER_INVALIDO = /[^a-zA-Z0-9_-]+/g;

const esquemaEntrada = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullish(),
  type: z.string().trim().optional(),
  transport: z.string().trim().optional(),
  command: z.string().trim().min(1).optional(),
  args: z.array(z.string()).optional(),
  url: z.string().trim().min(1).optional(),
  env: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  autoLoad: z.boolean().optional(),
  autoApprove: z.boolean().optional(),
});

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function normalizarTransporte(entrada: Record<string, unknown>): string {
  const crudo = entrada.transport ?? entrada.type;
  return typeof crudo === "string" ? crudo.trim().toLowerCase() : "";
}

export function detectarFormato(valor: unknown): McpFormatoJson {
  if (Array.isArray(valor)) return "array";
  if (!esObjeto(valor)) return "desconocido";
  if (esObjeto(valor.mcpServers)) return "claude";
  if (typeof valor.command === "string" || typeof valor.url === "string") {
    return "single";
  }
  return "desconocido";
}

/** `true` si el texto es una URL http(s) absoluta. */
export function esUrlHttp(valor: string): boolean {
  if (!RE_URL_HTTP.test(valor)) return false;
  try {
    new URL(valor);
    return true;
  } catch {
    return false;
  }
}

/**
 * Convierte una entrada suelta en `McpServerDraft`. Lanza `Error` con un mensaje apto para
 * el usuario (sin secretos) cuando la entrada no es utilizable.
 */
export function draftDesdeEntrada(
  nombre: string,
  entrada: unknown,
): McpServerDraft {
  let crudo: Record<string, unknown>;
  if (!esObjeto(entrada)) {
    throw new Error(`«${nombre}»: la configuración del servidor no es un objeto.`);
  }
  crudo = entrada;

  const analizado = esquemaEntrada.safeParse(crudo);
  if (!analizado.success) {
    const detalle = analizado.error.issues
      .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
      .join("; ");
    throw new Error(`«${nombre}»: ${detalle}`);
  }
  const datos = analizado.data;

  const nombreFinal = (datos.name ?? nombre).trim();
  if (!nombreFinal) {
    throw new Error("El servidor no declara un nombre.");
  }

  const command = datos.command?.trim() || null;
  const url = datos.url?.trim() || null;
  if (!command && !url) {
    throw new Error(
      `«${nombreFinal}»: declara 'command' (stdio) o 'url' (http/sse); falta ambos.`,
    );
  }
  if (command && url) {
    throw new Error(
      `«${nombreFinal}»: declara 'command' y 'url' a la vez; solo se admite uno.`,
    );
  }
  if (url && !esUrlHttp(url)) {
    throw new Error(`«${nombreFinal}»: 'url' debe empezar por http:// o https://.`);
  }

  const transporte = normalizarTransporte(crudo);
  let transport: McpServerDraft["transport"];
  if (command) {
    if (transporte && transporte !== "stdio") {
      throw new Error(
        `«${nombreFinal}»: '${transporte}' no es compatible con 'command'; usa stdio.`,
      );
    }
    transport = "STDIO";
  } else if (transporte === "sse") {
    transport = "SSE";
  } else if (!transporte || transporte === "http" || transporte === "streamable-http") {
    transport = "HTTP";
  } else if (transporte === "stdio") {
    throw new Error(`«${nombreFinal}»: stdio exige 'command', no 'url'.`);
  } else {
    throw new Error(`«${nombreFinal}»: transporte '${transporte}' desconocido.`);
  }

  return {
    name: nombreFinal,
    description: datos.description?.trim() || null,
    transport,
    ...(url ? { url } : {}),
    ...(command ? { command } : {}),
    ...(datos.args ? { args: datos.args } : {}),
    ...(datos.env ? { env: datos.env } : {}),
    ...(datos.headers ? { headers: datos.headers } : {}),
    autoLoad: datos.autoLoad === true,
    autoApprove: datos.autoApprove === true,
  };
}

/**
 * Parsea cualquiera de los tres formatos aceptados y devuelve los borradores válidos junto
 * a los errores por entrada. Los slugs repetidos se reportan, nunca se resuelven solos.
 */
export function parseMcpConfigJson(texto: string): {
  drafts: McpServerDraft[];
  errores: string[];
} {
  const errores: string[] = [];
  let valor: unknown;
  try {
    valor = JSON.parse(texto);
  } catch {
    return { drafts: [], errores: ["El JSON no es válido."] };
  }

  const formato = detectarFormato(valor);
  const entradas: Array<{ nombre: string; config: unknown }> = [];

  if (formato === "claude") {
    for (const [clave, config] of Object.entries(
      (valor as Record<string, unknown>).mcpServers as Record<string, unknown>,
    )) {
      entradas.push({ nombre: clave, config });
    }
  } else if (formato === "single") {
    entradas.push({ nombre: "", config: valor });
  } else if (formato === "array") {
    (valor as unknown[]).forEach((config, indice) => {
      entradas.push({ nombre: `Servidor ${indice + 1}`, config });
    });
  } else {
    return {
      drafts: [],
      errores: [
        "Formato no reconocido: usa { \"mcpServers\": { … } }, un servidor suelto con 'command'/'url' o un array de servidores.",
      ],
    };
  }

  const drafts: McpServerDraft[] = [];
  const slugs = new Set<string>();
  for (const entrada of entradas) {
    try {
      const draft = draftDesdeEntrada(entrada.nombre, entrada.config);
      const slug = slugDeDraft(draft);
      if (slugs.has(slug)) {
        errores.push(`«${draft.name}»: el identificador '${slug}' ya está en el JSON.`);
        continue;
      }
      slugs.add(slug);
      drafts.push(draft);
    } catch (error) {
      errores.push(error instanceof Error ? error.message : String(error));
    }
  }

  return { drafts, errores };
}

/** Identificador estable del servidor; reutiliza el único `slugify()` del repo. */
export function slugDeDraft(draft: Pick<McpServerDraft, "name">): string {
  return slugify(draft.name);
}

export function sanitizarNombreTool(nombre: string): string {
  const limpio = String(nombre ?? "")
    .trim()
    .replace(RE_CARACTER_INVALIDO, "_")
    .replace(/^_+|_+$/g, "");
  return limpio || "tool";
}

/**
 * Alias expuesto al modelo: `mcp__<slug>__<tool>`. Si supera 64 caracteres se recorta y se
 * le añade un sha1 determinista, de forma que dos nombres largos con el mismo prefijo no
 * colisionan entre sí.
 */
export function aliasDeTool(slug: string, nombreTool: string): string {
  const alias = `mcp__${slug}__${sanitizarNombreTool(nombreTool)}`;
  if (alias.length <= LIMITE_ALIAS_TOOL) return alias;
  const hash = crypto.createHash("sha1").update(alias, "utf8").digest("hex");
  return `${alias.slice(0, LIMITE_ALIAS_TOOL - 7)}_${hash.slice(0, 6)}`;
}
