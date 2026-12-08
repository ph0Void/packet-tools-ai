import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "ssh2";
import type { ConnectConfig, SFTPWrapper } from "ssh2";
import { configurationError, McpToolError, unavailableError } from "@/core/errors";
import type { CommandResult, ContainerlabConfig, ContainerlabMode } from "./types";


const MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const WSL_PROBE_TIMEOUT_MS = 8_000;
const WSL_DISTRO_CACHE_MS = 60_000;

const WSL_SYSTEM_DISTROS = new Set([
  "docker-desktop",
  "docker-desktop-data",
  "rancher-desktop",
  "rancher-desktop-data",
]);

const CONTAINERLAB_WSL_PROBE =
  "command -v containerlab >/dev/null 2>&1 && command -v docker >/dev/null 2>&1";


export interface RunOptions {
  timeoutMs?: number;
  stdin?: string;
  onLine?: (line: string) => void;
  cwd?: string;
}


function buildCommand(program: string, args: string[]): string {
  return [program, ...args].join(" ");
}


function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}


function remoteDirname(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index > 0 ? normalized.slice(0, index) : ".";
}


function remoteJoin(base: string, name: string): string {
  const clean = base.replace(/\/+$/, "");
  return `${clean}/${name}`;
}


export abstract class ContainerlabRunner {
  abstract readonly mode: ContainerlabMode;
  abstract readonly kind: string;

  private readonly children = new Set<ChildProcessWithoutNullStreams>();

  abstract run(
    bin: string,
    args: string[],
    options?: RunOptions,
  ): Promise<CommandResult>;

  abstract readFile(filePath: string): Promise<string>;

  abstract writeFile(filePath: string, content: string): Promise<void>;

  abstract deleteFile(filePath: string): Promise<void>;

  abstract listDir(dirPath: string): Promise<string[]>;

  abstract ensureDir(dirPath: string): Promise<string>;

  abstract toCliPath(filePath: string): Promise<string>;

  async close(): Promise<void> {
    this.killChildren();
  }

  protected killChildren(): void {
    for (const child of this.children) {
      try {
        child.kill("SIGKILL");
      } catch {
      }
    }
    this.children.clear();
  }

  protected execute(
    program: string,
    args: string[],
    options: RunOptions = {},
  ): Promise<CommandResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(program, args, {
          cwd: options.cwd,
          shell: false,
          windowsHide: true,
        });
      } catch (error) {
        reject(
          unavailableError(
            `No se pudo ejecutar '${program}': ${
              error instanceof Error ? error.message : String(error)
            }`,
            "Comprueba que el binario existe y está en el PATH del entorno donde corre el MCP.",
          ),
        );
        return;
      }

      this.children.add(child);
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      let pending = "";
      let bufferExceeded = false;

      const finish = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.children.delete(child);
        callback();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }, timeoutMs);

      const append = (target: "stdout" | "stderr", chunk: Buffer): void => {
        const text = chunk.toString();
        if (stdout.length + stderr.length + text.length > MAX_BUFFER_BYTES) {
          bufferExceeded = true;
          try {
            child.kill("SIGKILL");
          } catch {
          }
        }
        if (target === "stdout") {
          stdout += text;
          if (options.onLine) {
            pending += text;
            const lines = pending.split(/\r?\n/);
            pending = lines.pop() ?? "";
            for (const line of lines) options.onLine(line);
          }
        } else {
          stderr += text;
        }
      };

      child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
      child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));

      child.on("error", (error) => {
        finish(() =>
          reject(
            unavailableError(
              `No se pudo ejecutar '${program}': ${error.message}`,
              "Comprueba que el binario existe y está en el PATH del entorno donde corre el MCP.",
            ),
          ),
        );
      });

      child.on("close", (code) => {
        finish(() => {
          if (options.onLine && pending) options.onLine(pending);
          resolve({
            command: buildCommand(program, args),
            stdout:
              stdout +
              (bufferExceeded ? "\n...[salida truncada por tamaño]" : ""),
            stderr,
            code,
            timedOut,
          });
        });
      });

      if (options.stdin !== undefined) {
        child.stdin.end(options.stdin);
      } else {
        child.stdin.end();
      }
    });
  }
}


export class LocalRunner extends ContainerlabRunner {
  readonly mode = "local" as const;
  readonly kind = "local";

  run(bin: string, args: string[], options: RunOptions = {}): Promise<CommandResult> {
    return this.execute(bin, args, options);
  }

  async readFile(filePath: string): Promise<string> {
    return fs.readFile(filePath, "utf8");
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, "utf8");
  }

  async deleteFile(filePath: string): Promise<void> {
    await fs.rm(filePath, { force: true });
  }

  async listDir(dirPath: string): Promise<string[]> {
    return fs.readdir(dirPath);
  }

  async ensureDir(dirPath: string): Promise<string> {
    const resolved = path.resolve(dirPath);
    await fs.mkdir(resolved, { recursive: true });
    return resolved;
  }

  async toCliPath(filePath: string): Promise<string> {
    return filePath;
  }
}


export class WslRunner extends ContainerlabRunner {
  readonly mode = "wsl" as const;
  readonly kind = "wsl";

  private readonly local = new LocalRunner();

  constructor(readonly distro: string) {
    super();
  }

  run(bin: string, args: string[], options: RunOptions = {}): Promise<CommandResult> {
    return this.execute(
      "wsl.exe",
      ["-d", this.distro, "--exec", bin, ...args],
      options,
    );
  }

  async readFile(filePath: string): Promise<string> {
    return this.local.readFile(filePath);
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await this.local.writeFile(filePath, content);
  }

  async deleteFile(filePath: string): Promise<void> {
    await this.local.deleteFile(filePath);
  }

  async listDir(dirPath: string): Promise<string[]> {
    return this.local.listDir(dirPath);
  }

  async ensureDir(dirPath: string): Promise<string> {
    return this.local.ensureDir(dirPath);
  }

  async toCliPath(filePath: string): Promise<string> {
    const result = await this.execute(
      "wsl.exe",
      ["-d", this.distro, "--exec", "wslpath", "-a", filePath],
      { timeoutMs: 15_000 },
    );
    const converted = result.stdout.trim();
    if (result.code !== 0 || !converted) {
      throw unavailableError(
        `No se pudo convertir la ruta '${filePath}' con wslpath en la distribución '${this.distro}'.`,
        "Comprueba que la distribución WSL arranca y que la ruta existe en Windows.",
      );
    }
    return converted;
  }

  async close(): Promise<void> {
    await super.close();
    await this.local.close();
  }
}


export class SshRunner extends ContainerlabRunner {
  readonly mode = "ssh" as const;
  readonly kind = "ssh";

  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  private sftpChannel: SFTPWrapper | null = null;
  private home: string | null = null;

  constructor(private readonly config: ContainerlabConfig) {
    super();
  }

  private connectConfig(): ConnectConfig {
    const connection = this.config.connection;
    if (!connection?.host) {
      throw configurationError(
        "El perfil CONTAINERLAB no tiene host para la conexión SSH.",
        "Guarda el perfil con connections_save (host, username y password o privateKey) o deja host vacío para usar el entorno local.",
      );
    }
    if (!connection.username) {
      throw configurationError(
        `El perfil CONTAINERLAB '${connection.name}' necesita 'username' para la conexión SSH.`,
        "Actualiza el perfil con connections_save e indica el usuario SSH.",
      );
    }

    const config: ConnectConfig = {
      host: connection.host,
      port: connection.port ?? 22,
      username: connection.username,
      readyTimeout: this.config.timeoutMs,
      keepaliveInterval: 10_000,
    };
    if (connection.password) config.password = connection.password;
    if (connection.privateKey) config.privateKey = connection.privateKey;
    return config;
  }

  private async privateKeyValue(value: string): Promise<string> {
    if (value.includes("BEGIN")) return value;
    const expanded =
      value.startsWith("~/") || value.startsWith("~\\")
        ? path.join(os.homedir(), value.slice(2))
        : value;
    return fs.readFile(expanded, "utf8");
  }

  private async ensureClient(): Promise<Client> {
    if (this.client) return this.client;
    if (this.connecting) return this.connecting;

    this.connecting = new Promise<Client>((resolve, reject) => {
      const client = new Client();
      const config = this.connectConfig();
      const connection = this.config.connection;

      if (connection?.privateKey && !connection.privateKey.includes("BEGIN")) {
        this.privateKeyValue(connection.privateKey)
          .then((key) => {
            config.privateKey = key;
            client.connect(config);
          })
          .catch((error: unknown) =>
            reject(
              configurationError(
                `No se pudo leer la clave privada SSH del perfil: ${
                  error instanceof Error ? error.message : String(error)
                }`,
                "Revisa la ruta de la clave guardada en el perfil o pega su contenido PEM.",
              ),
            ),
          );
      } else {
        client.connect(config);
      }

      client.once("ready", () => {
        this.client = client;
        resolve(client);
      });
      client.once("error", (error) => {
        this.client = null;
        reject(
          unavailableError(
            `No se pudo conectar por SSH con ${connection?.host}: ${error.message}`,
            "Comprueba host, puerto, usuario y credenciales del perfil CONTAINERLAB.",
          ),
        );
      });
      client.on("close", () => {
        this.client = null;
        this.sftpChannel = null;
      });
    }).finally(() => {
      this.connecting = null;
    });

    return this.connecting;
  }

  private async sftp(): Promise<SFTPWrapper> {
    if (this.sftpChannel) return this.sftpChannel;
    const client = await this.ensureClient();
    const channel = await new Promise<SFTPWrapper>((resolve, reject) => {
      client.sftp((error, sftp) => {
        if (error) {
          reject(
            unavailableError(
              `No se pudo abrir SFTP en ${this.config.connection?.host}: ${error.message}`,
              "Comprueba que el servidor SSH permite el subsistema SFTP.",
            ),
          );
          return;
        }
        resolve(sftp);
      });
    });
    this.sftpChannel = channel;
    return channel;
  }

  private async execCommand(
    command: string,
    options: RunOptions = {},
  ): Promise<CommandResult> {
    const client = await this.ensureClient();
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;

    return new Promise((resolve, reject) => {
      client.exec(command, (error, stream) => {
        if (error) {
          reject(
            new McpToolError("OPERATION_FAILED", `SSH exec falló: ${error.message}`, {
              suggestion:
                "Comprueba que el usuario remoto puede ejecutar comandos y que containerlab está en su PATH.",
            }),
          );
          return;
        }

        let stdout = "";
        let stderr = "";
        let code: number | null = null;
        let timedOut = false;
        let settled = false;
        let pending = "";

        const timer = setTimeout(() => {
          timedOut = true;
          stream.close();
        }, timeoutMs);

        const finish = (callback: () => void): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          callback();
        };

        stream.on("data", (chunk: Buffer) => {
          const text = chunk.toString();
          if (stdout.length + stderr.length + text.length > MAX_BUFFER_BYTES) {
            stream.close();
            return;
          }
          stdout += text;
          if (options.onLine) {
            pending += text;
            const lines = pending.split(/\r?\n/);
            pending = lines.pop() ?? "";
            for (const line of lines) options.onLine(line);
          }
        });
        stream.stderr.on("data", (chunk: Buffer) => {
          const text = chunk.toString();
          if (stdout.length + stderr.length + text.length <= MAX_BUFFER_BYTES) {
            stderr += text;
          }
        });
        stream.on("exit", (exitCode: number | null) => {
          code = exitCode;
        });
        stream.on("close", () => {
          finish(() => {
            if (options.onLine && pending) options.onLine(pending);
            resolve({
              command,
              stdout,
              stderr,
              code,
              timedOut,
            });
          });
        });
        stream.on("error", (streamError: Error) => {
          finish(() =>
            reject(
              new McpToolError("OPERATION_FAILED", `SSH exec falló: ${streamError.message}`, {
                suggestion: "Vuelve a intentarlo o revisa el estado del servidor remoto.",
              }),
            ),
          );
        });

        if (options.stdin !== undefined) stream.end(options.stdin);
        else stream.end();
      });
    });
  }

  run(bin: string, args: string[], options: RunOptions = {}): Promise<CommandResult> {
    const command = [bin, ...args].map(shellQuote).join(" ");
    return this.execCommand(command, options);
  }

  private async homeDir(): Promise<string> {
    if (this.home !== null) return this.home;
    const result = await this.execCommand("printf %s \"$HOME\"", {
      timeoutMs: 15_000,
    });
    const home = result.stdout.trim();
    if (!home) {
      throw unavailableError(
        "No se pudo resolver el directorio home del usuario SSH.",
        "Comprueba que la sesión SSH abre un shell válido.",
      );
    }
    this.home = home;
    return home;
  }

  private async expand(target: string): Promise<string> {
    const value = target.trim();
    if (!value) return value;
    if (value === "~" || value.startsWith("~/") || value.startsWith("~\\")) {
      const home = await this.homeDir();
      return value === "~"
        ? home
        : remoteJoin(home, value.slice(2).replace(/\\/g, "/"));
    }
    if (!value.startsWith("/")) {
      return remoteJoin(await this.homeDir(), value.replace(/\\/g, "/"));
    }
    return value;
  }

  async readFile(filePath: string): Promise<string> {
    const sftp = await this.sftp();
    return new Promise<string>((resolve, reject) => {
      sftp.readFile(filePath, (error, data) => {
        if (error) {
          reject(
            new McpToolError("OPERATION_FAILED", `No se pudo leer '${filePath}' por SFTP: ${error.message}`, {
              suggestion: "Comprueba que la ruta existe y es legible por el usuario SSH.",
            }),
          );
          return;
        }
        resolve(data.toString("utf8"));
      });
    });
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await this.ensureDir(remoteDirname(filePath));
    const sftp = await this.sftp();
    await new Promise<void>((resolve, reject) => {
      sftp.writeFile(filePath, content, "utf8", (error) => {
        if (error) {
          reject(
            new McpToolError("OPERATION_FAILED", `No se pudo escribir '${filePath}' por SFTP: ${error.message}`, {
              suggestion: "Comprueba permisos y que la carpeta remota existe.",
            }),
          );
          return;
        }
        resolve();
      });
    });
  }

  async deleteFile(filePath: string): Promise<void> {
    const sftp = await this.sftp();
    await new Promise<void>((resolve, reject) => {
      sftp.unlink(filePath, (error) => {
        if (error) {
          reject(
            new McpToolError("OPERATION_FAILED", `No se pudo borrar '${filePath}' por SFTP: ${error.message}`, {
              suggestion: "Comprueba que el archivo existe y tienes permisos.",
            }),
          );
          return;
        }
        resolve();
      });
    });
  }

  async listDir(dirPath: string): Promise<string[]> {
    const sftp = await this.sftp();
    return new Promise<string[]>((resolve, reject) => {
      sftp.readdir(dirPath, (error, entries) => {
        if (error) {
          reject(
            new McpToolError("OPERATION_FAILED", `No se pudo listar '${dirPath}' por SFTP: ${error.message}`, {
              suggestion: "Comprueba que la carpeta remota existe y es accesible.",
            }),
          );
          return;
        }
        resolve(entries.map((entry) => entry.filename));
      });
    });
  }

  async ensureDir(dirPath: string): Promise<string> {
    const expanded = await this.expand(dirPath);
    const result = await this.execCommand(`mkdir -p -- ${shellQuote(expanded)}`, {
      timeoutMs: 30_000,
    });
    if (result.code !== 0) {
      throw new McpToolError(
        "OPERATION_FAILED",
        `No se pudo crear la carpeta remota '${expanded}': ${result.stderr.trim() || result.stdout.trim()}`,
        { suggestion: "Comprueba permisos del usuario SSH sobre esa ruta." },
      );
    }
    const resolved = await this.execCommand(
      `realpath -- ${shellQuote(expanded)} 2>/dev/null || readlink -f ${shellQuote(expanded)} || printf %s ${shellQuote(expanded)}`,
      { timeoutMs: 15_000 },
    );
    return resolved.stdout.trim() || expanded;
  }

  async toCliPath(filePath: string): Promise<string> {
    return filePath;
  }

  async close(): Promise<void> {
    if (this.sftpChannel) {
      try {
        this.sftpChannel.end();
      } catch {
      }
      this.sftpChannel = null;
    }
    if (this.client) {
      try {
        this.client.end();
      } catch {
      }
      this.client = null;
    }
    await super.close();
  }
}


export function listWslDistros(): Promise<string[]> {
  return new Promise((resolve) => {
    let output = "";
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn("wsl.exe", ["-l", "-q"], {
        shell: false,
        windowsHide: true,
      });
    } catch {
      resolve([]);
      return;
    }
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", () => resolve([]));
    child.on("close", () => {
      const distros = output
        .replace(/\0/g, "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      resolve(distros);
    });
    child.stdin.end();
  });
}


export function esDistroSistema(distro: string): boolean {
  return WSL_SYSTEM_DISTROS.has(distro.trim().toLowerCase());
}


export function elegirDistroWsl(
  distros: string[],
  preferida?: string,
): string | null {
  const wanted = (preferida ?? "").trim();
  if (wanted && !esDistroSistema(wanted)) return wanted;

  for (const entry of distros) {
    const distro = entry.trim();
    if (distro && !esDistroSistema(distro)) return distro;
  }
  return null;
}


function probeDistro(distro: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcessWithoutNullStreams;

    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    try {
      child = spawn(
        "wsl.exe",
        ["-d", distro, "--exec", "sh", "-lc", CONTAINERLAB_WSL_PROBE],
        { shell: false, windowsHide: true },
      );
    } catch {
      resolve(false);
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
      }
      finish(false);
    }, WSL_PROBE_TIMEOUT_MS);

    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
    child.stdin.end();
  });
}


let wslDistroCache: { expiresAt: number; distro: string | null } | null = null;
let wslDistroDetection: Promise<string | null> | null = null;


export async function detectarDistroConContainerlab(): Promise<string | null> {
  if (wslDistroCache && wslDistroCache.expiresAt > Date.now()) {
    return wslDistroCache.distro;
  }
  if (wslDistroDetection) return wslDistroDetection;

  wslDistroDetection = (async () => {
    let distro: string | null = null;
    if (process.platform === "win32") {
      const distros = await listWslDistros();
      const candidates = distros
        .map((entry) => entry.trim())
        .filter((entry) => entry && !esDistroSistema(entry));
      for (const candidate of candidates) {
        if (await probeDistro(candidate)) {
          distro = candidate;
          break;
        }
      }
      if (!distro) distro = elegirDistroWsl(distros);
    }
    wslDistroCache = { expiresAt: Date.now() + WSL_DISTRO_CACHE_MS, distro };
    return distro;
  })().finally(() => {
    wslDistroDetection = null;
  });

  return wslDistroDetection;
}


export async function resolveRunner(
  config: ContainerlabConfig,
): Promise<ContainerlabRunner> {
  if (config.connection?.host) {
    return new SshRunner(config);
  }

  const rawMode = String(config.mode);
  const mode: ContainerlabMode =
    rawMode === "auto"
      ? process.platform === "win32"
        ? "wsl"
        : "local"
      : (rawMode as ContainerlabMode);

  if (mode === "ssh") {
    throw configurationError(
      "El modo SSH requiere un perfil CONTAINERLAB con 'host'.",
      "Guarda el perfil con host/usuario/credenciales o cambia su containerlabMode a auto, local o wsl con connections_save.",
    );
  }

  if (mode === "wsl") {
    const distro =
      config.wslDistro.trim() || (await detectarDistroConContainerlab()) || "";
    if (!distro) {
      throw unavailableError(
        "No hay ninguna distribución WSL utilizable para Containerlab.",
        "Instala WSL2 y una distribución Linux con 'containerlab' y Docker; las distribuciones del sistema como docker-desktop se ignoran. También puedes guardar la distro en el perfil Containerlab con connections_save (wslDistro).",
      );
    }
    return new WslRunner(distro);
  }

  return new LocalRunner();
}
