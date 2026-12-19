#!/usr/bin/env node

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const cliPath = path.join(root, "bin", "cli.mjs");
const postinstallPath = path.join(root, "bin", "postinstall.mjs");
const installMcpPath = path.join(root, "scripts", "install-mcp.mjs");

let failures = 0;
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-verify-"));
const sandboxHome = path.join(tmpBase, "home");
const sandboxWork = path.join(tmpBase, "work");
const launcherStub = path.join(tmpBase, "stub-launcher.mjs");
const waitingLauncher = path.join(tmpBase, "waiting-launcher.mjs");

fs.mkdirSync(sandboxHome, { recursive: true });
fs.mkdirSync(sandboxWork, { recursive: true });
fs.writeFileSync(launcherStub, 'console.log("WEB READY");\n', "utf8");
fs.writeFileSync(waitingLauncher, "setInterval(() => {}, 1000);\n", "utf8");

process.env.PACKET_TOOLS_HOME = sandboxHome;
process.chdir(sandboxWork);

const baseEnv = {
  ...process.env,
  PACKET_TOOLS_HOME: sandboxHome,
  PACKET_TOOLS_NO_OPEN: "1",
  PACKET_TOOLS_APP_LAUNCHER: launcherStub,
  PACKET_TOOLS_SKIP_POSTINSTALL: "",
  PACKET_TOOLS_LANG: "es",
  CI: "",
};

function check(name, ok, detail = "") {
  if (ok) {
    console.log(`✅ ${name}`);
  } else {
    failures++;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function runNode(script, args, input, envOverrides = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: sandboxWork,
    env: { ...baseEnv, ...envOverrides },
    input,
    encoding: "utf8",
    timeout: 60000,
  });
}

function describe(result) {
  return `status=${result.status} signal=${result.signal ?? ""} ${JSON.stringify((result.stdout || "").slice(-160))}`;
}

function runNodeAsync(script, args, envOverrides = {}, input = "") {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: sandboxWork,
      env: { ...baseEnv, ...envOverrides },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ status: 1, signal: null, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code, signal) => {
      resolve({ status: code, signal, stdout, stderr });
    });
    child.stdin.end(input ?? "");
  });
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const config = await import(pathToFileURL(path.join(root, "bin", "config.mjs")).href);
  const cliModule = await import(pathToFileURL(cliPath).href);
  const agentsModule = await import(pathToFileURL(path.join(root, "bin", "lib", "agents.mjs")).href);
  const agents = agentsModule.listAgents();
  const agentById = (id) => agents.find((agent) => agent.id === id);
  const indexOf = (id) => agents.findIndex((agent) => agent.id === id) + 1;
  const insideSandbox = (file) => path.resolve(file).startsWith(path.resolve(tmpBase) + path.sep);

  console.log("Verificando el instalador de Packet Tools...\n");

  let result = runNode(cliPath, ["--help"], "");
  const help = `${result.stdout}${result.stderr}`.toLowerCase();
  check("--help responde con el menú de ayuda (exit 0)", result.status === 0, describe(result));
  check(
    "--help menciona Web, MCP y Desktop",
    help.includes("web") && help.includes("mcp") && help.includes("desktop"),
  );
  check("--help menciona el bin del servidor MCP", help.includes("packet-tools-mcp"));
  check("--help menciona PNetLab", help.includes("pnetlab"));

  result = runNode(cliPath, ["--version"], "");
  check(
    "--version imprime la versión del package.json",
    result.status === 0 && result.stdout.trim() === pkg.version,
    `esperado=${pkg.version} ${describe(result)}`,
  );

  result = runNode(cliPath, ["-v"], "");
  check(
    "-v imprime la misma versión, sin texto extra",
    result.status === 0 &&
      result.stdout.trim() === pkg.version &&
      result.stdout.trim().split(/\s+/).length === 1,
    describe(result),
  );

  result = runNode(cliPath, ["-version"], "");
  check(
    "-version imprime la misma versión que --version",
    result.status === 0 && result.stdout.trim() === pkg.version,
    describe(result),
  );

  for (const args of [["update", "--version"], ["update", "-v"], ["-update", "-version"], ["--update", "--version"]]) {
    result = runNode(cliPath, args, "");
    check(
      `${args.join(" ")} imprime la versión y sale 0`,
      result.status === 0 && result.stdout.trim() === pkg.version,
      describe(result),
    );
  }

  result = runNode(cliPath, ["-update", "-help"], "");
  check(
    "-update -help muestra la ayuda de update",
    result.status === 0 && result.stdout.includes("packet-tools-ai update"),
    describe(result),
  );

  for (const alias of ["-h", "-help"]) {
    result = runNode(cliPath, [alias], "");
    check(
      `${alias} muestra la ayuda`,
      result.status === 0 && result.stdout.includes("packet-tools-ai --web"),
      describe(result),
    );
  }

  result = runNode(cliPath, ["--version"], "", { NO_COLOR: "1" });
  check(
    "--version con NO_COLOR=1 no emite secuencias ANSI",
    result.status === 0 && !/\u001b\[/.test(`${result.stdout}${result.stderr}`),
    describe(result),
  );

  let registryState = {
    status: 200,
    latest: JSON.stringify({ version: "0.0.0" }),
    tags: JSON.stringify({ latest: "0.0.0" }),
  };
  const registry = http.createServer((req, res) => {
    const isTags = String(req.url ?? "").includes("dist-tags");
    res.writeHead(registryState.status, { "content-type": "application/json" });
    res.end(isTags ? registryState.tags : registryState.latest);
  });
  await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));
  const registryBase = `http://127.0.0.1:${registry.address().port}`;
  const registryUrl = `${registryBase}/latest`;
  const registryTagsUrl = `${registryBase}/dist-tags`;
  const updateEnv = {
    PACKET_TOOLS_REGISTRY_URL: registryUrl,
    PACKET_TOOLS_REGISTRY_TAGS_URL: registryTagsUrl,
    npm_config_global: "true",
    npm_config_user_agent: "npm/10.8.2 node/v20.0.0 win32 x64",
  };
  const parseJson = (text) => {
    try {
      return JSON.parse(String(text).trim());
    } catch {
      return null;
    }
  };
  const stableRegistry = (version, tags = { latest: version }) => ({
    status: 200,
    latest: JSON.stringify({ version }),
    tags: JSON.stringify(tags),
  });
  const runUpdateCli = (args) => runNodeAsync(cliPath, ["update", ...args], updateEnv);

  try {
    registryState = stableRegistry("9.9.9");
    result = await runUpdateCli(["--json"]);
    let payload = parseJson(result.stdout);
    check(
      "update --json (versión mayor) marca updateAvailable=true",
      result.status === 0 &&
        payload?.updateAvailable === true &&
        payload.current === pkg.version &&
        payload.latest === "9.9.9" &&
        payload.mode === "global" &&
        payload.action === `npm install -g ${config.ROOT_PACKAGE}@latest`,
      describe(result),
    );
    const expectedKeys = ["action", "app", "current", "latest", "mode", "updateAvailable"];
    check(
      "update --json devuelve claves exactas y sin ANSI",
      Boolean(payload) &&
        JSON.stringify(Object.keys(payload).sort()) === JSON.stringify(expectedKeys) &&
        !/\u001b\[/.test(result.stdout),
      describe(result),
    );
    check(
      "update --json en sandbox devuelve app no instalada",
      Boolean(payload?.app) &&
        payload.app.installed === false &&
        payload.app.kind === null &&
        payload.app.dir === null &&
        payload.app.current === null &&
        payload.app.latest === null &&
        payload.app.updateAvailable === false &&
        payload.app.action === null,
      describe(result),
    );

    registryState = stableRegistry(pkg.version);
    result = await runUpdateCli(["--json"]);
    payload = parseJson(result.stdout);
    check(
      "update --json (versión igual) marca updateAvailable=false",
      result.status === 0 && payload?.updateAvailable === false && payload.action === null,
      describe(result),
    );

    registryState = stableRegistry("0.0.1");
    result = await runUpdateCli(["--json"]);
    payload = parseJson(result.stdout);
    check(
      "update --json (versión menor) marca updateAvailable=false",
      result.status === 0 && payload?.updateAvailable === false,
      describe(result),
    );

    registryState = {
      status: 500,
      latest: JSON.stringify({ error: "boom" }),
      tags: JSON.stringify({ error: "boom" }),
    };
    result = await runUpdateCli(["--json"]);
    payload = parseJson(result.stdout);
    check(
      "update --json (HTTP 500) sale con 1 y JSON con error",
      result.status === 1 && payload?.latest === null && typeof payload?.error === "string",
      describe(result),
    );

    registryState = { status: 200, latest: "{ not json", tags: "{ not json" };
    result = await runUpdateCli(["--json"]);
    payload = parseJson(result.stdout);
    check(
      "update --json (JSON inválido) sale con 1 y JSON con error",
      result.status === 1 && payload?.latest === null && typeof payload?.error === "string",
      describe(result),
    );

    registryState = stableRegistry(pkg.version, { latest: pkg.version, next: "9.9.9-beta.1" });
    result = await runUpdateCli(["--json"]);
    payload = parseJson(result.stdout);
    check(
      "update --json (latest igual con next mayor) sin --pre no actualiza",
      result.status === 0 && payload?.updateAvailable === false,
      describe(result),
    );

    result = await runUpdateCli(["--json", "--pre"]);
    payload = parseJson(result.stdout);
    check(
      "update --json --pre usa el tag next",
      result.status === 0 &&
        payload?.updateAvailable === true &&
        payload.latest === "9.9.9-beta.1" &&
        payload.action === `npm install -g ${config.ROOT_PACKAGE}@next`,
      describe(result),
    );

    registryState = stableRegistry(pkg.version);
    result = await runUpdateCli(["--json", "--pre"]);
    payload = parseJson(result.stdout);
    check(
      "update --json --pre sin tag next no actualiza",
      result.status === 0 && payload?.updateAvailable === false && payload.action === null,
      describe(result),
    );

    registryState = stableRegistry(pkg.version);
    result = await runNodeAsync(cliPath, ["update", "--check", "--json"], {
      ...updateEnv,
      npm_config_global: "",
    });
    check(
      "update --check --json no emite DeprecationWarning DEP0190",
      result.status === 0 && !/DEP0190|DeprecationWarning/.test(result.stderr),
      describe(result),
    );

    registryState = stableRegistry("9.9.9");
    result = await runNodeAsync(
      cliPath,
      [],
      {
        ...updateEnv,
        PACKET_TOOLS_UPDATE_CHECK: "1",
        PACKET_TOOLS_NO_UPDATE_CHECK: "",
        PACKET_TOOLS_APP_RUNTIME_DIR: path.join(tmpBase, "menu-no-app"),
        CI: "",
      },
      "1\n5\n",
    );
    check(
      "Menú: avisa de una versión nueva con PACKET_TOOLS_UPDATE_CHECK=1",
      result.status === 0 &&
        result.stdout.includes("Hay una versión nueva") &&
        result.stdout.includes("9.9.9"),
      describe(result),
    );
    check(
      "Menú: banner muestra v{actual} → v{nueva} antes de elegir idioma",
      result.status === 0 && result.stdout.includes("→") && result.stdout.includes("v9.9.9"),
      describe(result),
    );
    check(
      "Menú: banner y menú mencionan PNetLab",
      result.stdout.includes("PNetLab"),
      describe(result),
    );

    result = await runNodeAsync(
      cliPath,
      [],
      {
        ...updateEnv,
        PACKET_TOOLS_UPDATE_CHECK: "1",
        PACKET_TOOLS_NO_UPDATE_CHECK: "",
        CI: "",
        NO_COLOR: "1",
      },
      "1\n5\n",
    );
    check(
      "Menú: banner con NO_COLOR muestra la flecha sin secuencias ANSI",
      result.status === 0 &&
        result.stdout.includes("v9.9.9") &&
        result.stdout.includes("→") &&
        !/\u001b\[/.test(result.stdout),
      describe(result),
    );

    result = await runNodeAsync(cliPath, ["-update", "-check", "-json"], updateEnv);
    payload = parseJson(result.stdout);
    check(
      "-update -check -json ejecuta el flujo de actualización",
      result.status === 0 && payload?.updateAvailable === true && payload.latest === "9.9.9",
      describe(result),
    );
    result = await runNodeAsync(cliPath, ["--update", "-check", "-json"], updateEnv);
    payload = parseJson(result.stdout);
    check(
      "--update -check -json ejecuta el flujo de actualización",
      result.status === 0 && payload?.updateAvailable === true && payload.latest === "9.9.9",
      describe(result),
    );
  } finally {
    await new Promise((resolve) => registry.close(resolve));
  }

  result = runNode(cliPath, [], "1\n5\n");
  check("Menú: Salir (5) termina con exit 0", result.status === 0, describe(result));
  check(
    "Menú: incluye la opción Actualizar",
    result.stdout.includes("Actualizar"),
    describe(result),
  );
  check(
    "Menú: Salir no escribe ninguna configuración",
    !fs.existsSync(path.join(sandboxWork, ".mcp.json")) &&
      !fs.existsSync(path.join(sandboxHome, ".codex")) &&
      !fs.existsSync(path.join(sandboxHome, ".cursor")),
  );

  const claudeCode = agentById("claude-code");
  const cursor = agentById("cursor");
  const codex = agentById("codex");
  const selection = [indexOf("claude-code"), indexOf("cursor"), indexOf("codex")].join(",");
  result = runNode(cliPath, [], `1\n2\n${selection}\n`);
  check("Menú: MCP con multiselección termina con exit 0", result.status === 0, describe(result));
  check("Menú: MCP imprime el cierre esperado", result.stdout.includes("✅ MCP instalado"));
  check(
    "Menú: MCP reporta los agentes elegidos",
    result.stdout.includes("Claude Code") && result.stdout.includes("Cursor") && result.stdout.includes("Codex CLI"),
  );

  const jsonChecks = [
    ["Claude Code (.mcp.json)", claudeCode],
    ["Cursor (mcp.json)", cursor],
  ];
  for (const [label, agent] of jsonChecks) {
    let entry = null;
    try {
      entry = JSON.parse(fs.readFileSync(agent.file, "utf8")).mcpServers["packet-tools"];
    } catch {}
    check(
      `Menú: ${label} contiene la entrada correcta`,
      Boolean(entry) &&
        entry.command === "npx" &&
        JSON.stringify(entry.args) === JSON.stringify(config.MCP_NPX_ARGS),
      agent.file,
    );
  }
  check(
    "Menú: los ficheros JSON quedan dentro de la carpeta temporal",
    insideSandbox(claudeCode.file) && insideSandbox(cursor.file),
  );

  let toml = "";
  try {
    toml = fs.readFileSync(codex.file, "utf8");
  } catch {}
  const expectedArgs = config.MCP_NPX_ARGS.map((arg) => JSON.stringify(arg)).join(", ");
  check(
    "Menú: Codex CLI (config.toml) contiene el bloque TOML",
    toml.includes("[mcp_servers.packet-tools]") &&
      toml.includes('command = "npx"') &&
      toml.includes(`args = [${expectedArgs}]`),
    codex.file,
  );
  check("Menú: el TOML de Codex queda dentro de la carpeta temporal", insideSandbox(codex.file));

  result = runNode(cliPath, ["--mcp"], "todos\n");
  check("--mcp con \"todos\" termina con exit 0", result.status === 0, describe(result));
  result = runNode(cliPath, ["-mcp"], "todos\n");
  check("-mcp con \"todos\" termina con exit 0", result.status === 0, describe(result));
  check("--mcp con \"todos\" imprime el cierre esperado", result.stdout.includes("✅ MCP instalado"));
  const allConfigured = ["claude-desktop", "windsurf", "lm-studio", "opencode", "vscode"].every((id) =>
    fs.existsSync(agentById(id).file),
  );
  check("--mcp con \"todos\" configura el resto de agentes en el sandbox", allConfigured);

  result = runNode(cliPath, [], "1\n3\n");
  check("Menú: Desktop termina con exit 0", result.status === 0, describe(result));
  check(
    "Menú: Desktop imprime la URL de releases",
    result.stdout.includes(config.RELEASES_URL),
    describe(result),
  );

  result = runNode(cliPath, [], "1\n1\n");
  check(
    "Menú: Web ejecuta el launcher y termina con exit 0",
    result.status === 0 && result.stdout.includes("WEB READY"),
    describe(result),
  );
  result = runNode(cliPath, ["--web"], "");
  check(
    "--web directo ejecuta el launcher y termina con exit 0",
    result.status === 0 && result.stdout.includes("WEB READY"),
    describe(result),
  );
  const interruptedLauncher = path.join(tmpBase, "interrupted-launcher.mjs");
  fs.writeFileSync(interruptedLauncher, "process.exit(130);\n", "utf8");
  result = runNode(cliPath, ["--web"], "", { PACKET_TOOLS_APP_LAUNCHER: interruptedLauncher });
  check(
    "Web: launcher con código 130 (Ctrl+C) sale limpio sin web.startFailed",
    result.status === 0 &&
      !result.stdout.includes("terminó con el código") &&
      !result.stderr.includes("Error inesperado"),
    describe(result),
  );
  for (const signal of process.platform === "win32" ? ["SIGINT", "SIGBREAK"] : ["SIGINT", "SIGHUP"]) {
    const before = process.listenerCount(signal);
    const pending = cliModule.spawnInherit(process.execPath, [waitingLauncher]);
    const emitted = setTimeout(() => process.emit(signal), 100);
    emitted.unref?.();
    const outcome = await pending;
    clearTimeout(emitted);
    check(
      `spawnInherit: ${signal} se reenvía al hijo y limpia los listeners`,
      outcome.interrupted === true && process.listenerCount(signal) === before,
      JSON.stringify(outcome),
    );
  }
  result = runNode(cliPath, ["-web"], "");
  check(
    "-web directo ejecuta el launcher y termina con exit 0",
    result.status === 0 && result.stdout.includes("WEB READY"),
    describe(result),
  );

  {
    const installedCliRoot = path.join(tmpBase, "installed-cli");
    const webRuntimeDir = path.join(tmpBase, "web-runtime");
    const globalRoot = path.join(tmpBase, "global-root");
    const fakeNpmScript = path.join(tmpBase, "fake-npm-web.mjs");
    const fakeNpmMarker = path.join(tmpBase, "fake-npm-web.json");
    fs.mkdirSync(installedCliRoot, { recursive: true });
    fs.cpSync(path.join(root, "bin"), path.join(installedCliRoot, "bin"), { recursive: true });
    fs.copyFileSync(path.join(root, "package.json"), path.join(installedCliRoot, "package.json"));
    fs.writeFileSync(
      fakeNpmScript,
      [
        'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
        'import path from "node:path";',
        "const args = process.argv.slice(2);",
        "const marker = process.env.PACKET_TOOLS_FAKE_NPM_MARKER;",
        "const root = process.env.PACKET_TOOLS_GLOBAL_ROOT;",
        "const entry = { args, cwd: process.cwd() };",
        "if (marker) {",
        "  let calls = [];",
        '  try { calls = JSON.parse(readFileSync(marker, "utf8")).calls ?? []; } catch {}',
        "  calls.push(entry);",
        '  writeFileSync(marker, JSON.stringify({ ...entry, calls }), "utf8");',
        "}",
        'if (args.includes("install") && root) {',
        '  for (const spec of args.filter((arg) => arg.startsWith("@packet-tools-ai/"))) {',
        '    const name = spec.slice(0, spec.lastIndexOf("@"));',
        '    const dir = path.join(root, ...name.split("/"));',
        '    mkdirSync(path.join(dir, "bin"), { recursive: true });',
        '    const isApp = name === "@packet-tools-ai/app";',
        "    const metadata = isApp",
        '      ? { name, version: "9.9.9", bin: { "packet-tools-ai-app": "bin/launch.mjs" } }',
        '      : { name, version: "9.9.9", bin: { "packet-tools-ai": "bin/cli.mjs" } };',
        '    writeFileSync(path.join(dir, "package.json"), JSON.stringify(metadata), "utf8");',
        '    if (isApp) writeFileSync(path.join(dir, "bin", "launch.mjs"), \'console.log("WEB INSTALLED OK");\\n\', "utf8");',
        "  }",
        "}",
        "process.exit(0);",
      ].join("\n"),
      "utf8",
    );
    let fakeNpmWrapper;
    if (process.platform === "win32") {
      fakeNpmWrapper = path.join(tmpBase, "fake-npm-web.cmd");
      fs.writeFileSync(
        fakeNpmWrapper,
        `@echo off\r\n"${process.execPath}" "%~dp0fake-npm-web.mjs" %*\r\n`,
        "utf8",
      );
    } else {
      fakeNpmWrapper = path.join(tmpBase, "fake-npm-web");
      fs.writeFileSync(
        fakeNpmWrapper,
        `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-npm-web.mjs" "$@"\n`,
        "utf8",
      );
      fs.chmodSync(fakeNpmWrapper, 0o755);
    }
    const fakeNpmEmptyScript = path.join(tmpBase, "fake-npm-empty-web.mjs");
    fs.writeFileSync(fakeNpmEmptyScript, "process.exit(0);\n", "utf8");
    let fakeNpmEmptyWrapper;
    if (process.platform === "win32") {
      fakeNpmEmptyWrapper = path.join(tmpBase, "fake-npm-empty-web.cmd");
      fs.writeFileSync(
        fakeNpmEmptyWrapper,
        `@echo off\r\n"${process.execPath}" "%~dp0fake-npm-empty-web.mjs" %*\r\n`,
        "utf8",
      );
    } else {
      fakeNpmEmptyWrapper = path.join(tmpBase, "fake-npm-empty-web");
      fs.writeFileSync(
        fakeNpmEmptyWrapper,
        `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-npm-empty-web.mjs" "$@"\n`,
        "utf8",
      );
      fs.chmodSync(fakeNpmEmptyWrapper, 0o755);
    }
    const installedCli = path.join(installedCliRoot, "bin", "cli.mjs");
    const webEnv = {
      PACKET_TOOLS_APP_RUNTIME_DIR: webRuntimeDir,
      PACKET_TOOLS_NPM_BIN: fakeNpmWrapper,
      PACKET_TOOLS_FAKE_NPM_MARKER: fakeNpmMarker,
      PACKET_TOOLS_APP_LAUNCHER: "",
      PACKET_TOOLS_GLOBAL_ROOT: globalRoot,
      npm_config_global: "",
      npm_config_user_agent: "npm/10.8.2 npx/10 node/v22.0.0",
    };

    fs.rmSync(globalRoot, { recursive: true, force: true });
    fs.rmSync(webRuntimeDir, { recursive: true, force: true });
    fs.rmSync(fakeNpmMarker, { force: true });
    result = runNode(installedCli, ["--web"], "", webEnv);
    let markerPayload = null;
    try {
      markerPayload = JSON.parse(fs.readFileSync(fakeNpmMarker, "utf8"));
    } catch {}
    check(
      "Web global: desde npx instala root+app con npm -g y arranca la app global",
      result.status === 0 &&
        JSON.stringify(markerPayload?.args) ===
          JSON.stringify([
            "install",
            "-g",
            "@packet-tools-ai/root@latest",
            "@packet-tools-ai/app@latest",
          ]) &&
        result.stdout.includes("WEB INSTALLED OK"),
      `${describe(result)} args=${JSON.stringify(markerPayload?.args)}`,
    );
    check(
      "Web global: imprime instalación, versión, kind global y hint con ambos binarios",
      result.stdout.includes("App web instalada") &&
        result.stdout.includes("(global)") &&
        result.stdout.includes("9.9.9") &&
        result.stdout.includes("packet-tools-ai --web") &&
        result.stdout.includes("packet-tools --web"),
      describe(result),
    );
    check(
      "Web global: pregunta si abrir ahora y con EOF lanza la app",
      result.stdout.includes("Abrir la aplicación web ahora") &&
        result.stdout.includes("WEB INSTALLED OK"),
      describe(result),
    );

    fs.rmSync(fakeNpmMarker, { force: true });
    result = runNode(installedCli, ["--web"], "", webEnv);
    check(
      "Web global: segunda ejecución reutiliza la app global sin invocar npm",
      result.status === 0 &&
        result.stdout.includes("WEB INSTALLED OK") &&
        !result.stdout.includes("Instalando globalmente") &&
        !fs.existsSync(fakeNpmMarker),
      `${describe(result)} marker=${fs.existsSync(fakeNpmMarker)}`,
    );

    fs.rmSync(globalRoot, { recursive: true, force: true });
    fs.rmSync(fakeNpmMarker, { force: true });
    result = runNode(installedCli, ["--web"], "", {
      ...webEnv,
      npm_config_global: "true",
      npm_config_user_agent: "npm/10.8.2 node/v22.0.0 win32 x64",
    });
    try {
      markerPayload = JSON.parse(fs.readFileSync(fakeNpmMarker, "utf8"));
    } catch {
      markerPayload = null;
    }
    check(
      "Web global: con CLI global instala solo la app con npm -g",
      result.status === 0 &&
        JSON.stringify(markerPayload?.args) ===
          JSON.stringify(["install", "-g", "@packet-tools-ai/app@latest"]) &&
        result.stdout.includes("WEB INSTALLED OK"),
      `${describe(result)} args=${JSON.stringify(markerPayload?.args)}`,
    );

    fs.rmSync(globalRoot, { recursive: true, force: true });
    fs.rmSync(fakeNpmMarker, { force: true });
    result = runNode(installedCli, ["--web"], "n\n", webEnv);
    check(
      "Web global: responder 'n' no lanza la app, imprime el hint y sale 0",
      result.status === 0 &&
        !result.stdout.includes("WEB INSTALLED OK") &&
        !result.stdout.includes("Iniciando la aplicación web") &&
        result.stdout.includes("más tarde") &&
        result.stdout.includes("packet-tools --web"),
      describe(result),
    );

    fs.rmSync(globalRoot, { recursive: true, force: true });
    fs.rmSync(fakeNpmMarker, { force: true });
    result = runNode(installedCli, ["--web"], "", {
      ...webEnv,
      PACKET_TOOLS_NPM_BIN: fakeNpmEmptyWrapper,
    });
    check(
      "Web global: npm exit 0 sin app global falla con exit 1 y comando manual",
      result.status === 1 &&
        result.stdout.includes("No se pudo instalar la app web") &&
        result.stdout.includes(`npm install -g ${config.ROOT_PACKAGE}@latest ${config.APP_PACKAGE}@latest`),
      describe(result),
    );

    fs.rmSync(globalRoot, { recursive: true, force: true });
    const managedAppDir = path.join(webRuntimeDir, "node_modules", "@packet-tools-ai", "app");
    fs.mkdirSync(path.join(managedAppDir, "bin"), { recursive: true });
    fs.writeFileSync(
      path.join(managedAppDir, "package.json"),
      JSON.stringify({ name: config.APP_PACKAGE, version: "1.0.0", bin: { "packet-tools-ai-app": "bin/launch.mjs" } }),
      "utf8",
    );
    fs.writeFileSync(path.join(managedAppDir, "bin", "launch.mjs"), 'console.log("MANAGED APP OK");\n', "utf8");
    fs.rmSync(fakeNpmMarker, { force: true });
    result = runNode(installedCli, ["--web"], "", webEnv);
    check(
      "Web global: una app managed previa no impide instalar y usar la global",
      result.status === 0 &&
        result.stdout.includes("WEB INSTALLED OK") &&
        !result.stdout.includes("MANAGED APP OK") &&
        result.stdout.includes("App web instalada (global)"),
      describe(result),
    );

    fs.rmSync(webRuntimeDir, { recursive: true, force: true });
  }

  const installedRoot = path.join(tmpBase, "installed");
  fs.mkdirSync(path.join(installedRoot, "bin", "lib"), { recursive: true });
  fs.copyFileSync(postinstallPath, path.join(installedRoot, "bin", "postinstall.mjs"));
  fs.copyFileSync(path.join(root, "bin", "config.mjs"), path.join(installedRoot, "bin", "config.mjs"));
  for (const module of ["prompt.mjs", "i18n.mjs", "paths.mjs", "theme.mjs", "banner.mjs", "agents.mjs", "open.mjs"]) {
    fs.copyFileSync(
      path.join(root, "bin", "lib", module),
      path.join(installedRoot, "bin", "lib", module),
    );
  }
  fs.writeFileSync(
    path.join(installedRoot, "package.json"),
    `${JSON.stringify({ name: "@packet-tools-ai/root", version: "0.0.0", type: "module" }, null, 2)}\n`,
    "utf8",
  );

  const bannerCommand = `npx -y --package=${config.ROOT_PACKAGE} packet-tools-ai`;
  result = runNode(path.join(installedRoot, "bin", "postinstall.mjs"), [], "");
  check(
    "postinstall instalado (sin TTY) imprime el banner con el comando explícito y exit 0",
    result.status === 0 &&
      result.stdout.includes("Packet Tools instalado") &&
      result.stdout.includes(bannerCommand),
    describe(result),
  );

  result = runNode(postinstallPath, [], "");
  check(
    "postinstall en el repo de desarrollo sale silencioso (exit 0, sin salida)",
    result.status === 0 && `${result.stdout}${result.stderr}`.trim() === "",
    describe(result),
  );

  result = runNode(installMcpPath, [], "");
  check("scripts/install-mcp.mjs sigue funcionando (exit 0)", result.status === 0, describe(result));
  check(
    "scripts/install-mcp.mjs usa el home temporal",
    fs.existsSync(claudeCode.file) && insideSandbox(claudeCode.file),
  );

  const prefsDir = path.join(sandboxHome, ".packet-tools");
  const prefsFile = path.join(prefsDir, "preferences.json");
  const readPrefs = () => {
    try {
      return JSON.parse(fs.readFileSync(prefsFile, "utf8"));
    } catch {
      return null;
    }
  };

  fs.rmSync(prefsDir, { recursive: true, force: true });
  result = runNode(cliPath, [], "1\n5\n");
  check(
    "Menú: pregunta el idioma (bilingüe) y sigue en español",
    result.status === 0 &&
      result.stdout.includes("Selecciona idioma / Select language") &&
      result.stdout.includes("¿Qué quieres instalar?") &&
      result.stdout.includes("Hasta luego."),
    describe(result),
  );
  check("Menú: guarda la preferencia de idioma es", readPrefs()?.lang === "es", `prefs=${JSON.stringify(readPrefs())}`);

  result = runNode(cliPath, [], "2\n5\n");
  check(
    "Menú: eligiendo English el menú se muestra en inglés",
    result.status === 0 &&
      result.stdout.includes("What do you want to install?") &&
      result.stdout.includes("See you soon."),
    describe(result),
  );
  check(
    "Menú: el menú en inglés incluye la opción Update",
    result.stdout.includes("Update"),
    describe(result),
  );
  check("Menú: actualiza la preferencia a en", readPrefs()?.lang === "en", `prefs=${JSON.stringify(readPrefs())}`);

  result = runNode(cliPath, ["--help"], "", { PACKET_TOOLS_LANG: "" });
  check(
    "Preferencia en guardada → --help en inglés",
    result.status === 0 && result.stdout.includes("Usage:") && result.stdout.includes("Interactive menu"),
    describe(result),
  );

  fs.rmSync(prefsDir, { recursive: true, force: true });
  result = runNode(cliPath, ["--help"], "", { PACKET_TOOLS_LANG: "en" });
  check(
    "PACKET_TOOLS_LANG=en → --help en inglés",
    result.status === 0 && result.stdout.includes("Usage:"),
    describe(result),
  );
  check("PACKET_TOOLS_LANG=en no escribe preferencias", !fs.existsSync(prefsFile), prefsFile);

  fs.mkdirSync(prefsDir, { recursive: true });
  fs.writeFileSync(prefsFile, `${JSON.stringify({ lang: "es" }, null, 2)}\n`, "utf8");
  result = runNode(cliPath, ["--lang", "en", "--help"], "", { PACKET_TOOLS_LANG: "" });
  check(
    "--lang en → --help en inglés y no modifica la preferencia",
    result.status === 0 && result.stdout.includes("Usage:") && readPrefs()?.lang === "es",
    describe(result),
  );

  result = runNode(cliPath, ["-lang", "en", "--help"], "", { PACKET_TOOLS_LANG: "" });
  check(
    "-lang en → --help en inglés y no modifica la preferencia",
    result.status === 0 && result.stdout.includes("Usage:") && readPrefs()?.lang === "es",
    describe(result),
  );
}

main()
  .then(() => {
    console.log("");
    if (failures === 0) {
      try {
        fs.rmSync(tmpBase, { recursive: true, force: true });
      } catch {}
      console.log("✅ Instalador verificado.");
      process.exitCode = 0;
    } else {
      console.log(`❌ ${failures} comprobación(es) fallida(s). Sandbox: ${tmpBase}`);
      process.exitCode = 1;
    }
  })
  .catch((error) => {
    console.error(`❌ Error inesperado: ${error?.message ?? error}`);
    console.error(`   Sandbox: ${tmpBase}`);
    process.exitCode = 1;
  });
