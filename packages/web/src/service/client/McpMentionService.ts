export interface McpMencion {
  slug: string;
  name: string;
  description: string | null;
}

export interface McpServidorSelector extends McpMencion {
  enabled: boolean;
  autoLoad: boolean;
  toolCount: number;
}

interface Envelope<T> {
  success?: boolean;
  message?: string;
  data?: T;
}

interface McpCrudo {
  slug?: unknown;
  name?: unknown;
  description?: unknown;
  enabled?: unknown;
  autoLoad?: unknown;
  toolCount?: unknown;
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() ? valor : null;
}

/**
 * Client-safe a propósito: NO se importa `ApiClient` (importa `next/headers`
 * y rompería el build desde un `"use client"`), igual que `SkillMentionService`.
 * El slug que se usa es el que devuelve el backend, nunca uno derivado aquí.
 */
async function obtenerServidores(): Promise<McpCrudo[]> {
  try {
    const res = await fetch("/api/mcp?resumidas=1", {
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) return [];
    const cuerpo = (await res.json()) as Envelope<McpCrudo[]>;
    if (!cuerpo.success || !Array.isArray(cuerpo.data)) return [];
    return cuerpo.data.filter((s) => texto(s.slug) !== null);
  } catch {
    return [];
  }
}

export async function getMcpParaMencion(): Promise<McpMencion[]> {
  const servidores = await obtenerServidores();
  return servidores.map((s) => ({
    slug: texto(s.slug) as string,
    name: texto(s.name) ?? (texto(s.slug) as string),
    description: texto(s.description),
  }));
}

/** Lista completa para el selector del composer (solo se pintan los `enabled`). */
export async function getMcpServidoresSelector(): Promise<McpServidorSelector[]> {
  const servidores = await obtenerServidores();
  return servidores.map((s) => ({
    slug: texto(s.slug) as string,
    name: texto(s.name) ?? (texto(s.slug) as string),
    description: texto(s.description),
    enabled: s.enabled !== false,
    autoLoad: s.autoLoad === true,
    toolCount: typeof s.toolCount === "number" ? s.toolCount : 0,
  }));
}
