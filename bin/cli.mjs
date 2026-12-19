#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { APP_PACKAGE, DOCS_URL, MCP_NPX_ARGS, RELEASES_URL, ROOT_PACKAGE } from "./config.mjs";
import { configureAgent, listAgents, resultDetail, resultIcon } from "./lib/agents.mjs";
import {
  appInstallCommand,
  appStartHint,
  detectApp,
  findGlobalApp,
  findGlobalRootPackage,
  findInstalledApp,
  globalInstallCommand,
  globalInstallSpecs,
  installGlobalPackages,
} from "./lib/app.mjs";
import {
  renderBanner,
  renderHelp,
  renderSection,
} from "./lib/banner.mjs";
import { getLang, isLang, loadLang, saveLang, setLang, t } from "./lib/i18n.mjs";
import { openUrl } from "./lib/open.mjs";
import { askChoice, askConfirm, askMultiSelect, closePrompts, supportsInteractive } from "./lib/prompt.mjs";
import { checkForMenuUpdates, detectMode, runUpdate } from "./lib/update.mjs";
import { primaryBinName } from "./lib/version.mjs";
import {
  PALETTE,
  accent,
  bold,
  colorLevel,
  dim,
  failure,
  fg,
  muted,
  setColorLevel,
  success,
  warning,
} from "./lib/theme.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "..");
const MCP_COMMAND_LINE = `npx ${MCP_NPX_ARGS.join(" ")}`;
const LANGUAGE_QUESTION = "Selecciona idioma / Select language:";

const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGBREAK: 130 };
const INTERRUPT_CODES = new Set([129, 130, 143]);
const INTERRUPT_SIGNALS = new Set(["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]);
const FLAG_ALIASES = {
  "-v": "--version",
  "-version": "--version",
  "-help": "--help",
  "-h": "--help",
  "-web": "--web",
  "-mcp": "--mcp",
  "-install-mcp": "--install-mcp",
  "-desktop": "--desktop",
  "-mcp-server": "--mcp-server",
  "-lang": "--lang",
  "-no-color": "--no-color",
  "-no-colors": "--no-colors",
  "-update": "--update",
};

function normalizeFlag(arg) {
  const text = String(arg);
  return FLAG_ALIASES[text] ?? text;
}

function readVersion() {
  try {
    const raw = readFileSync(path.join(packageRoot, "package.json"), "utf8");
    return JSON.parse(raw).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function colorSummary() {
  const level = colorLevel();
  if (level <= 0) return t("help.color.none");
  if (level === 1) return t("help.color.basic");
  if (level === 2) return t("help.color.256");
  return t("help.color.true");
}

function helpText() {
  const entries = [
    { title: t("help.usage") },
    { command: "packet-tools-ai", description: t("help.menu") },
    {
      command: `npx -y --package=${ROOT_PACKAGE} packet-tools-ai`,
      description: t("help.noGlobal"),
    },
    { command: "packet-tools-ai --web", description: t("help.web") },
    { command: "packet-tools-ai --mcp", description: t("help.mcp") },
    { command: "packet-tools-ai --desktop", description: t("help.desktop") },
    { command: "packet-tools-ai --mcp-server", description: t("help.mcpServer") },
    { command: "packet-tools-ai --lang es|en", description: t("help.lang") },
    { command: "packet-tools-ai --no-color", description: t("help.noColor") },
    { command: "packet-tools-ai --help", description: t("help.help") },
    { command: "packet-tools-ai --version", description: t("help.version") },
    { command: "packet-tools-ai update", description: t("help.update") },
    { command: "packet-tools-ai update --check", description: t("help.updateCheck") },
    { command: "packet-tools-ai update --json", description: t("help.updateJson") },
  ];
  return renderHelp({
    version: readVersion(),
    entries,
    footer: [
      t("help.langNote", { lang: getLang() }),
      t("help.colorNote", { mode: colorSummary() }),
      `MCP   ${MCP_COMMAND_LINE}`,
      `Web   ${APP_PACKAGE}`,
      t("help.tech"),
      t("help.docs", { url: DOCS_URL }),
    ],
  });
}

export function spawnInherit(command, args, { shell = false } = {}) {
  return new Promise((resolve) => {
    let child;
    let interruptedBy = null;
    const cleanup = () => {
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      process.removeListener("SIGHUP", onSighup);
      if (process.platform === "win32") process.removeListener("SIGBREAK", onSigbreak);
    };
    const forward = (name) => () => {
      interruptedBy = name;
      try {
        child.kill(name);
      } catch {}
    };
    const onSigint = forward("SIGINT");
    const onSigterm = forward("SIGTERM");
    const onSighup = forward("SIGHUP");
    const onSigbreak = forward("SIGBREAK");
    try {
      child = spawn(command, args, { stdio: "inherit", cwd: process.cwd(), shell });
    } catch {
      resolve({ code: 1 });
      return;
    }
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    process.on("SIGHUP", onSighup);
    if (process.platform === "win32") process.on("SIGBREAK", onSigbreak);
    child.on("error", () => {
      cleanup();
      resolve({ code: 1 });
    });
    child.on("exit", (code, signal) => {
      cleanup();
      const interrupted = Boolean(interruptedBy) || INTERRUPT_SIGNALS.has(signal) || INTERRUPT_CODES.has(code);
      resolve({
        code: code ?? SIGNAL_CODES[interruptedBy ?? signal] ?? 1,
        signal,
        interrupted,
      });
    });
  });
}

function line(text = "") {
  console.log(text);
}

async function flowWeb() {
  console.log("");
  const custom = process.env.PACKET_TOOLS_APP_LAUNCHER;
  if (custom) {
    if (existsSync(custom)) {
      console.log(t("web.starting"));
      const { code, interrupted } = await spawnInherit(process.execPath, [custom]);
      return interrupted ? 0 : code;
    }
    console.log(t("web.launcher.missing", { path: custom }));
  }

  let app = detectApp();
  const mode = detectMode(packageRoot);
  const needRoot = mode !== "global" && !findGlobalRootPackage();
  const needApp = !findGlobalApp();
  let justInstalled = false;
  if (needRoot || needApp) {
    const manual = globalInstallCommand({ includeRoot: needRoot });
    const packages = globalInstallSpecs({ includeRoot: needRoot }).join(" ");
    console.log(t(needRoot ? "web.installingGlobal" : "web.installingGlobalApp", { packages }));
    const result = await installGlobalPackages({ includeRoot: needRoot });
    if (result.code === "ENOENT") {
      console.log(t("update.npmMissing"));
      console.log(t("web.installFailed", { command: manual }));
      return 1;
    }
    const found = needApp ? findInstalledApp() : app ?? findInstalledApp();
    if ((typeof result.code === "number" && result.code !== 0) || (needApp && found?.kind !== "global")) {
      console.log(t("web.installFailed", { command: manual }));
      return typeof result.code === "number" && result.code !== 0 ? result.code : 1;
    }
    app = found ?? app;
    if (needApp) {
      justInstalled = true;
      console.log(
        t("web.installed", {
          kind: app.kind,
          dir: app.packageDir,
          version: app.version ?? t("update.versionUnknown"),
        }),
      );
      const binName = primaryBinName(packageRoot);
      console.log(t("web.launchHint", { command: appStartHint("global", { binName }) }));
    }
  }

  if (justInstalled) {
    console.log(t("web.openHint"));
    const open = await askConfirm(t("web.openPrompt"), { defaultValue: true });
    if (open === false) {
      console.log(t("web.openLater"));
      return 0;
    }
  }

  console.log(t("web.starting"));
  const { code, signal, interrupted: wasInterrupted } = await spawnInherit(process.execPath, [app.launcher]);
  const interrupted = wasInterrupted || INTERRUPT_SIGNALS.has(signal) || INTERRUPT_CODES.has(code);
  if (code !== 0 && !interrupted) {
    console.log(t("web.startFailed", { code, command: appInstallCommand("global") }));
    return code;
  }
  return 0;
}

async function flowMcp() {
  const agents = listAgents();
  console.log("");
  const options = agents.map((agent) => ({
    value: agent.id,
    label: agent.detected ? `${agent.name}${t("mcp.detected")}` : agent.name,
    hint: agent.detected ? agent.file : `${agent.file} ${t("mcp.willCreate")}`,
  }));
  process.stdout.write(
    supportsInteractive()
      ? renderSection(
          t("mcp.header"),
          t("mcp.question.hint", {
            detected: agents.filter((agent) => agent.detected).length,
            total: agents.length,
          }),
        )
      : "",
  );
  const picked = await askMultiSelect(t("mcp.question"), options);
  if (picked === null) {
    console.log(t("menu.cancelled"));
    return 0;
  }
  console.log("");
  const configured = [];
  for (const agent of agents.filter((item) => picked.includes(item.id))) {
    const result = configureAgent(agent);
    const painted = result.status === "installed" ? success(resultIcon(result.status)) : result.status === "already" ? warning(resultIcon(result.status)) : failure(resultIcon(result.status));
    console.log(`  ${painted} ${bold(agent.name)} ${muted("·")} ${resultDetail(result)} ${dim(`— ${agent.file}`)}`);
    if (result.status !== "skipped") configured.push(agent);
  }
  if (configured.length === 0) {
    console.log("");
    console.log(t("mcp.none"));
    console.log(t("mcp.manual"));
    console.log(`  ${MCP_COMMAND_LINE}`);
    return 0;
  }
  const names = configured.map((agent) => agent.name).join(", ");
  console.log("");
  console.log(t("mcp.done", { count: configured.length, names }));
  return 0;
}

async function flowDesktop() {
  console.log("");
  line(`${accent("┌")} ${bold(t("desktop.download"))}`);
  line(`${dim("│")} ${fg(RELEASES_URL, PALETTE.sky)}`);
  if (process.platform === "win32") {
    line(`${dim("│")} ${muted(t("desktop.windows"))}`);
  } else {
    line(`${dim("│")} ${muted(t("desktop.other", { platform: process.platform }))}`);
  }
  line(`${accent("└")}`);
  openUrl(RELEASES_URL);
  return 0;
}


function flowMcpServer() {
  return spawnInherit(process.execPath, [path.join(here, "packet-tools-mcp.mjs")]);
}

export async function runMenu() {
  const version = readVersion();
  const canCheckUpdates =
    !process.env.PACKET_TOOLS_NO_UPDATE_CHECK &&
    !process.env.CI &&
    (supportsInteractive() || process.env.PACKET_TOOLS_UPDATE_CHECK === "1");
  let timer = null;
  const deadline = canCheckUpdates
    ? new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 900);
        timer.unref?.();
      })
    : null;
  const updateCheck = canCheckUpdates ? checkForMenuUpdates({ packageRoot }) : null;
  let bannerUpdate = null;
  if (updateCheck) {
    bannerUpdate = await Promise.race([updateCheck, deadline]);
    if (timer) clearTimeout(timer);
  }

  process.stdout.write(
    renderBanner({
      version,
      showLinks: true,
      latestVersion: bannerUpdate?.updateAvailable ? bannerUpdate.latest : undefined,
    }),
  );

  const lang = await askChoice(
    LANGUAGE_QUESTION,
    [
      { value: "es", label: "Español", hint: t("menu.lang.es.hint") },
      { value: "en", label: "English", hint: t("menu.lang.en.hint") },
    ],
    { defaultValue: getLang() },
  );
  if (lang === null) {
    console.log(t("menu.cancelled"));
    return 0;
  }
  setLang(lang);
  saveLang(lang);
  console.log("");

  const available = updateCheck ? (bannerUpdate ?? await updateCheck) : null;
  if (available?.updateAvailable) {
    console.log(warning(t("menu.notice.root", { version: available.latest })));
  }
  if (available?.app?.updateAvailable) {
    console.log(warning(t("menu.notice.app", { version: available.app.latest })));
  }

  if (supportsInteractive()) {
    process.stdout.write(renderSection(t("menu.question"), t("menu.question.hint")));
    console.log("");
  }
  const updateHint = available?.updateAvailable
    ? t("menu.update.hint.available", { version: available.latest })
    : available?.app?.updateAvailable
      ? t("menu.update.hint.appAvailable", { version: available.app.latest })
      : t("menu.update.hint");
  const choice = await askChoice(
    t("menu.question"),
    [
      {
        value: "web",
        label: t("menu.web.label"),
        hint: t("menu.web.hint"),
      },
      {
        value: "mcp",
        label: t("menu.mcp.label"),
        hint: t("menu.mcp.hint"),
      },
      {
        value: "desktop",
        label: t("menu.desktop.label"),
        hint: t("menu.desktop.hint"),
      },
      { value: "update", label: t("menu.update.label"), hint: updateHint },
      { value: "exit", label: t("menu.exit.label"), hint: t("menu.exit.hint") },
    ],
    { defaultValue: "exit" },
  );
  if (choice === null) {
    console.log(t("menu.cancelled"));
    return 0;
  }
  if (choice === "web") return flowWeb();
  if (choice === "mcp") return flowMcp();
  if (choice === "desktop") return flowDesktop();
  if (choice === "update") return runUpdate({ args: [], packageRoot });
  console.log(t("menu.goodbye"));
  return 0;
}

async function main() {
  let args = process.argv.slice(2).map(normalizeFlag);
  loadLang();
  if (args.includes("--no-color") || args.includes("--no-colors")) {
    setColorLevel(0);
    args = args.filter((arg) => arg !== "--no-color" && arg !== "--no-colors");
  }
  const langIndex = args.indexOf("--lang");
  if (langIndex !== -1) {
    const value = String(args[langIndex + 1] ?? "").trim().toLowerCase();
    if (!isLang(value)) {
      console.error(t("flag.unknown", { args: args.join(" ") }));
      console.log(helpText());
      return 1;
    }
    setLang(value);
    args = [...args.slice(0, langIndex), ...args.slice(langIndex + 2)];
  }
  if (args.length === 0) return runMenu();
  const updateCommand = args[0] === "update" || args[0] === "--update";
  if (!updateCommand && args.includes("--help")) {
    console.log(helpText());
    return 0;
  }
  if (args.includes("--version")) {
    console.log(readVersion());
    return 0;
  }
  if (updateCommand) return runUpdate({ args: args.slice(1), packageRoot });
  if (args.includes("--web")) return flowWeb();
  if (args.includes("--mcp") || args.includes("--install-mcp")) return flowMcp();
  if (args.includes("--desktop")) return flowDesktop();
  if (args.includes("--mcp-server")) return flowMcpServer();
  console.error(t("flag.unknown", { args: args.join(" ") }));
  console.log(helpText());
  return 1;
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    if (path.resolve(entry) === path.resolve(self)) return true;
    const a = realpathSync(entry);
    const b = realpathSync(self);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main()
    .then((code) => {
      const resolved = typeof code === "object" && code !== null ? code.code : code;
      process.exitCode = Number.isInteger(resolved) ? resolved : 0;
    })
    .catch((error) => {
      console.error(error?.message ?? String(error));
      process.exitCode = 1;
    })
    .finally(() => {
      closePrompts();
    });
}
