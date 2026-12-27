"use strict";
const { app, BrowserWindow, Menu, dialog, shell, ipcMain, net: electronNet } = require("electron");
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
const GITHUB_RELEASES_REPO = "ph0Void/packet-tools-ai";
const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_RELEASES_REPO}/releases/latest`;
const UPDATE_CHANNEL = "packet-tools:update-state";
let autoUpdater = null;
let checkingUpdates = false;
let downloadingUpdate = false;
let lastCheckTriggeredByUser = false;
function log(message) {
  console.log(`[main] ${message}`);
}
function normalizeVersion(value) {
  return String(value ?? "").trim().replace(/^v/i, "");
}
function createUpdateState(version, canAutoUpdate) {
  return {
    status: "idle",
    currentVersion: normalizeVersion(version),
    latestVersion: null,
    updateAvailable: false,
    progress: null,
    canAutoUpdate,
    releaseUrl: null,
    releaseNotes: null,
    error: null,
  };
}
let updateState = createUpdateState(app.getVersion(), false);
function normalizeReleaseNotes(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => (typeof entry === "string" ? entry : entry?.note)).filter(Boolean).join("\n\n") || null;
  }
  if (typeof value === "string") return value.trim() || null;
  return null;
}
function compareVersions(left, right) {
  const first = normalizeVersion(left).split(/[-+]/);
  const second = normalizeVersion(right).split(/[-+]/);
  const firstNumbers = first[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
  const secondNumbers = second[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < 3; index += 1) {
    const diff = (firstNumbers[index] || 0) - (secondNumbers[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const firstPre = first[1] || "";
  const secondPre = second[1] || "";
  if (firstPre === secondPre) return 0;
  if (!firstPre) return 1;
  if (!secondPre) return -1;
  return firstPre.localeCompare(secondPre, undefined, { numeric: true }) > 0 ? 1 : -1;
}
function broadcastUpdateState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(UPDATE_CHANNEL, { ...updateState });
    }
  } catch (error) {
    console.error(`[main] No se pudo notificar el estado de actualización: ${error.message}`);
  }
}
function setUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  broadcastUpdateState();
}
function isAutoUpdateSupported() {
  if (!app.isPackaged) return false;
  if (process.platform === "win32") return true;
  return process.platform === "linux" && Boolean(process.env.APPIMAGE);
}
const updaterLogger = {
  info: (message) => log(`[updater] ${message}`),
  warn: (message) => console.warn(`[main] [updater] ${message}`),
  error: (message) => console.error(`[main] [updater] ${message}`),
  debug: (message) => log(`[updater] ${message}`),
};
function registerAutoUpdaterEvents() {
  autoUpdater.on("checking-for-update", () => {
    setUpdateState({ status: "checking", error: null, progress: null });
  });
  autoUpdater.on("update-available", (info) => {
    const latestVersion = normalizeVersion(info?.version);
    setUpdateState({
      status: "available",
      latestVersion,
      updateAvailable: true,
      progress: null,
      canAutoUpdate: true,
      releaseUrl: `https://github.com/${GITHUB_RELEASES_REPO}/releases/tag/v${latestVersion}`,
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      error: null,
    });
  });
  autoUpdater.on("update-not-available", (info) => {
    setUpdateState({
      status: "idle",
      latestVersion: normalizeVersion(info?.version) || updateState.currentVersion,
      updateAvailable: false,
      progress: null,
      releaseUrl: null,
      releaseNotes: null,
      error: null,
    });
  });
  autoUpdater.on("download-progress", (progressInfo) => {
    setUpdateState({
      status: "downloading",
      progress: Math.round(Number(progressInfo?.percent) || 0),
      error: null,
    });
  });
  autoUpdater.on("update-downloaded", (info) => {
    setUpdateState({
      status: "downloaded",
      latestVersion: normalizeVersion(info?.version) || updateState.latestVersion,
      updateAvailable: true,
      progress: 100,
      error: null,
    });
  });
  autoUpdater.on("error", (error) => {
    const message = error?.message || String(error || "Error desconocido");
    log(`Error del actualizador: ${message}`);
    if (updateState.status === "downloaded") return;
    if (updateState.status === "downloading" || lastCheckTriggeredByUser) {
      setUpdateState({ status: "error", error: message, progress: null });
    } else {
      setUpdateState({
        status: "idle",
        error: null,
        progress: null,
        updateAvailable: false,
        latestVersion: updateState.currentVersion,
        releaseUrl: null,
        releaseNotes: null,
      });
    }
  });
}
function initializeUpdater(rawVersion) {
  const version = normalizeVersion(rawVersion || app.getVersion());
  const canAutoUpdate = isAutoUpdateSupported();
  if (!autoUpdater) {
    updateState = createUpdateState(version, canAutoUpdate);
    if (!canAutoUpdate) return;
    const { autoUpdater: updater } = require("electron-updater");
    autoUpdater = updater;
    autoUpdater.logger = updaterLogger;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    registerAutoUpdaterEvents();
  }
  updateState.currentVersion = version;
  updateState.canAutoUpdate = canAutoUpdate;
}
async function checkGithubLatestRelease() {
  setUpdateState({ status: "checking", error: null, progress: null });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await electronNet.fetch(GITHUB_LATEST_RELEASE_URL, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "packet-tools",
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`GitHub respondió con el estado ${response.status}.`);
    const release = await response.json();
    const latestVersion = normalizeVersion(release?.tag_name);
    if (latestVersion && compareVersions(latestVersion, updateState.currentVersion) > 0) {
      const htmlUrl = typeof release.html_url === "string" && /^https?:\/\//i.test(release.html_url)
        ? release.html_url
        : `https://github.com/${GITHUB_RELEASES_REPO}/releases/tag/v${latestVersion}`;
      const body = typeof release.body === "string" ? release.body.trim().slice(0, 4000) : "";
      setUpdateState({
        status: "available",
        latestVersion,
        updateAvailable: true,
        progress: null,
        canAutoUpdate: false,
        releaseUrl: htmlUrl,
        releaseNotes: body || null,
        error: null,
      });
    } else {
      setUpdateState({
        status: "idle",
        latestVersion: latestVersion || updateState.currentVersion,
        updateAvailable: false,
        progress: null,
        releaseUrl: null,
        releaseNotes: null,
        error: null,
      });
    }
    return updateState;
  } finally {
    clearTimeout(timeout);
  }
}
async function checkForUpdates(fromUser = false) {
  if (!app.isPackaged || checkingUpdates || downloadingUpdate || updateState.status === "downloaded") {
    return updateState;
  }
  const canAutoUpdate = updateState.canAutoUpdate;
  checkingUpdates = true;
  lastCheckTriggeredByUser = fromUser;
  try {
    if (!canAutoUpdate) return await checkGithubLatestRelease();
    setUpdateState({ status: "checking", error: null, progress: null });
    await autoUpdater.checkForUpdates();
    return updateState;
  } catch (error) {
    const message = error?.message || String(error || "Error desconocido");
    log(`No se pudo comprobar si hay actualizaciones: ${message}`);
    if (canAutoUpdate && updateState.status !== "checking") return updateState;
    if (fromUser) {
      setUpdateState({ status: "error", error: message, progress: null });
    } else {
      setUpdateState({
        status: "idle",
        error: null,
        progress: null,
        updateAvailable: false,
        latestVersion: updateState.currentVersion,
        releaseUrl: null,
        releaseNotes: null,
      });
    }
    return updateState;
  } finally {
    checkingUpdates = false;
    lastCheckTriggeredByUser = false;
  }
}
async function downloadUpdate() {
  if (!autoUpdater || !updateState.canAutoUpdate) return updateState;
  const retryAfterError =
    updateState.status === "error" && updateState.updateAvailable && Boolean(updateState.latestVersion);
  if (
    updateState.status === "downloaded" ||
    (updateState.status !== "available" && !retryAfterError) ||
    downloadingUpdate
  ) {
    return updateState;
  }
  downloadingUpdate = true;
  setUpdateState({ status: "downloading", progress: 0, error: null });
  try {
    await autoUpdater.downloadUpdate();
    return updateState;
  } catch (error) {
    const message = error?.message || String(error || "Error desconocido");
    log(`No se pudo descargar la actualización: ${message}`);
    if (updateState.status !== "downloaded") {
      setUpdateState({ status: "error", error: message, progress: null });
    }
    return updateState;
  } finally {
    downloadingUpdate = false;
  }
}
function registerUpdateIpc() {
  ipcMain.handle("packet-tools:update:get-state", () => ({ ...updateState }));
  ipcMain.handle("packet-tools:update:check", () => checkForUpdates(true));
  ipcMain.handle("packet-tools:update:download", () => downloadUpdate());
  ipcMain.handle("packet-tools:update:open-external", (_event, url) => {
    const target = String(url ?? "");
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      throw new Error("Enlace no válido.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Solo se permiten enlaces http:// o https://.");
    }
    return shell.openExternal(parsed.toString());
  });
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
      preload: path.join(__dirname, "preload.js"),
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
  mainWindow.webContents.once("did-finish-load", () => {
    broadcastUpdateState();
    checkForUpdates(false);
  });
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
  initializeUpdater(buildInfo.version);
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
      PACKET_TOOLS_RUNTIME: "desktop",
      PACKET_TOOLS_VERSION: buildInfo.version,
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
      PACKET_TOOLS_RUNTIME: "desktop",
      PACKET_TOOLS_VERSION: buildInfo.version,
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
      PACKET_TOOLS_RUNTIME: "desktop",
      PACKET_TOOLS_VERSION: buildInfo.version,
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
    registerUpdateIpc();
    initializeUpdater(app.getVersion());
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
