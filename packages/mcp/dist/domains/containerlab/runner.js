"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SshRunner = exports.WslRunner = exports.LocalRunner = exports.ContainerlabRunner = void 0;
exports.listWslDistros = listWslDistros;
exports.esDistroSistema = esDistroSistema;
exports.elegirDistroWsl = elegirDistroWsl;
exports.detectarDistroConContainerlab = detectarDistroConContainerlab;
exports.resolveRunner = resolveRunner;
const node_child_process_1 = require("node:child_process");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const ssh2_1 = require("ssh2");
const errors_1 = require("../../core/errors.js");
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
const CONTAINERLAB_WSL_PROBE = "command -v containerlab >/dev/null 2>&1 && command -v docker >/dev/null 2>&1";
function buildCommand(program, args) {
    return [program, ...args].join(" ");
}
function shellQuote(value) {
    return `'${value.replace(/'/g, "'\\''")}'`;
}
function remoteDirname(filePath) {
    const normalized = filePath.replace(/\\/g, "/");
    const index = normalized.lastIndexOf("/");
    return index > 0 ? normalized.slice(0, index) : ".";
}
function remoteJoin(base, name) {
    const clean = base.replace(/\/+$/, "");
    return `${clean}/${name}`;
}
class ContainerlabRunner {
    children = new Set();
    async close() {
        this.killChildren();
    }
    killChildren() {
        for (const child of this.children) {
            try {
                child.kill("SIGKILL");
            }
            catch {
            }
        }
        this.children.clear();
    }
    execute(program, args, options = {}) {
        const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        return new Promise((resolve, reject) => {
            let child;
            try {
                child = (0, node_child_process_1.spawn)(program, args, {
                    cwd: options.cwd,
                    shell: false,
                    windowsHide: true,
                });
            }
            catch (error) {
                reject((0, errors_1.unavailableError)(`No se pudo ejecutar '${program}': ${error instanceof Error ? error.message : String(error)}`, "Comprueba que el binario existe y está en el PATH del entorno donde corre el MCP."));
                return;
            }
            this.children.add(child);
            let stdout = "";
            let stderr = "";
            let timedOut = false;
            let settled = false;
            let pending = "";
            let bufferExceeded = false;
            const finish = (callback) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                this.children.delete(child);
                callback();
            };
            const timer = setTimeout(() => {
                timedOut = true;
                try {
                    child.kill("SIGKILL");
                }
                catch {
                }
            }, timeoutMs);
            const append = (target, chunk) => {
                const text = chunk.toString();
                if (stdout.length + stderr.length + text.length > MAX_BUFFER_BYTES) {
                    bufferExceeded = true;
                    try {
                        child.kill("SIGKILL");
                    }
                    catch {
                    }
                }
                if (target === "stdout") {
                    stdout += text;
                    if (options.onLine) {
                        pending += text;
                        const lines = pending.split(/\r?\n/);
                        pending = lines.pop() ?? "";
                        for (const line of lines)
                            options.onLine(line);
                    }
                }
                else {
                    stderr += text;
                }
            };
            child.stdout.on("data", (chunk) => append("stdout", chunk));
            child.stderr.on("data", (chunk) => append("stderr", chunk));
            child.on("error", (error) => {
                finish(() => reject((0, errors_1.unavailableError)(`No se pudo ejecutar '${program}': ${error.message}`, "Comprueba que el binario existe y está en el PATH del entorno donde corre el MCP.")));
            });
            child.on("close", (code) => {
                finish(() => {
                    if (options.onLine && pending)
                        options.onLine(pending);
                    resolve({
                        command: buildCommand(program, args),
                        stdout: stdout +
                            (bufferExceeded ? "\n...[salida truncada por tamaño]" : ""),
                        stderr,
                        code,
                        timedOut,
                    });
                });
            });
            if (options.stdin !== undefined) {
                child.stdin.end(options.stdin);
            }
            else {
                child.stdin.end();
            }
        });
    }
}
exports.ContainerlabRunner = ContainerlabRunner;
class LocalRunner extends ContainerlabRunner {
    mode = "local";
    kind = "local";
    run(bin, args, options = {}) {
        return this.execute(bin, args, options);
    }
    async readFile(filePath) {
        return promises_1.default.readFile(filePath, "utf8");
    }
    async writeFile(filePath, content) {
        await promises_1.default.mkdir(node_path_1.default.dirname(filePath), { recursive: true });
        await promises_1.default.writeFile(filePath, content, "utf8");
    }
    async deleteFile(filePath) {
        await promises_1.default.rm(filePath, { force: true });
    }
    async listDir(dirPath) {
        return promises_1.default.readdir(dirPath);
    }
    async ensureDir(dirPath) {
        const resolved = node_path_1.default.resolve(dirPath);
        await promises_1.default.mkdir(resolved, { recursive: true });
        return resolved;
    }
    async toCliPath(filePath) {
        return filePath;
    }
}
exports.LocalRunner = LocalRunner;
class WslRunner extends ContainerlabRunner {
    distro;
    mode = "wsl";
    kind = "wsl";
    local = new LocalRunner();
    constructor(distro) {
        super();
        this.distro = distro;
    }
    run(bin, args, options = {}) {
        return this.execute("wsl.exe", ["-d", this.distro, "--exec", bin, ...args], options);
    }
    async readFile(filePath) {
        return this.local.readFile(filePath);
    }
    async writeFile(filePath, content) {
        await this.local.writeFile(filePath, content);
    }
    async deleteFile(filePath) {
        await this.local.deleteFile(filePath);
    }
    async listDir(dirPath) {
        return this.local.listDir(dirPath);
    }
    async ensureDir(dirPath) {
        return this.local.ensureDir(dirPath);
    }
    async toCliPath(filePath) {
        const result = await this.execute("wsl.exe", ["-d", this.distro, "--exec", "wslpath", "-a", filePath], { timeoutMs: 15_000 });
        const converted = result.stdout.trim();
        if (result.code !== 0 || !converted) {
            throw (0, errors_1.unavailableError)(`No se pudo convertir la ruta '${filePath}' con wslpath en la distribución '${this.distro}'.`, "Comprueba que la distribución WSL arranca y que la ruta existe en Windows.");
        }
        return converted;
    }
    async close() {
        await super.close();
        await this.local.close();
    }
}
exports.WslRunner = WslRunner;
class SshRunner extends ContainerlabRunner {
    config;
    mode = "ssh";
    kind = "ssh";
    client = null;
    connecting = null;
    sftpChannel = null;
    home = null;
    constructor(config) {
        super();
        this.config = config;
    }
    connectConfig() {
        const connection = this.config.connection;
        if (!connection?.host) {
            throw (0, errors_1.configurationError)("El perfil CONTAINERLAB no tiene host para la conexión SSH.", "Guarda el perfil con connections_save (host, username y password o privateKey) o deja host vacío para usar el entorno local.");
        }
        if (!connection.username) {
            throw (0, errors_1.configurationError)(`El perfil CONTAINERLAB '${connection.name}' necesita 'username' para la conexión SSH.`, "Actualiza el perfil con connections_save e indica el usuario SSH.");
        }
        const config = {
            host: connection.host,
            port: connection.port ?? 22,
            username: connection.username,
            readyTimeout: this.config.timeoutMs,
            keepaliveInterval: 10_000,
        };
        if (connection.password)
            config.password = connection.password;
        if (connection.privateKey)
            config.privateKey = connection.privateKey;
        return config;
    }
    async privateKeyValue(value) {
        if (value.includes("BEGIN"))
            return value;
        const expanded = value.startsWith("~/") || value.startsWith("~\\")
            ? node_path_1.default.join(node_os_1.default.homedir(), value.slice(2))
            : value;
        return promises_1.default.readFile(expanded, "utf8");
    }
    async ensureClient() {
        if (this.client)
            return this.client;
        if (this.connecting)
            return this.connecting;
        this.connecting = new Promise((resolve, reject) => {
            const client = new ssh2_1.Client();
            const config = this.connectConfig();
            const connection = this.config.connection;
            if (connection?.privateKey && !connection.privateKey.includes("BEGIN")) {
                this.privateKeyValue(connection.privateKey)
                    .then((key) => {
                    config.privateKey = key;
                    client.connect(config);
                })
                    .catch((error) => reject((0, errors_1.configurationError)(`No se pudo leer la clave privada SSH del perfil: ${error instanceof Error ? error.message : String(error)}`, "Revisa la ruta de la clave guardada en el perfil o pega su contenido PEM.")));
            }
            else {
                client.connect(config);
            }
            client.once("ready", () => {
                this.client = client;
                resolve(client);
            });
            client.once("error", (error) => {
                this.client = null;
                reject((0, errors_1.unavailableError)(`No se pudo conectar por SSH con ${connection?.host}: ${error.message}`, "Comprueba host, puerto, usuario y credenciales del perfil CONTAINERLAB."));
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
    async sftp() {
        if (this.sftpChannel)
            return this.sftpChannel;
        const client = await this.ensureClient();
        const channel = await new Promise((resolve, reject) => {
            client.sftp((error, sftp) => {
                if (error) {
                    reject((0, errors_1.unavailableError)(`No se pudo abrir SFTP en ${this.config.connection?.host}: ${error.message}`, "Comprueba que el servidor SSH permite el subsistema SFTP."));
                    return;
                }
                resolve(sftp);
            });
        });
        this.sftpChannel = channel;
        return channel;
    }
    async execCommand(command, options = {}) {
        const client = await this.ensureClient();
        const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;
        return new Promise((resolve, reject) => {
            client.exec(command, (error, stream) => {
                if (error) {
                    reject(new errors_1.McpToolError("OPERATION_FAILED", `SSH exec falló: ${error.message}`, {
                        suggestion: "Comprueba que el usuario remoto puede ejecutar comandos y que containerlab está en su PATH.",
                    }));
                    return;
                }
                let stdout = "";
                let stderr = "";
                let code = null;
                let timedOut = false;
                let settled = false;
                let pending = "";
                const timer = setTimeout(() => {
                    timedOut = true;
                    stream.close();
                }, timeoutMs);
                const finish = (callback) => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    callback();
                };
                stream.on("data", (chunk) => {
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
                        for (const line of lines)
                            options.onLine(line);
                    }
                });
                stream.stderr.on("data", (chunk) => {
                    const text = chunk.toString();
                    if (stdout.length + stderr.length + text.length <= MAX_BUFFER_BYTES) {
                        stderr += text;
                    }
                });
                stream.on("exit", (exitCode) => {
                    code = exitCode;
                });
                stream.on("close", () => {
                    finish(() => {
                        if (options.onLine && pending)
                            options.onLine(pending);
                        resolve({
                            command,
                            stdout,
                            stderr,
                            code,
                            timedOut,
                        });
                    });
                });
                stream.on("error", (streamError) => {
                    finish(() => reject(new errors_1.McpToolError("OPERATION_FAILED", `SSH exec falló: ${streamError.message}`, {
                        suggestion: "Vuelve a intentarlo o revisa el estado del servidor remoto.",
                    })));
                });
                if (options.stdin !== undefined)
                    stream.end(options.stdin);
                else
                    stream.end();
            });
        });
    }
    run(bin, args, options = {}) {
        const command = [bin, ...args].map(shellQuote).join(" ");
        return this.execCommand(command, options);
    }
    async homeDir() {
        if (this.home !== null)
            return this.home;
        const result = await this.execCommand("printf %s \"$HOME\"", {
            timeoutMs: 15_000,
        });
        const home = result.stdout.trim();
        if (!home) {
            throw (0, errors_1.unavailableError)("No se pudo resolver el directorio home del usuario SSH.", "Comprueba que la sesión SSH abre un shell válido.");
        }
        this.home = home;
        return home;
    }
    async expand(target) {
        const value = target.trim();
        if (!value)
            return value;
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
    async readFile(filePath) {
        const sftp = await this.sftp();
        return new Promise((resolve, reject) => {
            sftp.readFile(filePath, (error, data) => {
                if (error) {
                    reject(new errors_1.McpToolError("OPERATION_FAILED", `No se pudo leer '${filePath}' por SFTP: ${error.message}`, {
                        suggestion: "Comprueba que la ruta existe y es legible por el usuario SSH.",
                    }));
                    return;
                }
                resolve(data.toString("utf8"));
            });
        });
    }
    async writeFile(filePath, content) {
        await this.ensureDir(remoteDirname(filePath));
        const sftp = await this.sftp();
        await new Promise((resolve, reject) => {
            sftp.writeFile(filePath, content, "utf8", (error) => {
                if (error) {
                    reject(new errors_1.McpToolError("OPERATION_FAILED", `No se pudo escribir '${filePath}' por SFTP: ${error.message}`, {
                        suggestion: "Comprueba permisos y que la carpeta remota existe.",
                    }));
                    return;
                }
                resolve();
            });
        });
    }
    async deleteFile(filePath) {
        const sftp = await this.sftp();
        await new Promise((resolve, reject) => {
            sftp.unlink(filePath, (error) => {
                if (error) {
                    reject(new errors_1.McpToolError("OPERATION_FAILED", `No se pudo borrar '${filePath}' por SFTP: ${error.message}`, {
                        suggestion: "Comprueba que el archivo existe y tienes permisos.",
                    }));
                    return;
                }
                resolve();
            });
        });
    }
    async listDir(dirPath) {
        const sftp = await this.sftp();
        return new Promise((resolve, reject) => {
            sftp.readdir(dirPath, (error, entries) => {
                if (error) {
                    reject(new errors_1.McpToolError("OPERATION_FAILED", `No se pudo listar '${dirPath}' por SFTP: ${error.message}`, {
                        suggestion: "Comprueba que la carpeta remota existe y es accesible.",
                    }));
                    return;
                }
                resolve(entries.map((entry) => entry.filename));
            });
        });
    }
    async ensureDir(dirPath) {
        const expanded = await this.expand(dirPath);
        const result = await this.execCommand(`mkdir -p -- ${shellQuote(expanded)}`, {
            timeoutMs: 30_000,
        });
        if (result.code !== 0) {
            throw new errors_1.McpToolError("OPERATION_FAILED", `No se pudo crear la carpeta remota '${expanded}': ${result.stderr.trim() || result.stdout.trim()}`, { suggestion: "Comprueba permisos del usuario SSH sobre esa ruta." });
        }
        const resolved = await this.execCommand(`realpath -- ${shellQuote(expanded)} 2>/dev/null || readlink -f ${shellQuote(expanded)} || printf %s ${shellQuote(expanded)}`, { timeoutMs: 15_000 });
        return resolved.stdout.trim() || expanded;
    }
    async toCliPath(filePath) {
        return filePath;
    }
    async close() {
        if (this.sftpChannel) {
            try {
                this.sftpChannel.end();
            }
            catch {
            }
            this.sftpChannel = null;
        }
        if (this.client) {
            try {
                this.client.end();
            }
            catch {
            }
            this.client = null;
        }
        await super.close();
    }
}
exports.SshRunner = SshRunner;
function listWslDistros() {
    return new Promise((resolve) => {
        let output = "";
        let child;
        try {
            child = (0, node_child_process_1.spawn)("wsl.exe", ["-l", "-q"], {
                shell: false,
                windowsHide: true,
            });
        }
        catch {
            resolve([]);
            return;
        }
        child.stdout.on("data", (chunk) => (output += chunk.toString()));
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
function esDistroSistema(distro) {
    return WSL_SYSTEM_DISTROS.has(distro.trim().toLowerCase());
}
function elegirDistroWsl(distros, preferida) {
    const wanted = (preferida ?? "").trim();
    if (wanted && !esDistroSistema(wanted))
        return wanted;
    for (const entry of distros) {
        const distro = entry.trim();
        if (distro && !esDistroSistema(distro))
            return distro;
    }
    return null;
}
function probeDistro(distro) {
    return new Promise((resolve) => {
        let settled = false;
        let child;
        const finish = (ok) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(ok);
        };
        try {
            child = (0, node_child_process_1.spawn)("wsl.exe", ["-d", distro, "--exec", "sh", "-lc", CONTAINERLAB_WSL_PROBE], { shell: false, windowsHide: true });
        }
        catch {
            resolve(false);
            return;
        }
        const timer = setTimeout(() => {
            try {
                child.kill("SIGKILL");
            }
            catch {
            }
            finish(false);
        }, WSL_PROBE_TIMEOUT_MS);
        child.on("error", () => finish(false));
        child.on("close", (code) => finish(code === 0));
        child.stdin.end();
    });
}
let wslDistroCache = null;
let wslDistroDetection = null;
async function detectarDistroConContainerlab() {
    if (wslDistroCache && wslDistroCache.expiresAt > Date.now()) {
        return wslDistroCache.distro;
    }
    if (wslDistroDetection)
        return wslDistroDetection;
    wslDistroDetection = (async () => {
        let distro = null;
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
            if (!distro)
                distro = elegirDistroWsl(distros);
        }
        wslDistroCache = { expiresAt: Date.now() + WSL_DISTRO_CACHE_MS, distro };
        return distro;
    })().finally(() => {
        wslDistroDetection = null;
    });
    return wslDistroDetection;
}
async function resolveRunner(config) {
    if (config.connection?.host) {
        return new SshRunner(config);
    }
    const rawMode = String(config.mode);
    const mode = rawMode === "auto"
        ? process.platform === "win32"
            ? "wsl"
            : "local"
        : rawMode;
    if (mode === "ssh") {
        throw (0, errors_1.configurationError)("El modo SSH requiere un perfil CONTAINERLAB con 'host'.", "Guarda el perfil con host/usuario/credenciales o cambia su containerlabMode a auto, local o wsl con connections_save.");
    }
    if (mode === "wsl") {
        const distro = config.wslDistro.trim() || (await detectarDistroConContainerlab()) || "";
        if (!distro) {
            throw (0, errors_1.unavailableError)("No hay ninguna distribución WSL utilizable para Containerlab.", "Instala WSL2 y una distribución Linux con 'containerlab' y Docker; las distribuciones del sistema como docker-desktop se ignoran. También puedes guardar la distro en el perfil Containerlab con connections_save (wslDistro).");
        }
        return new WslRunner(distro);
    }
    return new LocalRunner();
}
//# sourceMappingURL=runner.js.map