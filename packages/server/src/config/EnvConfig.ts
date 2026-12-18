import path from "node:path";
import fs from "node:fs";
import dotenv from "dotenv";

const __dirnameConfig = __dirname;
if (
  !process.env.SERVER_PORT ||
  !process.env.JWT_SECRET ||
  !process.env.DATABASE_URL
) {
  const candidates: string[] = [
    path.resolve(__dirnameConfig, "../../../.env"), // src/config -> root (4 niveles)
    path.resolve(__dirnameConfig, "../../../../.env"),
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../.env"),
    path.resolve(process.cwd(), "../../.env"),
  ];
  let cur = __dirnameConfig;
  for (let i = 0; i < 7; i++) {
    cur = path.dirname(cur);
    candidates.push(path.join(cur, ".env"));
  }
  cur = process.cwd();
  for (let i = 0; i < 7; i++) {
    candidates.push(path.join(cur, ".env"));
    cur = path.dirname(cur);
    if (cur === path.parse(cur).root) break;
  }
  const seen = new Set<string>();
  for (const p of candidates) {
    if (seen.has(p)) continue;
    seen.add(p);
    if (fs.existsSync(p)) {
      dotenv.config({ path: p, override: false });

      if (process.env.SERVER_PORT && process.env.DATABASE_URL) break;
    }
  }
  if (!process.env.SERVER_PORT) dotenv.config();
}

const RECURSION_LIMIT = Number(process.env.AGENT_RECURSION_LIMIT) || 600;

const STEPS_PER_ROUND = 6;

// Plazos del agente. `AGENT_PROVIDER_TIMEOUT_MS` acota la llamada al proveedor y se conserva
// para metadata/configuración; el plazo de cada PASO es mayor porque `stepMs` del AI SDK
// también cubre la ejecución de tools, incluidas las esperas HITL. Un proveedor colgado lo
// corta el temporizador del turno (15 min) o el Stop manual.
const PROVIDER_TIMEOUT_MS =
  Number(process.env.AGENT_PROVIDER_TIMEOUT_MS) || 120_000;

const TURN_TIMEOUT_MS = Number(process.env.AGENT_TURN_TIMEOUT_MS) || 900_000;

// Se recorta al rango [provider, turno] para que nunca sea menor que una llamada al
// proveedor ni mayor que el turno completo.
const STEP_TIMEOUT_MS = Math.min(
  TURN_TIMEOUT_MS,
  Math.max(
    PROVIDER_TIMEOUT_MS,
    Number(process.env.AGENT_STEP_TIMEOUT_MS) || 600_000,
  ),
);

// Containerlab: laboratorios file-based (.clab.yml). `auto` usa WSL en Windows y local en el
// resto; si hay SSH configurado, `auto` prefiere SSH. Todos los números se recortan.
const CONTAINERLAB_MODE_RAW = String(process.env.CONTAINERLAB_MODE || "auto").toLowerCase();
const CONTAINERLAB_MODE: "auto" | "local" | "wsl" | "ssh" =
  CONTAINERLAB_MODE_RAW === "local" ||
  CONTAINERLAB_MODE_RAW === "wsl" ||
  CONTAINERLAB_MODE_RAW === "ssh"
    ? CONTAINERLAB_MODE_RAW
    : "auto";

export const envConfig = {
  SERVER_PORT: Number(process.env.SERVER_PORT) || 7531,
  NODE_ENV: process.env.NODE_ENV || "development",
  JWT_SECRET: process.env.JWT_SECRET || "packet-tools-development-secret",
  JWT_EXPIRATION: process.env.JWT_EXPIRATION || "30d",

  LLM_SECRET_KEY: process.env.LLM_SECRET_KEY || "",
  APP_SECRET_KEY: process.env.APP_SECRET_KEY || "",
  RATE_LIMIT_REFRESH: Number(process.env.RATE_LIMIT_REFRESH) || 900000,
  RATE_LIMIT_REQUESTS: Number(process.env.RATE_LIMIT_REQUESTS) || 100, // 100 request

  AGENT_HISTORY_MESSAGES: Number(process.env.AGENT_HISTORY_MESSAGES) || 8,

  AGENT_CONTEXT_TOKENS: Number(process.env.AGENT_CONTEXT_TOKENS) || 10000,

  AGENT_TOOL_OUTPUT_CHARS: Number(process.env.AGENT_TOOL_OUTPUT_CHARS) || 4000,

  AGENT_CONTENT_CHARS: Number(process.env.AGENT_CONTENT_CHARS) || 4000,

  AGENT_USER_MESSAGE_CHARS:
    Number(process.env.AGENT_USER_MESSAGE_CHARS) || 8000,

  AGENT_RECURSION_LIMIT: RECURSION_LIMIT,

  AGENT_STEPS_PER_ROUND: STEPS_PER_ROUND,

  AGENT_SPECIALIST_MODEL_LIMIT: Math.max(
    8,
    Math.floor((RECURSION_LIMIT - 10) / STEPS_PER_ROUND) - 2,
  ),

  AGENT_SPECIALIST_TOOL_LIMIT:
    Math.max(8, Math.floor((RECURSION_LIMIT - 10) / STEPS_PER_ROUND) - 2) * 2,

  AGENT_SUPERVISOR_RECURSION_LIMIT: RECURSION_LIMIT * 4,

  AGENT_BUDGET_NUDGE_RATIO: 0.7,

  AGENT_BUDGET_FORCE_RATIO: 0.95,

  AGENT_CONTEXT_EDIT_TOKENS:
    Number(process.env.AGENT_CONTEXT_EDIT_TOKENS) || 48000,

  AGENT_TOKEN_LOGGING: process.env.AGENT_TOKEN_LOGGING === "true",

  AGENT_PROMPT_CACHING: process.env.AGENT_PROMPT_CACHING !== "false",

  TERMINAL_SNIPPET_MAX_CHARS:
    Number(process.env.TERMINAL_SNIPPET_MAX_CHARS) || 4000,

  FAST_PATH_ENABLED: process.env.FAST_PATH_ENABLED === "true",

  AGENT_LAZY_TOOLS: process.env.AGENT_LAZY_TOOLS !== "false",

  AGENT_SUBAGENT_LOGGING: process.env.AGENT_SUBAGENT_LOGGING !== "false",

  AGENT_MAX_OUTPUT_TOKENS:
    Number(process.env.AGENT_MAX_OUTPUT_TOKENS) || 4000,

  AGENT_PROVIDER_TIMEOUT_MS: PROVIDER_TIMEOUT_MS,

  AGENT_PROVIDER_MAX_RETRIES:
    Number(process.env.AGENT_PROVIDER_MAX_RETRIES) || 2,

  // Tiempo máximo de un turno completo. Incluye las esperas HITL: un turno que espera la
  // aprobación del usuario consume el mismo reloj, por eso el valor por defecto es amplio.
  AGENT_TURN_TIMEOUT_MS: TURN_TIMEOUT_MS,

  // Plazo de cada paso del ToolLoopAgent (llamada al modelo + tools + esperas HITL).
  // Siempre dentro de [AGENT_PROVIDER_TIMEOUT_MS, AGENT_TURN_TIMEOUT_MS].
  AGENT_STEP_TIMEOUT_MS: STEP_TIMEOUT_MS,

  AGENT_DUPLICATE_TOOL_GUARD:
    process.env.AGENT_DUPLICATE_TOOL_GUARD !== "false",

  ATTACHMENTS_DIR: process.env.ATTACHMENTS_DIR || "uploads/attachments",

  ATTACHMENT_MAX_BYTES:
    Number(process.env.ATTACHMENT_MAX_BYTES) || 10 * 1024 * 1024,

  REPORTS_DIR: process.env.REPORTS_DIR || "uploads/reports",

  REPORT_MAX_BYTES: Number(process.env.REPORT_MAX_BYTES) || 25 * 1024 * 1024,

  REPORT_RETENTION_DAYS: Math.max(
    1,
    Math.floor(Number(process.env.REPORT_RETENTION_DAYS)) || 30,
  ),

  PT_EXTENSION_SECRET: process.env.PT_EXTENSION_SECRET || "",

  CORS_ORIGINS: (
    process.env.CORS_ORIGINS ||
    `http://localhost:${process.env.PORT || "3090"},http://localhost:${process.env.SERVER_PORT || "7531"}`
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),

  CHAT_MESSAGES_RATE_LIMIT: Number(process.env.CHAT_MESSAGES_RATE_LIMIT) || 30,

  // Tiempo máximo por equipo en una ejecución STANDARD multi-equipo. Un equipo que lo
  // supera falla solo él: se cierra su conexión y el job sigue con el siguiente.
  CRON_DEVICE_TIMEOUT_MS:
    Number(process.env.CRON_DEVICE_TIMEOUT_MS) || 120_000,

  // Cliente MCP (módulo /dashboard/mcp). Los límites y timeouts se recortan a valores
  // positivos para que un valor inválido del entorno nunca desactive el módulo ni
  // convierta un timeout en una espera infinita.
  MCP_ENABLED: process.env.MCP_ENABLED !== "false",
  MCP_ENABLED_IN_CRON: process.env.MCP_ENABLED_IN_CRON === "true",
  MCP_ALLOW_STDIO: process.env.MCP_ALLOW_STDIO !== "false",
  MCP_MAX_SERVERS: Math.max(1, Math.floor(Number(process.env.MCP_MAX_SERVERS) || 10)),
  MCP_MAX_TOOLS_PER_SERVER: Math.max(
    1,
    Math.floor(Number(process.env.MCP_MAX_TOOLS_PER_SERVER) || 60),
  ),
  MCP_MAX_TOTAL_TOOLS: Math.max(
    1,
    Math.floor(Number(process.env.MCP_MAX_TOTAL_TOOLS) || 40),
  ),
  MCP_CONNECT_TIMEOUT_MS: Math.max(
    1,
    Number(process.env.MCP_CONNECT_TIMEOUT_MS) || 10_000,
  ),
  MCP_CALL_TIMEOUT_MS: Math.max(1, Number(process.env.MCP_CALL_TIMEOUT_MS) || 60_000),
  MCP_IDLE_TTL_MS: Math.max(1, Number(process.env.MCP_IDLE_TTL_MS) || 300_000),

  // Laboratorios virtuales (EVE-NG / PNetLab) guardados como conexiones SIMULATION en
  // `DeviceProviders`. `LABS_ENABLED` solo controla el registro del especialista.
  LABS_ENABLED: process.env.LABS_ENABLED !== "false",
  LAB_HTTP_TIMEOUT_MS: Number(process.env.LAB_HTTP_TIMEOUT_MS) || 30_000,
  LAB_MAX_NODES_PER_OPERATION:
    Math.max(1, Number(process.env.LAB_MAX_NODES_PER_OPERATION) || 10),
  LAB_MAX_CONCURRENT_OPERATIONS:
    Math.max(1, Number(process.env.LAB_MAX_CONCURRENT_OPERATIONS) || 2),
  LAB_MAX_SNAPSHOTS: Math.max(1, Number(process.env.LAB_MAX_SNAPSHOTS) || 10),
  LAB_FOLDER_SCAN_DEPTH:
    Math.max(1, Number(process.env.LAB_FOLDER_SCAN_DEPTH) || 4),
  LAB_POLL_TIMEOUT_MS:
    Math.max(1_000, Number(process.env.LAB_POLL_TIMEOUT_MS) || 20_000),
  LAB_MAX_LABS: Math.max(1, Number(process.env.LAB_MAX_LABS) || 500),

  // Containerlab (laboratorios file-based). La verdad del runtime sale de `containerlab
  // inspect`; no hay tablas ni migraciones nuevas.
  CONTAINERLAB_ENABLED: process.env.CONTAINERLAB_ENABLED !== "false",
  CONTAINERLAB_BIN: process.env.CONTAINERLAB_BIN || "containerlab",
  CONTAINERLAB_DOCKER_BIN: process.env.CONTAINERLAB_DOCKER_BIN || "docker",
  CONTAINERLAB_MODE,
  CONTAINERLAB_WSL_DISTRO: process.env.CONTAINERLAB_WSL_DISTRO || "",
  CONTAINERLAB_SSH_HOST: process.env.CONTAINERLAB_SSH_HOST || "",
  CONTAINERLAB_SSH_PORT: Math.max(
    1,
    Math.min(65535, Number(process.env.CONTAINERLAB_SSH_PORT) || 22),
  ),
  CONTAINERLAB_SSH_USER: process.env.CONTAINERLAB_SSH_USER || "",
  CONTAINERLAB_SSH_PASSWORD: process.env.CONTAINERLAB_SSH_PASSWORD || "",
  CONTAINERLAB_SSH_PRIVATE_KEY: process.env.CONTAINERLAB_SSH_PRIVATE_KEY || "",
  CONTAINERLAB_SSH_LABS_ROOT:
    process.env.CONTAINERLAB_SSH_LABS_ROOT || "~/packet-tools/labs",
  CONTAINERLAB_TIMEOUT_MS: Math.max(
    1_000,
    Number(process.env.CONTAINERLAB_TIMEOUT_MS) || 120_000,
  ),
  CONTAINERLAB_DEPLOY_TIMEOUT_MS: Math.max(
    1_000,
    Number(process.env.CONTAINERLAB_DEPLOY_TIMEOUT_MS) || 900_000,
  ),
  CONTAINERLAB_MAX_LABS: Math.max(
    1,
    Math.min(500, Number(process.env.CONTAINERLAB_MAX_LABS) || 50),
  ),
  CONTAINERLAB_MAX_NODES: Math.max(
    1,
    Math.min(1_000, Number(process.env.CONTAINERLAB_MAX_NODES) || 100),
  ),
  CONTAINERLAB_SYNC_INVENTORY: process.env.CONTAINERLAB_SYNC_INVENTORY !== "false",
  LABS_ROOT: process.env.LABS_ROOT || "uploads/labs",
};
