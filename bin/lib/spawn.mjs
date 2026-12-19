import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { npmBin, shellCommandToken, shellQuote } from "./version.mjs";

export { npmBin, shellCommandToken };

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export function installTimeoutMs() {
  const parsed = Number.parseInt(String(process.env.PACKET_TOOLS_INSTALL_TIMEOUT_MS ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

export function killTree(child, signal) {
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

export function spawnCommandLine(
  command,
  args,
  { cwd, timeoutMs = installTimeoutMs(), stdio = "inherit" } = {},
) {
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
    const onSighup = () => {
      killTree(child, "SIGHUP");
      finish(129);
    };
    const onSigbreak = () => {
      killTree(child, "SIGBREAK");
      finish(130);
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      process.removeListener("SIGHUP", onSighup);
      if (process.platform === "win32") process.removeListener("SIGBREAK", onSigbreak);
      resolve(result);
    };
    try {
      const line = [shellCommandToken(command), ...args.map(shellQuote)].join(" ");
      child = spawn(line, {
        stdio,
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
    process.on("SIGHUP", onSighup);
    if (process.platform === "win32") process.on("SIGBREAK", onSigbreak);
    child.on("error", (error) => finish(error?.code === "ENOENT" ? "ENOENT" : 1));
    child.on("exit", (code) => finish(timedOut ? 1 : code === 127 ? "ENOENT" : code ?? 1));
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child, "SIGTERM");
      killTimer = setTimeout(() => finish(1), 1000);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
  });
}

export function runNpmInstall(args, { cwd } = {}) {
  const bin = npmBin();
  if (/[\\/]/.test(bin) && !existsSync(bin)) return Promise.resolve("ENOENT");
  return spawnCommandLine(bin, args, { cwd });
}
