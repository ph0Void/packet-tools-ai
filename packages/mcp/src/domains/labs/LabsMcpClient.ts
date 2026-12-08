import http from "node:http";
import https from "node:https";
import { URL } from "node:url";
import { envConfig } from "@/config/EnvConfig";
import {
  configurationError,
  McpToolError,
  unavailableError,
  validationError,
} from "@/core/errors";
import {
  findDefaultConnection,
  getConnectionById,
  listConnections,
} from "@/connections/ConnectionStore";
import type { ConnectionRecord } from "@/connections/ConnectionStore";

export type LabProvider = "EVE_NG" | "PNETLAB";

export interface LabConnection {
  id: string | null;
  name: string;
  provider: LabProvider;
  baseUrl: string;
  username: string | null;
  password: string | null;
  tlsVerify: boolean;
}

export interface LabSummary {
  path: string;
  name: string;
  description: string | null;
  modified: string | null;
}

export interface LabNode {
  id: string;
  name: string;
  type: string;
  template: string | null;
  image: string | null;
  status: number;
  statusText: "stopped" | "building" | "running" | "unknown";
  console: { protocol: string; host: string; port: number | null } | null;
  interfaces: Array<{ name: string; networkId: number | null }>;
}

export interface LabDetail extends LabSummary {
  provider: LabProvider;
  nodes: LabNode[];
  runningNodes: number;
}

export interface LabSnapshot {
  id: string;
  name: string;
  nodeId: string | null;
  sizeBytes: string | null;
  createdAt: string | null;
}

export interface LabBootConfig {
  id: string;
  name: string;
  isDefault: boolean;
}

const PROHIBITED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata"]);
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function num(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeBaseUrl(rawHost: string, port?: number | null): string {
  const raw = rawHost.trim();
  if (!raw) {
    throw configurationError(
      "The EVE-NG/PNetLab connection has no host.",
      "Save the connection with host='https://IP' (the web URL of the lab server) and try again.",
    );
  }
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `http://${raw}`);
  } catch {
    throw validationError(
      `The lab server address '${raw}' is not a valid URL.`,
      "Use host=https://IP, host=http://hostname:port or host=IP (http is assumed).",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw validationError("The lab server URL must use http:// or https://.");
  }
  if (url.username || url.password) {
    throw validationError(
      "Do not put credentials in the URL.",
      "Use the connection username/password fields instead.",
    );
  }
  if (PROHIBITED_HOSTS.has(url.hostname.toLowerCase())) {
    throw validationError("The URL points to a cloud metadata service and is blocked.");
  }
  if (port && !url.port) url.port = String(port);
  let pathname = url.pathname.replace(/\/+$/, "");
  if (/\/api$/i.test(pathname)) pathname = pathname.slice(0, -4);
  return `${url.protocol}//${url.host}${pathname}`;
}

function encodePath(path: string): string {
  const raw = String(path ?? "").trim();
  if (!raw) return "";
  const segments = raw.split("/").filter(Boolean);
  for (const segment of segments) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      decoded = segment;
    }
    if (decoded === "." || decoded === "..") {
      throw validationError(`Invalid lab path: ${path}`);
    }
  }
  return "/" + segments.map((segment) => encodeURIComponent(segment)).join("/");
}

function joinUrl(base: string, path: string): string {
  if (!path) return base;
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}

interface RawResponse {
  status: number;
  text: string;
  json: unknown;
  headers: http.IncomingHttpHeaders;
}

class LabHttp {
  readonly baseUrl: string;
  readonly tlsVerify: boolean;
  private readonly timeoutMs: number;
  private readonly cookies = new Map<string, string>();

  constructor(baseUrl: string, tlsVerify: boolean) {
    this.baseUrl = baseUrl;
    this.tlsVerify = tlsVerify;
    this.timeoutMs = envConfig.MCP_TOOL_TIMEOUT_MS;
  }

  get hostname(): string {
    return new URL(this.baseUrl).hostname;
  }

  clearCookies(): void {
    this.cookies.clear();
  }

  removeCookie(name: string): void {
    this.cookies.delete(name);
  }

  private cookieHeader(): string {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }

  csrfToken(): string | null {
    const raw = this.cookies.get("XSRF-TOKEN");
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  private saveCookies(headers: http.IncomingHttpHeaders): void {
    const raw = headers["set-cookie"];
    if (!raw) return;
    for (const entry of raw) {
      const parts = String(entry).split(";").map((part) => part.trim());
      const first = parts[0];
      if (!first) continue;
      const index = first.indexOf("=");
      if (index <= 0) continue;
      const key = first.slice(0, index).trim();
      const value = first.slice(index + 1).trim();
      if (!key) continue;
      if (!value) this.cookies.delete(key);
      else this.cookies.set(key, value);
    }
  }

  async request(
    method: string,
    path: string,
    options: {
      json?: unknown;
      headers?: Record<string, string>;
      followRedirects?: boolean;
      timeoutMs?: number;
    } = {},
  ): Promise<RawResponse> {
    return this.requestInternal(method, path, options, 0);
  }

  private async requestInternal(
    method: string,
    path: string,
    options: {
      json?: unknown;
      headers?: Record<string, string>;
      followRedirects?: boolean;
      timeoutMs?: number;
    },
    redirects: number,
  ): Promise<RawResponse> {
    const url = new URL(joinUrl(this.baseUrl, path));
    const secure = url.protocol === "https:";
    const timeoutMs = Math.max(1_000, Number(options.timeoutMs) || this.timeoutMs);
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "PacketToolsMCP-Labs/1.0",
      ...(options.headers ?? {}),
    };
    let body: Buffer | null = null;
    if (options.json !== undefined) {
      body = Buffer.from(JSON.stringify(options.json), "utf8");
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(body.length);
    }
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    const response = await new Promise<{
      status: number;
      text: string;
      headers: http.IncomingHttpHeaders;
    }>((resolve, reject) => {
      const transport = secure ? https : http;
      const request = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (secure ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: method.toUpperCase(),
          headers,
          ...(secure ? { rejectUnauthorized: this.tlsVerify } : {}),
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          let total = 0;
          incoming.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
              incoming.destroy();
              reject(new McpToolError("OPERATION_FAILED", "The lab server response is too large."));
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
          incoming.on("error", (error) => reject(unavailableError(error.message, "Check the lab server connection.")));
        },
      );
      request.setTimeout(timeoutMs, () => {
        request.destroy(new Error(`The lab server did not respond within ${timeoutMs} ms.`));
      });
      request.on("error", (error) => {
        if (error instanceof McpToolError) {
          reject(error);
          return;
        }
        const message = String((error as NodeJS.ErrnoException).code ?? error.message);
        if (/CERT|SELF_SIGNED|TLS|certificate/i.test(message)) {
          reject(
            unavailableError(
              `TLS error talking to the lab server: ${message}`,
              "If the lab server uses a self-signed certificate you trust, save the connection with insecureTls=true.",
            ),
          );
          return;
        }
        if (/timeout|ETIMEDOUT/i.test(message)) {
          reject(new McpToolError("TIMEOUT", `The lab server did not respond in time: ${message}`));
          return;
        }
        reject(unavailableError(`Could not reach the lab server: ${message}`, "Check the host/port and that the lab server is running."));
      });
      if (body) request.write(body);
      request.end();
    });

    if (
      options.followRedirects !== false &&
      REDIRECT_STATUS.has(response.status) &&
      response.headers.location &&
      redirects < MAX_REDIRECTS
    ) {
      const next = new URL(String(response.headers.location), url);
      if (next.origin !== url.origin) {
        throw new McpToolError("OPERATION_FAILED", "The lab server redirected to another origin; external redirects are not followed.");
      }
      return this.requestInternal(
        method,
        `${next.pathname}${next.search}`,
        options,
        redirects + 1,
      );
    }

    let json: unknown = null;
    if (response.text.trim()) {
      try {
        json = JSON.parse(response.text);
      } catch {
        json = null;
      }
    }
    return { status: response.status, text: response.text, json, headers: response.headers };
  }
}

function responseMessage(response: RawResponse): string {
  const body = response.json as Record<string, unknown> | null;
  if (body && typeof body === "object") {
    const message = body.message ?? body.error ?? body.msg;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return String(response.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || `HTTP ${response.status}`;
}

function responseCode(response: RawResponse): number {
  const body = response.json as Record<string, unknown> | null;
  const code = Number(body?.code);
  return Number.isFinite(code) && code > 0 ? code : response.status;
}

function responseOk(response: RawResponse): boolean {
  const body = response.json as Record<string, unknown> | null;
  const status = String(body?.status ?? "").toLowerCase();
  if (response.status < 200 || response.status >= 400) return false;
  if (status === "fail" || status === "error" || status === "unauthorized") return false;
  const code = Number(body?.code);
  if (Number.isFinite(code) && code >= 400) return false;
  if (body && body.success === false) return false;
  return true;
}

function responseData<T = unknown>(response: RawResponse): T {
  const body = response.json as Record<string, unknown> | null;
  if (body && typeof body === "object" && "data" in body) return body.data as T;
  return (body ?? response.text) as T;
}

const SESSION_COOKIE = /session|phpsessid/i;

function cookieName(raw: string): string {
  const first = String(raw ?? "").split(";")[0] ?? "";
  const index = first.indexOf("=");
  return index > 0 ? first.slice(0, index).trim() : "";
}

function hasSessionCookie(response: RawResponse): boolean {
  const cookies = response.headers["set-cookie"] ?? [];
  return cookies.some((entry) => SESSION_COOKIE.test(cookieName(entry)));
}

function redirectsToLogin(response: RawResponse): boolean {
  const location = String(response.headers.location ?? "");
  return location.length > 0 && /login/i.test(location);
}

function objectEntries(value: unknown): Array<[string, Record<string, unknown>]> {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item && typeof item === "object")
      .map((item, index) => {
        const record = item as Record<string, unknown>;
        return [String(record.id ?? index + 1), record];
      });
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item && typeof item === "object")
      .map(([key, item]) => [key, item as Record<string, unknown>]);
  }
  return [];
}

function objectList(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) {
    return value.filter((item) => item && typeof item === "object") as Array<Record<string, unknown>>;
  }
  return objectEntries(value).map(([, item]) => item);
}

function unixDate(value: unknown): string | null {
  const parsed = num(value);
  if (!parsed || parsed <= 0) return null;
  const millis = parsed > 10_000_000_000 ? parsed : parsed * 1000;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function statusText(code: number): LabNode["statusText"] {
  if (code === 0) return "stopped";
  if (code === 1) return "building";
  if (code === 2) return "running";
  return "unknown";
}

function nodeStatus(value: unknown): number {
  if (typeof value === "string") {
    const lower = value.toLowerCase();
    if (lower === "running" || lower === "started") return 2;
    if (lower === "starting" || lower === "building") return 1;
    if (lower === "stopped" || lower === "stopped.") return 0;
  }
  return num(value) ?? -1;
}

function consoleProtocol(node: Record<string, unknown>): string {
  const raw = `${text(node.console) ?? ""} ${text(node.url) ?? ""}`.toLowerCase();
  if (raw.includes("vnc")) return "VNC";
  if (raw.includes("rdp")) return "RDP";
  if (raw.includes("ssh")) return "SSH";
  if (raw.includes("telnet") || raw.startsWith("telnet:")) return "TELNET";
  return "UNKNOWN";
}

function consolePort(node: Record<string, unknown>): number | null {
  const direct = num(node.port) ?? num(node.console_port) ?? num(node.consolePort);
  if (direct) return direct;
  const raw = text(node.url) ?? text(node.console_url);
  if (!raw) return null;
  try {
    const parsed = Number(new URL(raw).port);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function isLoopback(host: string | null): boolean {
  if (!host) return true;
  const lower = host.toLowerCase().replace(/^\[|\]$/g, "");
  return ["localhost", "127.0.0.1", "0.0.0.0", "::1", "::"].includes(lower);
}

function mapNode(key: string, node: Record<string, unknown>, serverHost: string): LabNode {
  const explicitHost = text(node.console_host) ?? text(node.host);
  const host = explicitHost && !isLoopback(explicitHost) ? explicitHost : serverHost;
  const port = consolePort(node);
  const protocol = consoleProtocol(node);
  const interfaces: Array<{ name: string; networkId: number | null }> = [];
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
    console:
      port && protocol !== "UNKNOWN"
        ? { protocol, host, port }
        : null,
    interfaces,
  };
}

function normalizeLabPath(path: string): string {
  let value = String(path ?? "").trim();
  if (!value) throw validationError("The lab path is required.", "Use labs_list to get the real lab paths.");
  if (!value.startsWith("/")) value = `/${value}`;
  if (!value.toLowerCase().endsWith(".unl")) value += ".unl";
  return value;
}

function labNameFromFile(file: unknown): string {
  return String(file ?? "").trim().replace(/\.unl$/i, "") || "lab";
}

export async function resolveLabConnection(
  providerId?: string | null,
  provider?: LabProvider | null,
): Promise<LabConnection> {
  if (providerId?.trim()) {
    const row = await getConnectionById(providerId.trim());
    if (!row) {
      throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${providerId}'.`, {
        suggestion: "Call labs_list_servers or connections_list to see the saved lab servers.",
      });
    }
    return connectionFromRow(row);
  }

  if (provider) {
    const row = await findDefaultConnection("SIMULATION", provider);
    if (row) return connectionFromRow(row);
    throw configurationError(
      `There is no ${provider} server configured in the MCP.`,
      `Save one with connections_save (name='eve-lab', protocol=SIMULATION, typeDevice=${provider}, host='https://IP', username=..., password=...) and try again.`,
    );
  }

  for (const candidate of ["EVE_NG", "PNETLAB"] as const) {
    const row = await findDefaultConnection("SIMULATION", candidate);
    if (row) return connectionFromRow(row);
  }

  throw configurationError(
    "There is no EVE-NG or PNetLab server configured in the MCP.",
    "Save one with connections_save (protocol=SIMULATION, typeDevice=EVE_NG or PNETLAB, host='https://IP', username, password) and try again.",
  );
}

function connectionFromRow(row: ConnectionRecord): LabConnection {
  if (row.protocol !== "SIMULATION" || (row.typeDevice !== "EVE_NG" && row.typeDevice !== "PNETLAB")) {
    throw validationError(
      `The connection '${row.name}' is not an EVE-NG/PNetLab server (it is ${row.typeDevice}/${row.protocol}).`,
      "Use an EVE_NG or PNETLAB SIMULATION connection, or call labs_list_servers to see the configured ones.",
    );
  }
  const provider: LabProvider = row.typeDevice;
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

export async function listLabConnections(): Promise<LabConnection[]> {
  const rows = await listConnections({ protocol: "SIMULATION" });
  return rows
    .filter((row) => row.typeDevice === "EVE_NG" || row.typeDevice === "PNETLAB")
    .map((row) => ({
      id: row.id,
      name: row.name,
      provider: row.typeDevice as LabProvider,
      baseUrl: (() => {
        try {
          return normalizeBaseUrl(row.host ?? "", row.port);
        } catch {
          return row.host ?? "";
        }
      })(),
      username: row.username,
      password: null,
      tlsVerify: !row.insecureTls,
    }));
}

export async function testLabConnection(connection: LabConnection): Promise<{
  ok: boolean;
  provider: LabProvider;
  mode: string;
  latencyMs: number;
  version: string | null;
  message: string;
}> {
  const client = new LabsMcpClient(connection);
  const start = Date.now();
  try {
    await client.login();
    if (connection.provider === "PNETLAB" && client.mode === "session") {
      const response = await client.sessionRequest("GET", "/api/auth");
      const data = (responseData<Record<string, unknown>>(response) ?? {}) as Record<string, unknown>;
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
    const data = (responseData<Record<string, unknown>>(response) ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      provider: connection.provider,
      mode: client.mode ?? "classic",
      latencyMs: Date.now() - start,
      version: text(data.version),
      message: `${connection.provider} API reachable.`,
    };
  } catch (error) {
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

export class LabsMcpClient {
  readonly connection: LabConnection;
  private readonly http: LabHttp;
  mode: "classic" | "session" | null = null;
  private currentLab: string | null = null;

  constructor(connection: LabConnection) {
    this.connection = connection;
    this.http = new LabHttp(connection.baseUrl, connection.tlsVerify);
  }

  get serverHost(): string {
    return this.http.hostname;
  }

  async login(): Promise<void> {
    let sessionError: unknown = null;
    if (this.connection.provider === "PNETLAB") {
      try {
        await this.pnetLoginSession();
        this.mode = "session";
        return;
      } catch (error) {
        sessionError = error;
        this.mode = null;
        this.http.clearCookies();
      }
    }
    try {
      await this.eveLogin();
    } catch (error) {
      if (
        sessionError instanceof McpToolError &&
        (sessionError.suggestion || /captcha/i.test(sessionError.message))
      ) {
        throw new McpToolError(sessionError.code, sessionError.message, {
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

  private async eveLogin(): Promise<void> {
    if (!this.connection.username || !this.connection.password) {
      throw configurationError(
        `${this.connection.provider} needs a username and password in the saved connection.`,
        "Update the connection with connections_save and the API username/password.",
      );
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
      throw new McpToolError("UNAVAILABLE", `Login failed: ${responseMessage(response)}`, {
        suggestion: "Check the lab server username and password in the connection profile.",
      });
    }
  }

  private async pnetLoginSession(): Promise<void> {
    if (!this.connection.username || !this.connection.password) {
      throw configurationError(
        "PNetLab needs a username and password in the saved connection.",
        "Update the connection with connections_save and the local PNetLab account.",
      );
    }
    this.http.removeCookie("XSRF-TOKEN");
    try {
      await this.http.request("GET", "/store/public/auth/login/offline", {
        headers: { Accept: "text/html,application/xhtml+xml" },
        timeoutMs: 8_000,
      });
    } catch {
    }
    const csrf = this.http.csrfToken();
    const headers: Record<string, string> = { "X-Requested-With": "XMLHttpRequest" };
    if (csrf) headers["X-XSRF-TOKEN"] = csrf;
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
    const body = (response.json ?? {}) as Record<string, unknown>;
    const status = String(body.status ?? "").toLowerCase();
    const code = Number(body.code);
    const sessionCookie = hasSessionCookie(response);
    const ok =
      body.result === true ||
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
      throw new McpToolError(
        "UNAVAILABLE",
        `No se pudo iniciar sesión en PNetLab: ${detalle}${
          captcha
            ? ". Este PNetLab tiene el CAPTCHA activo y el login por API no puede resolverlo."
            : ""
        }`,
        captcha
          ? {
              suggestion:
                "Desactiva el Captcha en la interfaz de PNetLab (Mode → Captcha) para que el login por API funcione.",
            }
          : {},
      );
    }
    this.currentLab = null;
  }

  async ensureLogin(): Promise<void> {
    if (!this.mode) await this.login();
  }

  async apiRequest(
    method: string,
    path: string,
    options: { json?: unknown; retry?: boolean } = {},
  ): Promise<RawResponse> {
    await this.ensureLogin();
    let response = await this.http.request(method, path, { json: options.json });
    const expired =
      response.status === 401 ||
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
        throw new McpToolError("UNAVAILABLE", `Lab session expired: ${responseMessage(response)}`);
      }
      if (response.status === 404 || code === 404) {
        throw new McpToolError("NOT_FOUND", responseMessage(response));
      }
      throw new McpToolError("OPERATION_FAILED", responseMessage(response));
    }
    return response;
  }

  async sessionRequest(
    method: string,
    path: string,
    options: { json?: unknown; retry?: boolean } = {},
  ): Promise<RawResponse> {
    if (this.mode !== "session") {
      throw configurationError(
        "This operation needs the PNetLab session API, but the connection uses the classic API.",
        "Use PNetLab 5.x/6.x (it exposes /api/labs/session) or perform the action in the server web UI.",
      );
    }
    return this.apiRequest(method, path, options);
  }

  private async openLab(path: string): Promise<void> {
    const normalized = normalizeLabPath(path);
    if (this.currentLab === normalized) return;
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
    throw new McpToolError("OPERATION_FAILED", `Could not open the lab '${normalized}': ${last}`);
  }

  private async ensureLab(path: string): Promise<string> {
    await this.ensureLogin();
    const normalized = normalizeLabPath(path);
    if (this.mode === "session") await this.openLab(normalized);
    return normalized;
  }

  async listLabs(): Promise<LabSummary[]> {
    await this.ensureLogin();
    const labs = new Map<string, LabSummary>();
    const visited = new Set<string>();
    let root = "/";
    if (this.mode === "classic") {
      try {
        const auth = await this.apiRequest("GET", "/api/auth");
        const data = (responseData<Record<string, unknown>>(auth) ?? {}) as Record<string, unknown>;
        if (text(data.folder) && text(data.folder) !== "/") root = text(data.folder) as string;
      } catch {
        root = "/";
      }
    }

    const walk = async (folder: string, depth: number): Promise<void> => {
      if (depth > 6 || labs.size > 1000) return;
      const key = folder || "/";
      if (visited.has(key)) return;
      visited.add(key);
      const candidates =
        this.mode === "session"
          ? key === "/"
            ? ["/api/folders", "/api/folders/"]
            : [`/api/folders/${encodePath(key).replace(/^\/+/, "")}`]
          : key === "/"
            ? ["/api/folders/", "/api/folders"]
            : [`/api/folders${encodePath(key)}`];

      let response: RawResponse | null = null;
      for (const candidate of candidates) {
        try {
          response = await this.apiRequest("GET", candidate);
          break;
        } catch (error) {
          if (depth === 0 && candidate === candidates[candidates.length - 1]) throw error;
        }
      }
      if (!response) return;
      const data = (responseData<Record<string, unknown>>(response) ?? {}) as Record<string, unknown>;
      const files = objectList(data.labs ?? data.Labs);
      const folders = objectList(data.folders ?? data.Folders);

      for (const file of files) {
        const path = text(file.path) ?? `${key.replace(/\/+$/, "")}/${text(file.file) ?? text(file.filename) ?? ""}`;
        if (!path || path === "/" || labs.has(path)) continue;
        labs.set(path, {
          path,
          name: text(file.name) ?? labNameFromFile(file.file ?? file.filename ?? path),
          description: text(file.description),
          modified: unixDate(file.mtime ?? file.modified),
        });
      }

      for (const child of folders) {
        const name = text(child.name) ?? text(child.path);
        if (!name || name === ".." || name === ".") continue;
        const childPath = text(child.path) ?? `${key.replace(/\/+$/, "")}/${name}`;
        if (!childPath || childPath === key) continue;
        await walk(childPath, depth + 1);
      }
    };

    await walk(root, 0);
    return [...labs.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private async topology(path: string): Promise<{ info: Record<string, unknown>; nodes: Record<string, unknown>[] }> {
    const normalized = await this.ensureLab(path);
    if (this.mode === "classic") {
      const labResponse = await this.apiRequest("GET", `/api/labs${encodePath(normalized)}`);
      const nodesResponse = await this.apiRequest("GET", `/api/labs${encodePath(normalized)}/nodes`);
      return {
        info: (responseData<Record<string, unknown>>(labResponse) ?? {}) as Record<string, unknown>,
        nodes: objectEntries(responseData(nodesResponse)).map(([, node]) => node),
      };
    }
    const response = await this.sessionRequest("GET", "/api/labs/session/topology");
    const data = (responseData<Record<string, unknown>>(response) ?? {}) as Record<string, unknown>;
    return {
      info: (data.labinfo ?? data.lab ?? {}) as Record<string, unknown>,
      nodes: objectEntries(data.nodes).map(([, node]) => node),
    };
  }

  async getLab(path: string): Promise<LabDetail> {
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

  async listNodes(path: string): Promise<LabNode[]> {
    const detail = await this.getLab(path);
    return detail.nodes;
  }

  async nodeAction(path: string, nodeId: string, action: "start" | "stop" | "restart" | "wipe"): Promise<void> {
    const normalized = await this.ensureLab(path);
    if (this.mode === "classic") {
      const suffix = `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(nodeId)}/${action}`;
      try {
        await this.apiRequest("GET", suffix);
        return;
      } catch (error) {
        if (!(error instanceof McpToolError) || error.code !== "NOT_FOUND") throw error;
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

  async waitNodeState(path: string, nodeId: string, expected: "running" | "stopped", timeoutMs = 20_000): Promise<LabNode | null> {
    const deadline = Date.now() + timeoutMs;
    let last: LabNode | null = null;
    while (Date.now() < deadline) {
      const nodes = await this.listNodes(path);
      last = nodes.find((node) => node.id === nodeId) ?? null;
      if (last?.statusText === expected) return last;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    return last;
  }

  async createLab(name: string, folder = "/", description = ""): Promise<LabSummary> {
    await this.ensureLogin();
    const normalizedFolder = `/${folder.replace(/^\/+|\/+$/g, "")}`.replace(/^\/$/, "/");
    const path = normalizeLabPath(`${normalizedFolder.replace(/\/+$/, "")}/${name}`);
    if (this.mode === "session") {
      const response = await this.sessionRequest("POST", "/api/labs/session/factory/create", {
        json: { path, name, version: "1", author: this.connection.username ?? "", description, body: "" },
      });
      void response;
      this.currentLab = path;
    } else {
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

  async deleteLab(path: string): Promise<void> {
    const normalized = await this.ensureLab(path);
    if (this.mode === "session") {
      const info = await this.sessionRequest("GET", "/api/auth");
      const data = (responseData<Record<string, unknown>>(info) ?? {}) as Record<string, unknown>;
      const labSession = data.lab;
      if (labSession !== null && labSession !== undefined && String(labSession).trim() !== "") {
        await this.sessionRequest("POST", "/api/labs/session/factory/destroy", {
          json: { lab_session: labSession },
        });
      }
      this.currentLab = null;
      const removed = await this.http.request("DELETE", "/api/labs", { json: { path: normalized } });
      if (responseOk(removed)) return;
      const legacy = await this.http.request("DELETE", `/api/labs${encodePath(normalized)}`);
      if (responseOk(legacy)) return;
      throw new McpToolError("OPERATION_FAILED", `PNetLab could not delete '${normalized}': ${responseMessage(removed)}`);
    }
    await this.apiRequest("DELETE", `/api/labs${encodePath(normalized)}`);
  }

  async console(path: string, nodeId: string): Promise<{ protocol: string; host: string; port: number }> {
    const nodes = await this.listNodes(path);
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) throw new McpToolError("NOT_FOUND", `There is no node '${nodeId}' in the lab.`);
    if (node.statusText !== "running") {
      throw new McpToolError("OPERATION_FAILED", `The node '${node.name}' is ${node.statusText}; start it before opening its console.`);
    }
    if (!node.console?.port || (node.console.protocol !== "TELNET" && node.console.protocol !== "SSH")) {
      throw configurationError(
        `The node '${node.name}' has no Telnet/SSH console (${node.console?.protocol ?? "none"}).`,
        "Open VNC/HTML5 consoles from the EVE-NG/PNetLab web UI; only Telnet/SSH is integrated in this MCP.",
      );
    }
    return { protocol: node.console.protocol, host: node.console.host, port: node.console.port };
  }

  async getNodeConfig(path: string, nodeId: string): Promise<string> {
    const normalized = await this.ensureLab(path);
    if (this.mode === "session") {
      const response = await this.sessionRequest("GET", `/api/labs/session/configs?id=${encodeURIComponent(nodeId)}`);
      const data = responseData(response);
      if (typeof data === "string") return data;
      if (data && typeof data === "object") {
        const record = data as Record<string, unknown>;
        const content = record.data ?? record.config ?? record.content;
        if (typeof content === "string") return content;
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
        if (typeof data === "string") return data;
        if (data && typeof data === "object") {
          const record = data as Record<string, unknown>;
          const content = record.data ?? record.config ?? record.content;
          if (typeof content === "string") return content;
        }
        return response.text;
      } catch {
        continue;
      }
    }
    throw new McpToolError("OPERATION_FAILED", "Could not read the node startup configuration.");
  }

  async pushNodeConfig(path: string, nodeId: string, config: string): Promise<void> {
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
      } catch {
        continue;
      }
    }
    throw new McpToolError("OPERATION_FAILED", "Could not save the node startup configuration.");
  }

  async exportNodeConfig(path: string, nodeId: string): Promise<void> {
    const normalized = await this.ensureLab(path);
    if (this.mode === "session") {
      await this.sessionRequest("POST", "/api/labs/session/nodes/export", {
        json: { id: /^\d+$/.test(nodeId) ? Number(nodeId) : nodeId },
      });
      return;
    }
    await this.apiRequest("GET", `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(nodeId)}/export`);
  }

  async listSnapshots(path: string, nodeId?: string | null): Promise<LabSnapshot[]> {
    if (this.mode !== "session") return [];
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
            ? objectList(
                (data as Record<string, unknown>).snapshots ??
                  (data as Record<string, unknown>).items ??
                  data,
              )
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
            } satisfies LabSnapshot;
          })
          .filter((row) => !nodeId || !row.nodeId || String(row.nodeId) === String(nodeId));
      } catch {
        continue;
      }
    }
    return [];
  }

  async createSnapshot(path: string, nodeId: string | null, name: string): Promise<LabSnapshot> {
    if (this.mode !== "session") {
      throw new McpToolError("OPERATION_FAILED", "EVE-NG does not expose node snapshots over its REST API.");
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
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new McpToolError("OPERATION_FAILED", `PNetLab did not accept the snapshot creation: ${last}`);
  }

  async restoreSnapshot(path: string, snapshotId: string, nodeId?: string | null): Promise<void> {
    if (this.mode !== "session") {
      throw new McpToolError("OPERATION_FAILED", "EVE-NG does not expose node snapshots over its REST API.");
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
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new McpToolError("OPERATION_FAILED", `PNetLab did not accept the snapshot restore: ${last}`);
  }

  async deleteSnapshot(path: string, snapshotId: string): Promise<void> {
    if (this.mode !== "session") {
      throw new McpToolError("OPERATION_FAILED", "EVE-NG does not expose node snapshots over its REST API.");
    }
    await this.ensureLab(path);
    const attempts: Array<() => Promise<unknown>> = [
      () => this.sessionRequest("DELETE", `/api/labs/session/snapshots/${encodeURIComponent(snapshotId)}`),
      () => this.sessionRequest("POST", "/api/labs/session/snapshots/delete", { json: { id: snapshotId } }),
      () => this.sessionRequest("POST", "/api/labs/session/nodes/snapshot/delete", { json: { id: snapshotId } }),
    ];
    let last = "";
    for (const attempt of attempts) {
      try {
        await attempt();
        return;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new McpToolError("OPERATION_FAILED", `PNetLab did not accept the snapshot deletion: ${last}`);
  }

  async listBootConfigs(path: string): Promise<LabBootConfig[]> {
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
              ? objectList(
                  (data as Record<string, unknown>).configs ??
                    (data as Record<string, unknown>).configsets ??
                    data,
                )
              : [];
          const configs: LabBootConfig[] = [];
          for (const [index, row] of rows.entries()) {
            const id = text(row.id) ?? text(row.cfsid) ?? text(row.name);
            if (!id) continue;
            const name = text(row.name) ?? id;
            configs.push({
              id,
              name,
              isDefault: Boolean(row.default ?? row.isDefault ?? row.is_default) || name.toLowerCase() === "default",
            });
            void index;
          }
          if (configs.length > 0) return configs;
        } catch {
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
        ? objectList(
            (data as Record<string, unknown>).configs ??
              (data as Record<string, unknown>).configsets ??
              data,
          )
        : [];
    const configs: LabBootConfig[] = [];
    for (const row of rows) {
      const id = text(row.id) ?? text(row.cfsid) ?? text(row.name);
      if (!id) continue;
      const name = text(row.name) ?? id;
      configs.push({
        id,
        name,
        isDefault: Boolean(row.default ?? row.isDefault ?? row.is_default) || name.toLowerCase() === "default",
      });
    }
    return configs;
  }

  async selectBootConfig(path: string, configId: string): Promise<void> {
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
        } catch (error) {
          last = error instanceof Error ? error.message : String(error);
        }
      }
      throw new McpToolError("OPERATION_FAILED", `PNetLab did not accept the boot config selection: ${last}`);
    }
    await this.apiRequest("POST", `/api/labs${encodePath(normalized)}/configs`, { json: { cfsid: configId } });
  }
}
