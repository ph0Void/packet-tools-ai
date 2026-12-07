import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { ROOT_PACKAGE } from "../config.mjs";
import { t } from "./i18n.mjs";
import { askConfirm } from "./prompt.mjs";
import {
  compareVersions,
  detectInstallMode,
  installCommandFor,
  isPrerelease,
  parseVersion,
  projectRootFor,
} from "./version.mjs";

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

function installTimeoutMs() {
  const parsed = Number.parseInt(String(process.env.PACKET_TOOLS_INSTALL_TIMEOUT_MS ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : INSTALL_TIMEOUT_MS;
}

function shellQuote(value) {
  const text = String(value);
  if (process.platform === "win32") {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return `'${text.replace(/'/g, "'\\''")}'`;
}

function defaultRegistryUrl() {
  const override = String(process.env.PACKET_TOOLS_REGISTRY_URL ?? "").trim();
  if (override) return override;
  return `https://registry.npmjs.org/${encodeURIComponent(ROOT_PACKAGE)}/latest`;
}

function defaultTagsUrl() {
  const override = String(process.env.PACKET_TOOLS_REGISTRY_TAGS_URL ?? "").trim();
  if (override) return override;
  return `https://registry.npmjs.org/-/package/${encodeURIComponent(ROOT_PACKAGE)}/dist-tags`;
}

async function fetchJson(url, { timeoutMs = 10000, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(`timeout after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!response || response.status !== 200) {
    throw new Error(`HTTP ${response?.status ?? "unavailable"}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("invalid JSON response");
  }
}

export async function fetchLatestVersion({
  registryUrl = defaultRegistryUrl(),
  timeoutMs = 10000,
  fetchImpl = fetch,
} = {}) {
  const data = await fetchJson(registryUrl, { timeoutMs, fetchImpl });
  const version = data?.version ?? data?.["dist-tags"]?.latest ?? null;
  if (!version || !parseVersion(version)) {
    throw new Error("missing version in registry response");
  }
  return String(version);
}

export async function fetchDistTags({
  tagsUrl = defaultTagsUrl(),
  timeoutMs = 10000,
  fetchImpl = fetch,
} = {}) {
  const data = await fetchJson(tagsUrl, { timeoutMs, fetchImpl });
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("invalid dist-tags response");
  }
  return data;
}

export async function resolveLatestVersion({
  pre = false,
  stableUrl,
  tagsUrl,
  timeoutMs = 10000,
  fetchImpl = fetch,
} = {}) {
  const stable = await fetchLatestVersion({ registryUrl: stableUrl, timeoutMs, fetchImpl });
  if (!pre) return { version: stable, tag: "latest" };
  try {
    const tags = await fetchDistTags({ tagsUrl, timeoutMs, fetchImpl });
    const next = tags.next;
    if (next && parseVersion(next) && compareVersions(next, stable) > 0) {
      return { version: String(next), tag: "next" };
    }
  } catch {}
  return { version: stable, tag: "latest" };
}

export function buildUpdateAction({ mode, updateAvailable, tag = "latest" }) {
  if (!updateAvailable) return null;
  if (mode === "unknown") return null;
  if (mode === "npx") return installCommandFor("npx");
  return installCommandFor(mode, { tag });
}

function installArgs(mode, tag = "latest") {
  const spec = `${ROOT_PACKAGE}@${tag}`;
  if (mode === "local") return ["install", spec];
  return ["install", "-g", spec];
}

function startCommandFor(mode) {
  if (mode === "local") return "npx packet-tools-ai";
  if (mode === "npx") return installCommandFor("npx");
  return "packet-tools-ai";
}

function readGlobalRoot() {
  const command = ["npm", "root", "-g"].map(shellQuote).join(" ");
  try {
    return execFileSync(command, {
      shell: true,
      timeout: 10000,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

function detectMode(packageRoot) {
  const userAgent = String(process.env.npm_config_user_agent ?? "");
  const npmConfigGlobal = String(process.env.npm_config_global ?? "");
  const normalized = String(packageRoot ?? "").replace(/\\/g, "/");
  const skipGlobalRoot =
    npmConfigGlobal.trim() === "true" ||
    userAgent.includes("npx") ||
    /(^|\/)_npx(\/|$)/.test(normalized);
  return detectInstallMode({
    packageRoot,
    cwd: process.cwd(),
    userAgent,
    npmConfigGlobal,
    globalRoot: skipGlobalRoot ? "" : readGlobalRoot(),
  });
}

function currentVersion(packageRoot) {
  try {
    const raw = readFileSync(path.join(packageRoot, "package.json"), "utf8");
    const version = JSON.parse(raw).version;
    return parseVersion(version) ? String(version) : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function isInteractive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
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
  } catch {}
}

function spawnInstall(command, args, cwd) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer = null;
    let killTimer = null;
    let child;
    const onSigint = () => {
      killTree(child, "SIGINT");
      finish(130);
    };
    const onSigterm = () => {
      killTree(child, "SIGTERM");
      finish(143);
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      resolve(result);
    };
    try {
      const line = [command, ...args].map(shellQuote).join(" ");
      child = spawn(line, {
        stdio: "inherit",
        shell: true,
        cwd,
        detached: process.platform !== "win32",
      });
    } catch {
      finish(1);
      return;
    }
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    child.on("error", (error) => finish(error?.code === "ENOENT" ? "ENOENT" : 1));
    child.on("exit", (code) => finish(timedOut ? 1 : code === 127 ? "ENOENT" : code ?? 1));
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child, "SIGTERM");
      killTimer = setTimeout(() => finish(1), 1000);
      killTimer.unref?.();
    }, installTimeoutMs());
    timer.unref?.();
  });
}

function readInstalledVersion(mode, baseDir) {
  let file = "";
  if (mode === "global") {
    const root = readGlobalRoot();
    if (root) file = path.join(root, "@packet-tools-ai", "root", "package.json");
  } else if (mode === "local") {
    file = path.join(baseDir, "node_modules", "@packet-tools-ai", "root", "package.json");
  }
  if (!file) return null;
  try {
    const version = JSON.parse(readFileSync(file, "utf8")).version;
    if (typeof version === "string" && version) return version;
  } catch {}
  return null;
}

function parseFlags(args) {
  const options = { check: false, json: false, yes: false, pre: false, help: false };
  const unknown = [];
  for (const raw of args) {
    const arg = String(raw);
    if (arg === "--check") options.check = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--yes" || arg === "-y") options.yes = true;
    else if (arg === "--pre") options.pre = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else unknown.push(arg);
  }
  return { options, unknown };
}

function usageText() {
  return [
    t("help.usage"),
    "  packet-tools-ai update",
    "  packet-tools-ai update --check",
    "  packet-tools-ai update --json",
    "  packet-tools-ai update --yes",
    "  packet-tools-ai update --pre",
    "  packet-tools-ai update --help",
  ].join("\n");
}

function computeUpdateAvailable(current, latest, pre) {
  if (isPrerelease(latest) && !isPrerelease(current) && !pre) return false;
  return compareVersions(latest, current) > 0;
}

function statusPayload({ current, latest, updateAvailable, mode, action, error }) {
  const payload = { current, latest, updateAvailable, mode, action };
  if (error !== undefined) payload.error = error;
  return payload;
}

async function performInstall({ mode, tag, latest, cwd, out, err }) {
  const npmBin = process.env.PACKET_TOOLS_NPM_BIN || "npm";
  const args = installArgs(mode, tag);
  const manual = installCommandFor(mode, { tag });
  if (/[\\/]/.test(npmBin) && !existsSync(npmBin)) {
    err(t("update.npmMissing"));
    err(t("update.manual", { command: manual }));
    return 1;
  }
  out(t("update.running", { command: manual }));
  const code = await spawnInstall(npmBin, args, cwd);
  if (code === "ENOENT") {
    err(t("update.npmMissing"));
    err(t("update.manual", { command: manual }));
    return 1;
  }
  if (code !== 0) {
    err(t("update.failed", { code }));
    err(t("update.eacces", { command: manual }));
    return 1;
  }
  const installed = readInstalledVersion(mode, cwd);
  const command = startCommandFor(mode);
  if (installed && compareVersions(installed, latest) >= 0) {
    out(t("update.success", { version: installed, command }));
    return 0;
  }
  out(t("update.unverified", { version: installed ?? t("update.versionUnknown"), command }));
  return 0;
}

export async function runUpdate({
  args = [],
  packageRoot = process.cwd(),
  out = console.log,
  err = console.error,
} = {}) {
  const { options, unknown } = parseFlags(args);
  if (options.help) {
    out(usageText());
    return 0;
  }
  if (unknown.length > 0) {
    err(t("update.unknownFlag", { flag: unknown[0] }));
    err(usageText());
    return 1;
  }

  const current = currentVersion(packageRoot);
  const mode = detectMode(packageRoot);
  const installDir =
    mode === "local" ? projectRootFor(packageRoot) || process.cwd() : process.cwd();

  if (!options.json) out(t("update.checking"));

  let latest;
  let tag;
  try {
    ({ version: latest, tag } = await resolveLatestVersion({ pre: options.pre }));
  } catch (error) {
    const message = error?.message ?? String(error);
    if (options.json) {
      out(JSON.stringify(statusPayload({ current, latest: null, updateAvailable: false, mode, action: null, error: message })));
    } else {
      err(t("update.offline", { error: message }));
    }
    return 1;
  }

  const updateAvailable = computeUpdateAvailable(current, latest, options.pre);
  const action = buildUpdateAction({ mode, updateAvailable, tag });

  if (options.json) {
    out(JSON.stringify(statusPayload({ current, latest, updateAvailable, mode, action })));
    return 0;
  }

  out(t("update.current", { version: current }));
  out(t("update.latest", { version: latest }));
  out(t(`update.mode.${mode}`));

  if (!updateAvailable) {
    out(t("update.none", { current, latest }));
    return 0;
  }

  out(t("update.available", { current, latest }));
  if (options.check) return 0;

  if (mode === "npx") {
    out(t("update.npxHint", { command: installCommandFor("npx") }));
    return 0;
  }

  if (mode === "unknown") {
    out(t("update.manual", { command: installCommandFor(mode, { tag }) }));
    return 1;
  }

  const command = action ?? installCommandFor(mode, { tag });

  if (options.yes) {
    return performInstall({ mode, tag, latest, cwd: installDir, out, err });
  }

  if (isInteractive()) {
    const confirmed = await askConfirm(t("update.confirm"));
    if (confirmed !== true) {
      out(t("update.cancelled"));
      return 0;
    }
    return performInstall({ mode, tag, latest, cwd: installDir, out, err });
  }

  out(t("update.manual", { command }));
  return 1;
}
