"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LabsMcpClient = void 0;
exports.resolveLabConnection = resolveLabConnection;
exports.listLabConnections = listLabConnections;
exports.testLabConnection = testLabConnection;
const node_http_1 = __importDefault(require("node:http"));
const node_https_1 = __importDefault(require("node:https"));
const node_url_1 = require("node:url");
const EnvConfig_1 = require("../../config/EnvConfig.js");
const errors_1 = require("../../core/errors.js");
const ConnectionStore_1 = require("../../connections/ConnectionStore.js");
const PROHIBITED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata"]);
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
function text(value) {
    if (typeof value !== "string")
        return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}
function num(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}
function normalizeBaseUrl(rawHost, port) {
    const raw = rawHost.trim();
    if (!raw) {
        throw (0, errors_1.configurationError)("The EVE-NG/PNetLab connection has no host.", "Save the connection with host='https://IP' (the web URL of the lab server) and try again.");
    }
    let url;
    try {
        url = new node_url_1.URL(raw.includes("://") ? raw : `http://${raw}`);
    }
    catch {
        throw (0, errors_1.validationError)(`The lab server address '${raw}' is not a valid URL.`, "Use host=https://IP, host=http://hostname:port or host=IP (http is assumed).");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw (0, errors_1.validationError)("The lab server URL must use http:// or https://.");
    }
    if (url.username || url.password) {
        throw (0, errors_1.validationError)("Do not put credentials in the URL.", "Use the connection username/password fields instead.");
    }
    if (PROHIBITED_HOSTS.has(url.hostname.toLowerCase())) {
        throw (0, errors_1.validationError)("The URL points to a cloud metadata service and is blocked.");
    }
    if (port && !url.port)
        url.port = String(port);
    let pathname = url.pathname.replace(/\/+$/, "");
    if (/\/api$/i.test(pathname))
        pathname = pathname.slice(0, -4);
    return `${url.protocol}//${url.host}${pathname}`;
}
function encodePath(path) {
    const raw = String(path ?? "").trim();
    if (!raw)
        return "";
    const segments = raw.split("/").filter(Boolean);
    for (const segment of segments) {
        let decoded = segment;
        try {
            decoded = decodeURIComponent(segment);
        }
        catch {
            decoded = segment;
        }
        if (decoded === "." || decoded === "..") {
            throw (0, errors_1.validationError)(`Invalid lab path: ${path}`);
        }
    }
    return "/" + segments.map((segment) => encodeURIComponent(segment)).join("/");
}
function joinUrl(base, path) {
    if (!path)
        return base;
    return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}
class LabHttp {
    baseUrl;
    tlsVerify;
    timeoutMs;
    cookies = new Map();
    constructor(baseUrl, tlsVerify) {
        this.baseUrl = baseUrl;
        this.tlsVerify = tlsVerify;
        this.timeoutMs = EnvConfig_1.envConfig.MCP_TOOL_TIMEOUT_MS;
    }
    get hostname() {
        return new node_url_1.URL(this.baseUrl).hostname;
    }
    clearCookies() {
        this.cookies.clear();
    }
    removeCookie(name) {
        this.cookies.delete(name);
    }
    cookieHeader() {
        return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
    }
    csrfToken() {
        const raw = this.cookies.get("XSRF-TOKEN");
        if (!raw)
            return null;
        try {
            return decodeURIComponent(raw);
        }
        catch {
            return raw;
        }
    }
    saveCookies(headers) {
        const raw = headers["set-cookie"];
        if (!raw)
            return;
        for (const entry of raw) {
            const parts = String(entry).split(";").map((part) => part.trim());
            const first = parts[0];
            if (!first)
                continue;
            const index = first.indexOf("=");
            if (index <= 0)
                continue;
            const key = first.slice(0, index).trim();
            const value = first.slice(index + 1).trim();
            if (!key)
                continue;
            if (!value)
                this.cookies.delete(key);
            else
                this.cookies.set(key, value);
        }
    }
    async request(method, path, options = {}) {
        return this.requestInternal(method, path, options, 0);
    }
    async requestInternal(method, path, options, redirects) {
        const url = new node_url_1.URL(joinUrl(this.baseUrl, path));
        const secure = url.protocol === "https:";
        const timeoutMs = Math.max(1_000, Number(options.timeoutMs) || this.timeoutMs);
        const headers = {
            Accept: "application/json",
            "User-Agent": "PacketToolsMCP-Labs/1.0",
            ...(options.headers ?? {}),
        };
        let body = null;
        if (options.json !== undefined) {
            body = Buffer.from(JSON.stringify(options.json), "utf8");
            headers["Content-Type"] = "application/json";
            headers["Content-Length"] = String(body.length);
        }
        const cookie = this.cookieHeader();
        if (cookie)
            headers.Cookie = cookie;
        const response = await new Promise((resolve, reject) => {
            const transport = secure ? node_https_1.default : node_http_1.default;
            const request = transport.request({
                protocol: url.protocol,
                hostname: url.hostname,
                port: url.port || (secure ? 443 : 80),
                path: `${url.pathname}${url.search}`,
                method: method.toUpperCase(),
                headers,
                ...(secure ? { rejectUnauthorized: this.tlsVerify } : {}),
            }, (incoming) => {
                const chunks = [];
                let total = 0;
                incoming.on("data", (chunk) => {
                    total += chunk.length;
                    if (total > MAX_BODY_BYTES) {
                        incoming.destroy();
                        reject(new errors_1.McpToolError("OPERATION_FAILED", "The lab server response is too large."));
                        return;
                    }
                    chunks.push(chunk);
                });
                incoming.on("end", () => {
                    this.saveCookies(incoming.headers);
                    resolve({
                        status: Number(incoming.statusCode ?? 0),
                        text: Buffer.concat(chunks).toString("utf8"),
                        headers: incoming.headers,
                    });
                });
                incoming.on("error", (error) => reject((0, errors_1.unavailableError)(error.message, "Check the lab server connection.")));
            });
            request.setTimeout(timeoutMs, () => {
                request.destroy(new Error(`The lab server did not respond within ${timeoutMs} ms.`));
            });
            request.on("error", (error) => {
                if (error instanceof errors_1.McpToolError) {
                    reject(error);
                    return;
                }
                const message = String(error.code ?? error.message);
                if (/CERT|SELF_SIGNED|TLS|certificate/i.test(message)) {
                    reject((0, errors_1.unavailableError)(`TLS error talking to the lab server: ${message}`, "If the lab server uses a self-signed certificate you trust, save the connection with insecureTls=true."));
                    return;
                }
                if (/timeout|ETIMEDOUT/i.test(message)) {
                    reject(new errors_1.McpToolError("TIMEOUT", `The lab server did not respond in time: ${message}`));
                    return;
                }
                reject((0, errors_1.unavailableError)(`Could not reach the lab server: ${message}`, "Check the host/port and that the lab server is running."));
            });
            if (body)
                request.write(body);
            request.end();
        });
        if (options.followRedirects !== false &&
            REDIRECT_STATUS.has(response.status) &&
            response.headers.location &&
            redirects < MAX_REDIRECTS) {
            const next = new node_url_1.URL(String(response.headers.location), url);
            if (next.origin !== url.origin) {
                throw new errors_1.McpToolError("OPERATION_FAILED", "The lab server redirected to another origin; external redirects are not followed.");
            }
            return this.requestInternal(method, `${next.pathname}${next.search}`, options, redirects + 1);
        }
        let json = null;
        if (response.text.trim()) {
            try {
                json = JSON.parse(response.text);
            }
            catch {
                json = null;
            }
        }
        return { status: response.status, text: response.text, json, headers: response.headers };
    }
}
function responseMessage(response) {
    const body = response.json;
    if (body && typeof body === "object") {
        const message = body.message ?? body.error ?? body.msg;
        if (typeof message === "string" && message.trim())
            return message.trim();
    }
    return String(response.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || `HTTP ${response.status}`;
}
function responseCode(response) {
    const body = response.json;
    const code = Number(body?.code);
    return Number.isFinite(code) && code > 0 ? code : response.status;
}
function responseOk(response) {
    const body = response.json;
    const status = String(body?.status ?? "").toLowerCase();
    if (response.status < 200 || response.status >= 400)
        return false;
    if (status === "fail" || status === "error" || status === "unauthorized")
        return false;
    const code = Number(body?.code);
    if (Number.isFinite(code) && code >= 400)
        return false;
    if (body && body.success === false)
        return false;
    return true;
}
function responseData(response) {
    const body = response.json;
    if (body && typeof body === "object" && "data" in body)
        return body.data;
    return (body ?? response.text);
}
const SESSION_COOKIE = /session|phpsessid/i;
function cookieName(raw) {
    const first = String(raw ?? "").split(";")[0] ?? "";
    const index = first.indexOf("=");
    return index > 0 ? first.slice(0, index).trim() : "";
}
function hasSessionCookie(response) {
    const cookies = response.headers["set-cookie"] ?? [];
    return cookies.some((entry) => SESSION_COOKIE.test(cookieName(entry)));
}
function redirectsToLogin(response) {
    const location = String(response.headers.location ?? "");
    return location.length > 0 && /login/i.test(location);
}
function objectEntries(value) {
    if (Array.isArray(value)) {
        return value
            .filter((item) => item && typeof item === "object")
            .map((item, index) => {
            const record = item;
            return [String(record.id ?? index + 1), record];
        });
    }
    if (value && typeof value === "object") {
        return Object.entries(value)
            .filter(([, item]) => item && typeof item === "object")
            .map(([key, item]) => [key, item]);
    }
    return [];
}
function objectList(value) {
    if (Array.isArray(value)) {
        return value.filter((item) => item && typeof item === "object");
    }
    return objectEntries(value).map(([, item]) => item);
}
function unixDate(value) {
    const parsed = num(value);
    if (!parsed || parsed <= 0)
        return null;
    const millis = parsed > 10_000_000_000 ? parsed : parsed * 1000;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function statusText(code) {
    if (code === 0)
        return "stopped";
    if (code === 1)
        return "building";
    if (code === 2)
        return "running";
    return "unknown";
}
function nodeStatus(value) {
    if (typeof value === "string") {
        const lower = value.toLowerCase();
        if (lower === "running" || lower === "started")
            return 2;
        if (lower === "starting" || lower === "building")
            return 1;
        if (lower === "stopped" || lower === "stopped.")
            return 0;
    }
    return num(value) ?? -1;
}
function consoleProtocol(node) {
    const raw = `${text(node.console) ?? ""} ${text(node.url) ?? ""}`.toLowerCase();
    if (raw.includes("vnc"))
        return "VNC";
    if (raw.includes("rdp"))
        return "RDP";
    if (raw.includes("ssh"))
        return "SSH";
    if (raw.includes("telnet") || raw.startsWith("telnet:"))
        return "TELNET";
    return "UNKNOWN";
}
function consolePort(node) {
    const direct = num(node.port) ?? num(node.console_port) ?? num(node.consolePort);
    if (direct)
        return direct;
    const raw = text(node.url) ?? text(node.console_url);
    if (!raw)
        return null;
    try {
        const parsed = Number(new node_url_1.URL(raw).port);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
    catch {
        return null;
    }
}
function isLoopback(host) {
    if (!host)
        return true;
    const lower = host.toLowerCase().replace(/^\[|\]$/g, "");
    return ["localhost", "127.0.0.1", "0.0.0.0", "::1", "::"].includes(lower);
}
function mapNode(key, node, serverHost) {
    const explicitHost = text(node.console_host) ?? text(node.host);
    const host = explicitHost && !isLoopback(explicitHost) ? explicitHost : serverHost;
    const port = consolePort(node);
    const protocol = consoleProtocol(node);
    const interfaces = [];
    for (const [index, value] of objectEntries(node.ethernets ?? node.interfaces)) {
        interfaces.push({ name: text(value.name) ?? `if${index}`, networkId: num(value.network_id) });
    }
    const code = nodeStatus(node.status);
    return {
        id: text(node.id) ?? key,
        name: text(node.name) ?? `node-${key}`,
        type: text(node.type) ?? "unknown",
        template: text(node.template),
        image: text(node.image),
        status: code,
        statusText: statusText(code),
        console: port && protocol !== "UNKNOWN"
            ? { protocol, host, port }
            : null,
        interfaces,
    };
}
function normalizeLabPath(path) {
    let value = String(path ?? "").trim();
    if (!value)
        throw (0, errors_1.validationError)("The lab path is required.", "Use labs_list to get the real lab paths.");
    if (!value.startsWith("/"))
        value = `/${value}`;
    if (!value.toLowerCase().endsWith(".unl"))
        value += ".unl";
    return value;
}
function labNameFromFile(file) {
    return String(file ?? "").trim().replace(/\.unl$/i, "") || "lab";
}
async function resolveLabConnection(providerId, provider) {
    if (providerId?.trim()) {
        const row = await (0, ConnectionStore_1.getConnectionById)(providerId.trim());
        if (!row) {
            throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection with id '${providerId}'.`, {
                suggestion: "Call labs_list_servers or connections_list to see the saved lab servers.",
            });
        }
        return connectionFromRow(row);
    }
    if (provider) {
        const row = await (0, ConnectionStore_1.findDefaultConnection)("SIMULATION", provider);
        if (row)
            return connectionFromRow(row);
        throw (0, errors_1.configurationError)(`There is no ${provider} server configured in the MCP.`, `Save one with connections_save (name='eve-lab', protocol=SIMULATION, typeDevice=${provider}, host='https://IP', username=..., password=...) and try again.`);
    }
    for (const candidate of ["EVE_NG", "PNETLAB"]) {
        const row = await (0, ConnectionStore_1.findDefaultConnection)("SIMULATION", candidate);
        if (row)
            return connectionFromRow(row);
    }
    throw (0, errors_1.configurationError)("There is no EVE-NG or PNetLab server configured in the MCP.", "Save one with connections_save (protocol=SIMULATION, typeDevice=EVE_NG or PNETLAB, host='https://IP', username, password) and try again.");
}
function connectionFromRow(row) {
    if (row.protocol !== "SIMULATION" || (row.typeDevice !== "EVE_NG" && row.typeDevice !== "PNETLAB")) {
        throw (0, errors_1.validationError)(`The connection '${row.name}' is not an EVE-NG/PNetLab server (it is ${row.typeDevice}/${row.protocol}).`, "Use an EVE_NG or PNETLAB SIMULATION connection, or call labs_list_servers to see the configured ones.");
    }
    const provider = row.typeDevice;
    return {
        id: row.id,
        name: row.name,
        provider,
        baseUrl: normalizeBaseUrl(row.host ?? "", row.port),
        username: row.username ?? null,
        password: row.password ?? null,
        tlsVerify: !row.insecureTls,
    };
}
async function listLabConnections() {
    const rows = await (0, ConnectionStore_1.listConnections)({ protocol: "SIMULATION" });
    return rows
        .filter((row) => row.typeDevice === "EVE_NG" || row.typeDevice === "PNETLAB")
        .map((row) => ({
        id: row.id,
        name: row.name,
        provider: row.typeDevice,
        baseUrl: (() => {
            try {
                return normalizeBaseUrl(row.host ?? "", row.port);
            }
            catch {
                return row.host ?? "";
            }
        })(),
        username: row.username,
        password: null,
        tlsVerify: !row.insecureTls,
    }));
}
async function testLabConnection(connection) {
    const client = new LabsMcpClient(connection);
    const start = Date.now();
    try {
        await client.login();
        if (connection.provider === "PNETLAB" && client.mode === "session") {
            const response = await client.sessionRequest("GET", "/api/auth");
            const data = (responseData(response) ?? {});
            return {
                ok: true,
                provider: connection.provider,
                mode: "session",
                latencyMs: Date.now() - start,
                version: text(data.version),
                message: "PNetLab session API reachable.",
            };
        }
        const response = await client.apiRequest("GET", "/api/status");
        const data = (responseData(response) ?? {});
        return {
            ok: true,
            provider: connection.provider,
            mode: client.mode ?? "classic",
            latencyMs: Date.now() - start,
            version: text(data.version),
            message: `${connection.provider} API reachable.`,
        };
    }
    catch (error) {
        return {
            ok: false,
            provider: connection.provider,
            mode: client.mode ?? "unknown",
            latencyMs: Date.now() - start,
            version: null,
            message: error instanceof Error ? error.message : String(error),
        };
    }
}
class LabsMcpClient {
    connection;
    http;
    mode = null;
    currentLab = null;
    constructor(connection) {
        this.connection = connection;
        this.http = new LabHttp(connection.baseUrl, connection.tlsVerify);
    }
    get serverHost() {
        return this.http.hostname;
    }
    async login() {
        let sessionError = null;
        if (this.connection.provider === "PNETLAB") {
            try {
                await this.pnetLoginSession();
                this.mode = "session";
                return;
            }
            catch (error) {
                sessionError = error;
                this.mode = null;
                this.http.clearCookies();
            }
        }
        try {
            await this.eveLogin();
        }
        catch (error) {
            if (sessionError instanceof errors_1.McpToolError &&
                (sessionError.suggestion || /captcha/i.test(sessionError.message))) {
                throw new errors_1.McpToolError(sessionError.code, sessionError.message, {
                    suggestion: sessionError.suggestion,
                    detail: {
                        ...sessionError.detail,
                        classic: error instanceof Error ? error.message : String(error),
                    },
                });
            }
            throw error;
        }
        this.mode = "classic";
    }
    async eveLogin() {
        if (!this.connection.username || !this.connection.password) {
            throw (0, errors_1.configurationError)(`${this.connection.provider} needs a username and password in the saved connection.`, "Update the connection with connections_save and the API username/password.");
        }
        const response = await this.http.request("POST", "/api/auth/login", {
            json: {
                username: this.connection.username,
                password: this.connection.password,
                html5: "0",
            },
            followRedirects: false,
        });
        if (!responseOk(response)) {
            throw new errors_1.McpToolError("UNAVAILABLE", `Login failed: ${responseMessage(response)}`, {
                suggestion: "Check the lab server username and password in the connection profile.",
            });
        }
    }
    async pnetLoginSession() {
        if (!this.connection.username || !this.connection.password) {
            throw (0, errors_1.configurationError)("PNetLab needs a username and password in the saved connection.", "Update the connection with connections_save and the local PNetLab account.");
        }
        this.http.removeCookie("XSRF-TOKEN");
        try {
            await this.http.request("GET", "/store/public/auth/login/offline", {
                headers: { Accept: "text/html,application/xhtml+xml" },
                timeoutMs: 8_000,
            });
        }
        catch {
        }
        const csrf = this.http.csrfToken();
        const headers = { "X-Requested-With": "XMLHttpRequest" };
        if (csrf)
            headers["X-XSRF-TOKEN"] = csrf;
        const response = await this.http.request("POST", "/store/public/auth/login/login", {
            json: {
                username: this.connection.username,
                password: this.connection.password,
                html: "1",
                captcha: "",
            },
            headers,
            followRedirects: false,
        });
        const body = (response.json ?? {});
        const status = String(body.status ?? "").toLowerCase();
        const code = Number(body.code);
        const sessionCookie = hasSessionCookie(response);
        const ok = body.result === true ||
            body.success === true ||
            body.status === true ||
            status === "success" ||
            status === "ok" ||
            code === 200 ||
            (response.status >= 300 && response.status < 400 && sessionCookie && !redirectsToLogin(response)) ||
            (response.status === 200 && sessionCookie && body.error !== true && status !== "fail");
        if (!ok || !sessionCookie) {
            const captcha = /captcha/i.test(response.text);
            const detalle = responseMessage(response).replace(/[\s.:]+$/u, "");
            throw new errors_1.McpToolError("UNAVAILABLE", `No se pudo iniciar sesión en PNetLab: ${detalle}${captcha
                ? ". Este PNetLab tiene el CAPTCHA activo y el login por API no puede resolverlo."
                : ""}`, captcha
                ? {
                    suggestion: "Desactiva el Captcha en la interfaz de PNetLab (Mode → Captcha) para que el login por API funcione.",
                }
                : {});
        }
        this.currentLab = null;
    }
    async ensureLogin() {
        if (!this.mode)
            await this.login();
    }
    async apiRequest(method, path, options = {}) {
        await this.ensureLogin();
        let response = await this.http.request(method, path, { json: options.json });
        const expired = response.status === 401 ||
            response.status === 412 ||
            /(90001|session.*(expired|timeout)|not logged|unauthorized)/i.test(response.text);
        if (expired && options.retry !== false) {
            this.http.clearCookies();
            this.mode = null;
            this.currentLab = null;
            await this.login();
            response = await this.http.request(method, path, { json: options.json });
        }
        if (!responseOk(response)) {
            const code = responseCode(response);
            if (response.status === 401 || code === 401 || code === 90001) {
                throw new errors_1.McpToolError("UNAVAILABLE", `Lab session expired: ${responseMessage(response)}`);
            }
            if (response.status === 404 || code === 404) {
                throw new errors_1.McpToolError("NOT_FOUND", responseMessage(response));
            }
            throw new errors_1.McpToolError("OPERATION_FAILED", responseMessage(response));
        }
        return response;
    }
    async sessionRequest(method, path, options = {}) {
        if (this.mode !== "session") {
            throw (0, errors_1.configurationError)("This operation needs the PNetLab session API, but the connection uses the classic API.", "Use PNetLab 5.x/6.x (it exposes /api/labs/session) or perform the action in the server web UI.");
        }
        return this.apiRequest(method, path, options);
    }
    async openLab(path) {
        const normalized = normalizeLabPath(path);
        if (this.currentLab === normalized)
            return;
        const candidates = [normalized, normalized.replace(/^\/+/, "")];
        let last = "";
        for (const candidate of candidates) {
            const response = await this.http.request("POST", "/api/labs/session/factory/create", {
                json: { path: candidate },
            });
            if (responseOk(response)) {
                this.currentLab = normalized;
                return;
            }
            last = responseMessage(response);
        }
        throw new errors_1.McpToolError("OPERATION_FAILED", `Could not open the lab '${normalized}': ${last}`);
    }
    async ensureLab(path) {
        await this.ensureLogin();
        const normalized = normalizeLabPath(path);
        if (this.mode === "session")
            await this.openLab(normalized);
        return normalized;
    }
    async listLabs() {
        await this.ensureLogin();
        const labs = new Map();
        const visited = new Set();
        let root = "/";
        if (this.mode === "classic") {
            try {
                const auth = await this.apiRequest("GET", "/api/auth");
                const data = (responseData(auth) ?? {});
                if (text(data.folder) && text(data.folder) !== "/")
                    root = text(data.folder);
            }
            catch {
                root = "/";
            }
        }
        const walk = async (folder, depth) => {
            if (depth > 6 || labs.size > 1000)
                return;
            const key = folder || "/";
            if (visited.has(key))
                return;
            visited.add(key);
            const candidates = this.mode === "session"
                ? key === "/"
                    ? ["/api/folders", "/api/folders/"]
                    : [`/api/folders/${encodePath(key).replace(/^\/+/, "")}`]
                : key === "/"
                    ? ["/api/folders/", "/api/folders"]
                    : [`/api/folders${encodePath(key)}`];
            let response = null;
            for (const candidate of candidates) {
                try {
                    response = await this.apiRequest("GET", candidate);
                    break;
                }
                catch (error) {
                    if (depth === 0 && candidate === candidates[candidates.length - 1])
                        throw error;
                }
            }
            if (!response)
                return;
            const data = (responseData(response) ?? {});
            const files = objectList(data.labs ?? data.Labs);
            const folders = objectList(data.folders ?? data.Folders);
            for (const file of files) {
                const path = text(file.path) ?? `${key.replace(/\/+$/, "")}/${text(file.file) ?? text(file.filename) ?? ""}`;
                if (!path || path === "/" || labs.has(path))
                    continue;
                labs.set(path, {
                    path,
                    name: text(file.name) ?? labNameFromFile(file.file ?? file.filename ?? path),
                    description: text(file.description),
                    modified: unixDate(file.mtime ?? file.modified),
                });
            }
            for (const child of folders) {
                const name = text(child.name) ?? text(child.path);
                if (!name || name === ".." || name === ".")
                    continue;
                const childPath = text(child.path) ?? `${key.replace(/\/+$/, "")}/${name}`;
                if (!childPath || childPath === key)
                    continue;
                await walk(childPath, depth + 1);
            }
        };
        await walk(root, 0);
        return [...labs.values()].sort((a, b) => a.name.localeCompare(b.name));
    }
    async topology(path) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "classic") {
            const labResponse = await this.apiRequest("GET", `/api/labs${encodePath(normalized)}`);
            const nodesResponse = await this.apiRequest("GET", `/api/labs${encodePath(normalized)}/nodes`);
            return {
                info: (responseData(labResponse) ?? {}),
                nodes: objectEntries(responseData(nodesResponse)).map(([, node]) => node),
            };
        }
        const response = await this.sessionRequest("GET", "/api/labs/session/topology");
        const data = (responseData(response) ?? {});
        return {
            info: (data.labinfo ?? data.lab ?? {}),
            nodes: objectEntries(data.nodes).map(([, node]) => node),
        };
    }
    async getLab(path) {
        const normalized = normalizeLabPath(path);
        const topo = await this.topology(normalized);
        const nodes = topo.nodes.map((node, index) => mapNode(String(node.id ?? index + 1), node, this.serverHost));
        return {
            path: normalized,
            name: text(topo.info.name) ?? labNameFromFile(topo.info.filename ?? normalized),
            description: text(topo.info.description),
            modified: null,
            provider: this.connection.provider,
            nodes,
            runningNodes: nodes.filter((node) => node.statusText === "running").length,
        };
    }
    async listNodes(path) {
        const detail = await this.getLab(path);
        return detail.nodes;
    }
    async nodeAction(path, nodeId, action) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "classic") {
            const suffix = `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(nodeId)}/${action}`;
            try {
                await this.apiRequest("GET", suffix);
                return;
            }
            catch (error) {
                if (!(error instanceof errors_1.McpToolError) || error.code !== "NOT_FOUND")
                    throw error;
            }
            await this.apiRequest("POST", suffix, { json: {} });
            return;
        }
        if (action === "restart") {
            await this.nodeAction(normalized, nodeId, "stop");
            await this.nodeAction(normalized, nodeId, "start");
            return;
        }
        const id = /^\d+$/.test(nodeId) ? Number(nodeId) : nodeId;
        await this.sessionRequest("POST", `/api/labs/session/nodes/${action}`, { json: { id } });
    }
    async waitNodeState(path, nodeId, expected, timeoutMs = 20_000) {
        const deadline = Date.now() + timeoutMs;
        let last = null;
        while (Date.now() < deadline) {
            const nodes = await this.listNodes(path);
            last = nodes.find((node) => node.id === nodeId) ?? null;
            if (last?.statusText === expected)
                return last;
            await new Promise((resolve) => setTimeout(resolve, 700));
        }
        return last;
    }
    async createLab(name, folder = "/", description = "") {
        await this.ensureLogin();
        const normalizedFolder = `/${folder.replace(/^\/+|\/+$/g, "")}`.replace(/^\/$/, "/");
        const path = normalizeLabPath(`${normalizedFolder.replace(/\/+$/, "")}/${name}`);
        if (this.mode === "session") {
            const response = await this.sessionRequest("POST", "/api/labs/session/factory/create", {
                json: { path, name, version: "1", author: this.connection.username ?? "", description, body: "" },
            });
            void response;
            this.currentLab = path;
        }
        else {
            await this.apiRequest("POST", "/api/labs", {
                json: {
                    path: normalizedFolder,
                    name,
                    version: "1",
                    author: this.connection.username ?? "",
                    description,
                    body: "",
                },
            });
        }
        return { path, name, description: description || null, modified: new Date().toISOString() };
    }
    async deleteLab(path) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "session") {
            const info = await this.sessionRequest("GET", "/api/auth");
            const data = (responseData(info) ?? {});
            const labSession = data.lab;
            if (labSession !== null && labSession !== undefined && String(labSession).trim() !== "") {
                await this.sessionRequest("POST", "/api/labs/session/factory/destroy", {
                    json: { lab_session: labSession },
                });
            }
            this.currentLab = null;
            const removed = await this.http.request("DELETE", "/api/labs", { json: { path: normalized } });
            if (responseOk(removed))
                return;
            const legacy = await this.http.request("DELETE", `/api/labs${encodePath(normalized)}`);
            if (responseOk(legacy))
                return;
            throw new errors_1.McpToolError("OPERATION_FAILED", `PNetLab could not delete '${normalized}': ${responseMessage(removed)}`);
        }
        await this.apiRequest("DELETE", `/api/labs${encodePath(normalized)}`);
    }
    async console(path, nodeId) {
        const nodes = await this.listNodes(path);
        const node = nodes.find((item) => item.id === nodeId);
        if (!node)
            throw new errors_1.McpToolError("NOT_FOUND", `There is no node '${nodeId}' in the lab.`);
        if (node.statusText !== "running") {
            throw new errors_1.McpToolError("OPERATION_FAILED", `The node '${node.name}' is ${node.statusText}; start it before opening its console.`);
        }
        if (!node.console?.port || (node.console.protocol !== "TELNET" && node.console.protocol !== "SSH")) {
            throw (0, errors_1.configurationError)(`The node '${node.name}' has no Telnet/SSH console (${node.console?.protocol ?? "none"}).`, "Open VNC/HTML5 consoles from the EVE-NG/PNetLab web UI; only Telnet/SSH is integrated in this MCP.");
        }
        return { protocol: node.console.protocol, host: node.console.host, port: node.console.port };
    }
    async getNodeConfig(path, nodeId) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "session") {
            const response = await this.sessionRequest("GET", `/api/labs/session/configs?id=${encodeURIComponent(nodeId)}`);
            const data = responseData(response);
            if (typeof data === "string")
                return data;
            if (data && typeof data === "object") {
                const record = data;
                const content = record.data ?? record.config ?? record.content;
                if (typeof content === "string")
                    return content;
                return JSON.stringify(data, null, 2);
            }
            return "";
        }
        const candidates = [
            `/api/labs${encodePath(normalized)}/configs/${encodeURIComponent(nodeId)}`,
            `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(nodeId)}/config`,
        ];
        for (const candidate of candidates) {
            try {
                const response = await this.apiRequest("GET", candidate);
                const data = responseData(response);
                if (typeof data === "string")
                    return data;
                if (data && typeof data === "object") {
                    const record = data;
                    const content = record.data ?? record.config ?? record.content;
                    if (typeof content === "string")
                        return content;
                }
                return response.text;
            }
            catch {
                continue;
            }
        }
        throw new errors_1.McpToolError("OPERATION_FAILED", "Could not read the node startup configuration.");
    }
    async pushNodeConfig(path, nodeId, config) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "session") {
            await this.sessionRequest("POST", "/api/labs/session/configs/edit", {
                json: { id: /^\d+$/.test(nodeId) ? Number(nodeId) : nodeId, data: config },
            });
            return;
        }
        const candidates = [
            `/api/labs${encodePath(normalized)}/configs/${encodeURIComponent(nodeId)}`,
            `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(nodeId)}/config`,
        ];
        for (const candidate of candidates) {
            try {
                await this.apiRequest("POST", candidate, { json: { id: nodeId, data: config } });
                return;
            }
            catch {
                continue;
            }
        }
        throw new errors_1.McpToolError("OPERATION_FAILED", "Could not save the node startup configuration.");
    }
    async exportNodeConfig(path, nodeId) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "session") {
            await this.sessionRequest("POST", "/api/labs/session/nodes/export", {
                json: { id: /^\d+$/.test(nodeId) ? Number(nodeId) : nodeId },
            });
            return;
        }
        await this.apiRequest("GET", `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(nodeId)}/export`);
    }
    async listSnapshots(path, nodeId) {
        if (this.mode !== "session")
            return [];
        const normalized = await this.ensureLab(path);
        void normalized;
        const candidates = [
            "/api/labs/session/snapshots",
            "/api/labs/session/nodes/snapshots",
            "/api/labs/session/node/snapshots",
            "/api/labs/session/snapshot",
            "/api/labs/session/nodes/snapshot",
        ];
        for (const candidate of candidates) {
            try {
                const response = await this.sessionRequest("GET", candidate);
                const data = responseData(response);
                const rows = Array.isArray(data)
                    ? data
                    : data && typeof data === "object"
                        ? objectList(data.snapshots ??
                            data.items ??
                            data)
                        : [];
                return rows
                    .map((row, index) => {
                    const id = text(row.id) ?? text(row.snapshot_id) ?? text(row.name) ?? String(index + 1);
                    const node = text(row.node_id) ?? text(row.nodeId) ?? nodeId ?? null;
                    return {
                        id,
                        name: text(row.name) ?? id,
                        nodeId: node,
                        sizeBytes: text(row.size) ?? text(row.size_bytes),
                        createdAt: unixDate(row.created_at ?? row.createdAt ?? row.date),
                    };
                })
                    .filter((row) => !nodeId || !row.nodeId || String(row.nodeId) === String(nodeId));
            }
            catch {
                continue;
            }
        }
        return [];
    }
    async createSnapshot(path, nodeId, name) {
        if (this.mode !== "session") {
            throw new errors_1.McpToolError("OPERATION_FAILED", "EVE-NG does not expose node snapshots over its REST API.");
        }
        await this.ensureLab(path);
        const candidates = [
            "/api/labs/session/snapshots",
            "/api/labs/session/nodes/snapshots",
            "/api/labs/session/nodes/snapshot",
        ];
        let last = "";
        for (const candidate of candidates) {
            try {
                const response = await this.sessionRequest("POST", candidate, {
                    json: {
                        id: nodeId && /^\d+$/.test(nodeId) ? Number(nodeId) : nodeId ?? undefined,
                        node_id: nodeId ?? undefined,
                        name,
                    },
                });
                void response;
                return { id: name, name, nodeId, sizeBytes: null, createdAt: new Date().toISOString() };
            }
            catch (error) {
                last = error instanceof Error ? error.message : String(error);
            }
        }
        throw new errors_1.McpToolError("OPERATION_FAILED", `PNetLab did not accept the snapshot creation: ${last}`);
    }
    async restoreSnapshot(path, snapshotId, nodeId) {
        if (this.mode !== "session") {
            throw new errors_1.McpToolError("OPERATION_FAILED", "EVE-NG does not expose node snapshots over its REST API.");
        }
        await this.ensureLab(path);
        const candidates = [
            "/api/labs/session/snapshots/restore",
            "/api/labs/session/nodes/snapshot/restore",
            "/api/labs/session/nodes/snapshots/restore",
        ];
        let last = "";
        for (const candidate of candidates) {
            try {
                await this.sessionRequest("POST", candidate, { json: { id: snapshotId, node_id: nodeId ?? undefined } });
                return;
            }
            catch (error) {
                last = error instanceof Error ? error.message : String(error);
            }
        }
        throw new errors_1.McpToolError("OPERATION_FAILED", `PNetLab did not accept the snapshot restore: ${last}`);
    }
    async deleteSnapshot(path, snapshotId) {
        if (this.mode !== "session") {
            throw new errors_1.McpToolError("OPERATION_FAILED", "EVE-NG does not expose node snapshots over its REST API.");
        }
        await this.ensureLab(path);
        const attempts = [
            () => this.sessionRequest("DELETE", `/api/labs/session/snapshots/${encodeURIComponent(snapshotId)}`),
            () => this.sessionRequest("POST", "/api/labs/session/snapshots/delete", { json: { id: snapshotId } }),
            () => this.sessionRequest("POST", "/api/labs/session/nodes/snapshot/delete", { json: { id: snapshotId } }),
        ];
        let last = "";
        for (const attempt of attempts) {
            try {
                await attempt();
                return;
            }
            catch (error) {
                last = error instanceof Error ? error.message : String(error);
            }
        }
        throw new errors_1.McpToolError("OPERATION_FAILED", `PNetLab did not accept the snapshot deletion: ${last}`);
    }
    async listBootConfigs(path) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "session") {
            const candidates = [
                "/api/labs/session/configs/list",
                "/api/labs/session/configs",
                "/api/labs/session/boot/configs",
            ];
            for (const candidate of candidates) {
                try {
                    const response = await this.sessionRequest("GET", candidate);
                    const data = responseData(response);
                    const rows = Array.isArray(data)
                        ? data
                        : data && typeof data === "object"
                            ? objectList(data.configs ??
                                data.configsets ??
                                data)
                            : [];
                    const configs = [];
                    for (const [index, row] of rows.entries()) {
                        const id = text(row.id) ?? text(row.cfsid) ?? text(row.name);
                        if (!id)
                            continue;
                        const name = text(row.name) ?? id;
                        configs.push({
                            id,
                            name,
                            isDefault: Boolean(row.default ?? row.isDefault ?? row.is_default) || name.toLowerCase() === "default",
                        });
                        void index;
                    }
                    if (configs.length > 0)
                        return configs;
                }
                catch {
                    continue;
                }
            }
            return [];
        }
        const response = await this.apiRequest("GET", `/api/labs${encodePath(normalized)}/configs`);
        const data = responseData(response);
        const rows = Array.isArray(data)
            ? data
            : data && typeof data === "object"
                ? objectList(data.configs ??
                    data.configsets ??
                    data)
                : [];
        const configs = [];
        for (const row of rows) {
            const id = text(row.id) ?? text(row.cfsid) ?? text(row.name);
            if (!id)
                continue;
            const name = text(row.name) ?? id;
            configs.push({
                id,
                name,
                isDefault: Boolean(row.default ?? row.isDefault ?? row.is_default) || name.toLowerCase() === "default",
            });
        }
        return configs;
    }
    async selectBootConfig(path, configId) {
        const normalized = await this.ensureLab(path);
        if (this.mode === "session") {
            const candidates = [
                "/api/labs/session/configs/select",
                "/api/labs/session/boot/config",
                "/api/labs/session/configs",
            ];
            let last = "";
            for (const candidate of candidates) {
                try {
                    await this.sessionRequest("POST", candidate, { json: { id: configId, cfsid: configId } });
                    return;
                }
                catch (error) {
                    last = error instanceof Error ? error.message : String(error);
                }
            }
            throw new errors_1.McpToolError("OPERATION_FAILED", `PNetLab did not accept the boot config selection: ${last}`);
        }
        await this.apiRequest("POST", `/api/labs${encodePath(normalized)}/configs`, { json: { cfsid: configId } });
    }
}
exports.LabsMcpClient = LabsMcpClient;
//# sourceMappingURL=LabsMcpClient.js.map