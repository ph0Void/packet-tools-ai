import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { APP_PACKAGE, ROOT_PACKAGE } from "../config.mjs";
import { homeDir, isSandboxed } from "./paths.mjs";
import { runNpmInstall } from "./spawn.mjs";
import { readGlobalRoot } from "./version.mjs";

const APP_BIN = "packet-tools-ai-app";
const APP_RELATIVE_DIR = path.join("node_modules", "@packet-tools-ai", "app");

function samePath(left, right) {
  const normalize = (value) =>
    String(value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return Boolean(left && right) && normalize(left) === normalize(right);
}

export function appRuntimeDir() {
  const override = String(process.env.PACKET_TOOLS_APP_RUNTIME_DIR ?? "").trim();
  if (override) return path.resolve(override);
  return path.join(homeDir(), ".packet-tools", "app-runtime");
}

export function ensureAppRuntime() {
  const dir = appRuntimeDir();
  mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, "package.json");
  if (!existsSync(manifest)) {
    writeFileSync(
      manifest,
      `${JSON.stringify({ name: "packet-tools-app-runtime", private: true }, null, 2)}\n`,
      "utf8",
    );
  }
  return dir;
}

function inspectApp(packageDir, kind) {
  if (!packageDir || !existsSync(packageDir)) return null;
  try {
    const metadata = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
    const bin = metadata.bin;
    let candidate = "bin/launch.mjs";
    if (typeof bin === "string" && bin) candidate = bin;
    else if (bin && typeof bin === "object" && !Array.isArray(bin)) {
      candidate = bin[APP_BIN] ?? Object.values(bin)[0] ?? candidate;
    }
    let launcher = path.isAbsolute(candidate) ? candidate : path.resolve(packageDir, candidate);
    if (!existsSync(launcher)) {
      const fallback = path.join(packageDir, "bin", "launch.mjs");
      if (!existsSync(fallback)) return null;
      launcher = fallback;
    }
    const version = typeof metadata.version === "string" && metadata.version ? metadata.version : null;
    return { kind, packageDir, launcher, version };
  } catch {
    return null;
  }
}

function globalRootFor(globalRoot) {
  const root = globalRoot !== undefined ? globalRoot : readGlobalRoot();
  const override = Object.prototype.hasOwnProperty.call(process.env, "PACKET_TOOLS_GLOBAL_ROOT");
  if (!root || (isSandboxed() && !override)) return "";
  return root;
}

export function findGlobalApp({ globalRoot } = {}) {
  const root = globalRootFor(globalRoot);
  return root ? inspectApp(path.join(root, "@packet-tools-ai", "app"), "global") : null;
}

export function findGlobalRootPackage({ globalRoot } = {}) {
  const root = globalRootFor(globalRoot);
  if (!root) return null;
  const dir = path.join(root, "@packet-tools-ai", "root");
  return existsSync(path.join(dir, "package.json")) ? dir : null;
}

export function findInstalledApp({ globalRoot } = {}) {
  return findGlobalApp({ globalRoot }) ?? inspectApp(path.join(appRuntimeDir(), APP_RELATIVE_DIR), "managed");
}

export function findBundledApp() {
  try {
    const require = createRequire(import.meta.url);
    const manifest = require.resolve(`${APP_PACKAGE}/package.json`);
    return inspectApp(path.dirname(manifest), "local");
  } catch {
    return null;
  }
}

export function detectApp() {
  return findBundledApp() ?? findInstalledApp();
}

export function readInstalledAppVersion(info = {}) {
  const found = findInstalledApp();
  if (
    found &&
    (!info.kind || found.kind === info.kind) &&
    (!info.packageDir || samePath(found.packageDir, info.packageDir))
  ) {
    return found.version;
  }
  if (info.packageDir) return readAppVersion(info.packageDir);
  if (info.kind === "global") {
    const root = readGlobalRoot();
    if (root) return readAppVersion(path.join(root, "@packet-tools-ai", "app"));
    return null;
  }
  return readAppVersion(path.join(appRuntimeDir(), APP_RELATIVE_DIR));
}

function readAppVersion(packageDir) {
  try {
    const version = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")).version;
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

export async function installManagedApp({ tag = "latest", out = console.log, err = console.error } = {}) {
  let dir;
  try {
    dir = ensureAppRuntime();
  } catch (error) {
    err(error?.message ?? String(error));
    return { code: 1 };
  }
  const spec = `${APP_PACKAGE}@${tag}`;
  const code = await runNpmInstall(["install", "--no-audit", "--no-fund", spec], { cwd: dir });
  return { code };
}

export function globalInstallSpecs({ includeRoot = false, tag = "latest" } = {}) {
  return [
    ...(includeRoot ? [`${ROOT_PACKAGE}@${tag}`] : []),
    `${APP_PACKAGE}@${tag}`,
  ];
}

export function globalInstallCommand(options) {
  return `npm install -g ${globalInstallSpecs(options).join(" ")}`;
}

export async function installGlobalPackages(options) {
  const code = await runNpmInstall(["install", "-g", ...globalInstallSpecs(options)]);
  return { code };
}

export function appInstallCommand(kind, tag = "latest") {
  const spec = `${APP_PACKAGE}@${tag}`;
  if (kind === "managed") {
    const dir = `"${appRuntimeDir().replace(/"/g, '""')}"`;
    return `npm install --prefix ${dir} ${spec}`;
  }
  if (kind === "global") return `npm install -g ${spec}`;
  return `npx -y --package=${spec} ${APP_BIN}`;
}

export function appStartHint(mode, { binName = "packet-tools-ai" } = {}) {
  if (mode === "global") return `${binName} --web`;
  if (mode === "local") return `npx ${binName} --web`;
  return `npx -y --package=${ROOT_PACKAGE}@latest ${binName} --web`;
}
