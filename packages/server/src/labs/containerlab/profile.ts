import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Logger } from "@/utils/Logger";
import { detectWslDistros } from "./runner";

/**
 * Perfil de la conexión `CONTAINERLAB` guardada en /dashboard/connection. Es la única
 * fuente para resolver el runner; el `.env` queda solo como fallback de instalaciones
 * antiguas.
 *
 * `host` se conserva como campo heredado y significa:
 *  - vacío          -> `auto` (WSL detectado en Windows, local en el resto);
 *  - `wsl:<distro>` -> esa distro WSL;
 *  - `<distro>`     -> una distro WSL detectada por nombre;
 *  - URL/IP/`ssh://` -> SSH remoto.
 *
 * El parser es puro para poder probarlo sin base de datos ni WSL.
 */

export type ContainerlabProfileMode = "auto" | "local" | "wsl" | "ssh";

export const MODOS_CONTAINERLAB: readonly ContainerlabProfileMode[] = [
  "auto",
  "local",
  "wsl",
  "ssh",
];

export interface ContainerlabProfile {
  id: string;
  name: string;
  mode: ContainerlabProfileMode;
  wslDistro: string | null;
  containerlabBin: string | null;
  dockerBin: string | null;
  labsRoot: string | null;
  sshHost: string | null;
  sshPort: number | null;
  sshUser: string | null;
  sshPassword: string | null;
  isDefault: boolean;
}

export interface ContainerlabProfileRow {
  id: string;
  name: string;
  host?: string | null;
  port?: number | null;
  username?: string | null;
  password?: string | null;
  containerlabMode?: string | null;
  wslDistro?: string | null;
  containerlabBin?: string | null;
  dockerBin?: string | null;
  labsRoot?: string | null;
  isDefault?: boolean | null;
}

const CACHE_TTL_MS = 2_000;

let cache: { at: number; value: ContainerlabProfile | null } | null = null;

function normalizarDistro(valor: string): string {
  return valor.trim().toLowerCase();
}

function textoOpcional(valor: unknown): string | null {
  const limpio = String(valor ?? "").trim();
  return limpio || null;
}

function modoExplicito(valor: unknown): ContainerlabProfileMode | null {
  const limpio = String(valor ?? "").trim().toLowerCase();
  return (MODOS_CONTAINERLAB as readonly string[]).includes(limpio)
    ? (limpio as ContainerlabProfileMode)
    : null;
}

/**
 * `host` -> ruta del runner. Solo un `wsl:<distro>` explícito es WSL; cualquier otro valor
 * (URL/IP/hostname) se trata como SSH remoto y devuelve `null`.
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

/** Un host remoto es una URL, una IP, un nombre con dominio o lleva puerto explícito. */
function pareceRemoto(host: string): boolean {
  const valor = host.trim();
  if (!valor) return false;
  if (/^ssh:\/\//i.test(valor)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(valor)) return true;
  if (/^localhost$/i.test(valor)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(valor)) return true;
  if (/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(valor)) return true;
  if (/^[A-Za-z0-9._-]+:\d+$/.test(valor)) return true;
  return false;
}

function quitarEsquemaSsh(host: string): string {
  return host.replace(/^ssh:\/\//i, "").replace(/\/+$/, "");
}

/** Deriva el modo cuando la fila no trae uno válido. */
function derivarModo(
  host: string,
  wslDistro: string | null,
  distroDetectada: string | null,
): ContainerlabProfileMode {
  if (wslDistro || distroDetectada || interpretarHostContainerlab(host)) return "wsl";
  if (!host) return "auto";
  if (pareceRemoto(host)) return "ssh";
  // Compatibilidad: un nombre suelto guardado en `host` siempre fue una distro WSL.
  return "wsl";
}

export function parseContainerlabProfile(
  row: ContainerlabProfileRow | null | undefined,
  distros: string[] = [],
): ContainerlabProfile | null {
  if (!row) return null;

  const host = String(row.host ?? "").trim();
  const nombre = String(row.name ?? "").trim() || "Containerlab";
  const hostWsl = interpretarHostContainerlab(host);
  const distroDetectada =
    distros.find((distro) => normalizarDistro(distro) === normalizarDistro(host)) ?? null;

  // Compatibilidad con la fila antigua (`host = Containerlab`): un host que no parece remoto
  // se interpreta como la distro WSL guardada, aunque la detección no la liste.
  const distroHeredada = host && !pareceRemoto(host) ? host : null;

  const wslDistro =
    textoOpcional(row.wslDistro) ??
    hostWsl?.wslDistro ??
    distroDetectada ??
    distroHeredada ??
    null;

  const mode = modoExplicito(row.containerlabMode) ?? derivarModo(host, wslDistro, distroDetectada);
  const esSsh = mode === "ssh";
  const sshHost = esSsh ? quitarEsquemaSsh(host) || null : null;

  return {
    id: row.id,
    name: nombre,
    mode,
    wslDistro: mode === "ssh" || mode === "local" ? null : wslDistro,
    containerlabBin: textoOpcional(row.containerlabBin),
    dockerBin: textoOpcional(row.dockerBin),
    labsRoot: textoOpcional(row.labsRoot),
    sshHost,
    sshPort: esSsh && typeof row.port === "number" ? row.port : null,
    sshUser: esSsh ? textoOpcional(row.username) : null,
    sshPassword: esSsh ? textoOpcional(row.password) : null,
    isDefault: row.isDefault === true,
  };
}

export function invalidateContainerlabProfile(): void {
  cache = null;
}

/**
 * Conexión `CONTAINERLAB` no temporal con perfil completo. Ordena por `isDefault` y luego
 * por la más reciente. Cache de 2 s para no consultar por operación.
 */
export async function getContainerlabProfile(): Promise<ContainerlabProfile | null> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  try {
    const row = await prismaClient.deviceProviders.findFirst({
      where: {
        typeDevice: "CONTAINERLAB",
        protocol: "SIMULATION",
        isTemporary: false,
      },
      orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
      select: {
        id: true,
        name: true,
        host: true,
        port: true,
        username: true,
        password: true,
        containerlabMode: true,
        wslDistro: true,
        containerlabBin: true,
        dockerBin: true,
        labsRoot: true,
        isDefault: true,
      },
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
