"use strict";
const { app, BrowserWindow, Menu, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const http = require("node:http");
const net = require("node:net");
const { spawn } = require("node:child_process");
const APP_NAME = "Packet Tools";
const DEFAULT_SERVER_PORT = 7531;
const DEFAULT_WEB_PORT = 3090;
app.setName(APP_NAME);
if (app.isPackaged) {
  app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));
}
if (process.platform === "win32") {
  app.setAppUserModelId("com.ph0.packettools");
}
const BOOTSTRAP_TIMEOUT_MS = 120000;
const SERVER_TIMEOUT_MS = 60000;
const WEB_TIMEOUT_MS = 90000;
const children = new Map();
let mainWindow = null;
let isClosing = false;
let webProxyServer = null;
const webProxySockets = new Set();
function log(message) {
  console.log(`[main] ${message}`);
}
function readBuildInfo(appResources) {
  const defaults = {
    name: APP_NAME,
    version: app.getVersion(),
    serverPort: DEFAULT_SERVER_PORT,
    webPort: DEFAULT_WEB_PORT,
    backendUrl: `http://localhost:${DEFAULT_SERVER_PORT}`,
  };
  const filePath = path.join(appResources, "build-info.json");
  try {
    const info = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return { ...defaults, ...info };
  } catch (error) {
    console.warn(`[main] No se pudo leer ${filePath}; se usan valores por defecto: ${error.message}`);
    return defaults;
  }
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
function testListenPort(port, host) {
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
  const wildcardError = await testListenPort(port);
  const wildcardUnavailable = ["EADDRNOTAVAIL", "EAFNOSUPPORT", "EACCES"].includes(wildcardError);
  if (wildcardError !== null && !wildcardUnavailable) return false;
  return (await testListenPort(port, "127.0.0.1")) === null;
}
async function findFreePort(startPort, exclude = [], maxTries = 50) {
  const excluded = new Set(exclude.map(Number));
  for (let offset = 0; offset < maxTries; offset += 1) {
    const candidate = startPort + offset;
    if (candidate >= 65536 || excluded.has(candidate)) continue;
    if (await isPortAvailable(candidate)) return candidate;
  }
  return new Promise((resolve, reject) => {
    const acquire = () => {
      const testServer = net.createServer();
      testServer.unref();
      testServer.once("error", reject);
      testServer.once("listening", () => {
        const { port } = testServer.address();
        testServer.close(() => {
          if (excluded.has(port)) acquire();
          else resolve(port);
        });
      });
      testServer.listen(0, "127.0.0.1");
    };
    acquire();
  });
}
function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const testServer = net.createServer();
    testServer.unref();
    testServer.once("error", reject);
    testServer.once("listening", () => {
      const { port } = testServer.address();
      testServer.close(() => resolve(port));
    });
    testServer.listen(0, "127.0.0.1");
  });
}
async function findEphemeralPort(exclude = []) {
  const excluded = new Set(exclude.map(Number));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = await getEphemeralPort();
    if (!excluded.has(port) && (await isPortAvailable(port))) return port;
  }
  throw new Error("No se pudo asignar un puerto interno libre para el frontend.");
}
function readLastLines(logPath, limit = 40) {
  try {
    const lines = fs.readFileSync(logPath, "utf8").trimEnd().split(/\r?\n/);
    return lines.slice(-limit).join("\n");
  } catch {
    return "(no hay log disponible)";
  }
}
function killChildren() {
  if (isClosing) return;
  isClosing = true;
  if (webProxyServer) {
    try {
      webProxyServer.close();
      if (typeof webProxyServer.closeAllConnections === "function") {
        webProxyServer.closeAllConnections();
      }
    } catch (error) {
      console.error(`[main] No se pudo detener el proxy del frontend: ${error.message}`);
    }
    webProxyServer = null;
  }
  for (const socket of webProxySockets) socket.destroy();
  webProxySockets.clear();
  for (const [name, entry] of children) {
    try {
      if (entry.childProcess.exitCode === null && !entry.childProcess.killed) {
        log(`Deteniendo proceso "${name}"...`);
        entry.childProcess.kill();
      }
    } catch (error) {
      console.error(`[main] No se pudo detener "${name}": ${error.message}`);
    }
  }
  children.clear();
}
function failWithError(title, error, logPath) {
  const details = logPath ? `\n\nÚltimas líneas de ${logPath}:\n${readLastLines(logPath)}` : "";
  const message = `${error.message || error}${details}`;
  console.error(`[main] ${title}: ${message}`);
  try {
    dialog.showErrorBox(title, message);
  } catch {
  }
  killChildren();
  app.exit(1);
}
function resolveNode(appResources) {
  const relativeNodePath = process.platform === "win32" ? "node.exe" : path.join("bin", "node");
  const nodePath = path.join(appResources, "node", relativeNodePath);
  if (!fs.existsSync(nodePath)) {
    throw new Error(`No se encontró el runtime de Node empaquetado en ${nodePath}.`);
  }
  return nodePath;
}
function launchChild(name, binary, script, workDir, envVars, logsDir) {
  const logPath = path.join(logsDir, `${name}.log`);
  fs.appendFileSync(logPath, `\n===== ${new Date().toISOString()} ${name} =====\n`, "utf8");
  const appendLog = (text) => {
    try {
      fs.appendFileSync(logPath, text, "utf8");
    } catch {
    }
  };
  log(`Iniciando "${name}": ${script}`);
  const childProcess = spawn(binary, [script], {
    cwd: workDir,
    env: { ...process.env, ...envVars },
    stdio: ["ignore", "pipe", "pipe"],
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
  childProcess.on("error", (error) => {
    appendLog(`[error] ${error.stack || error.message}\n`);
  });
  childProcess.on("exit", (code, signal) => {
    appendLog(`[salida] código=${code} señal=${signal}\n`);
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
function shouldProxyToBackend(url) {
  const pathname = String(url || "").split("?")[0];
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/socket.io" ||
    pathname.startsWith("/socket.io/")
  );
}
function proxyRequest(request, response, targetPort) {
  const headers = { ...request.headers };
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
  headers["x-forwarded-host"] = headers["x-forwarded-host"] || request.headers.host || `localhost:${targetPort}`;
  headers["x-forwarded-proto"] = headers["x-forwarded-proto"] || "http";
  headers["x-forwarded-for"] = headers["x-forwarded-for"] || request.socket?.remoteAddress || "127.0.0.1";
  const upstreamRequest = http.request(
    {
      host: "127.0.0.1",
      port: targetPort,
      method: request.method,
      path: request.url,
      headers,
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstreamRequest.on("error", (error) => {
    log(`Error de proxy hacia el puerto ${targetPort}: ${error.message}`);
    if (!response.headersSent) {
      response.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: "El servicio de destino no está disponible." }));
    } else {
      response.destroy();
    }
  });
  request.pipe(upstreamRequest);
}
function startWebProxy(webPort, serverPort, internalWebPort) {
  const proxyServer = http.createServer((request, response) => {
    const targetPort = shouldProxyToBackend(request.url) ? serverPort : internalWebPort;
    proxyRequest(request, response, targetPort);
  });
  proxyServer.on("upgrade", (request, socket, head) => {
    const targetPort = shouldProxyToBackend(request.url) ? serverPort : internalWebPort;
    const headers = { ...request.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    headers["x-forwarded-host"] = headers["x-forwarded-host"] || request.headers.host || `localhost:${targetPort}`;
    headers["x-forwarded-proto"] = headers["x-forwarded-proto"] || "http";
    headers["x-forwarded-for"] = headers["x-forwarded-for"] || request.socket?.remoteAddress || "127.0.0.1";
    webProxySockets.add(socket);
    socket.once("close", () => webProxySockets.delete(socket));
    const upstreamSocket = net.connect(targetPort, "127.0.0.1", () => {
      const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n`];
      for (const [name, value] of Object.entries(headers)) {
        lines.push(`${name}: ${Array.isArray(value) ? value.join(", ") : value}\r\n`);
      }
      lines.push("\r\n");
      upstreamSocket.write(lines.join(""));
      if (head && head.length > 0) upstreamSocket.write(head);
      socket.pipe(upstreamSocket);
      upstreamSocket.pipe(socket);
    });
    const onError = () => {
      upstreamSocket.destroy();
      socket.destroy();
    };
    upstreamSocket.on("error", onError);
    socket.on("error", onError);
    upstreamSocket.on("close", () => socket.destroy());
    socket.on("close", () => upstreamSocket.destroy());
  });
  return new Promise((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(webPort, () => {
      proxyServer.removeListener("error", reject);
      proxyServer.on("error", (error) => log(`Error del proxy del frontend: ${error.message}`));
      webProxyServer = proxyServer;
      resolve(proxyServer);
    });
  });
}
function locateWebServer(appResources) {
  const baseDir = path.join(appResources, "web");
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
function resolveIcon(appResources) {
  const fileName = process.platform === "win32" ? "ico.ico" : "ico.png";
  const candidates = [
    path.join(appResources, "assets", fileName),
    path.join(__dirname, "assets", fileName),
  ];
  return candidates.find((filePath) => fs.existsSync(filePath)) || candidates[1];
}
function sanitizeFileName(name) {
  const base = path.basename(String(name ?? "").trim());
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..+)?$/i.test(cleaned)) return `informe_${cleaned}`;
  return cleaned;
}
function resolveDownloadPath(fileName) {
  let baseDir;
  try {
    baseDir = app.getPath("downloads");
  } catch {
    baseDir = app.getPath("documents");
  }
  return path.join(baseDir, fileName);
}
function registerDownloadHandler(window) {
  const downloadSession = window.webContents.session;
  downloadSession.on("will-download", (_event, item) => {
    const fileName = sanitizeFileName(item.getFilename()) || "informe";
    try {
      item.setSaveDialogOptions({
        title: "Guardar archivo",
        defaultPath: resolveDownloadPath(fileName),
        buttonLabel: "Guardar",
      });
    } catch (error) {
      console.error(`[main] No se pudo configurar el diálogo de guardado: ${error.message}`);
    }
  });
}
function createWindow(url, appResources) {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: resolveIcon(appResources),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, code, description, failedUrl, isMainFrame) => {
      if (!isMainFrame) return;
      if (code === -3) return;
      dialog.showErrorBox(
        "No se pudo cargar la interfaz",
        `Error ${code} (${description}) al cargar ${failedUrl}.`,
      );
    },
  );
  registerDownloadHandler(mainWindow);
  mainWindow.loadURL(url);
}
async function startProduction() {
  const appResources = path.join(process.resourcesPath, "app");
  const userDir = app.getPath("userData");
  const logsDir = path.join(userDir, "logs");
  fs.mkdirSync(userDir, { recursive: true });
  fs.mkdirSync(path.join(userDir, "uploads", "documents"), { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const buildInfo = readBuildInfo(appResources);
  const requestedServerPort = Number(buildInfo.serverPort) || DEFAULT_SERVER_PORT;
  const serverPort = await findFreePort(requestedServerPort, []);
  if (serverPort !== requestedServerPort) {
    log(`El puerto ${requestedServerPort} del backend está ocupado; usando ${serverPort}.`);
  }
  const requestedWebPort = Number(buildInfo.webPort) || DEFAULT_WEB_PORT;
  const webPort = await findFreePort(requestedWebPort, [serverPort]);
  if (webPort !== requestedWebPort) {
    log(`El puerto ${requestedWebPort} del frontend está ocupado; usando ${webPort}.`);
  }
  const internalWebPort = await findEphemeralPort([serverPort, webPort]);
  const corsOrigins = [
    ...String(process.env.CORS_ORIGINS || "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    `http://localhost:${webPort}`,
    `http://127.0.0.1:${webPort}`,
    `http://localhost:${serverPort}`,
    `http://127.0.0.1:${serverPort}`,
  ];
  const corsOriginsValue = [...new Set(corsOrigins)].join(",");
  const dbPath = path.join(userDir, "packet_tool_database.db");
  const jwtSecret = getJwtSecret(userDir);
  const nodeBinary = resolveNode(appResources);
  log(`Datos de usuario: ${userDir}`);
  log(`Base de datos: ${dbPath}`);
  const bootstrapScript = path.join(appResources, "server", "dist", "desktop", "Bootstrap.js");
  if (!fs.existsSync(bootstrapScript)) {
    throw new Error(`No se encontró el bootstrap del servidor: ${bootstrapScript}`);
  }
  const bootstrapEntry = launchChild(
    "bootstrap",
    nodeBinary,
    bootstrapScript,
    userDir,
    {
      NODE_ENV: "production",
      DATABASE_URL: `file:${dbPath}`,
      MIGRATIONS_DIR: path.join(appResources, "server", "migrations"),
      NAME: buildInfo.name,
      VERSION: buildInfo.version,
    },
    logsDir,
  );
  try {
    await waitForExit(bootstrapEntry, "bootstrap", BOOTSTRAP_TIMEOUT_MS);
  } catch (error) {
    failWithError("Error al preparar la base de datos", error, bootstrapEntry.logPath);
    return;
  }
  const serverScript = path.join(appResources, "server", "dist", "app.js");
  if (!fs.existsSync(serverScript)) {
    throw new Error(`No se encontró la API del servidor: ${serverScript}`);
  }
  const serverEntry = launchChild(
    "server",
    nodeBinary,
    serverScript,
    userDir,
    {
      NODE_ENV: "production",
      SERVER_PORT: String(serverPort),
      PORT: String(webPort),
      CORS_ORIGINS: corsOriginsValue,
      DATABASE_URL: `file:${dbPath}`,
      JWT_SECRET: jwtSecret,
      NAME: buildInfo.name,
      VERSION: buildInfo.version,
    },
    logsDir,
  );
  try {
    await waitForHttp(`http://127.0.0.1:${serverPort}/api/health`, SERVER_TIMEOUT_MS);
    log(`API disponible en http://127.0.0.1:${serverPort}`);
  } catch (error) {
    failWithError("El servidor no respondió", error, serverEntry.logPath);
    return;
  }
  const webScript = locateWebServer(appResources);
  const webEntry = launchChild(
    "web",
    nodeBinary,
    webScript,
    path.dirname(webScript),
    {
      NODE_ENV: "production",
      PORT: String(internalWebPort),
      HOSTNAME: "127.0.0.1",
      PACKET_TOOLS_BACKEND_URL: `http://localhost:${serverPort}`,
    },
    logsDir,
  );
  try {
    await waitForHttp(`http://127.0.0.1:${internalWebPort}/`, WEB_TIMEOUT_MS);
  } catch (error) {
    failWithError("El frontend no respondió", error, webEntry.logPath);
    return;
  }
  try {
    await startWebProxy(webPort, serverPort, internalWebPort);
  } catch (error) {
    failWithError("No se pudo iniciar el proxy del frontend", error, webEntry.logPath);
    return;
  }
  log(`Frontend disponible en http://localhost:${webPort}`);
  createWindow(`http://localhost:${webPort}`, appResources);
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      if (!app.isPackaged) {
        const devUrl = process.env.ELECTRON_START_URL || `http://localhost:${DEFAULT_WEB_PORT}`;
        log(`Modo desarrollo: abriendo ${devUrl}`);
        createWindow(devUrl, path.join(__dirname));
      } else {
        await startProduction();
      }
    } catch (error) {
      failWithError("No se pudo iniciar Packet Tools", error);
    }
  });
  app.on("before-quit", killChildren);
  app.on("will-quit", killChildren);
  process.on("exit", killChildren);
  process.on("uncaughtException", (error) => {
    console.error("[main] Excepción no controlada:", error);
    killChildren();
    try {
      dialog.showErrorBox("Error inesperado", error.stack || error.message);
    } catch {
    }
    app.exit(1);
  });
  app.on("window-all-closed", () => {
    app.quit();
  });
}
