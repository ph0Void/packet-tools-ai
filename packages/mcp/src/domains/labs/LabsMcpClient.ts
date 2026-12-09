import http from "node:http";
import https from "node:https";
import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { URL } from "node:url";
import WebSocket from "ws";
import { Resvg } from "@resvg/resvg-js";
import { DATA_DIR, envConfig } from "@/config/EnvConfig";
import {
  configurationError,
  McpToolError,
  unavailableError,
  unsupportedError,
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

export interface LabImage {
  name: string;
  label: string;
}

export interface LabRunning {
  sessionId: string | null;
  labPath: string | null;
  labId: string | null;
  pod: string | null;
  runningNodes: number | null;
}

export interface AddLabNodeInput {
  template: string;
  name?: string | null;
  type?: string | null;
  ram?: number | null;
  cpu?: number | null;
  ethernet?: number | null;
  serial?: number | null;
  nvram?: number | null;
  image?: string | null;
  icon?: string | null;
  left?: number | null;
  top?: number | null;
  delay?: number | null;
}

export interface LabBackup {
  filename: string;
  filePath: string;
  sizeBytes: number;
}

export interface LabConsoleOptions {
  settleMs?: number;
  perLineMs?: number;
  captureMs?: number;
  retries?: number;
  retryWaitMs?: number;
}

const PROHIBITED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata"]);
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const LABS_BACKUP_DIR = path.join(DATA_DIR, "labs");
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const GUAC_KEY_ENTER = 65293;
const GUAC_DEFAULT_SETTLE_MS = 2_500;
const GUAC_DEFAULT_PER_LINE_MS = 700;
const GUAC_DEFAULT_CAPTURE_MS = 3_000;
const GUAC_FRAME_WIDTH = 1024;
const GUAC_FRAME_HEIGHT = 768;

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
  buffer: Buffer;
  text: string;
  json: unknown;
  headers: http.IncomingHttpHeaders;
}

interface LabMultipartFile {
  field?: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

interface LabRequestOptions {
  json?: unknown;
  body?: Buffer;
  contentType?: string;
  multipart?: { fields?: Record<string, string>; file: LabMultipartFile };
  headers?: Record<string, string>;
  followRedirects?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
}

const MULTIPART_FIELD = /^[A-Za-z0-9_]+$/;

function buildMultipartBody(
  fields: Record<string, string> | undefined,
  file: LabMultipartFile,
): { body: Buffer; contentType: string } {
  const boundary = `----PacketToolsMCP${randomBytes(12).toString("hex")}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (!MULTIPART_FIELD.test(key)) {
      throw validationError(`Nombre de campo multipart inválido: ${key}`);
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
        "utf8",
      ),
    );
  }
  if (/[\r\n"]/.test(file.filename)) {
    throw validationError("El nombre del archivo contiene caracteres no permitidos.");
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field ?? "file"}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      "utf8",
    ),
  );
  chunks.push(file.data);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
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

  cookieHeaderValue(): string {
    return this.cookieHeader();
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
    options: LabRequestOptions = {},
  ): Promise<RawResponse> {
    return this.requestInternal(method, path, options, 0);
  }

  private async requestInternal(
    method: string,
    path: string,
    options: LabRequestOptions,
    redirects: number,
  ): Promise<RawResponse> {
    const url = new URL(joinUrl(this.baseUrl, path));
    const secure = url.protocol === "https:";
    const timeoutMs = Math.max(1_000, Number(options.timeoutMs) || this.timeoutMs);
    const headers: Record<string, string> = {
      Accept: "application/json, application/zip, application/octet-stream",
      "User-Agent": "PacketToolsMCP-Labs/1.0",
      ...(options.headers ?? {}),
    };
    let body: Buffer | null = null;
    if (options.multipart) {
      const multipart = buildMultipartBody(options.multipart.fields, options.multipart.file);
      body = multipart.body;
      headers["Content-Type"] = multipart.contentType;
    } else if (options.body) {
      body = options.body;
      headers["Content-Type"] = options.contentType ?? "application/octet-stream";
    } else if (options.json !== undefined) {
      body = Buffer.from(JSON.stringify(options.json), "utf8");
      headers["Content-Type"] = "application/json";
    }
    if (body) headers["Content-Length"] = String(body.length);
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    const response = await new Promise<{
      status: number;
      buffer: Buffer;
      headers: http.IncomingHttpHeaders;
    }>((resolve, reject) => {
      const transport = secure ? https : http;
      const maxBytes = Math.max(MAX_BODY_BYTES, Number(options.maxBytes) || MAX_BODY_BYTES);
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
            if (total > maxBytes) {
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
              buffer: Buffer.concat(chunks),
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

    const contentType = String(response.headers["content-type"] ?? "");
    const textual = contentType === "" || /json|text|xml|javascript|html/i.test(contentType);
    const bodyText = textual ? response.buffer.toString("utf8") : "";
    let json: unknown = null;
    if (bodyText.trim()) {
      try {
        json = JSON.parse(bodyText);
      } catch {
        json = null;
      }
    }
    return { status: response.status, buffer: response.buffer, text: bodyText, json, headers: response.headers };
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
  if (body && typeof body === "object") {
    if ("data" in body && body.data !== undefined && body.data !== null) return body.data as T;
    if ("update" in body && body.update !== undefined && body.update !== null) return body.update as T;
  }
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

function numericNodeId(raw: string | number): number {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  const value = String(raw ?? "").trim();
  if (/^\d+$/.test(value)) return Number(value);
  throw validationError(
    `El id de nodo '${raw}' no es numérico.`,
    "Usa el id numérico que devuelve labs_list_nodes (PNetLab no acepta nombres en esta operación).",
  );
}

function normalizeFolder(raw: string): string {
  let value = String(raw ?? "").trim() || "/";
  if (!value.startsWith("/")) value = `/${value}`;
  const segments = value.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw validationError(`La carpeta '${raw}' no es válida.`, "Usa una ruta absoluta sin '.' ni '..'.");
  }
  return value.replace(/\/+$/, "") || "/";
}

export function iolInterfaceIndex(value: string | number): number {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) {
      throw validationError(`Índice de interfaz inválido: ${value}`);
    }
    return value;
  }
  const cleaned = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^ethernet/, "")
    .replace(/^eth/, "")
    .replace(/^e/, "")
    .trim();
  if (/^\d+$/.test(cleaned)) return Number(cleaned);
  const match = /^(\d+)\s*\/\s*(\d+)$/.exec(cleaned);
  if (!match) {
    throw validationError(
      `La interfaz '${value}' no tiene un formato válido.`,
      "Usa 'e0/0' o un índice numérico; en IOL los índices son 0, 16, 32 y 48 (e0/0=0, e0/1=16, e0/2=32, e0/3=48).",
    );
  }
  return Number(match[2]) * 16 + Number(match[1]);
}

function labBackupDir(): string {
  return path.resolve(LABS_BACKUP_DIR);
}

function safeBackupName(raw: string, fallback: string): string {
  let name = path.basename(String(raw ?? "").trim().replace(/\\/g, "/"));
  name = name.replace(/[\0\r\n]/g, "");
  if (!name) name = fallback;
  if (!/\.zip$/i.test(name)) name = `${name}.zip`;
  if (!SAFE_FILE_NAME.test(name) || name === "." || name === "..") {
    throw validationError(
      `El nombre de archivo '${raw}' no es válido.`,
      "Usa solo letras, números, guion, guion bajo y punto, sin rutas ni '..', y con extensión .zip.",
    );
  }
  return name;
}

function confinedBackupPath(raw: string, fallback: string): { filename: string; filePath: string } {
  const root = labBackupDir();
  const filename = safeBackupName(raw, fallback);
  const filePath = path.resolve(root, filename);
  if (filePath !== path.join(root, filename)) {
    throw validationError("La ruta del respaldo se sale del directorio de datos del MCP.");
  }
  return { filename, filePath };
}

interface GuacRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface GuacFill extends GuacRect {
  color: string;
}

interface GuacTile {
  x: number;
  y: number;
  data: Buffer;
}

interface GuacLayer {
  fills: GuacFill[];
  tiles: GuacTile[];
}

interface GuacStream {
  layer: number;
  x: number;
  y: number;
  chunks: Buffer[];
}

function parseGuacInstructions(input: string): { instructions: string[][]; leftover: string } {
  const instructions: string[][] = [];
  let index = 0;
  while (index < input.length) {
    const start = index;
    const elements: string[] = [];
    let complete = true;
    for (;;) {
      const dot = input.indexOf(".", index);
      if (dot === -1) {
        complete = false;
        break;
      }
      const length = Number(input.slice(index, dot));
      if (!Number.isInteger(length) || length < 0) {
        complete = false;
        break;
      }
      const valueStart = dot + 1;
      const valueEnd = valueStart + length;
      if (valueEnd > input.length) {
        complete = false;
        break;
      }
      elements.push(input.slice(valueStart, valueEnd));
      const separator = valueEnd < input.length ? input[valueEnd] : "";
      if (separator === ";") {
        instructions.push(elements);
        index = valueEnd + 1;
        break;
      }
      if (separator === ",") {
        index = valueEnd + 1;
        continue;
      }
      complete = false;
      break;
    }
    if (!complete) return { instructions, leftover: input.slice(start) };
  }
  return { instructions, leftover: "" };
}

function guacInstruction(...elements: Array<string | number>): string {
  return elements.map((element) => `${String(element).length}.${element}`).join(",") + ";";
}

function pngDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length < 24) return null;
  if (data[0] !== 0x89 || data[1] !== 0x50 || data[2] !== 0x4e || data[3] !== 0x47) return null;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

class GuacScreen {
  private width = GUAC_FRAME_WIDTH;
  private height = GUAC_FRAME_HEIGHT;
  private readonly layers = new Map<number, GuacLayer>();
  private readonly rects = new Map<number, GuacRect>();
  private readonly streams = new Map<number, GuacStream>();
  private readonly moves = new Map<number, { parent: number; x: number; y: number; z: number }>();

  handle(instruction: string[]): void {
    if (instruction.length === 0) return;
    const [op, ...args] = instruction;
    try {
      if (op === "size" && args.length >= 3) {
        const width = Number(args[1]);
        const height = Number(args[2]);
        if (width > 0 && height > 0) {
          this.width = width;
          this.height = height;
        }
      } else if (op === "rect" && args.length >= 5) {
        this.rects.set(Number(args[0]), {
          x: Number(args[1]),
          y: Number(args[2]),
          w: Number(args[3]),
          h: Number(args[4]),
        });
      } else if (op === "cfill" && args.length >= 6) {
        const layerId = Number(args[1]);
        const color = `rgb(${clampByte(args[2])},${clampByte(args[3])},${clampByte(args[4])})`;
        const rect = this.rects.get(layerId);
        if (rect && rect.w > 0 && rect.h > 0) {
          this.layer(layerId).fills.push({ ...rect, color });
        }
      } else if (op === "img" && args.length >= 6) {
        this.streams.set(Number(args[0]), {
          layer: Number(args[2]),
          x: Number(args[4]),
          y: Number(args[5]),
          chunks: [],
        });
      } else if (op === "blob" && args.length >= 2) {
        const stream = this.streams.get(Number(args[0]));
        if (stream) stream.chunks.push(Buffer.from(args[1], "base64"));
      } else if (op === "end" && args.length >= 1) {
        const stream = this.streams.get(Number(args[0]));
        this.streams.delete(Number(args[0]));
        if (stream && stream.chunks.length > 0) {
          this.layer(stream.layer).tiles.push({
            x: stream.x,
            y: stream.y,
            data: Buffer.concat(stream.chunks),
          });
        }
      } else if (op === "move" && args.length >= 5) {
        this.moves.set(Number(args[0]), {
          parent: Number(args[1]),
          x: Number(args[2]),
          y: Number(args[3]),
          z: Number(args[4]),
        });
      } else if (op === "dispose" && args.length >= 1) {
        const layerId = Number(args[0]);
        this.layers.delete(layerId);
        this.moves.delete(layerId);
      }
    } catch {
      return;
    }
  }

  private layer(id: number): GuacLayer {
    const existing = this.layers.get(id);
    if (existing) return existing;
    const created: GuacLayer = { fills: [], tiles: [] };
    this.layers.set(id, created);
    return created;
  }

  private offset(id: number): { x: number; y: number } {
    let x = 0;
    let y = 0;
    let current = id;
    const seen = new Set<number>();
    while (current !== 0 && this.moves.has(current) && !seen.has(current)) {
      seen.add(current);
      const move = this.moves.get(current)!;
      x += move.x;
      y += move.y;
      current = move.parent;
    }
    return { x, y };
  }

  hasDrawableContent(): boolean {
    for (const layer of this.layers.values()) {
      if (layer.tiles.length > 0) return true;
    }
    return false;
  }

  png(): Buffer | null {
    if (!this.hasDrawableContent()) return null;
    const width = this.width;
    const height = this.height;
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `<rect width="${width}" height="${height}" fill="#000000"/>`,
    ];
    const ids = [...this.layers.keys()].sort((left, right) => {
      const z = (id: number) => this.moves.get(id)?.z ?? 0;
      return z(left) - z(right) || left - right;
    });
    for (const id of ids) {
      const layer = this.layers.get(id);
      if (!layer) continue;
      const { x, y } = this.offset(id);
      for (const fill of layer.fills) {
        parts.push(
          `<rect x="${fill.x + x}" y="${fill.y + y}" width="${fill.w}" height="${fill.h}" fill="${fill.color}"/>`,
        );
      }
      for (const tile of layer.tiles) {
        const size = pngDimensions(tile.data);
        if (!size) continue;
        parts.push(
          `<image x="${tile.x + x}" y="${tile.y + y}" width="${size.width}" height="${size.height}" href="data:image/png;base64,${tile.data.toString("base64")}"/>`,
        );
      }
    }
    parts.push("</svg>");
    const renderer = new Resvg(parts.join(""), { fitTo: { mode: "original" } });
    return Buffer.from(renderer.render().asPng());
  }
}

function clampByte(value: unknown): number {
  const parsed = Math.round(Number(value));
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(255, Math.max(0, parsed));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  private serial: Promise<unknown> = Promise.resolve();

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
    options: { json?: unknown; retry?: boolean; headers?: Record<string, string>; multipart?: { fields?: Record<string, string>; file: LabMultipartFile } } = {},
  ): Promise<RawResponse> {
    await this.ensureLogin();
    const requestOptions = { json: options.json, headers: options.headers, multipart: options.multipart };
    let response = await this.http.request(method, path, requestOptions);
    const expired =
      response.status === 401 ||
      response.status === 412 ||
      /(90001|session.*(expired|timeout)|not logged|unauthorized)/i.test(response.text);
    if (expired && options.retry !== false) {
      this.http.clearCookies();
      this.mode = null;
      this.currentLab = null;
      await this.login();
      response = await this.http.request(method, path, requestOptions);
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
    options: { json?: unknown; retry?: boolean; headers?: Record<string, string>; multipart?: { fields?: Record<string, string>; file: LabMultipartFile } } = {},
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
    return this.serialized(() => this.listLabsImpl());
  }

  private async listLabsImpl(): Promise<LabSummary[]> {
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
    return this.serialized(() => this.getLabImpl(path));
  }

  private async getLabImpl(path: string): Promise<LabDetail> {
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
    return this.serialized(() => this.listNodesImpl(path));
  }

  private async listNodesImpl(path: string): Promise<LabNode[]> {
    const detail = await this.getLabImpl(path);
    return detail.nodes;
  }

  async nodeAction(path: string, nodeId: string, action: "start" | "stop" | "restart" | "wipe"): Promise<void> {
    return this.serialized(() => this.nodeActionImpl(path, nodeId, action));
  }

  private async nodeActionImpl(path: string, nodeId: string, action: "start" | "stop" | "restart" | "wipe"): Promise<void> {
    const numericId = numericNodeId(nodeId);
    const normalized = await this.ensureLab(path);
    if (this.mode === "classic") {
      const suffix = `/api/labs${encodePath(normalized)}/nodes/${encodeURIComponent(String(numericId))}/${action}`;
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
      await this.nodeActionImpl(normalized, String(numericId), "stop");
      await this.nodeActionImpl(normalized, String(numericId), "start");
      return;
    }
    await this.sessionRequest("POST", `/api/labs/session/nodes/${action}`, { json: { id: numericId } });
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
    return this.serialized(() => this.createLabImpl(name, folder, description));
  }

  private async createLabImpl(name: string, folder = "/", description = ""): Promise<LabSummary> {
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
    return this.serialized(() => this.deleteLabImpl(path));
  }

  private async deleteLabImpl(path: string): Promise<void> {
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
    return this.serialized(() => this.consoleImpl(path, nodeId));
  }

  private async consoleImpl(path: string, nodeId: string): Promise<{ protocol: string; host: string; port: number }> {
    const nodes = await this.listNodesImpl(path);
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
    return this.serialized(() => this.getNodeConfigImpl(path, nodeId));
  }

  private async getNodeConfigImpl(path: string, nodeId: string): Promise<string> {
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
    return this.serialized(() => this.pushNodeConfigImpl(path, nodeId, config));
  }

  private async pushNodeConfigImpl(path: string, nodeId: string, config: string): Promise<void> {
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
    return this.serialized(() => this.exportNodeConfigImpl(path, nodeId));
  }

  private async exportNodeConfigImpl(path: string, nodeId: string): Promise<void> {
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
    return this.serialized(() => this.listSnapshotsImpl(path, nodeId));
  }

  private async listSnapshotsImpl(path: string, nodeId?: string | null): Promise<LabSnapshot[]> {
    await this.ensureLogin();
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
    return this.serialized(() => this.createSnapshotImpl(path, nodeId, name));
  }

  private async createSnapshotImpl(path: string, nodeId: string | null, name: string): Promise<LabSnapshot> {
    await this.ensureLogin();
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
    return this.serialized(() => this.restoreSnapshotImpl(path, snapshotId, nodeId));
  }

  private async restoreSnapshotImpl(path: string, snapshotId: string, nodeId?: string | null): Promise<void> {
    await this.ensureLogin();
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
    return this.serialized(() => this.deleteSnapshotImpl(path, snapshotId));
  }

  private async deleteSnapshotImpl(path: string, snapshotId: string): Promise<void> {
    await this.ensureLogin();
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
    return this.serialized(() => this.listBootConfigsImpl(path));
  }

  private async listBootConfigsImpl(path: string): Promise<LabBootConfig[]> {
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
    return this.serialized(() => this.selectBootConfigImpl(path, configId));
  }

  private async selectBootConfigImpl(path: string, configId: string): Promise<void> {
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

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.serial.then(task, task);
    this.serial = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private requireSession(what: string): void {
    if (this.mode !== "session") {
      throw unsupportedError(
        `${what} solo está disponible en la API de sesión de PNetLab; esta conexión usa la API clásica de EVE-NG.`,
        "Usa un servidor PNetLab 5.x/6.x o crea y edita la topología en la interfaz web del laboratorio.",
      );
    }
  }

  async listImages(): Promise<LabImage[]> {
    return this.serialized(async () => {
      await this.ensureLogin();
      const response = await this.apiRequest("GET", "/api/list/templates/");
      const data = responseData<unknown>(response);
      const images: LabImage[] = [];
      const push = (name: string, label: string) => {
        if (label.toLowerCase().endsWith(".missing") || name.toLowerCase().endsWith(".missing")) return;
        images.push({ name, label });
      };
      if (Array.isArray(data)) {
        for (const item of data) {
          const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
          const name = text(record.key) ?? text(record.name) ?? text(record.template);
          if (name) push(name, text(record.name) ?? name);
        }
      } else if (data && typeof data === "object") {
        for (const [name, value] of Object.entries(data as Record<string, unknown>)) {
          if (typeof value === "string") {
            push(name, value.trim() || name);
          } else if (value && typeof value === "object") {
            const record = value as Record<string, unknown>;
            push(name, text(record.name) ?? text(record.label) ?? name);
          }
        }
      }
      return images.sort((left, right) => left.name.localeCompare(right.name));
    });
  }

  async templateOptions(template: string): Promise<Record<string, unknown>> {
    return this.serialized(async () => {
      await this.ensureLogin();
      const name = String(template ?? "").trim();
      if (!name) {
        throw validationError("Falta el nombre de la plantilla.", "Llámalo antes a labs_images_list para ver las plantillas instaladas.");
      }
      const response = await this.apiRequest("GET", `/api/list/templates/${encodeURIComponent(name)}`);
      const data = responseData<unknown>(response);
      const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const options = record.options && typeof record.options === "object" ? (record.options as Record<string, unknown>) : record;
      const defaults: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(options)) {
        if (key === "options") continue;
        if (value && typeof value === "object" && "value" in (value as Record<string, unknown>)) {
          defaults[key] = (value as Record<string, unknown>).value;
        } else {
          defaults[key] = value;
        }
      }
      return defaults;
    });
  }

  async addNode(path: string, input: AddLabNodeInput): Promise<Record<string, unknown>> {
    return this.serialized(async () => {
      await this.ensureLab(path);
      this.requireSession("Añadir nodos a la topología");
      const nodeType = text(input.type) ?? "iol";
      const body: Record<string, unknown> = {
        type: nodeType,
        template: input.template,
        name: text(input.name) ?? input.template.toUpperCase(),
        icon: text(input.icon) ?? "Router.png",
        ram: input.ram ?? 1024,
        cpu: input.cpu ?? 1,
        cpulimit: 1,
        ethernet: input.ethernet ?? 1,
        serial: input.serial ?? 0,
        config: "1",
        config_script: "embedded",
        delay: input.delay ?? 0,
        left: String(input.left ?? 100),
        top: String(input.top ?? 200),
      };
      if (text(input.image)) body.image = text(input.image);
      if (nodeType === "iol") body.nvram = input.nvram ?? 1024;
      const response = await this.sessionRequest("POST", `/api/labs/session/nodes/add`, { json: body, retry: false });
      const envelope = response.json as Record<string, unknown> | null;
      const data = responseData<Record<string, unknown>>(response);
      const pickNodes = (value: unknown): Record<string, Record<string, unknown>> | undefined => {
        if (!value || typeof value !== "object") return undefined;
        const nodes = (value as Record<string, unknown>).nodes;
        return nodes && typeof nodes === "object" ? (nodes as Record<string, Record<string, unknown>>) : undefined;
      };
      const nodes =
        pickNodes(data) ??
        pickNodes(envelope?.update) ??
        pickNodes(envelope?.data);
      const candidates = nodes ? Object.values(nodes).filter((candidate) => candidate && typeof candidate === "object") : [];
      if (candidates.length === 0) {
        throw new McpToolError(
          "OPERATION_FAILED",
          "PNetLab aceptó la petición pero no devolvió el nodo creado.",
          {
            suggestion:
              "No repitas la llamada a ciegas (crearía un nodo duplicado): comprueba con labs_list_nodes si el nodo ya existe y usa su id.",
          },
        );
      }
      const newest = candidates.reduce((best, current) => {
        const currentId = Number(current?.id ?? 0);
        const bestId = Number(best?.id ?? 0);
        return currentId > bestId ? current : best;
      });
      const interfaces: Record<string, string> = {};
      for (const [index, ethernet] of Object.entries((newest.ethernets ?? {}) as Record<string, Record<string, unknown>>)) {
        interfaces[index] = text(ethernet?.name) ?? `if${index}`;
      }
      return {
        id: Number(newest.id ?? 0),
        name: text(newest.name),
        template: text(newest.template),
        type: text(newest.type),
        consolePort: num(newest.port),
        interfaces,
      };
    });
  }

  async deleteNode(path: string, nodeId: string): Promise<void> {
    return this.serialized(async () => {
      await this.ensureLab(path);
      this.requireSession("Eliminar nodos de la topología");
      await this.sessionRequest("POST", "/api/labs/session/nodes/delete", { json: { id: numericNodeId(nodeId) } });
    });
  }

  async connectNodes(
    path: string,
    node1Id: string,
    node1Interface: number,
    node2Id: string,
    node2Interface: number,
  ): Promise<void> {
    return this.serialized(async () => {
      await this.ensureLab(path);
      this.requireSession("Conectar interfaces de la topología");
      await this.sessionRequest("POST", "/api/labs/session/networks/p2p", {
        json: {
          name: "",
          src_id: numericNodeId(node1Id),
          src_if: node1Interface,
          dest_id: numericNodeId(node2Id),
          dest_if: node2Interface,
        },
      });
    });
  }

  async disconnectNodes(path: string, nodeId: string, interfaceIndex: number): Promise<number> {
    return this.serialized(async () => {
      const numericId = numericNodeId(nodeId);
      await this.ensureLab(path);
      this.requireSession("Desconectar interfaces de la topología");
      const response = await this.sessionRequest("GET", "/api/labs/session/topology");
      const data = (responseData<Record<string, unknown>>(response) ?? {}) as Record<string, unknown>;
      const node = objectList(data.nodes).find(
        (candidate, index) => String(candidate.id ?? index + 1) === String(numericId),
      );
      if (!node) {
        throw new McpToolError("NOT_FOUND", `No existe el nodo '${nodeId}' en el laboratorio.`, {
          suggestion: "Llama a labs_list_nodes para ver los ids reales.",
        });
      }
      const ethernets = (node.ethernets ?? {}) as Record<string, Record<string, unknown>>;
      const ethernet = ethernets[String(interfaceIndex)];
      const networkId = num(ethernet?.network_id) ?? 0;
      if (!networkId) {
        throw new McpToolError(
          "OPERATION_FAILED",
          `La interfaz ${interfaceIndex} del nodo '${nodeId}' no está conectada.`,
          { suggestion: "Usa labs_list_nodes para ver los interfaces con networkId asignado." },
        );
      }
      await this.sessionRequest("POST", "/api/labs/session/networks/delete", { json: { id: networkId } });
      return networkId;
    });
  }

  async listRunningLabs(): Promise<LabRunning[]> {
    return this.serialized(() => this.fetchRunningLabs());
  }

  private async fetchRunningLabs(): Promise<LabRunning[]> {
    await this.ensureLogin();
    this.requireSession("Listar los laboratorios en ejecución");
    const headers: Record<string, string> = { "X-Requested-With": "XMLHttpRequest" };
    const csrf = this.http.csrfToken();
    if (csrf) headers["X-XSRF-TOKEN"] = csrf;
    let response: RawResponse;
    try {
      response = await this.sessionRequest("POST", "/store/public/admin/lab_sessions/filter", {
        json: {
          data: {
            page_number: 1,
            page_quantity: 500,
            page_total: 0,
            flag_filter_change: 1,
          },
        },
        headers,
      });
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const clean = raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      throw new McpToolError(
        "OPERATION_FAILED",
        `No se pudieron listar los laboratorios en ejecución: ${clean || "la respuesta del servidor no es válida (posible CSRF o sesión caducada)."}`,
        {
          suggestion:
            "Reinicia la sesión con labs_test_connection y reintenta. Si persiste, comprueba en PNetLab que el usuario puede ver todas las sesiones (rol administrador) y que el CAPTCHA está desactivado.",
        },
      );
    }
    const data = (responseData<Record<string, unknown>>(response) ?? {}) as Record<string, unknown>;
    const rows = Array.isArray(data.data_table) ? (data.data_table as Array<Record<string, unknown>>) : [];
    return rows.map((row) => ({
      sessionId: text(row.lab_session_id),
      labPath: text(row.lab_session_path),
      labId: text(row.lab_session_lid),
      pod: text(row.lab_session_pod),
      runningNodes: num(row.lab_session_running),
    }));
  }

  async stopLab(path: string): Promise<{ labPath: string; stoppedSessions: Array<string | null> }> {
    return this.serialized(async () => {
      await this.ensureLogin();
      this.requireSession("Parar un laboratorio");
      const normalized = normalizeLabPath(path);
      const running = await this.fetchRunningLabs();
      const sessions = running.filter((row) => row.labPath === normalized);
      const stoppedSessions: Array<string | null> = [];
      for (const session of sessions) {
        if (session.sessionId) {
          try {
            await this.sessionRequest("POST", "/api/labs/session/factory/stopNodes", {
              json: { lab_session: session.sessionId },
            });
          } catch {
          }
          try {
            await this.sessionRequest("POST", "/api/labs/session/factory/destroy", {
              json: { lab_session: session.sessionId },
            });
          } catch {
          }
        }
        stoppedSessions.push(session.sessionId);
      }
      this.currentLab = null;
      return { labPath: normalized, stoppedSessions };
    });
  }

  async createFolder(path: string, name: string): Promise<void> {
    return this.serialized(async () => {
      await this.ensureLogin();
      this.requireSession("Crear carpetas");
      const folder = normalizeFolder(path);
      const folderName = String(name ?? "").trim();
      if (!folderName || /[\\/\0]/.test(folderName) || folderName === "." || folderName === "..") {
        throw validationError("El nombre de la carpeta no es válido.", "Usa un nombre simple, sin barras ni '..'.");
      }
      await this.sessionRequest("POST", "/api/folders/add", { json: { path: folder, name: folderName } });
    });
  }

  async deleteFolder(folderPath: string): Promise<void> {
    return this.serialized(async () => {
      await this.ensureLogin();
      this.requireSession("Eliminar carpetas");
      const folder = normalizeFolder(folderPath);
      if (folder === "/") {
        throw validationError("No se puede eliminar la carpeta raíz.", "Indica una carpeta concreta, por ejemplo /User/laboratorios.");
      }
      await this.sessionRequest("POST", "/api/folders/delete", { json: { path: folder } });
    });
  }

  async cloneLab(sourcePath: string, name: string): Promise<string> {
    return this.serialized(async () => {
      await this.ensureLogin();
      this.requireSession("Clonar laboratorios");
      const source = normalizeLabPath(sourcePath);
      const cloneName = String(name ?? "").trim();
      if (!cloneName || /[\\/\0]/.test(cloneName) || cloneName === "." || cloneName === "..") {
        throw validationError("El nombre del clon no es válido.", "Usa un nombre simple, sin barras ni '..'.");
      }
      await this.sessionRequest("POST", "/api/labs", { json: { source, name: cloneName } });
      this.currentLab = null;
      return cloneName;
    });
  }

  async moveLab(path: string, folder: string): Promise<void> {
    return this.serialized(async () => {
      await this.ensureLogin();
      this.requireSession("Mover laboratorios");
      const source = normalizeLabPath(path);
      const destination = normalizeFolder(folder);
      await this.sessionRequest("POST", "/api/labs/move", {
        json: { path: source, new_path: destination },
      });
      this.currentLab = null;
    });
  }

  async renameLab(path: string, newName: string): Promise<string> {
    return this.serialized(async () => {
      await this.ensureLogin();
      this.requireSession("Renombrar laboratorios");
      const source = normalizeLabPath(path);
      const name = String(newName ?? "").trim().replace(/\.unl$/i, "");
      if (!name || /[\\/\0]/.test(name) || name === "." || name === "..") {
        throw validationError("El nuevo nombre no es válido.", "Usa un nombre simple, sin barras ni '..' y sin la extensión .unl.");
      }
      await this.sessionRequest("POST", "/api/labs/edit", { json: { path: source, data: { name } } });
      this.currentLab = null;
      return name;
    });
  }

  async downloadLab(path: string): Promise<LabBackup> {
    return this.serialized(async () => {
      const normalized = await this.ensureLab(path);
      this.requireSession("Descargar el respaldo de un laboratorio");
      const folder = normalized.slice(0, normalized.lastIndexOf("/")) || "/";
      const exported = await this.sessionRequest("POST", "/api/export", {
        json: { "0": normalized, path: folder },
      });
      const data = responseData<unknown>(exported);
      const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const rawZipPath =
        typeof data === "string" ? data : text(record.data) ?? text(record.path) ?? text(record.zip);
      if (!rawZipPath) {
        throw new McpToolError("OPERATION_FAILED", "La exportación no devolvió la ruta del zip.", {
          suggestion: "Comprueba en la interfaz web que el laboratorio se exporta correctamente.",
        });
      }
      let zipPath = rawZipPath.trim();
      if (!zipPath.startsWith("/")) zipPath = `/${zipPath}`;
      if (zipPath.includes("..")) {
        throw validationError("La ruta del zip devuelta por el servidor no es válida.");
      }
      const download = await this.http.request("GET", zipPath, { maxBytes: MAX_DOWNLOAD_BYTES });
      if (!responseOk(download) || download.buffer.length === 0) {
        throw new McpToolError("OPERATION_FAILED", `No se pudo descargar el zip: ${responseMessage(download)}`);
      }
      const serverName = zipPath.split("/").pop() ?? "";
      const fallback = `${labNameFromFile(normalized)}-${Date.now()}.zip`;
      const { filename, filePath } = confinedBackupPath(serverName, fallback);
      await fs.mkdir(labBackupDir(), { recursive: true });
      await fs.writeFile(filePath, download.buffer, { mode: 0o600 });
      return { filename, filePath, sizeBytes: download.buffer.length };
    });
  }

  async uploadLab(filename: string, folder: string): Promise<{ filename: string; folder: string; sizeBytes: number }> {
    return this.serialized(async () => {
      const { filename: safeName, filePath } = confinedBackupPath(filename, "import.zip");
      await this.ensureLogin();
      this.requireSession("Importar el respaldo de un laboratorio");
      const stats = await fs.stat(filePath).catch(() => null);
      if (!stats || !stats.isFile()) {
        throw new McpToolError("NOT_FOUND", `No existe el respaldo '${safeName}' en el directorio de datos del MCP.`, {
          suggestion: "Descarga primero el zip con labs_backup_download o copia el archivo al directorio de respaldos del MCP.",
        });
      }
      if (stats.size > MAX_UPLOAD_BYTES) {
        throw validationError(
          `El respaldo '${safeName}' ocupa ${stats.size} bytes y el máximo es ${MAX_UPLOAD_BYTES}.`,
          "Divide el laboratorio o usa un zip más pequeño.",
        );
      }
      const content = await fs.readFile(filePath).catch(() => null);
      if (!content) {
        throw new McpToolError("NOT_FOUND", `No se pudo leer el respaldo '${safeName}'.`);
      }
      const destination = normalizeFolder(folder);
      await this.sessionRequest("POST", "/api/import", {
        multipart: {
          fields: { path: destination },
          file: {
            field: "file",
            filename: safeName,
            contentType: "application/zip",
            data: content,
          },
        },
      });
      return { filename: safeName, folder: destination, sizeBytes: content.length };
    });
  }

  async consoleSend(
    path: string,
    nodeId: string,
    commands: string[],
    options: LabConsoleOptions = {},
  ): Promise<{ nodeId: string; linesSent: number; attempts: number }> {
    return this.serialized(async () => {
      await this.ensureLab(path);
      this.requireSession("La consola Guacamole");
      const settleMs = Math.max(0, options.settleMs ?? GUAC_DEFAULT_SETTLE_MS);
      const perLineMs = Math.max(0, options.perLineMs ?? GUAC_DEFAULT_PER_LINE_MS);
      const retries = Math.max(1, Math.min(5, options.retries ?? 3));
      const retryWaitMs = Math.max(0, options.retryWaitMs ?? 8_000);
      let last = "";
      for (let attempt = 1; attempt <= retries; attempt++) {
        let socket: WebSocket | null = null;
        try {
          socket = await this.openConsoleSocket(nodeId);
          const pump = this.pumpConsole(socket, null);
          try {
            await sleep(settleMs);
            for (const line of commands) {
              await this.typeConsoleLine(socket, line, perLineMs);
            }
            await sleep(500);
          } finally {
            pump.stop();
          }
          await this.closeConsole(socket);
          return { nodeId, linesSent: commands.length, attempts: attempt };
        } catch (error) {
          last = error instanceof Error ? error.message : String(error);
          if (socket) await this.closeConsole(socket);
          if (attempt < retries) await sleep(retryWaitMs);
        }
      }
      throw new McpToolError(
        "OPERATION_FAILED",
        `La consola del nodo '${nodeId}' no está disponible tras ${retries} intentos (conexión única). Último error: ${last}`,
        {
          suggestion:
            "Cierra cualquier pestaña de consola abierta para ese nodo en el navegador o reinicia el nodo para liberar su consola, y repite la llamada.",
        },
      );
    });
  }

  async consoleRead(
    path: string,
    nodeId: string,
    commands: string[] = [],
    options: LabConsoleOptions = {},
  ): Promise<Buffer> {
    return this.serialized(async () => {
      await this.ensureLab(path);
      this.requireSession("La consola Guacamole");
      const settleMs = Math.max(0, options.settleMs ?? GUAC_DEFAULT_SETTLE_MS);
      const perLineMs = Math.max(0, options.perLineMs ?? GUAC_DEFAULT_PER_LINE_MS);
      const captureMs = Math.max(200, options.captureMs ?? GUAC_DEFAULT_CAPTURE_MS);
      const socket = await this.openConsoleSocket(nodeId);
      const screen = new GuacScreen();
      const pump = this.pumpConsole(socket, (instruction) => screen.handle(instruction));
      try {
        await sleep(settleMs);
        if (commands.length > 0) {
          for (const line of commands) await this.typeConsoleLine(socket, line, perLineMs);
        } else {
          await this.typeConsoleLine(socket, "", perLineMs);
        }
        await sleep(captureMs);
      } finally {
        pump.stop();
        await this.closeConsole(socket);
      }
      const png = screen.png();
      if (!png) {
        throw new McpToolError(
          "OPERATION_FAILED",
          `La consola del nodo '${nodeId}' no devolvió ninguna imagen (el terminal no dibujó contenido).`,
          {
            suggestion:
              "Comprueba que el nodo está encendido y que no tiene otra consola abierta; reintenta o usa labs_console_send si solo necesitas escribir comandos.",
          },
        );
      }
      return png;
    });
  }

  private async openConsoleSocket(nodeId: string): Promise<WebSocket> {
    const numericId = numericNodeId(nodeId);
    const response = await this.sessionRequest(
      "GET",
      `/api/labs/session/console_guac_link?node_id=${numericId}`,
    );
    const data = responseData<unknown>(response);
    const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    const link =
      typeof data === "string"
        ? data.trim()
        : text(record.url) ?? text(record.link) ?? text(record.data) ?? "";
    const clientIndex = link.indexOf("/client/");
    const tokenIndex = link.indexOf("token=");
    if (clientIndex < 0 || tokenIndex < 0) {
      throw new McpToolError(
        "OPERATION_FAILED",
        "El servidor no devolvió un enlace de consola Guacamole válido.",
        { suggestion: "Comprueba que la consola HTML5 está disponible para ese nodo en la interfaz de PNetLab." },
      );
    }
    const encoded = link.slice(clientIndex + "/client/".length).split("?")[0] ?? "";
    const token = link.slice(tokenIndex + "token=".length).split("&")[0] ?? "";
    const decoded = Buffer.from(encoded, "base64").toString("utf8").split("\x00");
    const [guacId, guacType, dataSource] = decoded;
    if (!guacId || !token) {
      throw new McpToolError("OPERATION_FAILED", "El enlace de consola Guacamole está incompleto.");
    }
    const base = new URL(this.http.baseUrl);
    const scheme = base.protocol === "https:" ? "wss" : "ws";
    const prefix = base.pathname.replace(/\/+$/, "");
    const params = new URLSearchParams({
      token,
      GUAC_DATA_SOURCE: dataSource ?? "",
      GUAC_ID: guacId,
      GUAC_TYPE: guacType ?? "",
      GUAC_WIDTH: String(GUAC_FRAME_WIDTH),
      GUAC_HEIGHT: String(GUAC_FRAME_HEIGHT),
      GUAC_DPI: "96",
      GUAC_TIMEZONE: "UTC",
      GUAC_AUDIO: "audio/L16",
      GUAC_IMAGE: "image/png",
    });
    const url = `${scheme}://${base.host}${prefix}/html5/websocket-tunnel?${params.toString()}`;
    const cookie = this.http.cookieHeaderValue();
    const socket = new WebSocket(url, ["guacamole"], {
      headers: cookie ? { Cookie: cookie } : {},
      rejectUnauthorized: this.http.tlsVerify,
      handshakeTimeout: 15_000,
      maxPayload: 64 * 1024 * 1024,
      perMessageDeflate: false,
    });
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        socket.off("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        socket.off("open", onOpen);
        reject(error);
      };
      socket.once("open", onOpen);
      socket.once("error", onError);
    }).catch((error) => {
      throw unavailableError(
        `No se pudo abrir la consola Guacamole del nodo '${nodeId}': ${error instanceof Error ? error.message : String(error)}`,
        "Comprueba que el nodo está en ejecución y que no hay otra consola abierta para él (solo admite una conexión).",
      );
    });
    return socket;
  }

  private pumpConsole(
    socket: WebSocket,
    onInstruction: ((instruction: string[]) => void) | null,
  ): { stop: () => void } {
    let leftover = "";
    const listener = (data: WebSocket.RawData) => {
      const raw = Array.isArray(data)
        ? Buffer.concat(data).toString("utf8")
        : Buffer.isBuffer(data)
          ? data.toString("utf8")
          : String(data);
      const parsed = parseGuacInstructions(leftover + raw);
      leftover = parsed.leftover;
      for (const instruction of parsed.instructions) {
        if (instruction[0] === "sync") {
          try {
            socket.send(guacInstruction(...instruction));
          } catch {
            continue;
          }
        }
        if (onInstruction) {
          try {
            onInstruction(instruction);
          } catch {
            continue;
          }
        }
      }
    };
    socket.on("message", listener);
    return { stop: () => socket.off("message", listener) };
  }

  private async typeConsoleLine(socket: WebSocket, line: string, perLineMs: number): Promise<void> {
    for (const character of line) {
      const code = character.codePointAt(0) ?? 0;
      socket.send(guacInstruction("key", code, 1));
      socket.send(guacInstruction("key", code, 0));
      await sleep(20);
    }
    socket.send(guacInstruction("key", GUAC_KEY_ENTER, 1));
    socket.send(guacInstruction("key", GUAC_KEY_ENTER, 0));
    await sleep(perLineMs);
  }

  private async closeConsole(socket: WebSocket): Promise<void> {
    if (socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      socket.once("close", finish);
      try {
        socket.close();
      } catch {
        finish();
        return;
      }
      setTimeout(finish, 2_000).unref?.();
    });
  }
}

