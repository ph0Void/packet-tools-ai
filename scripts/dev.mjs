import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const turboBin = path.join(root, "node_modules", "turbo", "bin", "turbo");
const statePath = path.join(root, "node_modules", ".cache", "packet-tools-dev.json");

dotenv.config({ path: path.join(root, ".env"), override: false, quiet: true });

const args = process.argv.slice(2);
const knownArgs = new Set(["--web", "--server"]);
for (const arg of args) {
  if (!knownArgs.has(arg)) {
    console.error(`[dev] Argumento desconocido: ${arg}`);
    process.exit(1);
  }
}
if (args.length > 1) {
  console.error("[dev] Usa como máximo uno de: --web, --server");
  process.exit(1);
}

const mode = args[0] === "--web" ? "web" : args[0] === "--server" ? "server" : "both";
const includesWeb = mode !== "server";
const includesServer = mode !== "web";

function readPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function parsePort(value, fallback) {
  return readPort(typeof value === "string" ? value.trim() : value) ?? fallback;
}

function testListenPort(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (error) => resolve(error.code ?? "ERROR"));
    server.once("listening", () => server.close(() => resolve(null)));
    server.listen(port, host);
  });
}

async function isPortAvailable(port) {
  const wildcardError = await testListenPort(port);
  const wildcardUnavailable = ["EADDRNOTAVAIL", "EAFNOSUPPORT", "EACCES"].includes(wildcardError);
  if (wildcardError !== null && !wildcardUnavailable) return false;
  return (await testListenPort(port, "127.0.0.1")) === null;
}

function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

async function findFreePort(startPort, { exclude = [], maxTries = 50 } = {}) {
  const excluded = new Set(exclude);
  for (let offset = 0; offset < maxTries; offset += 1) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    if (excluded.has(candidate)) continue;
    if (await isPortAvailable(candidate)) return candidate;
  }
  for (let attempt = 0; attempt < maxTries; attempt += 1) {
    const candidate = await getEphemeralPort();
    if (readPort(candidate) !== null && !excluded.has(candidate)) return candidate;
  }
  throw new Error(`[dev] No se encontró un puerto libre desde ${startPort}.`);
}

function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(state) {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {}
}

const preferredServerPort = parsePort(process.env.SERVER_PORT, 7531);
const preferredWebPort = parsePort(process.env.PORT, 3090);
const state = readState();

let backendPort = preferredServerPort;
let webPort = preferredWebPort;

if (mode === "both") {
  backendPort = await findFreePort(preferredServerPort);
  webPort = await findFreePort(preferredWebPort, { exclude: [backendPort] });
  if (backendPort !== preferredServerPort) {
    console.log(`[dev] El puerto ${preferredServerPort} del backend está ocupado; usando ${backendPort}.`);
  }
  if (webPort !== preferredWebPort) {
    console.log(`[dev] El puerto ${preferredWebPort} del frontend está ocupado; usando ${webPort}.`);
  }
  writeState({ serverPort: backendPort, webPort, updatedAt: new Date().toISOString() });
} else if (mode === "server") {
  backendPort = await findFreePort(preferredServerPort);
  if (backendPort !== preferredServerPort) {
    console.log(`[dev] El puerto ${preferredServerPort} del backend está ocupado; usando ${backendPort}.`);
  }
  webPort = parsePort(state.webPort, preferredWebPort);
  writeState({ serverPort: backendPort, webPort, updatedAt: new Date().toISOString() });
} else {
  const stateServerPort = readPort(state.serverPort);
  if (stateServerPort !== null && !(await isPortAvailable(stateServerPort))) {
    backendPort = stateServerPort;
  }
  webPort = await findFreePort(preferredWebPort, { exclude: [backendPort] });
  if (webPort !== preferredWebPort) {
    console.log(`[dev] El puerto ${preferredWebPort} del frontend está ocupado; usando ${webPort}.`);
  }
  const nextState = { ...state, webPort, updatedAt: new Date().toISOString() };
  if (stateServerPort !== null) nextState.serverPort = stateServerPort;
  writeState(nextState);
}

if (includesServer) console.log(`[dev] Backend: http://localhost:${backendPort}`);
if (includesWeb) console.log(`[dev] Frontend: http://localhost:${webPort}`);

function readRootVersion() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const version = typeof parsed.version === "string" ? parsed.version.trim() : "";
    return version.replace(/^[vV]/, "");
  } catch {
    return "";
  }
}

const rootVersion = readRootVersion();

const childEnv = {
  ...process.env,
  SERVER_PORT: String(backendPort),
  PORT: String(webPort),
  NEXT_PUBLIC_API_URL: `http://localhost:${backendPort}`,
  PACKET_TOOLS_BACKEND_URL: `http://localhost:${backendPort}`,
};
if (!process.env.PACKET_TOOLS_VERSION && rootVersion) childEnv.PACKET_TOOLS_VERSION = rootVersion;
if (!process.env.PACKET_TOOLS_RUNTIME) childEnv.PACKET_TOOLS_RUNTIME = "web";
if (includesWeb) childEnv.PACKET_TOOLS_DEV_DIST_DIR = `.next-dev/${webPort}`;

const filters = [];
if (includesServer) filters.push("--filter=@packet-tools/server");
if (includesWeb) filters.push("--filter=@packet-tools/web");

const child = spawn(process.execPath, [turboBin, "dev", ...filters], {
  cwd: root,
  env: childEnv,
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("error", (error) => {
  console.error(`[dev] No se pudo iniciar Turbo: ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
