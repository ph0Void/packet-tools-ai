import { spawn, execFile } from "node:child_process";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "ssh2";
import type { ClientChannel, ConnectConfig, SFTPWrapper } from "ssh2";
import { envConfig } from "@/config/EnvConfig";
import { Logger } from "@/utils/Logger";
import { ContainerlabError, mensajeDeError } from "./types";

const execFileAsync = promisify(execFile);

export type RunnerKind = "local" | "wsl" | "ssh";

const MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface RunOptions {
  timeoutMs?: number;
  cwd?: string;
  stdin?: string;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
}

export interface RunStreamOptions {
  timeoutMs?: number;
  cwd?: string;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  onSpawn?: (handle: { kill: () => void }) => void;
}

export interface InteractiveOptions {
  cols?: number;
  rows?: number;
  onData: (chunk: string) => void;
  onExit: (code: number | null) => void;
  onError: (error: Error) => void;
}

export interface InteractiveHandle {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

export interface FileStat {
  size: number;
  mtimeMs: number;
}

export interface ContainerlabRunner {
  readonly kind: RunnerKind;
  /** Binario de containerlab efectivo (perfil > `.env`). */
  readonly bin: string;
  /** Binario de docker efectivo (perfil > `.env`). */
  readonly dockerBin: string;
  /** Raíz de laboratorios del perfil, o `null` para usar el `.env`. */
  readonly labsRoot: string | null;
  run(bin: string, args: string[], options?: RunOptions): Promise<RunResult>;
  runStream(bin: string, args: string[], options: RunStreamOptions): Promise<RunResult>;
  spawnInteractive(
    bin: string,
    args: string[],
    options: InteractiveOptions,
  ): InteractiveHandle;
  readFile(filePath: string): Promise<string>;
  writeFile(filePath: string, content: string): Promise<void>;
  listDir(dir: string): Promise<string[]>;
  ensureDir(dir: string): Promise<void>;
  renameFile(from: string, to: string): Promise<void>;
  removeFile(filePath: string): Promise<void>;
  statFile(filePath: string): Promise<FileStat | null>;
  realPath(filePath: string): Promise<string | null>;
  expandPath(filePath: string): Promise<string>;
}

/** Comandos permitidos para abrir una terminal interactiva dentro de un nodo. */
export const TERMINAL_COMMANDS = new Set([
  "bash",
  "sh",
  "sr_cli",
  "Cli",
  "vtysh",
  "cli",
  "zsh",
  "ash",
]);

const NOMBRE_CONTENEDOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

function cotizarArg(arg: string): string {
  const valor = String(arg ?? "");
  if (valor === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./~-]+$/.test(valor)) return valor;
  return `'${valor.replace(/'/g, `'\\''`)}'`;
}

function comandoPlano(bin: string, args: string[]): string {
  return [bin, ...args].map(cotizarArg).join(" ");
}

export function validarNombreContenedor(name: string): string {
  const limpio = String(name ?? "").trim();
  if (!NOMBRE_CONTENEDOR_RE.test(limpio)) {
    throw new ContainerlabError(
      "TERMINAL",
      "Nombre de contenedor no válido para una operación de terminal.",
      limpio || null,
    );
  }
  return limpio;
}

export function validarComandoTerminal(command: string | undefined): string {
  const limpio = String(command ?? "bash").trim();
  if (!TERMINAL_COMMANDS.has(limpio)) {
    throw new ContainerlabError(
      "TERMINAL",
      `Comando de terminal no permitido: '${limpio}'. Permitidos: ${[...TERMINAL_COMMANDS].join(", ")}.`,
    );
  }
  return limpio;
}

function entornoLocal(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // Containerlab comprueba versiones al arrancar; en un backend no queremos latencia ni
    // red en cada comando.
    CLAB_VERSION_CHECK: "disable",
    TERM: "xterm-256color",
  };
}

function timeoutDe(opciones?: { timeoutMs?: number }): number {
  const valor = Number(opciones?.timeoutMs);
  if (!Number.isFinite(valor)) return DEFAULT_TIMEOUT_MS;
  return valor <= 0 ? 0 : valor;
}

function acumular(destino: { valor: string }, chunk: string): void {
  if (destino.valor.length >= MAX_BUFFER_BYTES) return;
  destino.valor += chunk;
  if (destino.valor.length > MAX_BUFFER_BYTES) {
    destino.valor = `${destino.valor.slice(0, MAX_BUFFER_BYTES)}\n[salida truncada al límite de 10 MB]\n`;
  }
}

function consumirLineas(
  carry: { valor: string },
  chunk: string,
  callback?: (line: string) => void,
): void {
  if (!callback) return;
  carry.valor += chunk;
  const partes = carry.valor.split(/\r?\n/);
  carry.valor = partes.pop() ?? "";
  for (const linea of partes) callback(linea);
}

interface RunnerBins {
  bin: string;
  dockerBin: string;
  labsRoot: string | null;
}

function textoAjuste(valor: unknown): string {
  return String(valor ?? "").trim();
}

/** Binarios y raíz efectivos: el perfil de la conexión manda; el `.env` es el fallback. */
function resolverAjustes(settings?: {
  containerlabBin?: string | null;
  dockerBin?: string | null;
  labsRoot?: string | null;
}): RunnerBins {
  return {
    bin: textoAjuste(settings?.containerlabBin) || envConfig.CONTAINERLAB_BIN,
    dockerBin: textoAjuste(settings?.dockerBin) || envConfig.CONTAINERLAB_DOCKER_BIN,
    labsRoot: textoAjuste(settings?.labsRoot) || null,
  };
}

class LocalRunner implements ContainerlabRunner {
  readonly kind: RunnerKind = "local";

  readonly bin: string;

  readonly dockerBin: string;

  readonly labsRoot: string | null;

  constructor(ajustes: RunnerBins = resolverAjustes()) {
    this.bin = ajustes.bin;
    this.dockerBin = ajustes.dockerBin;
    this.labsRoot = ajustes.labsRoot;
  }

  async run(bin: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
    return ejecutarLocal(bin, args, options);
  }

  async runStream(bin: string, args: string[], options: RunStreamOptions): Promise<RunResult> {
    return ejecutarLocal(bin, args, options, true);
  }

  spawnInteractive(
    bin: string,
    args: string[],
    options: InteractiveOptions,
  ): InteractiveHandle {
    // En Linux local `docker exec -it` necesita un PTY real. Si `script` existe se usa para
    // asignarlo; si falla, se cae al spawn directo (equivalente al fallback de WSL).
    const usarScript = process.platform !== "win32" && args.includes("-it");
    let child = usarScript
      ? spawn("script", ["-qec", comandoPlano(bin, args), "/dev/null"], {
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: entornoLocal(),
        })
      : spawn(bin, args, {
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: entornoLocal(),
        });

    let cerrado = false;
    let fallbackUsado = false;

    const enlazar = (proceso: ReturnType<typeof spawn>, puedeCaer: boolean): void => {
      proceso.stdout?.on("data", (data: Buffer) => options.onData(data.toString("utf8")));
      proceso.stderr?.on("data", (data: Buffer) => options.onData(data.toString("utf8")));
      proceso.on("error", (error) => {
        if (puedeCaer && !fallbackUsado) {
          fallbackUsado = true;
          try {
            proceso.kill();
          } catch {
            // ya cerrado
          }
          child = spawn(bin, args, {
            shell: false,
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
            env: entornoLocal(),
          });
          enlazar(child, false);
          return;
        }
        options.onError(error);
      });
      proceso.on("close", (code) => {
        if (cerrado) return;
        cerrado = true;
        options.onExit(code);
      });
    };

    enlazar(child, usarScript);

    return {
      write: (data: string) => {
        if (child.stdin?.writable) child.stdin.write(data);
      },
      // Sin PTY nativo en Node no hay resize real; `script` hereda el tamaño del proceso.
      resize: () => undefined,
      close: () => {
        try {
          child.kill();
        } catch {
          // ya cerrado
        }
      },
    };
  }

  async readFile(filePath: string): Promise<string> {
    return fs.readFile(filePath, "utf8");
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await fs.writeFile(filePath, content, "utf8");
  }

  async listDir(dir: string): Promise<string[]> {
    return fs.readdir(dir);
  }

  async ensureDir(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
  }

  async renameFile(from: string, to: string): Promise<void> {
    await fs.rename(from, to);
  }

  async removeFile(filePath: string): Promise<void> {
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
      throw error;
    }
  }

  async statFile(filePath: string): Promise<FileStat | null> {
    try {
      const stats = await fs.stat(filePath);
      return { size: stats.size, mtimeMs: stats.mtimeMs };
    } catch {
      return null;
    }
  }

  async realPath(filePath: string): Promise<string | null> {
    try {
      return await fs.realpath(filePath);
    } catch {
      return null;
    }
  }

  async expandPath(filePath: string): Promise<string> {
    return path.resolve(filePath);
  }
}

function esRutaWindows(valor: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(valor) || /^\\\\/.test(valor);
}

const cacheWslPath = new Map<string, string>();
const MAX_CACHE_WSL_PATH = 500;

async function convertirAWsl(ruta: string, distro: string): Promise<string> {
  const clave = `${distro}\u0000${ruta}`;
  const cacheada = cacheWslPath.get(clave);
  if (cacheada) return cacheada;

  const argv = distro ? ["-d", distro, "--exec", "wslpath", "-a", ruta] : ["--exec", "wslpath", "-a", ruta];
  try {
    const { stdout } = await execFileAsync("wsl.exe", argv, { windowsHide: true, timeout: 5_000 });
    const convertida = String(stdout).replace(/\u0000/g, "").trim();
    if (convertida) {
      if (cacheWslPath.size >= MAX_CACHE_WSL_PATH) cacheWslPath.clear();
      cacheWslPath.set(clave, convertida);
      return convertida;
    }
  } catch {
    // Se cae al fallback manual.
  }

  const unidad = /^([A-Za-z]):[\\/](.*)$/.exec(ruta);
  const manual = unidad
    ? `/mnt/${unidad[1].toLowerCase()}/${unidad[2].replace(/\\/g, "/")}`
    : ruta.replace(/\\/g, "/");
  if (cacheWslPath.size >= MAX_CACHE_WSL_PATH) cacheWslPath.clear();
  cacheWslPath.set(clave, manual);
  return manual;
}

class WslRunner implements ContainerlabRunner {
  readonly kind: RunnerKind = "wsl";

  readonly bin: string;

  readonly dockerBin: string;

  readonly labsRoot: string | null;

  // Los archivos del laboratorio viven en Windows y se leen/escriben con fs local; solo la
  // ruta de topología que se pasa al binario se convierte con `wslpath` para el CLI.
  constructor(private readonly distro: string, ajustes: RunnerBins = resolverAjustes()) {
    this.bin = ajustes.bin;
    this.dockerBin = ajustes.dockerBin;
    this.labsRoot = ajustes.labsRoot;
  }

  private baseArgs(): string[] {
    return this.distro ? ["-d", this.distro, "--exec"] : ["--exec"];
  }

  private async argsConvertidos(args: string[]): Promise<string[]> {
    const salida: string[] = [];
    for (const arg of args) {
      salida.push(esRutaWindows(arg) ? await convertirAWsl(arg, this.distro) : arg);
    }
    return salida;
  }

  async run(bin: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
    const convertidos = await this.argsConvertidos(args);
    return ejecutarLocal("wsl.exe", [...this.baseArgs(), bin, ...convertidos], {
      ...options,
      cwd: undefined,
    });
  }

  async runStream(bin: string, args: string[], options: RunStreamOptions): Promise<RunResult> {
    const convertidos = await this.argsConvertidos(args);
    return ejecutarLocal(
      "wsl.exe",
      [...this.baseArgs(), bin, ...convertidos],
      { ...options, cwd: undefined },
      true,
    );
  }

  spawnInteractive(
    bin: string,
    args: string[],
    options: InteractiveOptions,
  ): InteractiveHandle {
    let child = spawn(
      "wsl.exe",
      [...this.baseArgs(), "script", "-qec", comandoPlano(bin, args), "/dev/null"],
      { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: entornoLocal() },
    );

    let cerrado = false;
    let fallbackUsado = false;

    const conectar = (proceso: ReturnType<typeof spawn>, puedeCaer: boolean): void => {
      proceso.stdout?.on("data", (data: Buffer) => options.onData(data.toString("utf8")));
      proceso.stderr?.on("data", (data: Buffer) => options.onData(data.toString("utf8")));
      proceso.on("error", (error) => {
        if (puedeCaer && !fallbackUsado) {
          fallbackUsado = true;
          try {
            proceso.kill();
          } catch {
            // ya cerrado
          }
          const argsFallback = args.map((arg) => (arg === "-it" ? "-i" : arg));
          child = spawn(
            "wsl.exe",
            [...this.baseArgs(), bin, ...argsFallback],
            { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: entornoLocal() },
          );
          conectar(child, false);
          return;
        }
        options.onError(error);
      });
      proceso.on("close", (code) => {
        if (cerrado) return;
        cerrado = true;
        options.onExit(code);
      });
    };

    conectar(child, true);

    return {
      write: (data: string) => {
        if (child.stdin?.writable) child.stdin.write(data);
      },
      resize: () => undefined,
      close: () => {
        try {
          child.kill();
        } catch {
          // ya cerrado
        }
      },
    };
  }

  async readFile(filePath: string): Promise<string> {
    return fs.readFile(filePath, "utf8");
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await fs.writeFile(filePath, content, "utf8");
  }

  async listDir(dir: string): Promise<string[]> {
    return fs.readdir(dir);
  }

  async ensureDir(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
  }

  async renameFile(from: string, to: string): Promise<void> {
    await fs.rename(from, to);
  }

  async removeFile(filePath: string): Promise<void> {
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
      throw error;
    }
  }

  async statFile(filePath: string): Promise<FileStat | null> {
    try {
      const stats = await fs.stat(filePath);
      return { size: stats.size, mtimeMs: stats.mtimeMs };
    } catch {
      return null;
    }
  }

  async realPath(filePath: string): Promise<string | null> {
    try {
      return await fs.realpath(filePath);
    } catch {
      return null;
    }
  }

  async expandPath(filePath: string): Promise<string> {
    return path.resolve(filePath);
  }
}

function clavePrivadaDesde(crudo: string): string | undefined {
  const valor = String(crudo ?? "").trim();
  if (!valor) return undefined;
  if (valor.includes("-----BEGIN")) return valor;
  try {
    return readFileSync(valor, "utf8");
  } catch {
    throw new ContainerlabError(
      "NOT_AVAILABLE",
      "La clave privada SSH configurada no se pudo leer y no es una clave PEM.",
    );
  }
}

function clavePrivada(): string | undefined {
  return clavePrivadaDesde(String(envConfig.CONTAINERLAB_SSH_PRIVATE_KEY ?? ""));
}

class SshRunner implements ContainerlabRunner {
  readonly kind: RunnerKind = "ssh";

  readonly bin: string;

  readonly dockerBin: string;

  readonly labsRoot: string | null;

  private homeCache: string | null = null;

  constructor(private readonly perfil: RunnerProfileHint = {}) {
    const ajustes = resolverAjustes(perfil);
    this.bin = ajustes.bin;
    this.dockerBin = ajustes.dockerBin;
    this.labsRoot = ajustes.labsRoot;
  }

  private configuracion(): ConnectConfig {
    // Las credenciales del perfil mandan; el `.env` solo cubre instalaciones antiguas.
    const host =
      String(this.perfil.sshHost ?? "").trim() ||
      String(envConfig.CONTAINERLAB_SSH_HOST ?? "").trim();
    if (!host) {
      throw new ContainerlabError(
        "NOT_AVAILABLE",
        "El modo SSH de Containerlab necesita un host: define host/puerto/usuario en la conexión Containerlab (Conexiones) o CONTAINERLAB_SSH_HOST en el entorno.",
      );
    }
    const puertoPerfil = Number(this.perfil.sshPort);
    const config: ConnectConfig = {
      host,
      port: Math.max(
        1,
        (Number.isFinite(puertoPerfil) && puertoPerfil > 0 ? puertoPerfil : 0) ||
          Number(envConfig.CONTAINERLAB_SSH_PORT) ||
          22,
      ),
      username:
        String(this.perfil.sshUser ?? "").trim() ||
        String(envConfig.CONTAINERLAB_SSH_USER ?? "").trim() ||
        undefined,
      readyTimeout: Math.min(30_000, Math.max(5_000, Number(envConfig.CONTAINERLAB_TIMEOUT_MS) || 15_000)),
    };
    const password =
      this.perfil.sshPassword != null
        ? String(this.perfil.sshPassword)
        : String(envConfig.CONTAINERLAB_SSH_PASSWORD ?? "");
    if (password) config.password = password;
    const llave = String(this.perfil.sshPrivateKey ?? "").trim()
      ? clavePrivadaDesde(String(this.perfil.sshPrivateKey))
      : clavePrivada();
    if (llave) config.privateKey = llave;
    return config;
  }

  private conectar(): Promise<Client> {
    return new Promise((resolve, reject) => {
      let config: ConnectConfig;
      try {
        config = this.configuracion();
      } catch (error) {
        reject(error);
        return;
      }
      const client = new Client();
      client.once("ready", () => resolve(client));
      client.once("error", (error) => reject(error));
      client.connect(config);
    });
  }

  private conSftp<T>(fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    return (async () => {
      const client = await this.conectar();
      try {
        const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
          client.sftp((error, wrapper) => (error ? reject(error) : resolve(wrapper)));
        });
        return await fn(sftp);
      } finally {
        client.end();
      }
    })();
  }

  async run(bin: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
    const client = await this.conectar();
    const comando = `CLAB_VERSION_CHECK=disable TERM=xterm-256color ${comandoPlano(bin, args)}`;
    try {
      return await new Promise<RunResult>((resolve) => {
        const salida = { valor: "" };
        const errores = { valor: "" };
        let timedOut = false;
        let terminado = false;
        const timeoutMs = timeoutDe(options);
        let timer: NodeJS.Timeout | null = null;

        const finalizar = (code: number | null) => {
          if (terminado) return;
          terminado = true;
          if (timer) clearTimeout(timer);
          resolve({ stdout: salida.valor, stderr: errores.valor, code, timedOut });
        };

        client.exec(comando, (error, stream) => {
          if (error) {
            errores.valor += mensajeDeError(error);
            finalizar(null);
            return;
          }
          if (timeoutMs > 0) {
            timer = setTimeout(() => {
              timedOut = true;
              try {
                (stream as ClientChannel).close();
              } catch {
                // ya cerrado
              }
              finalizar(null);
            }, timeoutMs);
          }
          stream.on("data", (data: Buffer) => {
            const texto = data.toString("utf8");
            acumular(salida, texto);
            options.onStdout?.(texto);
          });
          stream.stderr.on("data", (data: Buffer) => {
            const texto = data.toString("utf8");
            acumular(errores, texto);
            options.onStderr?.(texto);
          });
          stream.on("close", (code: number | null) => finalizar(code ?? null));
          stream.on("error", (err: Error) => {
            errores.valor += mensajeDeError(err);
            finalizar(null);
          });
          if (options.stdin) {
            stream.write(options.stdin);
            stream.end();
          }
        });
      });
    } finally {
      client.end();
    }
  }

  async runStream(bin: string, args: string[], options: RunStreamOptions): Promise<RunResult> {
    const client = await this.conectar();
    const comando = `CLAB_VERSION_CHECK=disable TERM=xterm-256color ${comandoPlano(bin, args)}`;
    try {
      return await new Promise<RunResult>((resolve) => {
        const salida = { valor: "" };
        const errores = { valor: "" };
        let timedOut = false;
        let terminado = false;
        const timeoutMs = timeoutDe(options);
        let timer: NodeJS.Timeout | null = null;
        const carryOut = { valor: "" };
        const carryErr = { valor: "" };

        const finalizar = (code: number | null) => {
          if (terminado) return;
          terminado = true;
          if (timer) clearTimeout(timer);
          if (carryOut.valor) options.onStdout?.(carryOut.valor);
          if (carryErr.valor) options.onStderr?.(carryErr.valor);
          resolve({ stdout: salida.valor, stderr: errores.valor, code, timedOut });
        };

        client.exec(comando, (error, stream) => {
          if (error) {
            errores.valor += mensajeDeError(error);
            finalizar(null);
            return;
          }
          const matar = () => {
            try {
              (stream as ClientChannel).close();
            } catch {
              // ya cerrado
            }
          };
          options.onSpawn?.({ kill: matar });
          if (timeoutMs > 0) {
            timer = setTimeout(() => {
              timedOut = true;
              matar();
              finalizar(null);
            }, timeoutMs);
          }
          stream.on("data", (data: Buffer) => {
            const texto = data.toString("utf8");
            acumular(salida, texto);
            consumirLineas(carryOut, texto, options.onStdout);
          });
          stream.stderr.on("data", (data: Buffer) => {
            const texto = data.toString("utf8");
            acumular(errores, texto);
            consumirLineas(carryErr, texto, options.onStderr);
          });
          stream.on("close", (code: number | null) => finalizar(code ?? null));
        });
      });
    } finally {
      client.end();
    }
  }

  spawnInteractive(
    bin: string,
    args: string[],
    options: InteractiveOptions,
  ): InteractiveHandle {
    let client: Client | null = null;
    let stream: ClientChannel | null = null;
    let cerrado = false;
    const pendiente: string[] = [];

    void (async () => {
      try {
        client = await this.conectar();
        client.shell(
          {
            term: "xterm-256color",
            cols: Math.max(20, options.cols ?? 120),
            rows: Math.max(5, options.rows ?? 30),
          },
          (error, canal) => {
            if (error) {
              options.onError(error);
              return;
            }
            stream = canal;
            canal.on("data", (data: Buffer) => options.onData(data.toString("utf8")));
            canal.stderr.on("data", (data: Buffer) => options.onData(data.toString("utf8")));
            canal.on("close", (code: number | null) => {
              if (cerrado) return;
              cerrado = true;
              options.onExit(code ?? null);
              client?.end();
            });
            canal.write(`${comandoPlano(bin, args)}\n`);
            for (const dato of pendiente.splice(0)) canal.write(dato);
          },
        );
      } catch (error) {
        options.onError(error instanceof Error ? error : new Error(mensajeDeError(error)));
      }
    })();

    return {
      write: (data: string) => {
        if (stream) stream.write(data);
        else pendiente.push(data);
      },
      resize: (cols: number, rows: number) => {
        try {
          if (stream) stream.setWindow(rows, cols, 0, 0);
        } catch {
          // canal cerrado
        }
      },
      close: () => {
        try {
          if (stream) {
            stream.end("exit\n");
            stream.close();
          }
          client?.end();
        } catch {
          // ya cerrado
        }
      },
    };
  }

  private async resolverRemoto(sftp: SFTPWrapper, ruta: string): Promise<string> {
    const valor = String(ruta ?? "");
    if (valor === "~" || valor.startsWith("~/")) {
      if (!this.homeCache) {
        this.homeCache = await new Promise<string>((resolve, reject) => {
          sftp.realpath(".", (error, absoluta) => (error ? reject(error) : resolve(absoluta)));
        });
      }
      return valor === "~" ? this.homeCache : `${this.homeCache}/${valor.slice(2)}`.replace(/\/+/g, "/");
    }
    if (valor.startsWith("/")) return valor;
    if (!this.homeCache) {
      this.homeCache = await new Promise<string>((resolve, reject) => {
        sftp.realpath(".", (error, absoluta) => (error ? reject(error) : resolve(absoluta)));
      });
    }
    return `${this.homeCache}/${valor}`.replace(/\/+/g, "/");
  }

  async readFile(filePath: string): Promise<string> {
    return this.conSftp(async (sftp) => {
      const remoto = await this.resolverRemoto(sftp, filePath);
      const datos = await new Promise<Buffer>((resolve, reject) => {
        sftp.readFile(remoto, (error, buffer) => (error ? reject(error) : resolve(buffer)));
      });
      return datos.toString("utf8");
    });
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    await this.conSftp(async (sftp) => {
      const remoto = await this.resolverRemoto(sftp, filePath);
      await this.mkdirRecursivoSftp(sftp, path.posix.dirname(remoto));
      await new Promise<void>((resolve, reject) => {
        sftp.writeFile(remoto, content, "utf8", (error) => (error ? reject(error) : resolve()));
      });
    });
  }

  async listDir(dir: string): Promise<string[]> {
    return this.conSftp(async (sftp) => {
      const remoto = await this.resolverRemoto(sftp, dir);
      const entradas = await new Promise<Array<{ filename: string }>>((resolve, reject) => {
        sftp.readdir(remoto, (error, lista) => (error ? reject(error) : resolve(lista)));
      });
      return entradas.map((entrada) => entrada.filename);
    });
  }

  async ensureDir(dir: string): Promise<void> {
    await this.conSftp(async (sftp) => {
      const remoto = await this.resolverRemoto(sftp, dir);
      await this.mkdirRecursivoSftp(sftp, remoto);
    });
  }

  async renameFile(from: string, to: string): Promise<void> {
    await this.conSftp(async (sftp) => {
      const origen = await this.resolverRemoto(sftp, from);
      const destino = await this.resolverRemoto(sftp, to);
      await new Promise<void>((resolve, reject) => {
        sftp.rename(origen, destino, (error) => (error ? reject(error) : resolve()));
      });
    });
  }

  async removeFile(filePath: string): Promise<void> {
    await this.conSftp(async (sftp) => {
      const remoto = await this.resolverRemoto(sftp, filePath);
      await new Promise<void>((resolve, reject) => {
        sftp.unlink(remoto, (error) => {
          if (!error) return resolve();
          const code = (error as { code?: string | number }).code;
          if (code === 2 || code === "2" || code === "ENOENT") return resolve();
          return reject(error);
        });
      });
    });
  }

  async statFile(filePath: string): Promise<FileStat | null> {
    try {
      return await this.conSftp(async (sftp) => {
        const remoto = await this.resolverRemoto(sftp, filePath);
        const stats = await new Promise<{ size: number; mtime: number }>((resolve, reject) => {
          sftp.stat(remoto, (error, resultado) => (error ? reject(error) : resolve(resultado)));
        });
        return { size: stats.size, mtimeMs: stats.mtime * 1000 };
      });
    } catch {
      return null;
    }
  }

  async realPath(filePath: string): Promise<string | null> {
    try {
      return await this.conSftp(async (sftp) => {
        const remoto = await this.resolverRemoto(sftp, filePath);
        return await new Promise<string>((resolve, reject) => {
          sftp.realpath(remoto, (error, absoluta) =>
            error ? reject(error) : resolve(absoluta),
          );
        });
      });
    } catch {
      return null;
    }
  }

  async expandPath(filePath: string): Promise<string> {
    return this.conSftp((sftp) => this.resolverRemoto(sftp, filePath));
  }

  private async mkdirRecursivoSftp(sftp: SFTPWrapper, dir: string): Promise<void> {
    const absoluta = dir.replace(/\/+/g, "/");
    if (absoluta === "/" || absoluta === ".") return;
    const partes = absoluta.split("/").filter(Boolean);
    let actual = absoluta.startsWith("/") ? "" : ".";
    for (const parte of partes) {
      actual = `${actual}/${parte}`.replace(/\/+/g, "/");
      await new Promise<void>((resolve) => {
        sftp.mkdir(actual, () => resolve());
      });
    }
  }
}

/**
 * Ejecuta un proceso local de forma segura (argv, sin shell), con kill por timeout y un
 * tope de 10 MB de salida. `porLinea` activa los callbacks `onStdout/onStderr` línea a línea.
 */
function ejecutarLocal(
  command: string,
  argv: string[],
  options: RunOptions | RunStreamOptions,
  porLinea = false,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const salida = { valor: "" };
    const errores = { valor: "" };
    let timedOut = false;
    let terminado = false;
    let timer: NodeJS.Timeout | null = null;
    const timeoutMs = timeoutDe(options);
    const carryOut = { valor: "" };
    const carryErr = { valor: "" };

    const child = spawn(command, argv, {
      shell: false,
      windowsHide: true,
      cwd: options.cwd,
      env: entornoLocal(),
      stdio: ["pipe", "pipe", "pipe"],
    });

    const finalizar = (code: number | null) => {
      if (terminado) return;
      terminado = true;
      if (timer) clearTimeout(timer);
      if (porLinea) {
        const opciones = options as RunStreamOptions;
        if (carryOut.valor) opciones.onStdout?.(carryOut.valor);
        if (carryErr.valor) opciones.onStderr?.(carryErr.valor);
      }
      resolve({ stdout: salida.valor, stderr: errores.valor, code, timedOut });
    };

    const matar = () => {
      try {
        child.kill();
      } catch {
        // ya cerrado
      }
    };

    (options as RunStreamOptions).onSpawn?.({ kill: matar });

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        matar();
        finalizar(null);
      }, timeoutMs);
    }

    child.on("error", (error) => {
      errores.valor += mensajeDeError(error);
      finalizar(null);
    });

    child.stdout?.on("data", (data: Buffer) => {
      const texto = data.toString("utf8");
      const antes = salida.valor.length;
      acumular(salida, texto);
      if (porLinea) consumirLineas(carryOut, texto, (options as RunStreamOptions).onStdout);
      else options.onStdout?.(salida.valor.slice(antes));
      if (salida.valor.length >= MAX_BUFFER_BYTES) matar();
    });

    child.stderr?.on("data", (data: Buffer) => {
      const texto = data.toString("utf8");
      acumular(errores, texto);
      if (porLinea) consumirLineas(carryErr, texto, (options as RunStreamOptions).onStderr);
      else options.onStderr?.(texto);
    });

    child.on("close", (code) => finalizar(code));

    const entrada = (options as RunOptions).stdin;
    if (entrada) {
      child.stdin?.write(entrada);
      child.stdin?.end();
    }
  });
}

const cacheDistros: { valor: string[] | null; at: number } = { valor: null, at: 0 };

/** Lista las distribuciones WSL limpiando el UTF-16/NUL que devuelve `wsl.exe -l -q`. */
export async function detectWslDistros(force = false): Promise<string[]> {
  if (process.platform !== "win32") return [];
  if (!force && cacheDistros.valor && Date.now() - cacheDistros.at < 60_000) {
    return cacheDistros.valor;
  }
  try {
    const { stdout } = await execFileAsync("wsl.exe", ["-l", "-q"], {
      windowsHide: true,
      timeout: 8_000,
    });
    const texto = String(stdout);
    const distros = texto
      .replace(/\u0000/g, "")
      .split(/\r?\n/)
      .map((linea) => linea.replace(/\uFEFF/g, "").trim())
      .filter(Boolean);
    cacheDistros.valor = distros;
    cacheDistros.at = Date.now();
    return distros;
  } catch {
    cacheDistros.valor = [];
    cacheDistros.at = Date.now();
    return [];
  }
}

/** Distros que crea Windows/Docker Desktop y que no sirven para ejecutar containerlab. */
export const DISTROS_SISTEMA: ReadonlySet<string> = new Set([
  "docker-desktop",
  "docker-desktop-data",
  "rancher-desktop",
  "rancher-desktop-data",
]);

export function esDistroSistema(nombre: string): boolean {
  return DISTROS_SISTEMA.has(String(nombre ?? "").trim().toLowerCase());
}

/**
 * Elige la distro WSL donde vive containerlab sin caer nunca en `docker-desktop`:
 * respeta la preferida si es real y si no devuelve la primera distro de usuario.
 */
export function elegirDistroWsl(distros: string[], preferida?: string | null): string {
  const lista = (distros ?? []).map((distro) => String(distro ?? "").trim()).filter(Boolean);
  const preferidaLimpia = String(preferida ?? "").trim();
  const reales = lista.filter((distro) => !esDistroSistema(distro));
  if (preferidaLimpia && !esDistroSistema(preferidaLimpia)) {
    const enLista = reales.find(
      (distro) => distro.toLowerCase() === preferidaLimpia.toLowerCase(),
    );
    if (enLista) return enLista;
    if (reales.length === 0) return preferidaLimpia;
  }
  return reales[0] ?? "";
}

const cacheDistroClab: { valor: string | null; at: number; listo: boolean } = {
  valor: null,
  at: 0,
  listo: false,
};

let deteccionDistroEnCurso: Promise<string> | null = null;

async function distroTieneContainerlab(distro: string): Promise<boolean> {
  try {
    await execFileAsync(
      "wsl.exe",
      [
        "-d",
        distro,
        "--exec",
        "sh",
        "-lc",
        "command -v containerlab >/dev/null 2>&1 && command -v docker >/dev/null 2>&1",
      ],
      { windowsHide: true, timeout: 8_000 },
    );
    // `execFile` solo resuelve con código 0 (ambos binarios presentes); si falta alguno, rechaza.
    return true;
  } catch {
    return false;
  }
}

/**
 * Primera distro WSL que tiene `containerlab` y `docker` instalados. Cachea 60 s para no
 * lanzar un proceso por cada operación. Si ninguna cumple, cae a `elegirDistroWsl`.
 */
export async function detectarDistroConContainerlab(force = false): Promise<string> {
  if (process.platform !== "win32") return "";
  if (!force && cacheDistroClab.listo && Date.now() - cacheDistroClab.at < 60_000) {
    return cacheDistroClab.valor ?? "";
  }
  if (deteccionDistroEnCurso) return deteccionDistroEnCurso;

  deteccionDistroEnCurso = (async () => {
    const distros = await detectWslDistros(force);
    const preferida = String(envConfig.CONTAINERLAB_WSL_DISTRO ?? "").trim();
    let elegida = "";
    for (const distro of distros) {
      if (esDistroSistema(distro)) continue;
      if (await distroTieneContainerlab(distro)) {
        elegida = distro;
        break;
      }
    }
    if (!elegida) elegida = elegirDistroWsl(distros, preferida);
    cacheDistroClab.valor = elegida || null;
    cacheDistroClab.at = Date.now();
    cacheDistroClab.listo = true;
    return elegida;
  })();

  try {
    return await deteccionDistroEnCurso;
  } finally {
    deteccionDistroEnCurso = null;
  }
}

export interface RunnerProfileHint {
  id?: string | null;
  host?: string | null;
  mode?: string | null;
  wslDistro?: string | null;
  containerlabBin?: string | null;
  dockerBin?: string | null;
  labsRoot?: string | null;
  sshHost?: string | null;
  sshPort?: number | null;
  sshUser?: string | null;
  sshPassword?: string | null;
  sshPrivateKey?: string | null;
}

export const runnerInfo: {
  mode: RunnerKind;
  platform: string;
  wslDistros: string[];
  wslDistro: string | null;
} = {
  mode: "local",
  platform: process.platform,
  wslDistros: [],
  wslDistro: null,
};

let runnerCacheado: ContainerlabRunner | null = null;
let firmaCacheada = "";

function modoDe(profile?: RunnerProfileHint): RunnerKind {
  const hint = String(profile?.mode ?? "").trim().toLowerCase();
  if (hint === "local" || hint === "wsl" || hint === "ssh") return hint;
  const sshPerfil = String(profile?.sshHost ?? "").trim();
  if (profile) {
    // `auto` en una conexión guardada: SSH si tiene host, WSL en Windows, local en el resto.
    if (sshPerfil) return "ssh";
    return process.platform === "win32" ? "wsl" : "local";
  }
  // Sin conexión guardada: comportamiento histórico del `.env`.
  const modoEnv = String(envConfig.CONTAINERLAB_MODE ?? "").trim().toLowerCase();
  if (modoEnv === "local" || modoEnv === "wsl" || modoEnv === "ssh") return modoEnv;
  if (String(envConfig.CONTAINERLAB_SSH_HOST ?? "").trim()) return "ssh";
  return process.platform === "win32" ? "wsl" : "local";
}

/**
 * Resuelve el runner con el perfil de la conexión `CONTAINERLAB` (modo, distro WSL,
 * binarios, raíz de laboratorios y credenciales SSH). Sin perfil usa el `.env`.
 */
export async function resolveRunner(
  profile?: RunnerProfileHint,
): Promise<ContainerlabRunner> {
  const modo = modoDe(profile);
  const ajustes = resolverAjustes(profile);
  const distroPerfil = String(profile?.wslDistro ?? "").trim();

  const firma = [
    modo,
    process.platform,
    String(profile?.id ?? ""),
    String(profile?.host ?? ""),
    String(profile?.mode ?? ""),
    distroPerfil,
    ajustes.bin,
    ajustes.dockerBin,
    String(ajustes.labsRoot ?? ""),
    String(profile?.sshHost ?? ""),
    String(profile?.sshPort ?? ""),
    String(profile?.sshUser ?? ""),
    String(profile?.sshPassword ?? ""),
  ].join("|");

  if (runnerCacheado && firmaCacheada === firma) return runnerCacheado;

  let runner: ContainerlabRunner;

  if (modo === "ssh") {
    runner = new SshRunner(profile ?? {});
    runnerInfo.mode = "ssh";
    runnerInfo.wslDistro = null;
    runnerInfo.wslDistros = [];
  } else if (modo === "wsl") {
    const distros = await detectWslDistros();
    const preferida =
      distroPerfil ||
      (profile ? "" : String(envConfig.CONTAINERLAB_WSL_DISTRO ?? "").trim());
    let seleccionada = "";
    if (preferida && !esDistroSistema(preferida)) {
      seleccionada = preferida;
    } else {
      if (preferida) {
        Logger.warning({
          message: `[CONTAINERLAB] La distro WSL '${preferida}' es de sistema (sin containerlab/docker); se autodetecta la distro real.`,
        });
      }
      seleccionada = await detectarDistroConContainerlab();
      if (!seleccionada) seleccionada = elegirDistroWsl(distros, preferida);
    }
    if (!seleccionada && String(profile?.mode ?? "").trim().toLowerCase() === "wsl") {
      throw new ContainerlabError(
        "NOT_AVAILABLE",
        "El modo WSL de Containerlab no encontró ninguna distro. Indica la distro en la conexión (Conexiones) o instala WSL2.",
      );
    }
    runner = new WslRunner(seleccionada, ajustes);
    runnerInfo.mode = "wsl";
    runnerInfo.wslDistros = distros;
    runnerInfo.wslDistro = seleccionada || null;
  } else {
    runner = new LocalRunner(ajustes);
    runnerInfo.mode = "local";
    runnerInfo.wslDistro = null;
    runnerInfo.wslDistros = [];
  }

  runnerCacheado = runner;
  firmaCacheada = firma;
  return runner;
}

/**
 * Raíz de laboratorios efectiva: la del perfil si existe (SSH tal cual, local/WSL resuelta
 * contra el cwd cuando es relativa); si no, la del `.env`.
 */
export function rutaLabsEfectiva(kind: RunnerKind, labsRoot?: string | null): string {
  const raiz = String(labsRoot ?? "").trim();
  if (raiz) {
    if (kind === "ssh") return raiz;
    return path.resolve(process.cwd(), raiz);
  }
  if (kind === "ssh") return String(envConfig.CONTAINERLAB_SSH_LABS_ROOT ?? "").trim() || "~/packet-tools/labs";
  return path.resolve(process.cwd(), envConfig.LABS_ROOT);
}


/** Une rutas respetando el separador del runner: POSIX en SSH, nativo en local/WSL. */
export function unirRuta(kind: RunnerKind, ...partes: string[]): string {
  const limpias = partes.map((parte) => String(parte ?? "")).filter(Boolean);
  if (kind === "ssh") {
    return limpias
      .map((parte, indice) => (indice === 0 ? parte.replace(/\/+$/, "") : parte.replace(/^\/+|\/+$/g, "")))
      .filter(Boolean)
      .join("/");
  }
  return path.join(...limpias);
}
