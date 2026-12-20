"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startBridge = startBridge;
exports.stopBridge = stopBridge;
exports.getBridgeState = getBridgeState;
exports.getExtensionSocket = getExtensionSocket;
exports.getAppliedBridgeConfig = getAppliedBridgeConfig;
exports.requestTool = requestTool;
exports.awaitToolResult = awaitToolResult;
exports.forgetCall = forgetCall;
const node_http_1 = require("node:http");
const node_crypto_1 = require("node:crypto");
const socket_io_1 = require("socket.io");
const EnvConfig_1 = require("../../config/EnvConfig.js");
const Logger_1 = require("../../utils/Logger.js");
const errors_1 = require("../../core/errors.js");
const CALL_TTL_MS = 300_000;
const MAX_PENDING_CALLS = 512;
let io = null;
let httpServer = null;
let effectivePort = null;
let effectiveHost = EnvConfig_1.envConfig.MCP_BRIDGE_HOST;
let bridgeEnabled = EnvConfig_1.envConfig.MCP_BRIDGE_ENABLED;
let bridgeSecret = EnvConfig_1.envConfig.PT_EXTENSION_SECRET;
let appliedConfig = null;
let extensionSocket = null;
const pendingCalls = new Map();
const DEFAULT_MAX_PORT_ATTEMPTS = 20;
const MAX_TCP_PORT = 65535;
function bridgeUrl() {
    const preferred = appliedConfig?.port && appliedConfig.port > 0
        ? appliedConfig.port
        : EnvConfig_1.envConfig.MCP_BRIDGE_PORT;
    return `http://${effectiveHost}:${effectivePort ?? preferred}`;
}
function buildPortCandidates(preferred, excludePorts, maxAttempts) {
    if (preferred === 0)
        return [0];
    const start = Math.max(1, Math.trunc(preferred));
    const excluded = new Set(excludePorts.filter((port) => Number.isFinite(port) && port > 0));
    const limit = Math.max(1, Math.trunc(maxAttempts));
    const candidates = [];
    for (let port = start; port <= MAX_TCP_PORT && candidates.length < limit; port++) {
        if (!excluded.has(port))
            candidates.push(port);
    }
    return candidates;
}
function missingExtensionError() {
    const url = bridgeUrl();
    return (0, errors_1.unavailableError)(`The Packet Tracer extension is not connected to the MCP server bridge (${url}).`, `Open Packet Tracer with the extension loaded and point its MCP URL to ${url} (the actual URL reported by packet_tracer_connection_status), then check the status. ` +
        "If the preferred port was busy, the bridge automatically uses the next free port, so configure the extension with the actual URL. " +
        "Bridge settings can be saved with connections_packet_tracer_configure (restart the MCP afterwards) or adjusted with MCP_BRIDGE_HOST/MCP_BRIDGE_PORT. " +
        "The Packet Tools backend does NOT need to be running: the bridge lives in the MCP.");
}
function inactiveBridgeError() {
    return (0, errors_1.unavailableError)(`The MCP server's Packet Tracer bridge is not listening on ${bridgeUrl()} (preferred port ${appliedConfig?.port ?? EnvConfig_1.envConfig.MCP_BRIDGE_PORT}).`, "Check that MCP_BRIDGE_ENABLED is not false. The bridge automatically tries the next free ports when the preferred port is busy, " +
        "so this means no free port was found in the scan or another listen error occurred. Free a port near MCP_BRIDGE_PORT or change " +
        "MCP_BRIDGE_PORT and restart the MCP server; packet_tracer_connection_status reports the actual URL. " +
        "The rest of the MCP domains (GNS3, serial, SSH, telnet, plans and skills) keep working.");
}
function isSimulatorClient(socket) {
    const clientType = String(socket.handshake?.query?.clientType ?? "");
    const userAgent = String(socket.handshake?.headers?.["user-agent"] ?? "");
    return clientType === "packet-tracer" || userAgent.includes("Qt");
}
function currentSecret() {
    return bridgeSecret;
}
function hashSecret(secret) {
    return (0, node_crypto_1.createHash)("sha256").update(secret).digest("hex");
}
function presentedSecret(socket) {
    const fromAuth = socket.handshake?.auth?.secret;
    const fromHeader = socket.handshake?.headers?.["x-packet-tools-secret"];
    return ((typeof fromAuth === "string" ? fromAuth : "") ||
        (typeof fromHeader === "string" ? fromHeader : ""));
}
function secretsMatch(presented, expected) {
    return (0, node_crypto_1.timingSafeEqual)((0, node_crypto_1.createHash)("sha256").update(presented).digest(), (0, node_crypto_1.createHash)("sha256").update(expected).digest());
}
function authenticate(socket, next) {
    if (!isSimulatorClient(socket)) {
        Logger_1.Logger.warning(`[BRIDGE_MCP] Connection rejected: the bridge only accepts the Packet Tracer extension [ID: ${socket.id}]`, {
            clientType: socket.handshake?.query?.clientType,
            userAgent: socket.handshake?.headers?.["user-agent"],
        });
        next(new Error("The MCP bridge only accepts the Packet Tracer extension"));
        return;
    }
    const secret = currentSecret();
    if (secret && !secretsMatch(presentedSecret(socket), secret)) {
        Logger_1.Logger.warning(`[BRIDGE_MCP] Invalid extension secret; rejected [ID: ${socket.id}]`);
        next(new Error("Invalid extension secret"));
        return;
    }
    next();
}
function isPacketTracerExtension(socket) {
    return extensionSocket !== null && extensionSocket.id === socket.id;
}
function deliver(call, value) {
    if (call.wait) {
        clearTimeout(call.wait.timer);
        call.wait.resolve(value);
        call.wait = null;
        return;
    }
    call.readyResult = { value };
}
function abort(call, error) {
    if (!call.wait)
        return;
    clearTimeout(call.wait.timer);
    call.wait.reject(error);
    call.wait = null;
}
function expiredCallError(toolCallId) {
    return (0, errors_1.unavailableError)(`Call '${toolCallId}' expired before the extension responded (${Math.round(CALL_TTL_MS / 1000)} s).`, "The command may still have been applied in Packet Tracer: check the state with a read before repeating it.");
}
function pruneCalls(now) {
    for (const [id, call] of pendingCalls) {
        if (call.expiresAt > now)
            continue;
        abort(call, expiredCallError(id));
        pendingCalls.delete(id);
    }
    while (pendingCalls.size >= MAX_PENDING_CALLS) {
        const oldest = [...pendingCalls.keys()][0];
        if (oldest === undefined)
            break;
        const call = pendingCalls.get(oldest);
        if (call) {
            abort(call, (0, errors_1.unavailableError)(`Call '${oldest}' was dropped for exceeding the maximum of ${MAX_PENDING_CALLS} calls in flight.`, "Reduce the number of concurrent Packet Tracer operations (wait for the previous ones to finish) and try again."));
        }
        pendingCalls.delete(oldest);
    }
}
function registerCall(toolCallId, sourceSocket) {
    const now = Date.now();
    pruneCalls(now);
    if (pendingCalls.has(toolCallId))
        return false;
    pendingCalls.set(toolCallId, {
        sourceSocket,
        expiresAt: now + CALL_TTL_MS,
        wait: null,
        readyResult: null,
    });
    return true;
}
function takeCall(toolCallId) {
    const call = pendingCalls.get(toolCallId);
    if (!call)
        return null;
    pendingCalls.delete(toolCallId);
    return call.expiresAt <= Date.now() ? null : call;
}
function forgetCallsFrom(socketId, reason) {
    for (const [id, call] of pendingCalls) {
        if (call.sourceSocket !== socketId)
            continue;
        abort(call, (0, errors_1.unavailableError)(`The Packet Tracer extension disconnected with the call '${id}' in flight (${reason}).`, "Reopen Packet Tracer with the extension loaded and check with packet_tracer_connection_status. " +
            "The command may still have been applied: verify with a read before repeating it."));
        pendingCalls.delete(id);
    }
}
async function startBridge(options = {}) {
    if (io) {
        Logger_1.Logger.debug(`[BRIDGE_MCP] startBridge() ignored: a bridge is already listening on ${bridgeUrl()}.`);
        return;
    }
    bridgeEnabled = options.enabled ?? EnvConfig_1.envConfig.MCP_BRIDGE_ENABLED;
    bridgeSecret = options.extensionSecret ?? EnvConfig_1.envConfig.PT_EXTENSION_SECRET;
    effectiveHost = options.host ?? EnvConfig_1.envConfig.MCP_BRIDGE_HOST;
    const requestedPort = options.port ?? EnvConfig_1.envConfig.MCP_BRIDGE_PORT;
    appliedConfig = {
        enabled: bridgeEnabled,
        host: effectiveHost,
        port: requestedPort,
        boundPort: null,
        secretHash: hashSecret(bridgeSecret),
    };
    if (!bridgeEnabled) {
        Logger_1.Logger.warning("[BRIDGE_MCP] The Packet Tracer bridge is disabled: the packet_tracer_* tools will fail.", { expectedUrl: bridgeUrl() });
        return;
    }
    const host = effectiveHost;
    const candidates = buildPortCandidates(requestedPort, options.excludePorts ?? [], options.maxPortAttempts ?? DEFAULT_MAX_PORT_ATTEMPTS);
    let boundHttp = null;
    let boundSocketServer = null;
    let boundPort = null;
    let lastCode;
    let lastMessage = "";
    let fatal = false;
    for (const candidate of candidates) {
        const http = (0, node_http_1.createServer)();
        const socketServer = new socket_io_1.Server(http, { cors: { origin: true } });
        try {
            await new Promise((resolve, reject) => {
                const onError = (error) => {
                    http.off("listening", onReady);
                    reject(error);
                };
                const onReady = () => {
                    http.off("error", onError);
                    resolve();
                };
                http.once("error", onError);
                http.once("listening", onReady);
                http.listen(candidate, host);
            });
        }
        catch (error) {
            const code = error?.code;
            lastCode = code;
            lastMessage = String(error?.message ?? error);
            try {
                socketServer.close();
            }
            catch {
            }
            try {
                http.close();
            }
            catch {
            }
            if (code === "EADDRINUSE")
                continue;
            fatal = true;
            break;
        }
        const address = http.address();
        boundHttp = http;
        boundSocketServer = socketServer;
        boundPort =
            address && typeof address === "object" ? address.port : candidate;
        break;
    }
    if (!boundHttp || !boundSocketServer || boundPort === null) {
        effectivePort = null;
        if (appliedConfig)
            appliedConfig.boundPort = null;
        const attemptedRange = candidates.length === 0
            ? "none"
            : candidates.length === 1
                ? `${candidates[0]}`
                : `${candidates[0]}-${candidates[candidates.length - 1]}`;
        const reason = lastCode ?? (lastMessage || "no candidate ports available");
        Logger_1.Logger.error(`Could not start the Packet Tracer bridge (preferred port ${requestedPort}${requestedPort === 0 ? ", ephemeral" : ""}): ` +
            `${fatal ? "listen failed" : "no free port found"} after ${candidates.length} attempt(s) in range ${attemptedRange} ` +
            `(last error: ${reason}). The MCP server keeps running; the packet_tracer_* tools will fail with this reason.`, {
            host,
            preferredPort: requestedPort,
            attempts: candidates.length,
            range: attemptedRange,
            code: lastCode,
        });
        return;
    }
    effectivePort = boundPort;
    if (appliedConfig)
        appliedConfig.boundPort = boundPort;
    io = boundSocketServer;
    httpServer = boundHttp;
    boundSocketServer.use((socket, next) => authenticate(socket, next));
    boundSocketServer.on("connection", registerConnection);
    if (requestedPort !== 0 && boundPort !== requestedPort) {
        Logger_1.Logger.warning(`Packet Tracer bridge: preferred port ${requestedPort} is busy; using free port ${boundPort}. ` +
            `Point the Packet Tracer extension's MCP URL to ${bridgeUrl()}.`);
    }
    Logger_1.Logger.info(`Packet Tracer bridge listening on ${bridgeUrl()} (the extension connects here).`);
}
function registerConnection(socket) {
    const isSimulator = isSimulatorClient(socket);
    Logger_1.Logger.info(`[BRIDGE_MCP] New connection ${isSimulator ? "PACKET TRACER EXTENSION" : "client"} [ID: ${socket.id}]`, {
        clientType: socket.handshake?.query?.clientType,
        userAgent: socket.handshake?.headers?.["user-agent"],
    });
    if (isSimulator)
        attachExtension(socket);
    socket.on("tool_call", (data) => {
        Logger_1.Logger.warning(`[BRIDGE_MCP] tool_call from a connected socket; the MCP hands its calls directly to the extension, so it is discarded [ID: ${socket.id}]`, { toolName: data?.tool_name });
    });
    socket.on("tool_result", (data) => {
        const toolCallId = typeof data?.tool_call_id === "string" ? data.tool_call_id : "";
        if (!toolCallId) {
            Logger_1.Logger.warning(`[BRIDGE_MCP] tool_result without tool_call_id; discarded [ID: ${socket.id}]`);
            return;
        }
        if (!isPacketTracerExtension(socket)) {
            Logger_1.Logger.warning(`[BRIDGE_MCP] tool_result from a socket that is not the registered extension; ignored [ID: ${socket.id}]`, { toolCallId });
            return;
        }
        const call = takeCall(toolCallId);
        if (!call) {
            Logger_1.Logger.info("[BRIDGE_MCP] Orphaned, repeated or expired tool_result; discarded", {
                toolCallId,
            });
            return;
        }
        deliver(call, data.result);
    });
    socket.on("disconnect", (reason) => {
        Logger_1.Logger.info(`[BRIDGE_MCP] Disconnected [ID: ${socket.id}] (${reason})`);
        if (extensionSocket?.id === socket.id) {
            extensionSocket = null;
            forgetCallsFrom(socket.id, reason || "disconnection");
        }
    });
}
function attachExtension(socket) {
    if (extensionSocket && extensionSocket.connected) {
        Logger_1.Logger.warning(`[BRIDGE_MCP] An extension is already registered (${extensionSocket.id}); this connection (${socket.id}) stays as a client and its tool_result will be ignored.`);
        return;
    }
    extensionSocket = socket;
    Logger_1.Logger.info(`[BRIDGE_MCP] Packet Tracer extension registered [ID: ${socket.id}] at ${bridgeUrl()}.`);
}
async function stopBridge() {
    const socketServer = io;
    io = null;
    httpServer = null;
    effectivePort = null;
    extensionSocket = null;
    if (appliedConfig)
        appliedConfig.boundPort = null;
    if (!socketServer)
        return;
    for (const [id, call] of pendingCalls) {
        abort(call, (0, errors_1.unavailableError)(`The MCP server shut down with the call '${id}' in flight.`, "Restart the MCP server: it closed while waiting for a Packet Tracer response. The command may still have been applied."));
        pendingCalls.delete(id);
    }
    await new Promise((resolve) => {
        socketServer.close(() => resolve());
    });
    Logger_1.Logger.info("[BRIDGE_MCP] Packet Tracer bridge stopped.");
}
function getBridgeState() {
    return {
        active: io !== null && httpServer?.listening === true,
        url: bridgeUrl(),
        extensionConnected: extensionSocket !== null && extensionSocket.connected,
        extensionSocketId: extensionSocket?.id ?? null,
        pendingRequests: pendingCalls.size,
    };
}
function getExtensionSocket() {
    return extensionSocket && extensionSocket.connected ? extensionSocket : null;
}
function getAppliedBridgeConfig() {
    return appliedConfig ? { ...appliedConfig } : null;
}
function requestTool(name, input) {
    if (!bridgeEnabled) {
        throw (0, errors_1.unavailableError)("The Packet Tracer bridge is disabled on this MCP server.", "Re-enable it with connections_packet_tracer_configure(enabled=true) and restart the MCP server, " +
            "or remove the explicit MCP_BRIDGE_ENABLED=false override.");
    }
    if (!io)
        throw inactiveBridgeError();
    const extension = getExtensionSocket();
    if (!extension)
        throw missingExtensionError();
    const toolCallId = `tool-${name}-${(0, node_crypto_1.randomUUID)()}`;
    if (!registerCall(toolCallId, extension.id)) {
        throw new Error(`Call '${toolCallId}' is already in flight (duplicate id).`);
    }
    Logger_1.Logger.trace(`[BRIDGE_MCP] tool_call → ${name}`, { toolCallId });
    extension.emit("tool_call", {
        tool_call_id: toolCallId,
        tool_name: name,
        tool_input: input,
    });
    return { toolCallId };
}
function awaitToolResult(toolCallId) {
    const call = pendingCalls.get(toolCallId);
    if (!call) {
        return Promise.reject((0, errors_1.unavailableError)(`There is no call in flight with id '${toolCallId}'.`, "Either its result was already consumed, or it expired. Request the operation again; do not reuse old ids."));
    }
    if (call.readyResult) {
        const value = call.readyResult.value;
        pendingCalls.delete(toolCallId);
        return Promise.resolve(value);
    }
    if (call.wait)
        return call.wait.promise;
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    const timer = setTimeout(() => {
        pendingCalls.delete(toolCallId);
        reject(expiredCallError(toolCallId));
    }, CALL_TTL_MS);
    call.wait = { promise, resolve, reject, timer };
    return promise;
}
function forgetCall(toolCallId) {
    const call = pendingCalls.get(toolCallId);
    if (!call)
        return;
    abort(call, (0, errors_1.unavailableError)(`Waiting for call '${toolCallId}' was abandoned.`, "The command may still have been applied in Packet Tracer: verify with a read before repeating it."));
    pendingCalls.delete(toolCallId);
}
//# sourceMappingURL=PacketTracerBridgeServer.js.map