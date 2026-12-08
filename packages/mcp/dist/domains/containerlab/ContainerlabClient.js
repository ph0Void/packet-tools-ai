"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ContainerlabClient = void 0;
exports.assertAllowedCommand = assertAllowedCommand;
exports.resolveContainerlabConfig = resolveContainerlabConfig;
exports.getContainerlabStatus = getContainerlabStatus;
const EnvConfig_1 = require("../../config/EnvConfig.js");
const errors_1 = require("../../core/errors.js");
const ConnectionStore_1 = require("../../connections/ConnectionStore.js");
const topology_1 = require("./topology.js");
const runner_1 = require("./runner.js");
const LAB_FILE_SUFFIX = ".clab.yml";
const MAX_IMAGES = 200;
const STATUS_CACHE_MS = 30_000;
const BLOCKED_COMMANDS = [
    {
        pattern: /\brm\s+(-[A-Za-z]+\s+)*["']?\/(\s|$|\*|["'])/,
        reason: "borrar la raíz del sistema",
    },
    { pattern: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: "formatear un sistema de archivos" },
    { pattern: /\bdd\b[^\n]*\bof=\/dev\//i, reason: "escribir directamente en un dispositivo" },
    { pattern: /\b(shutdown|reboot|poweroff|halt)\b/i, reason: "apagar o reiniciar el contenedor" },
    { pattern: /:\s*\(\s*\)\s*\{/, reason: "ejecutar una fork bomb" },
    { pattern: /\b(init|telinit)\s+0\b/i, reason: "detener el sistema" },
];
let statusCache = null;
function trimTrailingSeparators(value) {
    return value.replace(/[\\/]+$/, "");
}
function joinPath(base, name) {
    const clean = trimTrailingSeparators(base);
    return `${clean}/${name}`;
}
function truncate(text) {
    const limit = EnvConfig_1.envConfig.MCP_MAX_OUTPUT_CHARS;
    return text.length > limit ? `${text.slice(0, limit)}\n...[salida truncada]` : text;
}
function firstVersion(text) {
    const match = /version[:\s]+([0-9][0-9A-Za-z.\-+]*)/i.exec(text);
    if (match)
        return match[1];
    const line = text
        .split(/\r?\n/)
        .map((item) => item.trim())
        .find(Boolean);
    return line ? line.slice(0, 160) : null;
}
function failedResult(command, error) {
    return {
        command,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        code: null,
        timedOut: false,
    };
}
function assertAllowedCommand(command) {
    const blocked = BLOCKED_COMMANDS.find((item) => item.pattern.test(command));
    if (blocked) {
        throw (0, errors_1.validationError)(`El comando fue rechazado porque intenta ${blocked.reason}.`, "Ejecuta solo comandos de diagnóstico o configuración dentro del contenedor; las operaciones destructivas sobre el host están bloqueadas.");
    }
}
async function resolveContainerlabConfig(connectionId) {
    let connection = null;
    if (connectionId?.trim()) {
        connection = await (0, ConnectionStore_1.getConnectionById)(connectionId.trim());
        if (!connection) {
            throw new errors_1.McpToolError("NOT_FOUND", `No existe ningún perfil guardado con id '${connectionId}'.`, { suggestion: "Llama a connections_list para ver los perfiles disponibles." });
        }
        if (connection.protocol !== "SIMULATION" ||
            connection.typeDevice !== "CONTAINERLAB") {
            throw (0, errors_1.validationError)(`El perfil '${connection.name}' es ${connection.protocol}/${connection.typeDevice}, no SIMULATION/CONTAINERLAB.`, "Usa un perfil creado con connections_save (protocol=SIMULATION, typeDevice=CONTAINERLAB).");
        }
    }
    else {
        connection = await (0, ConnectionStore_1.findDefaultConnection)("SIMULATION", "CONTAINERLAB");
    }
    const remote = Boolean(connection?.host?.trim());
    const envMode = EnvConfig_1.envConfig.MCP_CONTAINERLAB_MODE;
    const profileMode = connection?.containerlabMode ?? null;
    const platformMode = process.platform === "win32" ? "wsl" : "local";
    const mode = remote
        ? "ssh"
        : profileMode === "local" || profileMode === "wsl" || profileMode === "ssh"
            ? profileMode
            : profileMode === "auto"
                ? platformMode
                : envMode === "auto"
                    ? platformMode
                    : envMode;
    const explicitLabsDir = (process.env.MCP_CONTAINERLAB_LABS_DIR ?? "").trim();
    const profileLabsDir = connection?.labsRoot?.trim() || connection?.defaultTarget?.trim();
    const labsDir = profileLabsDir ||
        (remote && !explicitLabsDir
            ? "~/packet-tools/labs"
            : EnvConfig_1.envConfig.MCP_CONTAINERLAB_LABS_DIR);
    return {
        enabled: EnvConfig_1.envConfig.MCP_CONTAINERLAB_ENABLED,
        bin: connection?.containerlabBin?.trim() || EnvConfig_1.envConfig.MCP_CONTAINERLAB_BIN,
        dockerBin: connection?.dockerBin?.trim() || EnvConfig_1.envConfig.MCP_CONTAINERLAB_DOCKER_BIN,
        mode,
        wslDistro: connection?.wslDistro?.trim() || EnvConfig_1.envConfig.MCP_CONTAINERLAB_WSL_DISTRO,
        labsDir,
        connection,
        timeoutMs: EnvConfig_1.envConfig.MCP_CONTAINERLAB_TIMEOUT_MS,
        deployTimeoutMs: EnvConfig_1.envConfig.MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS,
    };
}
async function getContainerlabStatus(connectionId, preset) {
    const config = preset ?? (await resolveContainerlabConfig(connectionId));
    const key = [
        config.mode,
        config.bin,
        config.dockerBin,
        config.labsDir,
        config.wslDistro,
        config.connection?.id ?? "",
    ].join("|");
    const now = Date.now();
    if (statusCache && statusCache.key === key && statusCache.expiresAt > now) {
        return statusCache.value;
    }
    const requirements = [];
    let containerlabVersion = null;
    let dockerVersion = null;
    let wslDistro = config.wslDistro.trim() || null;
    let wslAvailable = false;
    let runner = null;
    if (!config.enabled) {
        requirements.push("Containerlab está desactivado en el MCP (MCP_CONTAINERLAB_ENABLED=false).");
    }
    else {
        try {
            runner = await (0, runner_1.resolveRunner)(config);
        }
        catch (error) {
            requirements.push(error instanceof Error ? error.message : String(error));
        }
    }
    if (runner) {
        if (runner instanceof runner_1.WslRunner) {
            wslAvailable = true;
            wslDistro = runner.distro;
        }
        const cliResult = await runner
            .run(config.bin, ["version"], {
            timeoutMs: Math.min(config.timeoutMs, 15_000),
        })
            .catch((error) => failedResult(`${config.bin} version`, error));
        containerlabVersion =
            cliResult.code === 0
                ? firstVersion(`${cliResult.stdout}\n${cliResult.stderr}`) ?? "instalado"
                : null;
        if (!containerlabVersion) {
            requirements.push(`No se pudo ejecutar '${config.bin} version': comprueba que Containerlab está instalado y en el PATH del entorno usado.`);
        }
        const dockerResult = await runner
            .run(config.dockerBin, ["version", "--format", "{{.Server.Version}}"], {
            timeoutMs: Math.min(config.timeoutMs, 15_000),
        })
            .catch((error) => failedResult(`${config.dockerBin} version`, error));
        dockerVersion =
            dockerResult.code === 0
                ? dockerResult.stdout.trim() || "instalado"
                : null;
        if (!dockerVersion) {
            requirements.push("Docker no responde: arranca el daemon y comprueba que el usuario tiene acceso al socket (o al Docker Desktop de Windows en modo WSL2).");
        }
        if (config.mode === "wsl" && !wslAvailable) {
            const distros = await (0, runner_1.listWslDistros)();
            requirements.push(distros.length === 0
                ? "WSL2 no está disponible: instala wsl --install y una distribución Linux."
                : `No se pudo usar la distribución WSL '${wslDistro ?? distros[0]}'.`);
        }
        await runner.close().catch(() => undefined);
    }
    const available = config.enabled &&
        Boolean(containerlabVersion) &&
        Boolean(dockerVersion) &&
        (config.mode !== "wsl" || wslAvailable);
    const status = {
        available,
        enabled: config.enabled,
        mode: config.mode,
        platform: process.platform,
        wslDistro,
        wslAvailable,
        containerlabVersion,
        dockerVersion,
        labsDir: config.labsDir,
        connection: config.connection?.name ?? null,
        requirements: [...new Set(requirements)],
    };
    statusCache = { key, expiresAt: now + STATUS_CACHE_MS, value: status };
    return status;
}
class ContainerlabClient {
    config;
    runner;
    labsDir;
    constructor(config, runner, labsDir) {
        this.config = config;
        this.runner = runner;
        this.labsDir = labsDir;
    }
    static async create(config) {
        if (!config.enabled) {
            throw (0, errors_1.configurationError)("El dominio Containerlab está desactivado en el MCP.", "Define MCP_CONTAINERLAB_ENABLED=true en el entorno del MCP y reinícialo.");
        }
        const runner = await (0, runner_1.resolveRunner)(config);
        try {
            const labsDir = await runner.ensureDir(config.labsDir);
            return new ContainerlabClient(config, runner, labsDir);
        }
        catch (error) {
            await runner.close().catch(() => undefined);
            throw error;
        }
    }
    async capabilities() {
        return getContainerlabStatus(this.config.connection?.id ?? null, this.config);
    }
    fileFor(lab) {
        const fileName = (0, topology_1.labFileName)(lab);
        if (this.runner.mode === "ssh") {
            return joinPath(this.labsDir, fileName);
        }
        return (0, topology_1.resolveLabFile)(this.labsDir, lab);
    }
    async requireFile(lab) {
        const fileName = (0, topology_1.labFileName)(lab);
        const entries = await this.runner.listDir(this.labsDir);
        if (!entries.includes(fileName)) {
            const available = entries
                .filter((entry) => entry.endsWith(LAB_FILE_SUFFIX))
                .map((entry) => entry.slice(0, -LAB_FILE_SUFFIX.length))
                .sort();
            throw new errors_1.McpToolError("NOT_FOUND", `No existe la topología '${lab}' (${fileName}) en ${this.labsDir}.`, {
                suggestion: available.length > 0
                    ? `Topologías disponibles: ${available.join(", ")}.`
                    : "La carpeta de laboratorios está vacía; crea una con containerlab_generate_topology y guárdala con containerlab_save_topology.",
                detail: { available },
            });
        }
        return this.fileFor(lab);
    }
    async cliPath(lab) {
        const file = await this.requireFile(lab);
        return this.runner.toCliPath(file);
    }
    ensureOk(result, message, suggestion) {
        if (result.timedOut) {
            throw new errors_1.McpToolError("TIMEOUT", `${message}: el comando superó el tiempo máximo de espera.`, { suggestion });
        }
        if (result.code !== 0) {
            const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n") ||
                `código ${result.code}`;
            throw new errors_1.McpToolError("OPERATION_FAILED", `${message}: ${truncate(detail)}`, { suggestion });
        }
    }
    payload(result) {
        return {
            command: result.command,
            stdout: truncate(result.stdout),
            stderr: truncate(result.stderr),
            code: result.code,
            timedOut: result.timedOut,
        };
    }
    async list() {
        const entries = await this.runner.listDir(this.labsDir);
        const files = entries
            .filter((entry) => entry.endsWith(LAB_FILE_SUFFIX))
            .sort();
        const labs = [];
        for (const file of files) {
            const name = file.slice(0, -LAB_FILE_SUFFIX.length);
            const filePath = joinPath(this.labsDir, file);
            let nodes = 0;
            let links = 0;
            let valid = true;
            try {
                const parsed = (0, topology_1.parseTopology)(await this.runner.readFile(filePath));
                nodes = parsed.nodes.length;
                links = parsed.links.length;
                valid = parsed.errors.length === 0;
            }
            catch {
                valid = false;
            }
            labs.push({ name, file, path: filePath, nodes, links, valid });
        }
        return labs;
    }
    async inspect(lab) {
        const file = await this.cliPath(lab);
        const result = await this.runner.run(this.config.bin, ["inspect", "-t", file, "--format", "json"], { timeoutMs: this.config.timeoutMs });
        this.ensureOk(result, `No se pudo inspeccionar el laboratorio '${lab}'`, "Comprueba que el laboratorio está desplegado y que Docker responde.");
        const raw = result.stdout.trim();
        if (!raw)
            return [];
        let rows;
        try {
            rows = JSON.parse(raw);
        }
        catch (error) {
            throw new errors_1.McpToolError("OPERATION_FAILED", `La salida de 'containerlab inspect' no es JSON válido: ${error instanceof Error ? error.message : String(error)}`, { suggestion: "Vuelve a ejecutar containerlab_inspect y revisa la versión del CLI." });
        }
        let topology;
        try {
            topology = (0, topology_1.parseTopology)(await this.runner.readFile(this.fileFor(lab)));
        }
        catch {
            topology = undefined;
        }
        return (0, topology_1.mapInspect)(lab, rows, topology);
    }
    pickNode(nodes, reference) {
        const wanted = reference.trim().toLowerCase();
        if (!wanted) {
            throw (0, errors_1.validationError)("Debes indicar el nodo.", "Usa containerlab_nodes_list para ver los nombres reales.");
        }
        const found = nodes.find((node) => node.name.toLowerCase() === wanted) ??
            nodes.find((node) => node.containerName.toLowerCase() === wanted) ??
            nodes.find((node) => node.containerName.toLowerCase().endsWith(`-${wanted}`));
        if (!found) {
            throw new errors_1.McpToolError("NOT_FOUND", `No hay ningún nodo '${reference}' en el laboratorio.`, {
                suggestion: nodes.length > 0
                    ? `Nodos disponibles: ${nodes.map((node) => node.name).join(", ")}.`
                    : "El laboratorio no tiene contenedores; despliégalo con containerlab_deploy.",
            });
        }
        return found;
    }
    async containerNames(lab) {
        const nodes = await this.inspect(lab);
        return nodes.map((node) => node.containerName);
    }
    async getTopology(lab) {
        (0, topology_1.validateLabName)(lab);
        const file = await this.requireFile(lab);
        return this.runner.readFile(file);
    }
    async saveTopology(lab, content) {
        const name = (0, topology_1.validateLabName)(lab);
        const parsed = (0, topology_1.parseTopology)(content);
        if (parsed.errors.length > 0) {
            const first = parsed.errors[0];
            throw (0, errors_1.validationError)(`No se guardó la topología: ${first.message}${first.line ? ` (línea ${first.line}, columna ${first.column})` : ""}`, "Corrige el error y valida de nuevo con containerlab_validate_topology.");
        }
        if (parsed.name !== name) {
            throw (0, errors_1.validationError)(parsed.name
                ? `El YAML declara 'name: ${parsed.name}', pero se pidió guardarlo como '${name}'.`
                : `El YAML no declara 'name'; añade 'name: ${name}' para que coincida con el archivo.`, `Cambia el nombre del YAML a '${name}' o guarda la topología con lab='${parsed.name ?? name}'.`);
        }
        const file = this.fileFor(name);
        await this.runner.writeFile(file, content);
        return {
            lab: name,
            file,
            bytes: Buffer.byteLength(content, "utf8"),
            nodes: parsed.nodes.length,
            links: parsed.links.length,
        };
    }
    async deleteTopology(lab) {
        const name = (0, topology_1.validateLabName)(lab);
        const file = await this.requireFile(name);
        await this.runner.deleteFile(file);
        return { lab: name, file, deleted: true };
    }
    async deploy(lab, options = {}) {
        const file = await this.cliPath(lab);
        const args = ["deploy", "-t", file];
        if (options.reconfigure)
            args.push("--reconfigure");
        const result = await this.runner.run(this.config.bin, args, {
            timeoutMs: this.config.deployTimeoutMs,
        });
        this.ensureOk(result, `No se pudo desplegar el laboratorio '${lab}'`, "Revisa la salida, comprueba que las imágenes existen y que no hay nombres de contenedor en conflicto.");
        return { lab, deployed: true, ...this.payload(result) };
    }
    async destroy(lab, options = {}) {
        const file = await this.cliPath(lab);
        const args = ["destroy", "-t", file];
        if (options.cleanup)
            args.push("--cleanup");
        const result = await this.runner.run(this.config.bin, args, {
            timeoutMs: this.config.deployTimeoutMs,
        });
        this.ensureOk(result, `No se pudo destruir el laboratorio '${lab}'`, "Comprueba que Docker responde y que el archivo de topología sigue existiendo.");
        return { lab, destroyed: true, cleanup: Boolean(options.cleanup), ...this.payload(result) };
    }
    async dockerLabAction(lab, action) {
        const containers = await this.containerNames(lab);
        if (containers.length === 0) {
            throw new errors_1.McpToolError("NOT_FOUND", `El laboratorio '${lab}' no tiene contenedores desplegados.`, { suggestion: "Despliégalo con containerlab_deploy antes de iniciar, parar o reiniciar." });
        }
        const result = await this.runner.run(this.config.dockerBin, [action, ...containers], { timeoutMs: this.config.timeoutMs });
        this.ensureOk(result, `No se pudo ejecutar 'docker ${action}' en el laboratorio '${lab}'`, "Comprueba el estado de Docker y vuelve a consultar los nodos con containerlab_nodes_list.");
        return { lab, action, containers, ...this.payload(result) };
    }
    async start(lab) {
        return this.dockerLabAction(lab, "start");
    }
    async stop(lab) {
        return this.dockerLabAction(lab, "stop");
    }
    async restart(lab) {
        return this.dockerLabAction(lab, "restart");
    }
    async nodeAction(lab, node, action) {
        const nodes = await this.inspect(lab);
        const target = this.pickNode(nodes, node);
        if (action === "pause" || action === "unpause") {
            const result = await this.runner.run(this.config.dockerBin, [action, target.containerName], { timeoutMs: this.config.timeoutMs });
            this.ensureOk(result, `No se pudo ejecutar 'docker ${action}' sobre '${target.name}'`, "Comprueba que el contenedor está en ejecución y que Docker responde.");
            return { lab, node: target, action, ...this.payload(result) };
        }
        const file = await this.cliPath(lab);
        const result = await this.runner.run(this.config.bin, [action, "-t", file, "--node", target.name], { timeoutMs: this.config.timeoutMs });
        this.ensureOk(result, `No se pudo ejecutar '${action}' sobre el nodo '${target.name}'`, "Revisa la salida del CLI y el estado real con containerlab_nodes_list.");
        return { lab, node: target, action, ...this.payload(result) };
    }
    async saveConfig(lab, node) {
        const file = await this.cliPath(lab);
        const args = ["save", "-t", file];
        const filter = node?.trim();
        if (filter)
            args.push("--node-filter", filter);
        const result = await this.runner.run(this.config.bin, args, {
            timeoutMs: this.config.deployTimeoutMs,
        });
        this.ensureOk(result, `No se pudo guardar la configuración del laboratorio '${lab}'`, "Comprueba que el laboratorio está desplegado y que los nodos responden.");
        return { lab, node: filter ?? null, ...this.payload(result) };
    }
    async nodeLogs(lab, node, tail) {
        const nodes = await this.inspect(lab);
        const target = this.pickNode(nodes, node);
        const result = await this.runner.run(this.config.dockerBin, ["logs", "--tail", String(tail), target.containerName], { timeoutMs: this.config.timeoutMs });
        this.ensureOk(result, `No se pudieron leer los logs de '${target.name}'`, "Comprueba que el contenedor existe con containerlab_nodes_list.");
        return { lab, node: target, tail, logs: truncate(result.stdout || result.stderr) };
    }
    async dockerExec(containerName, command) {
        return this.runner.run(this.config.dockerBin, ["exec", containerName, "sh", "-lc", command], { timeoutMs: this.config.timeoutMs });
    }
    async exec(lab, node, command) {
        const safeCommand = (0, topology_1.validateCommand)(command);
        assertAllowedCommand(safeCommand);
        const nodes = await this.inspect(lab);
        const target = this.pickNode(nodes, node);
        const result = await this.dockerExec(target.containerName, safeCommand);
        this.ensureOk(result, `No se pudo ejecutar el comando en '${target.name}'`, "Comprueba que el contenedor está en ejecución y que el comando existe dentro de su imagen.");
        return {
            lab,
            node: target,
            command: safeCommand,
            ...this.payload(result),
        };
    }
    async interfaces(lab, node) {
        const file = await this.cliPath(lab);
        const args = ["inspect", "interfaces", "-t", file, "-f", "json"];
        let target = null;
        if (node?.trim()) {
            const nodes = await this.inspect(lab);
            target = this.pickNode(nodes, node);
            args.push("-n", target.containerName);
        }
        const result = await this.runner.run(this.config.bin, args, {
            timeoutMs: this.config.timeoutMs,
        });
        this.ensureOk(result, `No se pudieron inspeccionar las interfaces del laboratorio '${lab}'`, "Comprueba que el laboratorio está desplegado.");
        const raw = result.stdout.trim();
        let parsed = raw;
        if (raw) {
            try {
                parsed = JSON.parse(raw);
            }
            catch {
                parsed = truncate(raw);
            }
        }
        return {
            lab,
            node: target ? { name: target.name, containerName: target.containerName } : null,
            interfaces: parsed,
        };
    }
    async images() {
        const result = await this.runner.run(this.config.dockerBin, ["images", "--format", "{{json .}}"], { timeoutMs: this.config.timeoutMs });
        this.ensureOk(result, "No se pudieron listar las imágenes de Docker", "Comprueba que Docker responde en el entorno configurado.");
        const images = [];
        for (const line of result.stdout.split(/\r?\n/)) {
            if (!line.trim())
                continue;
            try {
                images.push(JSON.parse(line));
            }
            catch {
            }
            if (images.length >= MAX_IMAGES)
                break;
        }
        return { total: images.length, images };
    }
    async netemSet(lab, node, iface, options) {
        const interfaceName = (0, topology_1.validateInterface)(iface);
        const netem = (0, topology_1.validateNetem)(options);
        const nodes = await this.inspect(lab);
        const target = this.pickNode(nodes, node);
        const args = ["tc", "qdisc", "replace", "dev", interfaceName, "root", "netem"];
        if (netem.delay) {
            args.push("delay", netem.delay);
            if (netem.jitter)
                args.push(netem.jitter);
        }
        else if (netem.jitter) {
            args.push("delay", "0ms", netem.jitter);
        }
        if (netem.loss !== undefined)
            args.push("loss", `${netem.loss}%`);
        if (netem.corruption !== undefined) {
            args.push("corrupt", `${netem.corruption}%`);
        }
        if (netem.rate !== undefined)
            args.push("rate", String(netem.rate));
        const command = args.join(" ");
        const result = await this.runner.run(this.config.dockerBin, ["exec", target.containerName, ...args], { timeoutMs: this.config.timeoutMs });
        this.ensureOk(result, `No se pudo aplicar la limitación en '${target.name}:${interfaceName}'`, "Comprueba que la interfaz existe dentro del contenedor y que la imagen incluye 'tc'.");
        return {
            lab,
            node: { name: target.name, containerName: target.containerName },
            interface: interfaceName,
            netem,
            command,
            ...this.payload(result),
        };
    }
    async netemShow(lab, node, iface) {
        const interfaceName = (0, topology_1.validateInterface)(iface);
        const nodes = await this.inspect(lab);
        const target = this.pickNode(nodes, node);
        const result = await this.dockerExec(target.containerName, `tc qdisc show dev ${interfaceName}`);
        this.ensureOk(result, `No se pudieron leer las limitaciones de '${target.name}:${interfaceName}'`, "Comprueba que la interfaz existe y que la imagen incluye 'tc'.");
        return {
            lab,
            node: { name: target.name, containerName: target.containerName },
            interface: interfaceName,
            qdisc: truncate(result.stdout || result.stderr),
        };
    }
    async netemReset(lab, node, iface) {
        const interfaceName = (0, topology_1.validateInterface)(iface);
        const nodes = await this.inspect(lab);
        const target = this.pickNode(nodes, node);
        const result = await this.dockerExec(target.containerName, `tc qdisc del dev ${interfaceName} root`);
        this.ensureOk(result, `No se pudo quitar la limitación de '${target.name}:${interfaceName}'`, "Comprueba que existe una qdisc netem aplicada en esa interfaz.");
        return {
            lab,
            node: { name: target.name, containerName: target.containerName },
            interface: interfaceName,
            reset: true,
            ...this.payload(result),
        };
    }
    async close() {
        await this.runner.close();
    }
}
exports.ContainerlabClient = ContainerlabClient;
//# sourceMappingURL=ContainerlabClient.js.map