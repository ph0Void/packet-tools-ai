import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import dotenv from "dotenv";


function loadRootEnv(): void {
  const candidates: string[] = [];
  let current = __dirname;
  for (let i = 0; i < 8; i++) {
    candidates.push(path.join(current, ".env"));
    current = path.dirname(current);
  }
  candidates.push(path.resolve(process.cwd(), ".env"));

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    dotenv.config({ path: candidate, override: false, quiet: true });
    return;
  }
}

loadRootEnv();


function resolvePackageRoot(): string {
  let current = path.resolve(__dirname, "..", "..");
  for (let i = 0; i < 3; i++) {
    if (fs.existsSync(path.join(current, "package.json"))) return current;
    current = path.dirname(current);
  }
  return path.resolve(__dirname, "..", "..");
}

export const PACKAGE_ROOT = resolvePackageRoot();


function resolveDataDir(): string {
  const explicitValue = (process.env.MCP_DATA_DIR ?? "").trim();
  if (explicitValue) return path.resolve(explicitValue);

  const isInNodeModules = PACKAGE_ROOT.includes(`${path.sep}node_modules${path.sep}`);
  if (!isInNodeModules) return PACKAGE_ROOT;

  return path.join(os.homedir(), ".packet-tools", "mcp");
}

export const DATA_DIR = resolveDataDir();


function envNumber(name: string, defaultValue: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : defaultValue;
}


function envBoolean(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return defaultValue;
  return raw !== "false";
}


function envPath(name: string, defaultValue: string): string {
  const raw = (process.env[name] ?? "").trim() || defaultValue;
  return path.isAbsolute(raw) ? raw : path.join(DATA_DIR, raw);
}


const REPORT_INLINE_MIN_BYTES = 10 * 1024;
const REPORT_INLINE_MAX_BYTES = 50 * 1024 * 1024;
const REPORT_INLINE_DEFAULT_BYTES = 5 * 1024 * 1024;


export function clampReportInlineLimit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return REPORT_INLINE_DEFAULT_BYTES;
  return Math.min(Math.max(value, REPORT_INLINE_MIN_BYTES), REPORT_INLINE_MAX_BYTES);
}


export type McpTransport = "stdio" | "http" | "both";


export type McpMode = "full" | "compact";


const configWarnings: string[] = [];


export type ContainerlabModeSetting = "auto" | "local" | "wsl";


function resolveContainerlabMode(): ContainerlabModeSetting {
  const raw = (process.env.MCP_CONTAINERLAB_MODE ?? "").trim().toLowerCase();
  if (raw === "" || raw === "auto") return "auto";
  if (raw === "local" || raw === "wsl") return raw;
  configWarnings.push(
    `Invalid MCP_CONTAINERLAB_MODE value '${raw}': expected auto, local or wsl. Falling back to auto.`,
  );
  return "auto";
}


function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}


function envPositiveInt(name: string, defaultValue: number): number {
  const raw = Number.parseInt((process.env[name] ?? "").trim(), 10);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : defaultValue;
}


export function resolveMcpMode(): McpMode {
  const raw = (process.env.MCP_MODE ?? "").trim().toLowerCase();
  if (raw === "" || raw === "compact") return "compact";
  if (raw === "full" || raw === "native") return "full";
  configWarnings.push(
    `Invalid MCP_MODE value '${raw}': expected compact, full or native. Falling back to compact.`,
  );
  return "compact";
}


const OUTPUT_TRUNCATE_DEFAULT = 8_000;
const OUTPUT_HEAD_DEFAULT = 3_000;
const OUTPUT_TAIL_DEFAULT = 1_500;
const OUTPUT_MIN_TRUNCATE = 200;
const OUTPUT_PREVIEW_RESERVE = 100;


function resolveOutputLimits(): { truncate: number; head: number; tail: number } {
  const truncate = Math.max(
    OUTPUT_MIN_TRUNCATE,
    envPositiveInt("MCP_OUTPUT_TRUNCATE_CHARS", OUTPUT_TRUNCATE_DEFAULT),
  );
  const maxPreview = truncate - OUTPUT_PREVIEW_RESERVE;
  const requestedTail = envPositiveInt("MCP_OUTPUT_TAIL_CHARS", OUTPUT_TAIL_DEFAULT);
  const requestedHead = envPositiveInt("MCP_OUTPUT_HEAD_CHARS", OUTPUT_HEAD_DEFAULT);
  if (requestedHead + requestedTail <= maxPreview) {
    return { truncate, head: requestedHead, tail: requestedTail };
  }
  const total = requestedHead + requestedTail;
  const head = Math.min(
    Math.max(1, Math.floor((maxPreview * requestedHead) / total)),
    Math.max(1, maxPreview - 1),
  );
  const tail = Math.max(1, maxPreview - head);
  return { truncate, head, tail };
}


const outputLimits = resolveOutputLimits();


function resolveTransport(): McpTransport {
  const raw = (process.env.MCP_TRANSPORT ?? "").trim().toLowerCase();
  if (raw === "" || raw === "stdio") return "stdio";
  if (raw === "http" || raw === "both") return raw;
  configWarnings.push(
    `Invalid MCP_TRANSPORT value '${raw}': expected one of stdio, http, both. Falling back to stdio.`,
  );
  return "stdio";
}


export function consumeConfigWarnings(): string[] {
  return configWarnings.splice(0);
}


export const envConfig = {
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
  MCP_CONTAINERLAB_BIN:
    (process.env.MCP_CONTAINERLAB_BIN ?? "containerlab").trim() || "containerlab",
  MCP_CONTAINERLAB_DOCKER_BIN:
    (process.env.MCP_CONTAINERLAB_DOCKER_BIN ?? "docker").trim() || "docker",
  MCP_CONTAINERLAB_MODE: resolveContainerlabMode(),
  MCP_CONTAINERLAB_WSL_DISTRO: (process.env.MCP_CONTAINERLAB_WSL_DISTRO ?? "").trim(),
  MCP_CONTAINERLAB_LABS_DIR: envPath("MCP_CONTAINERLAB_LABS_DIR", "labs"),
  MCP_CONTAINERLAB_TIMEOUT_MS: clampNumber(
    envNumber("MCP_CONTAINERLAB_TIMEOUT_MS", 120_000),
    1_000,
    600_000,
  ),
  MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS: clampNumber(
    envNumber("MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS", 900_000),
    10_000,
    3_600_000,
  ),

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
  MCP_REPORT_INLINE_MAX_BYTES: clampReportInlineLimit(
    envNumber("MCP_REPORT_INLINE_MAX_BYTES", REPORT_INLINE_DEFAULT_BYTES),
  ),

  MCP_DEBUG: envBoolean("MCP_DEBUG", false),
  MCP_TRACE_TOOLS: envBoolean("MCP_TRACE_TOOLS", false),
} as const;

export type EnvConfig = typeof envConfig;
