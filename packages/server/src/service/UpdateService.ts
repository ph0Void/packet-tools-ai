import { timingSafeEqual } from "node:crypto";
import { getCurrentVersion, isNewerVersion, normalizeVersion, parseVersion } from "@/utils/AppVersion";

export type UpdateRuntime = "desktop" | "app" | "web";

export interface UpdateStatus {
  runtime: UpdateRuntime;
  platform: string;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  canSelfUpdate: boolean;
  releaseUrl: string | null;
  releaseNotes: string | null;
  checkedAt: string;
  lastUpdateError: string | null;
}

interface UpdateSourceResult {
  latestVersion: string | null;
  releaseUrl: string | null;
  releaseNotes: string | null;
}

interface UpdateCacheEntry {
  key: string;
  expiresAt: number;
  checkedAt: string;
  result: UpdateSourceResult;
}

export type LauncherUpdateMessage = {
  type: "packet-tools:update";
  version: string;
  requestedAt: number;
};

export type LauncherSender = (message: LauncherUpdateMessage) => unknown;

const UPDATE_CACHE_TTL_MS = 10 * 60 * 1000;
const UPDATE_FETCH_TIMEOUT_MS = 10_000;
const RELEASE_NOTES_MAX_CHARS = 4000;
const RELEASES_URL = "https://github.com/ph0Void/packet-tools-ai/releases";
const NPM_LATEST_URL = `https://registry.npmjs.org/${encodeURIComponent("@packet-tools-ai/app")}/latest`;
const GITHUB_LATEST_URL = "https://api.github.com/repos/ph0Void/packet-tools-ai/releases/latest";

let cache: UpdateCacheEntry | null = null;
let updateRequested = false;
let launcherSender: LauncherSender | null = null;
let lastUpdateErrorCleared = false;

export function getRuntime(): UpdateRuntime {
  const raw = (process.env.PACKET_TOOLS_RUNTIME ?? "").trim().toLowerCase();
  return raw === "app" || raw === "desktop" ? raw : "web";
}

function readUpdateToken(): string {
  const raw = process.env.PACKET_TOOLS_UPDATE_TOKEN;
  if (typeof raw !== "string") return "";
  return raw.trim();
}

export function isValidUpdateToken(token: unknown): boolean {
  if (typeof token !== "string") return false;
  const provided = token.trim();
  const expected = readUpdateToken();
  if (!provided || !expected) return false;
  const providedBuffer = Buffer.from(provided, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  if (providedBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(providedBuffer, expectedBuffer);
}

export function isSelfUpdateCapable(runtime: UpdateRuntime = getRuntime()): boolean {
  return (
    runtime === "app" &&
    process.env.PACKET_TOOLS_SELF_UPDATE === "1" &&
    process.env.PACKET_TOOLS_LAUNCHER_IPC === "1" &&
    readUpdateToken().length > 0
  );
}

function emptyResult(): UpdateSourceResult {
  return { latestVersion: null, releaseUrl: null, releaseNotes: null };
}

function readLastUpdateError(): string | null {
  if (lastUpdateErrorCleared) return null;
  const raw = process.env.PACKET_TOOLS_UPDATE_ERROR;
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value ? value : null;
}

export function clearLastUpdateError(): void {
  lastUpdateErrorCleared = true;
}

function buildStatus(
  runtime: UpdateRuntime,
  currentVersion: string,
  checkedAt: string,
  result: UpdateSourceResult,
): UpdateStatus {
  const latestVersion = result.latestVersion;
  return {
    runtime,
    platform: process.platform,
    currentVersion,
    latestVersion,
    updateAvailable: latestVersion !== null && isNewerVersion(latestVersion, currentVersion),
    canSelfUpdate: isSelfUpdateCapable(runtime),
    releaseUrl: result.releaseUrl,
    releaseNotes: result.releaseNotes,
    checkedAt,
    lastUpdateError: readLastUpdateError(),
  };
}

async function fetchJson(url: string, accept: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPDATE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { accept, "user-agent": "packet-tools" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatest(runtime: UpdateRuntime): Promise<UpdateSourceResult> {
  try {
    if (runtime === "app") {
      const payload = (await fetchJson(NPM_LATEST_URL, "application/json")) as { version?: unknown } | null;
      const version = normalizeVersion(typeof payload?.version === "string" ? payload.version : "");
      if (!parseVersion(version)) return emptyResult();
      return { latestVersion: version, releaseUrl: RELEASES_URL, releaseNotes: null };
    }
    const payload = (await fetchJson(GITHUB_LATEST_URL, "application/vnd.github+json")) as {
      tag_name?: unknown;
      html_url?: unknown;
      body?: unknown;
      draft?: unknown;
      prerelease?: unknown;
    } | null;
    if (!payload || payload.draft === true || payload.prerelease === true) return emptyResult();
    const tag = typeof payload.tag_name === "string" ? payload.tag_name.trim() : "";
    const version = normalizeVersion(tag);
    if (!parseVersion(version)) return emptyResult();
    const htmlUrl =
      typeof payload.html_url === "string" && payload.html_url.trim()
        ? payload.html_url.trim()
        : `${RELEASES_URL}/tag/${encodeURIComponent(tag)}`;
    const notes = typeof payload.body === "string" ? payload.body.trim() : "";
    return {
      latestVersion: version,
      releaseUrl: htmlUrl,
      releaseNotes: notes ? notes.slice(0, RELEASE_NOTES_MAX_CHARS) : null,
    };
  } catch {
    return emptyResult();
  }
}

export async function getUpdateStatus({ force = false }: { force?: boolean } = {}): Promise<UpdateStatus> {
  const runtime = getRuntime();
  const currentVersion = getCurrentVersion();
  const key = `${runtime}|${currentVersion}`;
  if (!force && cache && cache.key === key && cache.expiresAt > Date.now()) {
    return buildStatus(runtime, currentVersion, cache.checkedAt, cache.result);
  }
  const checkedAt = new Date().toISOString();
  const result = await fetchLatest(runtime);
  cache = { key, expiresAt: Date.now() + UPDATE_CACHE_TTL_MS, checkedAt, result };
  return buildStatus(runtime, currentVersion, checkedAt, result);
}

export function fallbackUpdateStatus(): UpdateStatus {
  const runtime = getRuntime();
  return buildStatus(runtime, getCurrentVersion(), new Date().toISOString(), emptyResult());
}

export function resetUpdateCacheForTests(): void {
  cache = null;
  updateRequested = false;
  launcherSender = null;
  lastUpdateErrorCleared = false;
}

export function setLauncherSenderForTests(sender: LauncherSender | null): void {
  launcherSender = sender;
}

export function isUpdateRequested(): boolean {
  return updateRequested;
}

export function canSendLauncherUpdate(): boolean {
  if (!isSelfUpdateCapable()) return false;
  if (launcherSender) return true;
  return typeof process.send === "function" && process.connected !== false;
}

export function requestLauncherUpdate(version: string, sender?: LauncherSender): boolean {
  if (updateRequested) return true;
  if (!canSendLauncherUpdate()) return false;
  const normalized = normalizeVersion(version);
  if (!parseVersion(normalized)) return false;
  const target =
    sender ??
    launcherSender ??
    (typeof process.send === "function"
      ? (message: LauncherUpdateMessage) => process.send?.(message)
      : null);
  if (!target) return false;
  try {
    const result = target({ type: "packet-tools:update", version: normalized, requestedAt: Date.now() });
    if (result === false) return false;
    updateRequested = true;
    return true;
  } catch {
    return false;
  }
}
