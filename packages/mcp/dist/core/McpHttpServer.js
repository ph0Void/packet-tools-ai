"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startHttpServer = startHttpServer;
exports.stopHttpServer = stopHttpServer;
const node_http_1 = __importDefault(require("node:http"));
const node_os_1 = __importDefault(require("node:os"));
const node_crypto_1 = require("node:crypto");
const server_1 = require("@modelcontextprotocol/server");
const sse_1 = require("@modelcontextprotocol/server-legacy/sse");
const node_1 = require("@modelcontextprotocol/node");
const McpServer_1 = require("./McpServer.js");
const registry_1 = require("../domains/registry.js");
const ToolRegistry_1 = require("./ToolRegistry.js");
const EnvConfig_1 = require("../config/EnvConfig.js");
const Logger_1 = require("../utils/Logger.js");
const MCP_PATH = "/mcp";
const SSE_PATH = "/sse";
const MESSAGES_PATH = "/messages";
const HEALTH_PATH = "/health";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SSE_KEEP_ALIVE_MS = 15_000;
const sseSessions = new Map();
let httpServer = null;
let mcpHandler = null;
let mcpNodeHandler = null;
class PayloadTooLargeError extends Error {
    constructor() {
        super("The JSON-RPC body exceeds the 2 MB limit.");
        this.name = "PayloadTooLargeError";
    }
}
function readOrigin(req) {
    const raw = req.headers.origin;
    return (Array.isArray(raw) ? raw[0] ?? "" : raw ?? "").trim();
}
function applyCorsHeaders(req, res) {
    const requestOrigin = readOrigin(req);
    if (allowedOrigins === null) {
        res.setHeader("Access-Control-Allow-Origin", "*");
    }
    else if (requestOrigin && allowedOrigins.includes(requestOrigin)) {
        res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    }
    else if (!requestOrigin && allowedOrigins.length > 0) {
        res.setHeader("Access-Control-Allow-Origin", allowedOrigins[0]);
    }
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, Mcp-Protocol-Version");
}
function sendJson(res, status, body, headers = {}) {
    if (res.headersSent) {
        res.end();
        return;
    }
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(payload),
        ...headers,
    });
    res.end(payload);
}
function sendJsonRpcError(res, status, code, message, headers = {}) {
    sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}
function unauthorized(res) {
    sendJsonRpcError(res, 401, -32001, "Unauthorized: provide MCP_HTTP_TOKEN via Authorization: Bearer or ?token=.", { "WWW-Authenticate": "Bearer" });
}
function hashToken(value) {
    return (0, node_crypto_1.createHash)("sha256").update(value).digest();
}
function readRequestToken(req, url) {
    const rawHeader = req.headers.authorization;
    const header = Array.isArray(rawHeader) ? rawHeader[0] ?? "" : rawHeader ?? "";
    if (header.toLowerCase().startsWith("bearer ")) {
        return header.slice("bearer ".length).trim();
    }
    return url.searchParams.get("token") ?? "";
}
function isAuthorized(req, url) {
    if (!EnvConfig_1.envConfig.MCP_HTTP_TOKEN)
        return true;
    return (0, node_crypto_1.timingSafeEqual)(hashToken(readRequestToken(req, url)), hashToken(EnvConfig_1.envConfig.MCP_HTTP_TOKEN));
}
function isLoopbackHost(host) {
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
}
function parseHostnames(raw) {
    const hostnames = [];
    for (const entry of raw.split(",")) {
        const value = entry.trim();
        if (value.length === 0 || value === "*")
            continue;
        try {
            const url = new URL(value.includes("://") ? value : `https://${value}`);
            hostnames.push(url.hostname);
        }
        catch {
            hostnames.push(value.includes(":") && !value.startsWith("[") ? `[${value}]` : value);
        }
    }
    return hostnames;
}
function localInterfaceHostnames() {
    const hostnames = [];
    for (const entries of Object.values(node_os_1.default.networkInterfaces())) {
        for (const entry of entries ?? []) {
            if (!entry)
                continue;
            hostnames.push(entry.family === "IPv6" ? `[${entry.address}]` : entry.address);
        }
    }
    return hostnames;
}
function resolveAllowedHostnames() {
    const allowed = new Set(["localhost", "127.0.0.1", "[::1]"]);
    for (const hostname of parseHostnames(EnvConfig_1.envConfig.MCP_HTTP_ALLOWED_HOSTS)) {
        allowed.add(hostname);
    }
    for (const hostname of parseHostnames(EnvConfig_1.envConfig.MCP_HTTP_CORS_ORIGIN)) {
        allowed.add(hostname);
    }
    const bind = EnvConfig_1.envConfig.MCP_HTTP_HOST;
    if (bind === "0.0.0.0" || bind === "::") {
        allowed.add(bind);
        for (const hostname of localInterfaceHostnames()) {
            allowed.add(hostname);
        }
    }
    else if (bind.length > 0) {
        allowed.add(bind === "::1" ? "[::1]" : bind);
    }
    return [...allowed];
}
function resolveAllowedOrigins() {
    const raw = EnvConfig_1.envConfig.MCP_HTTP_CORS_ORIGIN.trim();
    if (raw.length === 0 || raw === "*")
        return null;
    const origins = new Set();
    for (const entry of raw.split(",")) {
        const value = entry.trim();
        if (value.length === 0)
            continue;
        if (value === "*")
            return null;
        try {
            const url = new URL(value.includes("://") ? value : `https://${value}`);
            origins.add(url.origin);
        }
        catch {
        }
    }
    if (origins.size === 0) {
        Logger_1.Logger.warning(`MCP_HTTP_CORS_ORIGIN='${raw}' has no valid origins: cross-origin requests will be rejected.`);
        return [];
    }
    return [...origins];
}
const allowedHostnames = resolveAllowedHostnames();
const allowedOrigins = resolveAllowedOrigins();
const validateHost = (0, node_1.hostHeaderValidation)(allowedHostnames);
function validateOrigin(req, res) {
    if (allowedOrigins === null)
        return true;
    const origin = readOrigin(req);
    if (origin.length === 0 || allowedOrigins.includes(origin))
        return true;
    sendJsonRpcError(res, 403, -32000, "Forbidden: origin not allowed.");
    return false;
}
async function readTextBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                req.removeAllListeners("data");
                req.removeAllListeners("end");
                req.removeAllListeners("error");
                req.resume();
                reject(new PayloadTooLargeError());
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", (error) => reject(error));
    });
}
function parseBody(raw) {
    if (raw.trim().length === 0)
        return { ok: false };
    try {
        return { ok: true, value: JSON.parse(raw) };
    }
    catch {
        return { ok: false };
    }
}
async function readParsedBody(req, res) {
    let raw;
    try {
        raw = await readTextBody(req);
    }
    catch (error) {
        if (error instanceof PayloadTooLargeError) {
            sendJsonRpcError(res, 413, -32000, "Payload Too Large: the JSON-RPC body must not exceed 2 MB.");
            return null;
        }
        throw error;
    }
    const parsed = parseBody(raw);
    if (!parsed.ok) {
        sendJsonRpcError(res, 400, -32700, "Parse error: Invalid JSON");
        return null;
    }
    return parsed;
}
function getMcpNodeHandler() {
    if (mcpNodeHandler)
        return mcpNodeHandler;
    mcpHandler = (0, server_1.createMcpHandler)(() => (0, McpServer_1.buildServer)(), {
        legacy: "stateless",
        responseMode: "auto",
        keepAliveMs: SSE_KEEP_ALIVE_MS,
        maxRequestBodySize: MAX_BODY_BYTES,
        onerror: (error) => {
            Logger_1.Logger.error("Error handling an MCP request.", { error: error.message });
        },
    });
    mcpNodeHandler = (0, node_1.toNodeHandler)(mcpHandler, {
        maxRequestBodySize: MAX_BODY_BYTES,
        onerror: (error) => {
            Logger_1.Logger.error("Error adapting an MCP HTTP request.", { error: error.message });
        },
    });
    return mcpNodeHandler;
}
async function handleSseConnect(req, res) {
    const transport = new sse_1.SSEServerTransport(MESSAGES_PATH, res);
    const sessionId = transport.sessionId;
    sseSessions.set(sessionId, transport);
    let keepAliveTimer;
    const cleanup = () => {
        if (keepAliveTimer) {
            clearInterval(keepAliveTimer);
            keepAliveTimer = undefined;
        }
        if (sseSessions.get(sessionId) === transport) {
            sseSessions.delete(sessionId);
        }
    };
    transport.onclose = cleanup;
    res.on("close", cleanup);
    try {
        const server = (0, McpServer_1.buildServer)();
        await server.connect(transport);
    }
    catch (error) {
        cleanup();
        Logger_1.Logger.error("Could not establish the SSE stream.", {
            error: error instanceof Error ? error.message : String(error),
        });
        if (!res.headersSent) {
            sendJsonRpcError(res, 500, -32603, "Internal server error");
        }
        return;
    }
    Logger_1.Logger.debug(`SSE session opened: ${sessionId}`);
    keepAliveTimer = setInterval(() => {
        if (res.writableEnded) {
            cleanup();
            return;
        }
        try {
            res.write(": ping\n\n");
        }
        catch {
            cleanup();
        }
    }, SSE_KEEP_ALIVE_MS);
}
async function handleSseMessage(req, res, url) {
    const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
    const transport = sessionId ? sseSessions.get(sessionId) : undefined;
    if (!transport) {
        sendJsonRpcError(res, 400, -32000, "Bad Request: No valid session ID provided");
        return;
    }
    const parsed = await readParsedBody(req, res);
    if (!parsed)
        return;
    await transport.handlePostMessage(req, res, parsed.value);
}
function legacySseDisabled(res) {
    sendJsonRpcError(res, 404, -32000, "Legacy HTTP+SSE is disabled: use /mcp (Streamable HTTP) or start the server with MCP_LEGACY_SSE=true.");
}
async function handleRequest(req, res) {
    applyCorsHeaders(req, res);
    const url = new URL(req.url ?? "/", "http://x");
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }
    if (!validateHost(req, res))
        return;
    if (!validateOrigin(req, res))
        return;
    if (url.pathname === HEALTH_PATH && method === "GET") {
        sendJson(res, 200, {
            status: "ok",
            name: McpServer_1.SERVER_NAME,
            version: McpServer_1.SERVER_VERSION,
            tools: ToolRegistry_1.toolRegistry.countTools(),
            transport: "http",
            sessions: {
                streamable: 0,
                sse: sseSessions.size,
            },
        });
        return;
    }
    if (!isAuthorized(req, url)) {
        unauthorized(res);
        return;
    }
    if (url.pathname === MCP_PATH) {
        await getMcpNodeHandler()(req, res);
        return;
    }
    if (url.pathname === SSE_PATH && method === "GET") {
        if (!EnvConfig_1.envConfig.MCP_LEGACY_SSE) {
            legacySseDisabled(res);
            return;
        }
        await handleSseConnect(req, res);
        return;
    }
    if (url.pathname === MESSAGES_PATH && method === "POST") {
        if (!EnvConfig_1.envConfig.MCP_LEGACY_SSE) {
            legacySseDisabled(res);
            return;
        }
        await handleSseMessage(req, res, url);
        return;
    }
    sendJsonRpcError(res, 404, -32000, `Not found: ${method} ${url.pathname}`);
}
async function dispatch(req, res) {
    try {
        await handleRequest(req, res);
    }
    catch (error) {
        Logger_1.Logger.error("Error handling an MCP HTTP request.", {
            error: error instanceof Error ? error.message : String(error),
        });
        if (!res.headersSent) {
            sendJsonRpcError(res, 500, -32603, "Internal server error");
            return;
        }
        try {
            res.end();
        }
        catch {
        }
    }
}
async function startHttpServer() {
    if (httpServer)
        return;
    (0, registry_1.registerDomains)();
    const server = node_http_1.default.createServer((req, res) => {
        void dispatch(req, res);
    });
    await new Promise((resolve) => {
        const onError = (error) => {
            if (error.code === "EADDRINUSE") {
                Logger_1.Logger.error(`MCP HTTP port ${EnvConfig_1.envConfig.MCP_HTTP_PORT} is already in use. Free that port or restart with ` +
                    "MCP_HTTP_PORT=<free port> (or --http-port=<free port>).", { error: error.message });
            }
            else {
                Logger_1.Logger.error("Could not start the MCP HTTP server.", { error: error.message });
            }
            if (EnvConfig_1.envConfig.MCP_TRANSPORT === "http")
                process.exit(1);
            resolve();
        };
        server.once("error", onError);
        server.listen(EnvConfig_1.envConfig.MCP_HTTP_PORT, EnvConfig_1.envConfig.MCP_HTTP_HOST, () => {
            server.removeListener("error", onError);
            httpServer = server;
            Logger_1.Logger.info(`MCP HTTP server listening on http://${EnvConfig_1.envConfig.MCP_HTTP_HOST}:${EnvConfig_1.envConfig.MCP_HTTP_PORT} ` +
                `(POST/GET/DELETE ${MCP_PATH} for Streamable HTTP 2026-07-28 + legacy 2025, ` +
                (EnvConfig_1.envConfig.MCP_LEGACY_SSE
                    ? `GET ${SSE_PATH} + POST ${MESSAGES_PATH} for legacy HTTP+SSE, `
                    : `legacy HTTP+SSE disabled (set MCP_LEGACY_SSE=true to enable it), `) +
                `GET ${HEALTH_PATH} for health).`);
            if (!EnvConfig_1.envConfig.MCP_HTTP_TOKEN && !isLoopbackHost(EnvConfig_1.envConfig.MCP_HTTP_HOST)) {
                Logger_1.Logger.warning(`MCP_HTTP_HOST='${EnvConfig_1.envConfig.MCP_HTTP_HOST}' is not loopback and MCP_HTTP_TOKEN is empty: ` +
                    "anyone who can reach that port can drive this MCP server. Set MCP_HTTP_TOKEN or bind to 127.0.0.1.");
            }
            resolve();
        });
    });
}
async function stopHttpServer() {
    const transports = [...sseSessions.values()];
    sseSessions.clear();
    for (const transport of transports) {
        try {
            await transport.close();
        }
        catch (error) {
            Logger_1.Logger.debug("Error closing an MCP HTTP transport during shutdown.", {
                error: String(error),
            });
        }
    }
    const handler = mcpHandler;
    mcpHandler = null;
    mcpNodeHandler = null;
    if (handler) {
        try {
            await handler.close();
        }
        catch (error) {
            Logger_1.Logger.debug("Error closing the MCP HTTP handler during shutdown.", {
                error: String(error),
            });
        }
    }
    const server = httpServer;
    httpServer = null;
    if (!server)
        return;
    await new Promise((resolve) => {
        let settled = false;
        let timer;
        const finish = () => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            resolve();
        };
        timer = setTimeout(() => {
            server.closeAllConnections();
            finish();
        }, 2000);
        try {
            server.close(finish);
            server.closeIdleConnections();
        }
        catch {
            finish();
        }
    });
    Logger_1.Logger.info("MCP HTTP server stopped.");
}
//# sourceMappingURL=McpHttpServer.js.map