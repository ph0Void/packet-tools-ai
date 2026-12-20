"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.envConfig = exports.DATA_DIR = exports.PACKAGE_ROOT = void 0;
exports.clampReportInlineLimit = clampReportInlineLimit;
exports.resolveMcpMode = resolveMcpMode;
exports.consumeConfigWarnings = consumeConfigWarnings;
const node_path_1 = __importDefault(require("node:path"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_os_1 = __importDefault(require("node:os"));
const dotenv_1 = __importDefault(require("dotenv"));
function loadRootEnv() {
    const candidates = [];
    let current = __dirname;
    for (let i = 0; i < 8; i++) {
        candidates.push(node_path_1.default.join(current, ".env"));
        current = node_path_1.default.dirname(current);
    }
    candidates.push(node_path_1.default.resolve(process.cwd(), ".env"));
    for (const candidate of candidates) {
        if (!node_fs_1.default.existsSync(candidate))
            continue;
        dotenv_1.default.config({ path: candidate, override: false, quiet: true });
        return;
    }
}
loadRootEnv();
function resolvePackageRoot() {
    let current = node_path_1.default.resolve(__dirname, "..", "..");
    for (let i = 0; i < 3; i++) {
        if (node_fs_1.default.existsSync(node_path_1.default.join(current, "package.json")))
            return current;
        current = node_path_1.default.dirname(current);
    }
    return node_path_1.default.resolve(__dirname, "..", "..");
}
exports.PACKAGE_ROOT = resolvePackageRoot();
function resolveDataDir() {
    const explicitValue = (process.env.MCP_DATA_DIR ?? "").trim();
    if (explicitValue)
        return node_path_1.default.resolve(explicitValue);
    const isInNodeModules = exports.PACKAGE_ROOT.includes(`${node_path_1.default.sep}node_modules${node_path_1.default.sep}`);
    if (!isInNodeModules)
        return exports.PACKAGE_ROOT;
    return node_path_1.default.join(node_os_1.default.homedir(), ".packet-tools", "mcp");
}
exports.DATA_DIR = resolveDataDir();
function envNumber(name, defaultValue) {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw > 0 ? raw : defaultValue;
}
function envBoolean(name, defaultValue) {
    const raw = process.env[name];
    if (raw === undefined || raw === "")
        return defaultValue;
    return raw !== "false";
}
function envPath(name, defaultValue) {
    const raw = (process.env[name] ?? "").trim() || defaultValue;
    return node_path_1.default.isAbsolute(raw) ? raw : node_path_1.default.join(exports.DATA_DIR, raw);
}
const REPORT_INLINE_MIN_BYTES = 10 * 1024;
const REPORT_INLINE_MAX_BYTES = 50 * 1024 * 1024;
const REPORT_INLINE_DEFAULT_BYTES = 5 * 1024 * 1024;
function clampReportInlineLimit(value) {
    if (!Number.isFinite(value) || value <= 0)
        return REPORT_INLINE_DEFAULT_BYTES;
    return Math.min(Math.max(value, REPORT_INLINE_MIN_BYTES), REPORT_INLINE_MAX_BYTES);
}
const configWarnings = [];
function resolveContainerlabMode() {
    const raw = (process.env.MCP_CONTAINERLAB_MODE ?? "").trim().toLowerCase();
    if (raw === "" || raw === "auto")
        return "auto";
    if (raw === "local" || raw === "wsl")
        return raw;
    configWarnings.push(`Invalid MCP_CONTAINERLAB_MODE value '${raw}': expected auto, local or wsl. Falling back to auto.`);
    return "auto";
}
function clampNumber(value, min, max) {
    return Math.min(Math.max(value, min), max);
}
function envPositiveInt(name, defaultValue) {
    const raw = Number.parseInt((process.env[name] ?? "").trim(), 10);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : defaultValue;
}
function resolveMcpMode() {
    const raw = (process.env.MCP_MODE ?? "").trim().toLowerCase();
    if (raw === "" || raw === "compact")
        return "compact";
    if (raw === "full" || raw === "native")
        return "full";
    configWarnings.push(`Invalid MCP_MODE value '${raw}': expected compact, full or native. Falling back to compact.`);
    return "compact";
}
const OUTPUT_TRUNCATE_DEFAULT = 8_000;
const OUTPUT_HEAD_DEFAULT = 3_000;
const OUTPUT_TAIL_DEFAULT = 1_500;
const OUTPUT_MIN_TRUNCATE = 200;
const OUTPUT_PREVIEW_RESERVE = 100;
function resolveOutputLimits() {
    const truncate = Math.max(OUTPUT_MIN_TRUNCATE, envPositiveInt("MCP_OUTPUT_TRUNCATE_CHARS", OUTPUT_TRUNCATE_DEFAULT));
    const maxPreview = truncate - OUTPUT_PREVIEW_RESERVE;
    const requestedTail = envPositiveInt("MCP_OUTPUT_TAIL_CHARS", OUTPUT_TAIL_DEFAULT);
    const requestedHead = envPositiveInt("MCP_OUTPUT_HEAD_CHARS", OUTPUT_HEAD_DEFAULT);
    if (requestedHead + requestedTail <= maxPreview) {
        return { truncate, head: requestedHead, tail: requestedTail };
    }
    const total = requestedHead + requestedTail;
    const head = Math.min(Math.max(1, Math.floor((maxPreview * requestedHead) / total)), Math.max(1, maxPreview - 1));
    const tail = Math.max(1, maxPreview - head);
    return { truncate, head, tail };
}
const outputLimits = resolveOutputLimits();
function resolveTransport() {
    const raw = (process.env.MCP_TRANSPORT ?? "").trim().toLowerCase();
    if (raw === "" || raw === "stdio")
        return "stdio";
    if (raw === "http" || raw === "both")
        return raw;
    configWarnings.push(`Invalid MCP_TRANSPORT value '${raw}': expected one of stdio, http, both. Falling back to stdio.`);
    return "stdio";
}
function consumeConfigWarnings() {
    return configWarnings.splice(0);
}
exports.envConfig = {
    SERVER_PORT: envNumber("SERVER_PORT", 7531),
    MCP_TRANSPORT: resolveTransport(),
    MCP_MODE: resolveMcpMode(),
    MCP_DOMAINS: (process.env.MCP_DOMAINS ?? "").trim(),
    MCP_HTTP_HOST: (process.env.MCP_HTTP_HOST ?? "127.0.0.1").trim() || "127.0.0.1",
    MCP_HTTP_PORT: envNumber("MCP_HTTP_PORT", 7533),
    MCP_HTTP_TOKEN: (process.env.MCP_HTTP_TOKEN ?? "").trim(),
    MCP_HTTP_CORS_ORIGIN: (process.env.MCP_HTTP_CORS_ORIGIN ?? "*").trim() || "*",
    MCP_HTTP_ALLOWED_HOSTS: (process.env.MCP_HTTP_ALLOWED_HOSTS ?? "").trim(),
    MCP_LEGACY_SSE: envBoolean("MCP_LEGACY_SSE", false),
    MCP_BRIDGE_HOST: (process.env.MCP_BRIDGE_HOST ?? "127.0.0.1").trim() || "127.0.0.1",
    MCP_BRIDGE_PORT: envNumber("MCP_BRIDGE_PORT", 7532),
    MCP_BRIDGE_ENABLED: envBoolean("MCP_BRIDGE_ENABLED", true),
    MCP_PACKET_TRACER_HOST: (process.env.MCP_PACKET_TRACER_HOST ?? "localhost").trim(),
    PT_EXTENSION_SECRET: (process.env.PT_EXTENSION_SECRET ?? "").trim(),
    MCP_GNS3_URL: (process.env.MCP_GNS3_URL ?? "").trim(),
    MCP_CONTAINERLAB_ENABLED: envBoolean("MCP_CONTAINERLAB_ENABLED", true),
    MCP_CONTAINERLAB_BIN: (process.env.MCP_CONTAINERLAB_BIN ?? "containerlab").trim() || "containerlab",
    MCP_CONTAINERLAB_DOCKER_BIN: (process.env.MCP_CONTAINERLAB_DOCKER_BIN ?? "docker").trim() || "docker",
    MCP_CONTAINERLAB_MODE: resolveContainerlabMode(),
    MCP_CONTAINERLAB_WSL_DISTRO: (process.env.MCP_CONTAINERLAB_WSL_DISTRO ?? "").trim(),
    MCP_CONTAINERLAB_LABS_DIR: envPath("MCP_CONTAINERLAB_LABS_DIR", "labs"),
    MCP_CONTAINERLAB_TIMEOUT_MS: clampNumber(envNumber("MCP_CONTAINERLAB_TIMEOUT_MS", 120_000), 1_000, 600_000),
    MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS: clampNumber(envNumber("MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS", 900_000), 10_000, 3_600_000),
    MCP_TOOL_TIMEOUT_MS: envNumber("MCP_TOOL_TIMEOUT_MS", 120_000),
    MCP_TERMINAL_MAX_MS: envNumber("MCP_TERMINAL_MAX_MS", 20_000),
    MCP_TERMINAL_IDLE_MS: envNumber("MCP_TERMINAL_IDLE_MS", 700),
    MCP_MAX_OUTPUT_CHARS: envNumber("MCP_MAX_OUTPUT_CHARS", 20_000),
    MCP_OUTPUT_TRUNCATE_CHARS: outputLimits.truncate,
    MCP_OUTPUT_HEAD_CHARS: outputLimits.head,
    MCP_OUTPUT_TAIL_CHARS: outputLimits.tail,
    MCP_PLANS_DIR: envPath("MCP_PLANS_DIR", "plans"),
    MCP_SKILLS_DIR: envPath("MCP_SKILLS_DIR", "skills"),
    MCP_REPORTS_DIR: envPath("MCP_REPORTS_DIR", "reports"),
    MCP_REPORT_INLINE_MAX_BYTES: clampReportInlineLimit(envNumber("MCP_REPORT_INLINE_MAX_BYTES", REPORT_INLINE_DEFAULT_BYTES)),
    MCP_DEBUG: envBoolean("MCP_DEBUG", false),
    MCP_TRACE_TOOLS: envBoolean("MCP_TRACE_TOOLS", false),
};
//# sourceMappingURL=EnvConfig.js.map