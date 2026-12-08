import { ContainerlabError } from "./types";

/**
 * Planes de comando DENTRO de un nodo de Containerlab.
 *
 * Son funciones puras: solo traducen (kind, comandos) a `docker exec` argv/stdin. La
 * validación de seguridad vive aquí para que ni las tools ni el servicio puedan saltársela.
 */
export type NodeCliMode = "auto" | "shell" | "vtysh" | "ceos" | "junos" | "sr_cli";

export interface NodeCommandPlan {
  mode: NodeCliMode;
  args: string[];
  stdin?: string;
  display: string;
}

const CITA_SIMPLE_RE = /^[A-Za-z0-9_@%+=:,./~-]+$/;

function citar(valor: string): string {
  if (valor === "") return "''";
  if (CITA_SIMPLE_RE.test(valor)) return valor;
  return `'${valor.replace(/'/g, `'\\''`)}'`;
}

function mostrar(args: string[], stdin?: string): string {
  const base = args.map(citar).join(" ");
  return stdin ? `${base} <<< ${JSON.stringify(stdin)}` : base;
}

function normalizarKind(kind: string | null): string {
  return String(kind ?? "").trim().toLowerCase();
}

/** Modo de CLI por kind; un modo explícito distinto de `auto` siempre gana. */
export function resolverModoCli(
  kind: string | null,
  mode: NodeCliMode = "auto",
): NodeCliMode {
  if (mode && mode !== "auto") return mode;
  const id = normalizarKind(kind);
  if (!id) return "shell";
  if (id.includes("frr")) return "vtysh";
  if (id.includes("arista_ceos") || id.includes("ceos")) return "ceos";
  if (id.includes("juniper") || id.includes("crpd") || id.includes("junos") || id.includes("vjunos")) {
    return "junos";
  }
  if (id.includes("nokia_srlinux") || id.includes("nokia_srsim")) return "sr_cli";
  if (id.includes("srlinux") || id.includes("srsim")) return "sr_cli";
  if (/(\blinux\b|alpine|ubuntu|\bhost\b)/.test(id)) return "shell";
  throw new ContainerlabError(
    "INVALID",
    `No se reconoce la CLI del kind '${id}'. Indica 'mode' explícitamente ` +
      "(shell, vtysh, ceos, junos o sr_cli) para no ejecutar comandos a ciegas.",
  );
}

/** Construye el argv del lote de configuración para el modo resuelto. */
export function construirPlanConfig(
  kind: string | null,
  commands: string[],
  mode?: NodeCliMode,
): NodeCommandPlan {
  const modo = resolverModoCli(kind, mode);
  const lista = (commands ?? []).map((comando) => String(comando ?? ""));

  if (modo === "vtysh") {
    const args = ["vtysh", "-c", "configure terminal", ...lista.flatMap((c) => ["-c", c])];
    return { mode: modo, args, display: mostrar(args) };
  }
  if (modo === "ceos") {
    const args = ["Cli", "-p", "15", "-c", "configure terminal", ...lista.flatMap((c) => ["-c", c])];
    return { mode: modo, args, display: mostrar(args) };
  }
  if (modo === "junos") {
    const args = ["cli", "-c", `configure; ${lista.join("; ")}; commit`];
    return { mode: modo, args, display: mostrar(args) };
  }
  if (modo === "sr_cli") {
    const args = ["sr_cli", "--dumb-terminal", "--candidate-mode", "--commit-at-end"];
    const stdin = `${lista.join("\n")}\n`;
    return { mode: modo, args, stdin, display: mostrar(args, stdin) };
  }
  const args = ["sh", "-lc", lista.join("\n")];
  return { mode: modo, args, display: mostrar(args) };
}

/** Plan de lectura por defecto (estado real del nodo) para cada modo. */
export function construirPlanLectura(
  kind: string | null,
  mode?: NodeCliMode,
): NodeCommandPlan {
  return construirPlanLecturaComando(kind, null, mode);
}

/**
 * Plan de lectura para un comando concreto (`verify`). Sin comando devuelve la lectura por
 * defecto del modo, que es lo que usa `construirPlanLectura`.
 */
export function construirPlanLecturaComando(
  kind: string | null,
  command: string | null,
  mode?: NodeCliMode,
): NodeCommandPlan {
  const modo = resolverModoCli(kind, mode);
  const comando = command == null ? null : String(command).trim();

  if (modo === "vtysh") {
    const args = ["vtysh", "-c", comando ?? "show running-config"];
    return { mode: modo, args, display: mostrar(args) };
  }
  if (modo === "ceos") {
    const args = ["Cli", "-p", "15", "-c", comando ?? "show running-config"];
    return { mode: modo, args, display: mostrar(args) };
  }
  if (modo === "junos") {
    const args = ["cli", "-c", comando ?? "show configuration | display set"];
    return { mode: modo, args, display: mostrar(args) };
  }
  if (modo === "sr_cli") {
    const args = ["sr_cli", "--dumb-terminal"];
    const stdin = `${comando ?? "info"}\n`;
    return { mode: modo, args, stdin, display: mostrar(args, stdin) };
  }
  const args = ["sh", "-lc", comando ?? "ip -br addr; ip route"];
  return { mode: modo, args, display: mostrar(args) };
}

const BLOQUEOS_SHELL: Array<{ patron: RegExp; motivo: string }> = [
  { patron: /\brm\s+-[a-z]*r[a-z]*f?\s+\/(?:\s|$)/i, motivo: "borrado masivo de la raíz" },
  { patron: /\bmkfs(?:\.\w+)?\b/i, motivo: "formateo de un sistema de archivos" },
  { patron: /\bdd\s+if=/i, motivo: "escritura directa sobre un dispositivo" },
  { patron: /\b(reboot|poweroff|halt|shutdown)\b/i, motivo: "reinicio o apagado del equipo" },
  { patron: /\binit\s+[06]\b/i, motivo: "cambio de nivel de ejecución del equipo" },
  { patron: /:\(\)\s*\{/, motivo: "fork bomb" },
  { patron: />\s*\/dev\/sd/i, motivo: "escritura sobre un dispositivo de bloque" },
  { patron: /\bchmod\s+777\s+\//i, motivo: "permisos inseguros sobre la raíz" },
  { patron: /\bdocker\s+/i, motivo: "manipulación del runtime de contenedores" },
  { patron: /\bcontainerlab\s+/i, motivo: "manipulación del runtime de Containerlab" },
  { patron: /\bip\s+link\s+set\s+\S+\s+down\b/i, motivo: "corte de una interfaz" },
  { patron: /\bkill\s+-9\s+1\b/i, motivo: "muerte del proceso init" },
];

const BLOQUEOS_CLI: Array<{ patron: RegExp; motivo: string }> = [
  { patron: /\breload\b/i, motivo: "reinicio del equipo" },
  { patron: /\bwrite\s+erase\b/i, motivo: "borrado de la configuración de arranque" },
  { patron: /\berase\s+startup-config\b/i, motivo: "borrado de la configuración de arranque" },
  { patron: /\bformat\b/i, motivo: "formateo del almacenamiento" },
  { patron: /\bboot\s+system\b/i, motivo: "cambio de la imagen de arranque" },
];

/**
 * Valida y normaliza un lote de comandos de configuración. Lanza
 * `ContainerlabError("INVALID")` por forma y `"EXEC_BLOQUEADO"` por blocklist, con un mensaje
 * que dice qué corregir.
 */
export function validarComandosConfig(
  commands: string[],
  mode: NodeCliMode,
): string[] {
  if (!Array.isArray(commands) || commands.length === 0) {
    throw new ContainerlabError(
      "INVALID",
      "El lote de configuración está vacío: envía entre 1 y 40 comandos.",
    );
  }
  if (commands.length > 40) {
    throw new ContainerlabError(
      "INVALID",
      `El lote tiene ${commands.length} comandos y el máximo es 40. Divídelo en lotes más pequeños.`,
    );
  }

  const modo = mode === "auto" ? "shell" : mode;
  const bloqueos =
    mode === "auto"
      ? [...BLOQUEOS_SHELL, ...BLOQUEOS_CLI]
      : modo === "shell"
        ? BLOQUEOS_SHELL
        : BLOQUEOS_CLI;
  const limpios: string[] = [];

  for (const bruto of commands) {
    const comando = String(bruto ?? "");
    if (comando.length > 500) {
      throw new ContainerlabError(
        "INVALID",
        "Un comando supera los 500 caracteres; acórtalo o divídelo.",
      );
    }
    const limpio = comando.trim();
    if (!limpio) {
      throw new ContainerlabError(
        "INVALID",
        "El lote contiene un comando vacío; elimínalo o escribe el comando real.",
      );
    }
    for (const bloqueo of bloqueos) {
      if (bloqueo.patron.test(limpio)) {
        throw new ContainerlabError(
          "EXEC_BLOQUEADO",
          `El comando '${limpio}' está bloqueado (${bloqueo.motivo}). ` +
            "Quita ese comando o pide al usuario que lo ejecute manualmente.",
        );
      }
    }
    limpios.push(limpio);
  }

  return limpios;
}
