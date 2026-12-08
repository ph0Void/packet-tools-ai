import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Logger } from "@/utils/Logger";
import { detectWslDistros } from "./runner";

/**
 * Perfil de la conexión `CONTAINERLAB` guardada en /dashboard/connection. Es la única
 * fuente para resolver el runner cuando no hay variables de entorno.
 *
 * `host` significa:
 *  - vacío          -> `auto` (WSL detectado en Windows, local en el resto);
 *  - `wsl:<distro>` -> esa distro WSL;
 *  - `<distro>`     -> una distro WSL detectada por nombre;
 *  - cualquier otra cosa (URL/IP) -> SSH, que en esta fase sigue resolviéndose por `.env`.
 *
 * El parser es puro para poder probarlo sin base de datos ni WSL.
 */

export type ContainerlabProfileMode = "auto" | "wsl" | "ssh";

export interface ContainerlabProfile {
  id: string;
  name: string;
  mode: ContainerlabProfileMode;
  wslDistro: string | null;
  host: string | null;
  sshHost: string | null;
  sshPort: number | null;
  sshUser: string | null;
}

export interface ContainerlabProfileRow {
  id: string;
  name: string;
  host?: string | null;
  port?: number | null;
  username?: string | null;
}

const CACHE_TTL_MS = 2_000;

let cache: { at: number; value: ContainerlabProfile | null } | null = null;

function normalizarDistro(valor: string): string {
  return valor.trim().toLowerCase();
}

/**
 * `host` -> ruta del runner. Solo un `wsl:<distro>` explícito es WSL; cualquier otro valor
 * (URL/IP/hostname) se trata como SSH remoto y devuelve `null` para que el llamador use el
 * perfil guardado o el `.env`.
 */
export function interpretarHostContainerlab(
  host: string | null | undefined,
): { mode: "wsl"; wslDistro: string } | null {
  const valor = String(host ?? "").trim();
  const prefijo = /^wsl:(.+)$/i.exec(valor);
  if (!prefijo) return null;
  const distro = prefijo[1].trim();
  if (!distro || /\s/.test(distro) || /[:\/@]/.test(distro)) return null;
  return { mode: "wsl", wslDistro: distro };
}

export function parseContainerlabProfile(
  row: ContainerlabProfileRow | null | undefined,
  distros: string[] = [],
): ContainerlabProfile | null {
  if (!row) return null;
  const host = String(row.host ?? "").trim();
  const nombre = String(row.name ?? "").trim() || "Containerlab";
  const base = { id: row.id, name: nombre, host: host || null };

  if (!host) {
    return {
      ...base,
      mode: "auto",
      wslDistro: null,
      sshHost: null,
      sshPort: null,
      sshUser: null,
    };
  }

  const wsl = interpretarHostContainerlab(host);
  const detectada = distros.find((distro) => normalizarDistro(distro) === normalizarDistro(host));
  if (wsl || detectada) {
    return {
      ...base,
      mode: "wsl",
      wslDistro: wsl?.wslDistro ?? detectada ?? null,
      sshHost: null,
      sshPort: null,
      sshUser: null,
    };
  }

  return {
    ...base,
    // SSH remoto por conexión no está implementado todavía: el runner sigue usando `.env`.
    mode: "ssh",
    wslDistro: null,
    sshHost: host,
    sshPort: typeof row.port === "number" ? row.port : null,
    sshUser: String(row.username ?? "").trim() || null,
  };
}

export function invalidateContainerlabProfile(): void {
  cache = null;
}

/** Última conexión `CONTAINERLAB` no temporal. Cache de 2 s para no consultar por operación. */
export async function getContainerlabProfile(): Promise<ContainerlabProfile | null> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  try {
    const row = await prismaClient.deviceProviders.findFirst({
      where: {
        typeDevice: "CONTAINERLAB",
        protocol: "SIMULATION",
        isTemporary: false,
      },
      orderBy: { updatedAt: "desc" },
      select: { id: true, name: true, host: true, port: true, username: true },
    });
    const value = parseContainerlabProfile(row, await detectWslDistros());
    cache = { at: Date.now(), value };
    return value;
  } catch (error) {
    Logger.warning({
      message: "[CONTAINERLAB] No se pudo leer la conexión CONTAINERLAB; se usa el entorno.",
      data: error,
    });
    cache = { at: Date.now(), value: null };
    return null;
  }
}
