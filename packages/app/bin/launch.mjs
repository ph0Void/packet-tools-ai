#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME_DIR = path.join(PACKAGE_DIR, "runtime");
const DEFAULT_NAME = "Packet Tools AI";
const DEFAULT_SERVER_PORT = 7531;
const DEFAULT_WEB_PORT = 3090;
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 12;
const BOOTSTRAP_TIMEOUT_MS = 120000;
const SERVER_TIMEOUT_MS = 60000;
const WEB_TIMEOUT_MS = 90000;
const REBUILD_TIMEOUT_MS = 120000;
const UPDATE_INSTALL_TIMEOUT_MS = 300000;
const UPDATE_FLUSH_DELAY_MS = 300;
const CHILD_STOP_TIMEOUT_MS = 5000;
const PROXY_CLOSE_TIMEOUT_MS = 3000;
const NATIVE_ERROR_MARKERS = [
  "NODE_MODULE_VERSION",
  "ERR_DLOPEN_FAILED",
  "was compiled against a different Node.js version",
  "invalid ELF header",
  "is not a valid Win32 application",
  "cannot open shared object",
];
const children = new Map();
const webProxySockets = new Set();
let isClosing = false;
let updateInProgress = false;
let activeRebuild = null;
let webProxyServer = null;
let selfUpdateContext = null;

function log(message) {
  console.log(`[app] ${message}`);
}

function fail(message, logPath) {
  console.error(`\n ${message}\n`);
  if (logPath) {
    console.error(`Últimas líneas de ${logPath}:\n${readLastLines(logPath)}\n`);
  }
  stop(1);
}

function readLastLines(logPath, limit = 40) {
  try {
    const lines = fs.readFileSync(logPath, "utf8").trimEnd().split(/\r?\n/);
    return lines.slice(-limit).join("\n");
  } catch {
    return "(no hay log disponible)";
  }
}

function requireNodeVersion() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const tooOld =
    !Number.isFinite(major) ||
    !Number.isFinite(minor) ||
    major < MIN_NODE_MAJOR ||
    (major === MIN_NODE_MAJOR && minor < MIN_NODE_MINOR);
  if (tooOld) {
    console.error(
      `Packet Tools AI necesita Node >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}. ` +
        `Versión detectada: ${process.versions.node}. Actualiza Node y vuelve a intentarlo.`,
    );
    process.exit(1);
  }
}

function isNativeAbiError(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""} ${error?.stack ?? ""}`;
  return NATIVE_ERROR_MARKERS.some((marker) => text.includes(marker));
}

function resolveBetterSqlite3Root() {
  let startDir;
  try {
    startDir = path.dirname(require.resolve("better-sqlite3/package.json"));
  } catch {
    try {
      let dir = path.dirname(require.resolve("better-sqlite3"));
      while (path.basename(dir) !== "better-sqlite3" && path.dirname(dir) !== dir) {
        dir = path.dirname(dir);
      }
      startDir = dir;
    } catch {
      return null;
    }
  }
  let current = startDir;
  while (path.dirname(current) !== current) {
    if (path.basename(current) === "node_modules") return path.dirname(current);
    current = path.dirname(current);
  }
  return null;
}

function clearBetterSqlite3Cache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes("better-sqlite3") || key.includes("better_sqlite3")) {
      delete require.cache[key];
    }
  }
}

function loadBetterSqlite3() {
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  db.close();
}

function shellQuote(value) {
  const text = String(value);
  if (process.platform === "win32") {
    if (!/[\s&|<>^()]/.test(text)) return text;
    return `"${text.replace(/"/g, '""')}"`;
  }
  return `'${text.replace(/'/g, "'\\''")}'`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function readGlobalRoot() {
  const npmBin = process.env.PACKET_TOOLS_NPM_BIN || "npm";
  const isWindows = process.platform === "win32";
  const binary = isWindows ? process.env.ComSpec || "cmd.exe" : npmBin;
  const args = isWindows
    ? ["/d", "/s", "/c", [shellQuote(npmBin), "root", "-g"].join(" ")]
    : ["root", "-g"];
  try {
    const result = spawnSync(binary, args, {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.error || result.status !== 0) return null;
    const value = String(result.stdout ?? "").trim().replace(/^"|"$/g, "").trim();
    return value || null;
  } catch {
    return null;
  }
}

function detectInstallMode() {
  const runtimeEnv = (process.env.PACKET_TOOLS_APP_RUNTIME_DIR ?? "").trim();
  const appRuntimeDir = runtimeEnv
    ? path.resolve(runtimeEnv)
    : path.join(os.homedir(), ".packet-tools", "app-runtime");
  const normalizedPackageDir = PACKAGE_DIR.replace(/\\/g, "/");
  if (/(^|\/)_npx(\/|$)/.test(normalizedPackageDir)) {
    return { mode: "npx", appRuntimeDir };
  }
  if (samePath(PACKAGE_DIR, path.join(appRuntimeDir, "node_modules", "@packet-tools-ai", "app"))) {
    return { mode: "managed", appRuntimeDir };
  }
  const globalRoot = readGlobalRoot();
  if (globalRoot && samePath(path.resolve(globalRoot, "@packet-tools-ai", "app"), PACKAGE_DIR)) {
    return { mode: "global", appRuntimeDir };
  }
  return { mode: "local", appRuntimeDir };
}

function rebuildBetterSqlite3(root) {
  const npmBin = process.env.PACKET_TOOLS_NPM_BIN || "npm";
  const line = `${shellQuote(npmBin)} rebuild ${shellQuote("better-sqlite3")}`;
  return new Promise((resolve) => {
    let childProcess;
    let settled = false;
    let timer = null;
    const onSigint = () => {
      killTree(childProcess, "SIGINT");
      finish({ code: 130 });
    };
    const onSigterm = () => {
      killTree(childProcess, "SIGTERM");
      finish({ code: 143 });
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      activeRebuild = null;
      resolve(result);
    };
    try {
      childProcess = spawn(line, {
        cwd: root,
        shell: true,
        stdio: "inherit",
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      activeRebuild = childProcess;
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);
    } catch (error) {
      finish({ code: 1, error });
      return;
    }
    timer = setTimeout(() => {
      killTree(childProcess, "SIGTERM");
      finish({ code: 1, error: new Error("Tiempo de espera agotado al recompilar better-sqlite3.") });
    }, REBUILD_TIMEOUT_MS);
    timer.unref?.();
    childProcess.on("error", (error) => finish({ code: 1, error }));
    childProcess.on("exit", (code) => finish({ code: code ?? 1 }));
  });
}

async function ensureNativeModules() {
  try {
    loadBetterSqlite3();
    return;
  } catch (error) {
    if (!isNativeAbiError(error)) {
      throw new Error(
        `No se pudo cargar el módulo nativo better-sqlite3: ${error.message}. ` +
          "Reinstala el paquete con `npx -y --package=@packet-tools-ai/app packet-tools-ai-app`.",
      );
    }
    const root = resolveBetterSqlite3Root();
    if (!root) {
      throw new Error(`No se pudo localizar la instalación de better-sqlite3: ${error.message}`);
    }
    log(
      "better-sqlite3 se compiló con otra versión de Node; recompilando dependencia nativa " +
        "(npm rebuild better-sqlite3)...",
    );
    const result = await rebuildBetterSqlite3(root);
    if (result.error || result.code !== 0) {
      const detail = result.error?.message ?? `código ${result.code}`;
      throw new Error(
        `No se pudo recompilar better-sqlite3 (${detail}). ` +
          `Ejecuta manualmente \`npm rebuild better-sqlite3\` en ${root}. Error original: ${error.message}`,
      );
    }
    try {
      clearBetterSqlite3Cache();
      loadBetterSqlite3();
    } catch (retryError) {
      throw new Error(
        `better-sqlite3 sigue sin cargar tras recompilarlo. ` +
          `Ejecuta manualmente \`npm rebuild better-sqlite3\` en ${root}. Error original: ${retryError.message}`,
      );
    }
    log("better-sqlite3 recompilado correctamente.");
  }
}

function readBuildInfo() {
  const defaults = {
    name: DEFAULT_NAME,
    version: "0.0.0",
    serverPort: DEFAULT_SERVER_PORT,
    webPort: DEFAULT_WEB_PORT,
    backendUrl: `http://localhost:${DEFAULT_SERVER_PORT}`,
  };
  const filePath = path.join(PACKAGE_DIR, "build-info.json");
  try {
    const info = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return { ...defaults, ...info };
  } catch (error) {
    log(`No se pudo leer ${filePath}; se usan valores por defecto (${error.message}).`);
    return defaults;
  }
}

function parsePort(rawValue) {
  const value = Number(rawValue);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : null;
}

function resolveDataDir() {
  const fromEnv = (process.env.PACKET_TOOLS_APP_DATA_DIR ?? "").trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), ".packet-tools", "app");
}

function getJwtSecret(userDir) {
  const secretPath = path.join(userDir, ".jwt-secret");
  try {
    const existing = fs.readFileSync(secretPath, "utf8").trim();
    if (existing) return existing;
  } catch {
  }
  const secret = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  return secret;
}

function getOrCreateUpdateToken(dataDir) {
  const tokenPath = path.join(dataDir, ".update-token");
  let existing = "";
  try {
    existing = fs.readFileSync(tokenPath, "utf8").trim();
  } catch {
  }
  if (/^[0-9a-f]{64}$/.test(existing)) return existing;
  const token = crypto.randomBytes(32).toString("hex");
  const tmpPath = path.join(
    dataDir,
    `.update-token.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    fs.writeFileSync(tmpPath, token, { mode: 0o600 });
    try {
      fs.renameSync(tmpPath, tokenPath);
    } catch {
      fs.writeFileSync(tokenPath, token, { mode: 0o600 });
    }
  } catch (error) {
    console.warn(`[app] No se pudo persistir el token de actualización: ${error.message}`);
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
    }
  }
  return token;
}

function testListen(port, host) {
  return new Promise((resolve) => {
    const testServer = net.createServer();
    testServer.unref();
    testServer.once("error", (error) => resolve(error.code ?? "ERROR"));
    testServer.once("listening", () => testServer.close(() => resolve(null)));
    if (host) testServer.listen(port, host);
    else testServer.listen(port);
  });
}

async function isPortAvailable(port) {
  const wildcardError = await testListen(port);
  const wildcardUnavailable = ["EADDRNOTAVAIL", "EAFNOSUPPORT", "EACCES"].includes(wildcardError);
  if (wildcardError !== null && !wildcardUnavailable) return false;
  return (await testListen(port, "127.0.0.1")) === null;
}

function getEphemeralPort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(null));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : null;
      server.close(() => resolve(port));
    });
  });
}

async function findFreePort(startPort, { exclude = [], maxTries = 50 } = {}) {
  const excluded = new Set(exclude.filter((port) => Number.isInteger(port)));
  for (let offset = 0; offset < maxTries; offset += 1) {
    const port = startPort + offset;
    if (port < 1 || port > 65535) break;
    if (excluded.has(port)) continue;
    if (await isPortAvailable(port)) return port;
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const port = await getEphemeralPort();
    if (port && !excluded.has(port)) return port;
  }
  throw new Error("No se encontró un puerto libre.");
}

async function findEphemeralPort(exclude = []) {
  const excluded = new Set(exclude.filter((port) => Number.isInteger(port)));
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await getEphemeralPort();
    if (port && !excluded.has(port) && (await isPortAvailable(port))) return port;
  }
  throw new Error("No se encontró un puerto libre para el servidor web interno.");
}

function launchChild(name, script, workDir, envVars, logsDir, options = {}) {
  const logPath = path.join(logsDir, `${name}.log`);
  fs.appendFileSync(logPath, `\n===== ${new Date().toISOString()} ${name} =====\n`, "utf8");
  const appendLog = (text) => {
    try {
      fs.appendFileSync(logPath, text, "utf8");
    } catch {
    }
  };
  log(`Iniciando "${name}": ${script}`);
  const childProcess = spawn(process.execPath, [script], {
    cwd: workDir,
    env: { ...process.env, ...envVars },
    stdio: options.ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  childProcess.stdout.on("data", (data) => {
    process.stdout.write(`[${name}] ${data.toString()}`);
    appendLog(data);
  });
  childProcess.stderr.on("data", (data) => {
    process.stderr.write(`[${name}] ${data.toString()}`);
    appendLog(data);
  });
  if (options.onMessage) childProcess.on("message", options.onMessage);
  childProcess.on("error", (error) => {
    appendLog(`[error] ${error.stack || error.message}\n`);
    if (!isClosing) fail(`No se pudo iniciar "${name}": ${error.message}`, logPath);
  });
  childProcess.on("exit", (code, signal) => {
    appendLog(`[salida] código=${code} señal=${signal}\n`);
    if (isClosing || name === "bootstrap") return;
    fail(`El proceso "${name}" terminó de forma inesperada (código ${code}).`, logPath);
  });
  const entry = { childProcess, logPath };
  children.set(name, entry);
  return entry;
}

function waitForExit(entry, name, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`El proceso "${name}" no terminó en ${timeoutMs / 1000} s.`));
    }, timeoutMs);
    entry.childProcess.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`El proceso "${name}" terminó con código ${code}.`));
    });
    entry.childProcess.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForHttp(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const attempt = () => {
      if (Date.now() - startTime > timeoutMs) {
        reject(new Error(`Tiempo de espera agotado esperando ${url}.`));
        return;
      }
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) {
          resolve(response.statusCode);
        } else {
          setTimeout(attempt, 500);
        }
      });
      request.setTimeout(3000, () => request.destroy(new Error("timeout")));
      request.on("error", () => {
        setTimeout(attempt, 500);
      });
    };
    attempt();
  });
}

function proxyTargetPort(url, serverPort, internalWebPort) {
  let pathname;
  try {
    pathname = new URL(url, "http://localhost").pathname;
  } catch {
    pathname = url || "/";
  }
  if (pathname === "/api" || pathname.startsWith("/api/")) return serverPort;
  if (pathname === "/socket.io" || pathname.startsWith("/socket.io/")) return serverPort;
  return internalWebPort;
}

function forwardRequest(req, res, targetPort) {
  const headers = { ...req.headers };
  for (const name of [
    "connection",
    "keep-alive",
    "proxy-connection",
    "transfer-encoding",
    "upgrade",
    "te",
    "trailer",
    "proxy-authenticate",
    "proxy-authorization",
  ]) {
    delete headers[name];
  }
  const host = req.headers.host || `localhost:${targetPort}`;
  headers["x-forwarded-host"] = headers["x-forwarded-host"] || host;
  headers["x-forwarded-proto"] = headers["x-forwarded-proto"] || "http";
  headers["x-forwarded-for"] = headers["x-forwarded-for"] || req.socket?.remoteAddress || "127.0.0.1";
  const upstreamReq = http.request(
    { hostname: "127.0.0.1", port: targetPort, path: req.url, method: req.method, headers },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstreamReq.on("error", (error) => {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ success: false, message: "Backend no disponible" }));
  });
  req.pipe(upstreamReq);
}

function forwardUpgrade(req, socket, head, targetPort) {
  const headers = { ...req.headers };
  const host = req.headers.host || `localhost:${targetPort}`;
  headers["x-forwarded-host"] = headers["x-forwarded-host"] || host;
  headers["x-forwarded-proto"] = headers["x-forwarded-proto"] || "http";
  webProxySockets.add(socket);
  socket.once("close", () => webProxySockets.delete(socket));
  const upstream = net.connect(targetPort, "127.0.0.1", () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`];
    for (const [name, value] of Object.entries(headers)) {
      if (/^(proxy-connection|proxy-authorization)$/i.test(name)) continue;
      lines.push(`${name}: ${Array.isArray(value) ? value.join(", ") : value}\r\n`);
    }
    lines.push("\r\n");
    upstream.write(lines.join(""));
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const onError = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on("error", onError);
  socket.on("error", onError);
  upstream.on("close", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
}

function createWebProxy(serverPort, internalWebPort) {
  const proxy = http.createServer((req, res) => {
    forwardRequest(req, res, proxyTargetPort(req.url, serverPort, internalWebPort));
  });
  proxy.on("upgrade", (req, socket, head) => {
    forwardUpgrade(req, socket, head, proxyTargetPort(req.url, serverPort, internalWebPort));
  });
  return proxy;
}

function listenProxy(proxy, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      proxy.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      proxy.removeListener("error", onError);
      resolve();
    };
    proxy.once("error", onError);
    proxy.once("listening", onListening);
    proxy.listen(port);
  });
}

function closeWebProxy() {
  const proxy = webProxyServer;
  webProxyServer = null;
  if (!proxy) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, PROXY_CLOSE_TIMEOUT_MS);
    try {
      proxy.closeAllConnections?.();
    } catch {
    }
    for (const socket of webProxySockets) socket.destroy();
    webProxySockets.clear();
    try {
      proxy.close(finish);
    } catch {
      finish();
    }
  });
}

function locateWebServer(baseDir) {
  const candidates = [];
  const pending = [baseDir];
  while (pending.length > 0) {
    const current = pending.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const filePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        pending.push(filePath);
      } else if (entry.isFile() && entry.name === "server.js") {
        candidates.push(filePath);
      }
    }
  }
  if (candidates.length === 0) {
    throw new Error(`No se encontró server.js del frontend dentro de ${baseDir}.`);
  }
  const scorePath = (filePath) => {
    let score = 0;
    if (fs.existsSync(path.join(path.dirname(filePath), ".next"))) score += 10;
    if (filePath.endsWith(path.join("packages", "web", "server.js"))) score += 5;
    return score;
  };
  candidates.sort((a, b) => scorePath(b) - scorePath(a));
  return candidates[0];
}

function openBrowser(url) {
  try {
    const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    const browserProcess = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    browserProcess.unref();
    log(`Abriendo el navegador en ${url}`);
  } catch (error) {
    console.warn(`[app] No se pudo abrir el navegador automáticamente: ${error.message}`);
    console.warn(`[app] Abre manualmente ${url}`);
  }
}

function killTree(child, signal) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  } catch {
  }
}

function killChildren() {
  if (activeRebuild) {
    killTree(activeRebuild, "SIGTERM");
    activeRebuild = null;
  }
  for (const [name, entry] of children) {
    try {
      if (entry.childProcess.exitCode === null && !entry.childProcess.killed) {
        log(`Deteniendo proceso "${name}"...`);
        entry.childProcess.kill();
      }
    } catch (error) {
      console.error(`[app] No se pudo detener "${name}": ${error.message}`);
    }
  }
  children.clear();
  closeWebProxy();
}

function waitForProcessExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", finish);
      child.removeListener("close", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once("exit", finish);
    child.once("close", finish);
  });
}

async function waitForPortsAvailable(ports, timeoutMs) {
  const uniquePorts = [...new Set((ports ?? []).filter((port) => Number.isInteger(port)))];
  if (uniquePorts.length === 0) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const statuses = await Promise.all(uniquePorts.map((port) => isPortAvailable(port)));
    if (statuses.every(Boolean)) return true;
    await delay(250);
  }
  return false;
}

function runUpdateInstall(mode, appRuntimeDir, logPath) {
  const npmBin = process.env.PACKET_TOOLS_NPM_BIN || "npm";
  const args =
    mode === "global"
      ? ["install", "-g", "--no-audit", "--no-fund", "@packet-tools-ai/app@latest"]
      : ["install", "--no-audit", "--no-fund", "@packet-tools-ai/app@latest"];
  const isWindows = process.platform === "win32";
  const binary = isWindows ? process.env.ComSpec || "cmd.exe" : npmBin;
  const finalArgs = isWindows
    ? ["/d", "/s", "/c", [shellQuote(npmBin), ...args.map(shellQuote)].join(" ")]
    : args;
  const cwd = mode === "managed" ? appRuntimeDir : process.cwd();
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
  } catch {
  }
  const appendLog = (text) => {
    try {
      fs.appendFileSync(logPath, text, "utf8");
    } catch {
    }
  };
  appendLog(`\n===== ${new Date().toISOString()} ${mode} =====\n`);
  return new Promise((resolve) => {
    let childProcess;
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const header = `[app] ${[npmBin, ...args].join(" ")}\n`;
    appendLog(header);
    process.stdout.write(`[update] ${header}`);
    const streamOutput = (chunk, target) => {
      const text = chunk.toString();
      target.write(`[update] ${text}`);
      appendLog(text);
    };
    try {
      childProcess = spawn(binary, finalArgs, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      appendLog(`[error] ${error.stack || error.message}\n`);
      finish({ code: 1, error });
      return;
    }
    childProcess.stdout.on("data", (chunk) => streamOutput(chunk, process.stdout));
    childProcess.stderr.on("data", (chunk) => streamOutput(chunk, process.stderr));
    childProcess.on("error", (error) => {
      appendLog(`[error] ${error.stack || error.message}\n`);
      finish({ code: 1, error });
    });
    childProcess.on("close", (code, signal) => {
      appendLog(`[salida] código=${code} señal=${signal}\n`);
      finish({ code: code ?? 1 });
    });
    timer = setTimeout(() => {
      killTree(childProcess, "SIGTERM");
      const error = new Error("Tiempo de espera agotado al instalar la actualización.");
      appendLog(`[error] ${error.message}\n`);
      finish({ code: 1, error });
    }, UPDATE_INSTALL_TIMEOUT_MS);
  });
}

function spawnUpdatedLauncher(updateError = "") {
  const launcherPath = path.join(PACKAGE_DIR, "bin", "launch.mjs");
  return new Promise((resolve, reject) => {
    let childProcess;
    try {
      childProcess = spawn(process.execPath, [launcherPath, ...process.argv.slice(2)], {
        cwd: process.cwd(),
        env: { ...process.env, PACKET_TOOLS_UPDATED: "1", PACKET_TOOLS_UPDATE_ERROR: updateError },
        stdio: "inherit",
        windowsHide: false,
      });
    } catch (error) {
      reject(error);
      return;
    }
    childProcess.once("error", reject);
    childProcess.once("spawn", () => {
      childProcess.removeListener("error", reject);
      setTimeout(resolve, 200);
    });
  });
}

async function performSelfUpdate() {
  if (updateInProgress || isClosing) return;
  const context = selfUpdateContext;
  if (!context || (context.mode !== "global" && context.mode !== "managed")) return;
  updateInProgress = true;
  log("Actualización solicitada...");
  await delay(UPDATE_FLUSH_DELAY_MS);
  isClosing = true;
  const stopPromises = [];
  for (const [name, entry] of children) {
    try {
      log(`Deteniendo proceso "${name}"...`);
      killTree(entry.childProcess, "SIGTERM");
      stopPromises.push(waitForProcessExit(entry.childProcess, CHILD_STOP_TIMEOUT_MS));
    } catch (error) {
      console.error(`[app] No se pudo detener "${name}": ${error.message}`);
    }
  }
  if (activeRebuild) {
    killTree(activeRebuild, "SIGTERM");
    activeRebuild = null;
  }
  await Promise.allSettled(stopPromises);
  children.clear();
  await closeWebProxy();
  const portsFree = await waitForPortsAvailable(context.ports, 8000);
  if (!portsFree) log("Algunos puertos siguen ocupados; se continúa con la actualización.");
  const result = await runUpdateInstall(context.mode, context.appRuntimeDir, context.updateLogPath);
  if (result.error || result.code !== 0) {
    const detail = result.error?.message ?? `código ${result.code}`;
    console.error(`[app] No se pudo instalar la actualización (${detail}). Revisa ${context.updateLogPath}`);
    try {
      await spawnUpdatedLauncher("No se pudo instalar la actualización.");
    } catch (error) {
      console.error(`[app] No se pudo relanzar la aplicación: ${error.message}`);
      process.exit(1);
    }
    process.exit(0);
  }
  log("Actualización instalada correctamente; reiniciando la aplicación...");
  try {
    await spawnUpdatedLauncher("");
  } catch (error) {
    console.error(`[app] No se pudo relanzar la aplicación tras la actualización: ${error.message}`);
    process.exit(1);
  }
  process.exit(0);
}

function stop(exitCode) {
  if (isClosing) return;
  isClosing = true;
  killChildren();
  process.exit(exitCode);
}

async function main() {
  requireNodeVersion();
  await ensureNativeModules();
  const dataDir = resolveDataDir();
  const logsDir = path.join(dataDir, "logs");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, "uploads", "documents"), { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const buildInfo = readBuildInfo();
  const installInfo = detectInstallMode();
  const selfUpdateEnabled =
    process.env.PACKET_TOOLS_NO_SELF_UPDATE !== "1" &&
    (installInfo.mode === "global" || installInfo.mode === "managed");
  const updatedRestart = process.env.PACKET_TOOLS_UPDATED === "1";
  const preferredServerPort =
    parsePort(process.env.SERVER_PORT) ?? (Number(buildInfo.serverPort) || DEFAULT_SERVER_PORT);
  const serverPort = await findFreePort(preferredServerPort, { exclude: [] });
  if (serverPort !== preferredServerPort) {
    log(`El puerto ${preferredServerPort} del backend está ocupado; usando ${serverPort}.`);
  }
  const preferredWebPort = parsePort(process.env.PORT) ?? (Number(buildInfo.webPort) || DEFAULT_WEB_PORT);
  const webPort = await findFreePort(preferredWebPort, { exclude: [serverPort] });
  if (webPort !== preferredWebPort) {
    log(`El puerto ${preferredWebPort} del frontend está ocupado; usando ${webPort}.`);
  }
  const internalWebPort = await findEphemeralPort([serverPort, webPort]);
  selfUpdateContext = {
    mode: installInfo.mode,
    appRuntimeDir: installInfo.appRuntimeDir,
    updateLogPath: path.join(logsDir, "update.log"),
    ports: [serverPort, webPort, internalWebPort],
  };
  const sharedRuntimeEnv = {
    PACKET_TOOLS_RUNTIME: "app",
    PACKET_TOOLS_VERSION: String(buildInfo.version),
    PACKET_TOOLS_SELF_UPDATE: selfUpdateEnabled ? "1" : "0",
    ...(selfUpdateEnabled
      ? {
          PACKET_TOOLS_UPDATE_TOKEN: getOrCreateUpdateToken(dataDir),
          PACKET_TOOLS_LAUNCHER_IPC: "1",
        }
      : {}),
  };
  const serverEntry = path.join(RUNTIME_DIR, "server", "dist", "app.js");
  const bootstrapEntry = path.join(RUNTIME_DIR, "server", "dist", "desktop", "Bootstrap.js");
  const migrationsDir = path.join(RUNTIME_DIR, "server", "migrations");
  const webBase = path.join(RUNTIME_DIR, "web");
  const missing = [
    [bootstrapEntry, "arranque del servidor"],
    [serverEntry, "API del servidor"],
    [migrationsDir, "migraciones de la base de datos"],
    [webBase, "frontend compilado"],
  ].filter(([target]) => !fs.existsSync(target));
  if (missing.length > 0) {
    console.error(
      `La instalación está incompleta: falta ${missing.map(([, label]) => label).join(", ")}. ` +
        "Reinstala el paquete con `npx -y --package=@packet-tools-ai/app packet-tools-ai-app`.",
    );
    process.exit(1);
  }
  log(`Datos de usuario: ${dataDir}`);
  const dbPath = path.join(dataDir, "packet_tool_database.db");
  const jwtSecret = getJwtSecret(dataDir);
  log(`Base de datos: ${dbPath}`);
  const bootstrapChild = launchChild(
    "bootstrap",
    bootstrapEntry,
    dataDir,
    {
      NODE_ENV: "production",
      DATABASE_URL: `file:${dbPath}`,
      MIGRATIONS_DIR: migrationsDir,
      NAME: buildInfo.name,
      VERSION: String(buildInfo.version),
    },
    logsDir,
  );
  try {
    await waitForExit(bootstrapChild, "bootstrap", BOOTSTRAP_TIMEOUT_MS);
  } catch (error) {
    fail(`Error al preparar la base de datos: ${error.message}`, bootstrapChild.logPath);
    return;
  }
  const corsOrigins = [
    ...(process.env.CORS_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    `http://localhost:${webPort}`,
    `http://127.0.0.1:${webPort}`,
    `http://localhost:${serverPort}`,
    `http://127.0.0.1:${serverPort}`,
  ];
  const serverChild = launchChild(
    "server",
    serverEntry,
    dataDir,
    {
      NODE_ENV: "production",
      SERVER_PORT: String(serverPort),
      PORT: String(webPort),
      CORS_ORIGINS: [...new Set(corsOrigins)].join(","),
      DATABASE_URL: `file:${dbPath}`,
      JWT_SECRET: jwtSecret,
      NAME: buildInfo.name,
      VERSION: String(buildInfo.version),
      ...sharedRuntimeEnv,
    },
    logsDir,
    {
      ipc: selfUpdateEnabled,
      onMessage: selfUpdateEnabled
        ? (message) => {
            if (message?.type === "packet-tools:update") {
              performSelfUpdate().catch((error) => {
                console.error(`[app] Error al actualizar: ${error.message ?? error}`);
              });
            }
          }
        : undefined,
    },
  );
  try {
    await waitForHttp(`http://127.0.0.1:${serverPort}/api/health`, SERVER_TIMEOUT_MS);
    log(`API disponible en http://localhost:${serverPort}`);
  } catch (error) {
    fail(`El servidor no respondió: ${error.message}`, serverChild.logPath);
    return;
  }
  let webScript;
  try {
    webScript = locateWebServer(webBase);
  } catch (error) {
    fail(error.message);
    return;
  }
  const webChild = launchChild(
    "web",
    webScript,
    path.dirname(webScript),
    {
      NODE_ENV: "production",
      PORT: String(internalWebPort),
      HOSTNAME: "127.0.0.1",
      PACKET_TOOLS_BACKEND_URL: `http://localhost:${serverPort}`,
      ...sharedRuntimeEnv,
    },
    logsDir,
  );
  try {
    await waitForHttp(`http://127.0.0.1:${internalWebPort}/`, WEB_TIMEOUT_MS);
  } catch (error) {
    fail(`El frontend no respondió: ${error.message}`, webChild.logPath);
    return;
  }
  webProxyServer = createWebProxy(serverPort, internalWebPort);
  try {
    await listenProxy(webProxyServer, webPort);
  } catch (error) {
    fail(`No se pudo iniciar el proxy web en el puerto ${webPort}: ${error.message}`);
    return;
  }
  const webUrl = `http://localhost:${webPort}`;
  const shouldOpen = !updatedRestart && process.env.PACKET_TOOLS_NO_OPEN !== "1";
  if (shouldOpen) openBrowser(webUrl);
  console.log(`\n✅ Web corriendo en ${webUrl} (Ctrl+C para detener)\n`);
  if (!shouldOpen && !process.stdin.isTTY && !updatedRestart) {
    process.stdin.resume();
    process.stdin.on("end", () => stop(0));
    process.stdin.on("close", () => stop(0));
    if (process.stdin.readableEnded) stop(0);
  }
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
process.on("SIGBREAK", () => stop(0));
process.on("exit", killChildren);
process.on("uncaughtException", (error) => {
  console.error("[app] Excepción no controlada:", error);
  stop(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("[app] Rechazo no controlado:", reason);
  stop(1);
});

main().catch((error) => {
  fail(error.message ?? String(error));
});
