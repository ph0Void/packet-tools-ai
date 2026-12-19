import { readFileSync } from "node:fs";
import path from "node:path";

import { APP_PACKAGE, ROOT_PACKAGE } from "../config.mjs";
import {
  appInstallCommand,
  appStartHint,
  ensureAppRuntime,
  findInstalledApp,
  readInstalledAppVersion,
} from "./app.mjs";
import { t } from "./i18n.mjs";
import { askConfirm } from "./prompt.mjs";
import { runNpmInstall } from "./spawn.mjs";
import {
  compareVersions,
  detectInstallMode,
  installCommandFor,
  isPrerelease,
  parseVersion,
  primaryBinName,
  projectRootFor,
  readGlobalRoot,
  readGlobalRootAsync,
} from "./version.mjs";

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

function appRegistryUrl() {
  const override = String(process.env.PACKET_TOOLS_APP_REGISTRY_URL ?? "").trim();
  if (override) return override;
  const rootOverride = String(process.env.PACKET_TOOLS_REGISTRY_URL ?? "").trim();
  if (rootOverride) return rootOverride;
  return `https://registry.npmjs.org/${encodeURIComponent(APP_PACKAGE)}/latest`;
}

function appTagsUrl() {
  const override = String(process.env.PACKET_TOOLS_APP_REGISTRY_TAGS_URL ?? "").trim();
  if (override) return override;
  const rootOverride = String(process.env.PACKET_TOOLS_REGISTRY_TAGS_URL ?? "").trim();
  if (rootOverride) return rootOverride;
  return `https://registry.npmjs.org/-/package/${encodeURIComponent(APP_PACKAGE)}/dist-tags`;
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

export function startCommandFor(mode, { binName = "packet-tools-ai" } = {}) {
  if (mode === "local") return `npx ${binName}`;
  if (mode === "npx") return installCommandFor("npx");
  return binName;
}

export function detectMode(packageRoot, { globalRoot } = {}) {
  const userAgent = String(process.env.npm_config_user_agent ?? "");
  const npmConfigGlobal = String(process.env.npm_config_global ?? "");
  const normalized = String(packageRoot ?? "").replace(/\\/g, "/");
  const skipGlobalRoot =
    npmConfigGlobal.trim() === "true" ||
    userAgent.includes("npx") ||
    /(^|\/)_npx(\/|$)/.test(normalized);
  const resolvedGlobalRoot =
    globalRoot !== undefined ? globalRoot : skipGlobalRoot ? "" : readGlobalRoot();
  return detectInstallMode({
    packageRoot,
    cwd: process.cwd(),
    userAgent,
    npmConfigGlobal,
    globalRoot: resolvedGlobalRoot,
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

const FLAG_ALIASES = {
  "-check": "--check",
  "-json": "--json",
  "-yes": "--yes",
  "-y": "--yes",
  "-pre": "--pre",
  "-help": "--help",
  "-h": "--help",
};

function parseFlags(args) {
  const options = { check: false, json: false, yes: false, pre: false, help: false };
  const unknown = [];
  for (const raw of args) {
    const original = String(raw);
    const arg = FLAG_ALIASES[original] ?? original;
    if (arg === "--check") options.check = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--yes" || arg === "-y") options.yes = true;
    else if (arg === "--pre") options.pre = true;
    else if (arg === "--help") options.help = true;
    else unknown.push(original);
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
    t("update.usage.app"),
  ].join("\n");
}

function computeUpdateAvailable(current, latest, pre) {
  if (!latest || !parseVersion(latest)) return false;
  if (isPrerelease(latest) && !isPrerelease(current) && !pre) return false;
  return compareVersions(latest, current) > 0;
}

function appTagFor(latest) {
  return isPrerelease(latest) ? "next" : "latest";
}

function appStatus(info, { latest = null, tag = "latest", updateAvailable = false, error } = {}) {
  const status = {
    installed: Boolean(info),
    kind: info?.kind ?? null,
    dir: info?.packageDir ?? null,
    current: info?.version ?? null,
    latest,
    updateAvailable,
    action:
      updateAvailable && info && info.kind !== "local" ? appInstallCommand(info.kind, tag) : null,
  };
  if (error) status.error = error;
  return status;
}

export async function getUpdateStatus({
  packageRoot = process.cwd(),
  pre = false,
  timeoutMs = 10000,
  fetchImpl = fetch,
} = {}) {
  const root = String(packageRoot ?? process.cwd());
  const current = currentVersion(root);
  const globalRoot = await readGlobalRootAsync({ timeoutMs: Math.min(timeoutMs, 2000) });
  const mode = detectMode(root, { globalRoot });
  const installedApp = findInstalledApp({ globalRoot });

  const rootPromise = resolveLatestVersion({
    pre,
    stableUrl: defaultRegistryUrl(),
    tagsUrl: defaultTagsUrl(),
    timeoutMs,
    fetchImpl,
  });
  const appPromise = installedApp
    ? resolveLatestVersion({
        pre,
        stableUrl: appRegistryUrl(),
        tagsUrl: appTagsUrl(),
        timeoutMs,
        fetchImpl,
      }).then(
        (result) => ({ result }),
        (error) => ({ error: error?.message ?? String(error) }),
      )
    : Promise.resolve(null);

  const [resolved, appResolved] = await Promise.all([rootPromise, appPromise]);
  const { version: latest, tag } = resolved;
  const updateAvailable = computeUpdateAvailable(current, latest, pre);

  let app;
  if (!installedApp) {
    app = appStatus(null);
  } else if (appResolved?.error) {
    app = appStatus(installedApp, { error: appResolved.error });
  } else {
    const appLatest = appResolved?.result?.version ?? null;
    const appTag = appResolved?.result?.tag ?? "latest";
    const appUpdateAvailable = computeUpdateAvailable(installedApp.version ?? "0.0.0", appLatest, pre);
    app = appStatus(installedApp, { latest: appLatest, tag: appTag, updateAvailable: appUpdateAvailable });
  }

  return {
    current,
    latest,
    tag,
    updateAvailable,
    mode,
    action: buildUpdateAction({ mode, updateAvailable, tag }),
    app,
  };
}

export async function checkForMenuUpdates({
  packageRoot = process.cwd(),
  timeoutMs = 2000,
  pre = false,
} = {}) {
  try {
    const status = await getUpdateStatus({ packageRoot, timeoutMs, pre });
    return {
      current: status.current,
      latest: status.latest,
      updateAvailable: status.updateAvailable,
      mode: status.mode,
      action: status.action,
      app: status.app,
    };
  } catch {
    return null;
  }
}

async function performInstall({ mode, tag, latest, cwd, out, err, binName }) {
  const manual = installCommandFor(mode, { tag });
  out(t("update.running", { command: manual }));
  const code = await runNpmInstall(installArgs(mode, tag), { cwd });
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
  const command = startCommandFor(mode, { binName });
  if (installed && compareVersions(installed, latest) >= 0) {
    out(t("update.success", { version: installed, command }));
    return 0;
  }
  out(t("update.unverified", { version: installed ?? t("update.versionUnknown"), command }));
  return 0;
}

async function performAppInstall({ app, latest, mode, binName, out, err }) {
  const appTag = appTagFor(app.latest);
  const manual = appInstallCommand(app.kind, appTag);
  let cwd;
  try {
    cwd = app.kind === "managed" ? ensureAppRuntime() : process.cwd();
  } catch (error) {
    err(error?.message ?? String(error));
    err(t("update.app.manual", { command: manual }));
    return 1;
  }
  const args =
    app.kind === "managed"
      ? ["install", "--no-audit", "--no-fund", `${APP_PACKAGE}@${appTag}`]
      : ["install", "-g", `${APP_PACKAGE}@${appTag}`];
  out(t("update.app.running", { command: manual }));
  const code = await runNpmInstall(args, { cwd });
  if (code === "ENOENT") {
    err(t("update.npmMissing"));
    err(t("update.app.manual", { command: manual }));
    return 1;
  }
  if (code !== 0) {
    err(t("update.app.failed", { code }));
    err(t("update.app.manual", { command: manual }));
    return 1;
  }
  const installed = readInstalledAppVersion({ kind: app.kind, packageDir: app.dir });
  const command = appStartHint(mode, { binName });
  if (installed && compareVersions(installed, latest) >= 0) {
    out(t("update.app.success", { version: installed, command }));
    return 0;
  }
  out(t("update.app.unverified", { version: installed ?? t("update.versionUnknown"), command }));
  return 0;
}

function printAppStatus(app, out) {
  if (!app.installed) {
    out(t("update.app.notInstalled"));
    return;
  }
  out(
    t("update.app.installed", {
      kind: app.kind,
      dir: app.dir,
      version: app.current ?? t("update.versionUnknown"),
    }),
  );
  if (app.latest) out(t("update.app.latest", { version: app.latest }));
  if (app.error) out(t("update.app.checkFailed", { error: app.error }));
}

async function applyUpdates({
  rootInstallable,
  appInstallable,
  rootPendingUnknown,
  mode,
  tag,
  latest,
  app,
  installDir,
  binName,
  out,
  err,
}) {
  let failed = rootPendingUnknown;
  if (rootInstallable) {
    const code = await performInstall({ mode, tag, latest, cwd: installDir, out, err, binName });
    if (code !== 0) failed = true;
  }
  if (appInstallable) {
    const code = await performAppInstall({ app, latest: app.latest, mode, binName, out, err });
    if (code !== 0) failed = true;
  }
  return failed ? 1 : 0;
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
  const binName = primaryBinName(packageRoot);
  const installDir =
    mode === "local" ? projectRootFor(packageRoot) || process.cwd() : process.cwd();

  if (!options.json) out(t("update.checking"));

  let status;
  try {
    status = await getUpdateStatus({ packageRoot, pre: options.pre });
  } catch (error) {
    const message = error?.message ?? String(error);
    if (options.json) {
      out(
        JSON.stringify({
          current,
          latest: null,
          updateAvailable: false,
          mode,
          action: null,
          error: message,
          app: null,
        }),
      );
    } else {
      err(t("update.offline", { error: message }));
    }
    return 1;
  }

  const { latest, tag, updateAvailable, action, app } = status;
  if (options.json) {
    out(JSON.stringify({ current, latest, updateAvailable, mode, action, app }));
    return 0;
  }

  out(t("update.current", { version: current }));
  out(t("update.latest", { version: latest }));
  out(t(`update.mode.${mode}`));
  printAppStatus(app, out);

  const rootInstallable = updateAvailable && mode !== "npx" && mode !== "unknown";
  const appInstallable = Boolean(
    app.installed && app.updateAvailable && (app.kind === "managed" || app.kind === "global"),
  );
  const rootPendingUnknown = updateAvailable && mode === "unknown";

  if (!updateAvailable && !appInstallable) {
    out(t("update.none", { current, latest }));
    if (app.installed) out(t("update.app.none", { version: app.current ?? t("update.versionUnknown") }));
    return 0;
  }

  if (updateAvailable) out(t("update.available", { current, latest }));
  if (appInstallable) out(t("update.app.available", { current: app.current, latest: app.latest }));
  if (options.check) return 0;

  if (updateAvailable && mode === "npx") {
    out(t("update.npxHint", { command: installCommandFor("npx") }));
  }
  if (rootPendingUnknown) {
    out(t("update.manual", { command: installCommandFor("unknown", { tag }) }));
  }

  if (!rootInstallable && !appInstallable) return rootPendingUnknown ? 1 : 0;

  const updates = {
    rootInstallable,
    appInstallable,
    rootPendingUnknown,
    mode,
    tag,
    latest,
    app,
    installDir,
    binName,
    out,
    err,
  };
  if (options.yes) return applyUpdates(updates);

  if (isInteractive()) {
    const confirmed = await askConfirm(t("update.confirm"));
    if (confirmed !== true) {
      out(t("update.cancelled"));
      return 0;
    }
    return applyUpdates(updates);
  }

  if (rootInstallable) out(t("update.manual", { command: action ?? installCommandFor(mode, { tag }) }));
  if (appInstallable) {
    out(t("update.app.manual", { command: appInstallCommand(app.kind, appTagFor(app.latest)) }));
  }
  return 1;
}
