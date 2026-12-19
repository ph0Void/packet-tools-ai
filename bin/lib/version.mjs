import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ROOT_PACKAGE } from "../config.mjs";
import { isSandboxed } from "./paths.mjs";

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function npmBin() {
  return process.env.PACKET_TOOLS_NPM_BIN || "npm";
}

export function shellQuote(value) {
  const text = String(value);
  if (process.platform === "win32") {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return `'${text.replace(/'/g, "'\\''")}'`;
}

export function shellCommandToken(value) {
  const text = String(value);
  if (process.platform !== "win32") return shellQuote(text);
  if (/[\s&|<>^()"]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function parseVersion(value) {
  if (value === null || value === undefined) return null;
  const match = VERSION_PATTERN.exec(String(value).trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? null,
  };
}

export function isPrerelease(value) {
  const parsed = parseVersion(value);
  return Boolean(parsed && parsed.prerelease);
}

function comparePrerelease(left, right) {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const a = left.split(".");
  const b = right.split(".");
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index] === undefined) return -1;
    if (b[index] === undefined) return 1;
    const numericA = /^\d+$/.test(a[index]);
    const numericB = /^\d+$/.test(b[index]);
    if (numericA && numericB) {
      const diff = Number.parseInt(a[index], 10) - Number.parseInt(b[index], 10);
      if (diff !== 0) return diff < 0 ? -1 : 1;
      continue;
    }
    if (numericA) return -1;
    if (numericB) return 1;
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

function normalizePath(value) {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

function isInside(root, parent) {
  return Boolean(parent) && (root === parent || root.startsWith(`${parent}/`));
}

const ROOT_SEGMENT = "node_modules/@packet-tools-ai/root";

export function projectRootFor(packageRoot) {
  const root = normalizePath(packageRoot);
  if (root === ROOT_SEGMENT || !root.endsWith(`/${ROOT_SEGMENT}`)) return "";
  return root.slice(0, root.length - ROOT_SEGMENT.length).replace(/\/+$/, "");
}

export function detectInstallMode({
  packageRoot = process.cwd(),
  cwd = process.cwd(),
  userAgent = "",
  npmConfigGlobal = "",
  globalRoot = "",
} = {}) {
  const root = normalizePath(packageRoot);
  const work = normalizePath(cwd);
  const global = normalizePath(globalRoot);
  const agent = String(userAgent ?? "");
  if (agent.includes("npx") || /(^|\/)_npx(\/|$)/.test(root)) return "npx";
  if (String(npmConfigGlobal).trim() === "true") return "global";
  if (global && isInside(root, global)) return "global";
  const project = projectRootFor(root);
  if (project && (isInside(root, work) || isInside(work, project))) return "local";
  return "unknown";
}

export function installCommandFor(mode, { tag = "latest" } = {}) {
  const spec = `${ROOT_PACKAGE}@${tag}`;
  if (mode === "local") return `npm install ${spec}`;
  if (mode === "npx") return `npx -y --package=${spec} packet-tools-ai`;
  return `npm install -g ${spec}`;
}

let globalRootCache = null;

export function readGlobalRoot({ timeoutMs = 10000 } = {}) {
  const hasOverride = Object.prototype.hasOwnProperty.call(process.env, "PACKET_TOOLS_GLOBAL_ROOT");
  const override = hasOverride ? String(process.env.PACKET_TOOLS_GLOBAL_ROOT ?? "").trim() : "";
  const sandboxed = isSandboxed();
  const key = hasOverride ? `env:${override}` : sandboxed ? "sandbox:" : "npm:";
  if (globalRootCache && globalRootCache.key === key) return globalRootCache.value;
  if (hasOverride || sandboxed) {
    const value = hasOverride ? override : "";
    globalRootCache = { key, value };
    return value;
  }
  const command = [shellCommandToken(npmBin()), "root", "-g"].join(" ");
  let value;
  try {
    value = execFileSync(command, {
      shell: true,
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
  globalRootCache = { key, value };
  return value;
}

export function readGlobalRootAsync({ timeoutMs = 10000 } = {}) {
  const hasOverride = Object.prototype.hasOwnProperty.call(process.env, "PACKET_TOOLS_GLOBAL_ROOT");
  const override = hasOverride ? String(process.env.PACKET_TOOLS_GLOBAL_ROOT ?? "").trim() : "";
  const sandboxed = isSandboxed();
  const key = hasOverride ? `env:${override}` : sandboxed ? "sandbox:" : "npm:";
  if (globalRootCache && globalRootCache.key === key) return Promise.resolve(globalRootCache.value);
  if (hasOverride || sandboxed) {
    const value = hasOverride ? override : "";
    globalRootCache = { key, value };
    return Promise.resolve(value);
  }
  const command = [shellCommandToken(npmBin()), "root", "-g"].join(" ");
  return new Promise((resolve) => {
    execFile(
      command,
      { shell: true, timeout: timeoutMs, windowsHide: true, encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          resolve("");
          return;
        }
        const value = String(stdout ?? "").trim();
        globalRootCache = { key, value };
        resolve(value);
      },
    );
  });
}

export function primaryBinName(packageRoot) {
  try {
    const bin = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")).bin;
    if (typeof bin === "string" && bin) return bin;
    if (bin && typeof bin === "object" && !Array.isArray(bin)) {
      if (bin["packet-tools-ai"]) return "packet-tools-ai";
      const [first] = Object.keys(bin);
      if (first) return first;
    }
  } catch {}
  return "packet-tools-ai";
}
