#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { APP_PACKAGE, ROOT_PACKAGE } from "../bin/config.mjs";
import {
  findInstalledApp,
  globalInstallCommand,
  globalInstallSpecs,
} from "../bin/lib/app.mjs";
import { buildUpdateAction, fetchDistTags, resolveLatestVersion } from "../bin/lib/update.mjs";
import {
  compareVersions,
  detectInstallMode,
  installCommandFor,
  isPrerelease,
  npmBin,
  projectRootFor,
} from "../bin/lib/version.mjs";
import { npmBin as spawnNpmBin } from "../bin/lib/spawn.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cliPath = path.join(root, "bin", "cli.mjs");

let failures = 0;

function check(name, ok, detail = "") {
  if (ok) {
    console.log(`✅ ${name}`);
  } else {
    failures++;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function checkCompare(a, b, expected) {
  const actual = compareVersions(a, b);
  check(`compareVersions(${a}, ${b}) = ${expected}`, actual === expected, `obtenido=${actual}`);
}

checkCompare("1.3.0", "1.3.5", -1);
checkCompare("1.10.0", "1.9.9", 1);
checkCompare("1.3.5", "1.3.5", 0);
checkCompare("2.0.0-beta", "2.0.0", -1);
checkCompare("1.0.0-alpha", "1.0.0-beta", -1);

check("isPrerelease(1.0.0-beta.1) = true", isPrerelease("1.0.0-beta.1") === true);
check("isPrerelease(1.0.0) = false", isPrerelease("1.0.0") === false);
check("parseVersion acepta prefijo v", compareVersions("v1.2.3", "1.2.3") === 0);

check(
  "detectInstallMode: npm_config_global=true es global",
  detectInstallMode({ packageRoot: "/opt/app", cwd: "/tmp", npmConfigGlobal: "true" }) === "global",
);
check(
  "detectInstallMode: dentro de npm root -g es global",
  detectInstallMode({
    packageRoot: "/usr/lib/node_modules/@packet-tools-ai/root",
    cwd: "/tmp",
    globalRoot: "/usr/lib/node_modules",
  }) === "global",
);
check(
  "detectInstallMode: node_modules del proyecto es local (rutas Windows)",
  detectInstallMode({
    packageRoot: "C:\\work\\proj\\node_modules\\@packet-tools-ai\\root",
    cwd: "C:\\work\\proj",
  }) === "local",
);
check(
  "detectInstallMode: npm_config_user_agent con npx es npx",
  detectInstallMode({ packageRoot: "/opt/app", cwd: "/tmp", userAgent: "npm/10.8.2 npx/10 node/v20.0.0" }) === "npx",
);
check(
  "detectInstallMode: ruta _npx es npx",
  detectInstallMode({
    packageRoot: "C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\@packet-tools-ai\\root",
    cwd: "C:\\proyectos",
  }) === "npx",
);
check(
  "detectInstallMode: node_modules del paquete fuera de cwd con global conocido es unknown",
  detectInstallMode({ packageRoot: "/srv/node_modules/@packet-tools-ai/root", cwd: "/tmp", globalRoot: "/usr/lib/node_modules" }) === "unknown",
);
check(
  "detectInstallMode: node_modules del paquete sin global conocido es unknown",
  detectInstallMode({ packageRoot: "/srv/node_modules/@packet-tools-ai/root", cwd: "/tmp" }) === "unknown",
);
check(
  "detectInstallMode: cwd dentro del proyecto (proj/sub) es local",
  detectInstallMode({ packageRoot: "/work/proj/node_modules/@packet-tools-ai/root", cwd: "/work/proj/sub" }) === "local",
);
check(
  "detectInstallMode: node_modules de otro paquete es unknown",
  detectInstallMode({ packageRoot: "/work/proj/node_modules/otro-paquete", cwd: "/work/proj" }) === "unknown",
);
check(
  "detectInstallMode: instalación global de pnpm es unknown",
  detectInstallMode({
    packageRoot: "/home/dev/.local/share/pnpm/global/5/node_modules/@packet-tools-ai/root",
    cwd: "/home/dev/proj",
    globalRoot: "/usr/lib/node_modules",
  }) === "unknown",
);
check(
  "detectInstallMode: ruta ajena sin node_modules es unknown",
  detectInstallMode({ packageRoot: "/srv/app", cwd: "/home/dev", globalRoot: "" }) === "unknown",
);

check(
  "projectRootFor: POSIX",
  projectRootFor("/work/proj/node_modules/@packet-tools-ai/root") === "/work/proj",
);
check(
  "projectRootFor: Windows",
  projectRootFor("C:\\work\\proj\\node_modules\\@packet-tools-ai\\root") === "C:/work/proj",
);
check("projectRootFor: sin coincidencia", projectRootFor("/srv/app") === "");

check(
  "installCommandFor: global",
  installCommandFor("global") === `npm install -g ${ROOT_PACKAGE}@latest`,
);
check(
  "installCommandFor: local",
  installCommandFor("local") === `npm install ${ROOT_PACKAGE}@latest`,
);
check(
  "installCommandFor: npx",
  installCommandFor("npx") === `npx -y --package=${ROOT_PACKAGE}@latest packet-tools-ai`,
);
check(
  "installCommandFor: unknown cae en global",
  installCommandFor("unknown") === `npm install -g ${ROOT_PACKAGE}@latest`,
);
check(
  "installCommandFor: tag next",
  installCommandFor("global", { tag: "next" }) === `npm install -g ${ROOT_PACKAGE}@next`,
);
check(
  "buildUpdateAction: modo unknown devuelve null",
  buildUpdateAction({ mode: "unknown", updateAvailable: true }) === null,
);
check(
  "buildUpdateAction: modo global propone el comando global",
  buildUpdateAction({ mode: "global", updateAvailable: true }) === `npm install -g ${ROOT_PACKAGE}@latest`,
);
check(
  "globalInstallCommand: root y app en una sola llamada",
  globalInstallCommand({ includeRoot: true }) ===
    `npm install -g ${ROOT_PACKAGE}@latest ${APP_PACKAGE}@latest` &&
    JSON.stringify(globalInstallSpecs({ includeRoot: true })) ===
      JSON.stringify([`${ROOT_PACKAGE}@latest`, `${APP_PACKAGE}@latest`]),
);
check(
  "globalInstallCommand: solo app cuando el CLI ya es global",
  globalInstallCommand() === `npm install -g ${APP_PACKAGE}@latest`,
);

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-update-"));
const fakeNpm = path.join(sandbox, "fake-npm.mjs");
const marker = path.join(sandbox, "args.json");

fs.writeFileSync(
  fakeNpm,
  [
    'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
    'import path from "node:path";',
    "const args = process.argv.slice(2);",
    "const marker = process.env.PACKET_TOOLS_FAKE_NPM_MARKER;",
    "const entry = { args, cwd: process.cwd() };",
    "if (marker) {",
    "  let calls = [];",
    '  try { calls = JSON.parse(readFileSync(marker, "utf8")).calls ?? []; } catch {}',
    "  calls.push(entry);",
    '  writeFileSync(marker, JSON.stringify({ ...entry, calls }), "utf8");',
    "}",
    "const version = process.env.PACKET_TOOLS_FAKE_NPM_INSTALL_VERSION;",
    'if (version && args.includes("install")) {',
    '  const spec = args.find((arg) => arg.startsWith("@packet-tools-ai/")) ?? "";',
    '  const isApp = spec.startsWith("@packet-tools-ai/app@");',
    '  const dir = path.join(process.cwd(), "node_modules", "@packet-tools-ai", isApp ? "app" : "root");',
    "  mkdirSync(dir, { recursive: true });",
    '  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: isApp ? "@packet-tools-ai/app" : "@packet-tools-ai/root", version }), "utf8");',
    "}",
    "process.exit(0);",
    "",
  ].join("\n"),
  "utf8",
);

let wrapper;
if (process.platform === "win32") {
  wrapper = path.join(sandbox, "fake-npm.cmd");
  fs.writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "%~dp0fake-npm.mjs" %*\r\n`, "utf8");
} else {
  wrapper = path.join(sandbox, "fake-npm");
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-npm.mjs" "$@"\n`, "utf8");
  fs.chmodSync(wrapper, 0o755);
}

const slowNpm = path.join(sandbox, "fake-npm-slow.mjs");
fs.writeFileSync(
  slowNpm,
  [
    'import { writeFileSync } from "node:fs";',
    "const started = process.env.PACKET_TOOLS_FAKE_NPM_START;",
    "const done = process.env.PACKET_TOOLS_FAKE_NPM_DONE;",
    'if (started) writeFileSync(started, "started", "utf8");',
    "setTimeout(() => {",
    '  if (done) writeFileSync(done, "done", "utf8");',
    "  process.exit(0);",
    "}, 3000);",
    "",
  ].join("\n"),
  "utf8",
);

let slowWrapper;
if (process.platform === "win32") {
  slowWrapper = path.join(sandbox, "fake-npm-slow.cmd");
  fs.writeFileSync(
    slowWrapper,
    `@echo off\r\n"${process.execPath}" "%~dp0fake-npm-slow.mjs" %*\r\n`,
    "utf8",
  );
} else {
  slowWrapper = path.join(sandbox, "fake-npm-slow");
  fs.writeFileSync(
    slowWrapper,
    `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-npm-slow.mjs" "$@"\n`,
    "utf8",
  );
  fs.chmodSync(slowWrapper, 0o755);
}

const stableVersion = "99.0.0";
const nextVersion = "100.0.0";
const appStableVersion = "1.0.1";
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const otherHost = "127.0.0.1";

const registry = http.createServer((req, res) => {
  const url = String(req.url ?? "");
  if (url.startsWith("/dist-tags-down")) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "boom" }));
    return;
  }
  if (url.startsWith("/dist-tags-empty")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ latest: stableVersion }));
    return;
  }
  if (url.startsWith("/app-latest")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ version: appStableVersion }));
    return;
  }
  if (url.startsWith("/app-dist-tags")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ latest: appStableVersion }));
    return;
  }
  if (url.startsWith("/root-current-latest")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ version: pkg.version }));
    return;
  }
  if (url.startsWith("/root-current-tags")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ latest: pkg.version, next: nextVersion }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  if (url.startsWith("/dist-tags")) {
    res.end(JSON.stringify({ latest: stableVersion, next: nextVersion }));
    return;
  }
  res.end(JSON.stringify({ version: stableVersion }));
});
await new Promise((resolve) => registry.listen(0, otherHost, resolve));
const baseUrl = `http://${otherHost}:${registry.address().port}`;
const latestUrl = `${baseUrl}/latest`;
const tagsUrl = `${baseUrl}/dist-tags`;

try {
  const tags = await fetchDistTags({ tagsUrl });
  check("fetchDistTags devuelve el objeto de dist-tags", tags?.next === nextVersion, JSON.stringify(tags));

  const stable = await resolveLatestVersion({ pre: false, stableUrl: latestUrl, tagsUrl });
  check(
    "resolveLatestVersion sin --pre usa latest",
    stable.version === stableVersion && stable.tag === "latest",
    JSON.stringify(stable),
  );

  const pre = await resolveLatestVersion({ pre: true, stableUrl: latestUrl, tagsUrl });
  check(
    "resolveLatestVersion con --pre usa next si es mayor",
    pre.version === nextVersion && pre.tag === "next",
    JSON.stringify(pre),
  );

  const fallback = await resolveLatestVersion({ pre: true, stableUrl: latestUrl, tagsUrl: `${baseUrl}/dist-tags-down` });
  check(
    "resolveLatestVersion con --pre cae a latest si el tag falla",
    fallback.version === stableVersion && fallback.tag === "latest",
    JSON.stringify(fallback),
  );

  const emptyTags = await resolveLatestVersion({ pre: true, stableUrl: latestUrl, tagsUrl: `${baseUrl}/dist-tags-empty` });
  check(
    "resolveLatestVersion con --pre cae a latest si no hay tag next",
    emptyTags.version === stableVersion && emptyTags.tag === "latest",
    JSON.stringify(emptyTags),
  );

const env = {
  ...process.env,
  PACKET_TOOLS_HOME: path.join(sandbox, "home"),
  PACKET_TOOLS_LANG: "es",
  PACKET_TOOLS_SKIP_POSTINSTALL: "1",
  PACKET_TOOLS_REGISTRY_URL: latestUrl,
  PACKET_TOOLS_REGISTRY_TAGS_URL: tagsUrl,
  PACKET_TOOLS_NPM_BIN: wrapper,
  PACKET_TOOLS_FAKE_NPM_MARKER: marker,
  npm_config_global: "true",
  npm_config_user_agent: "npm/10.8.2 node/v20.0.0 win32 x64",
};

const runCli = (args, envOverrides = {}, { cli = cliPath, cwd = sandbox } = {}) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...env, ...envOverrides } });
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
      resolve({ status: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => {
      resolve({ status: code, stdout, stderr });
    });
    child.stdin.end();
  });

const readMarker = () => {
  try {
    return JSON.parse(fs.readFileSync(marker, "utf8"));
  } catch {
    return null;
  }
};
const normalizeDir = (value) =>
  String(value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

const withYes = await runCli(["update", "--yes"]);
let captured = readMarker();
check(
  "update --yes ejecuta npm con los argumentos exactos (latest)",
  withYes.status === 0 &&
    JSON.stringify(captured?.args) === JSON.stringify(["install", "-g", `${ROOT_PACKAGE}@latest`]),
  `status=${withYes.status} args=${JSON.stringify(captured?.args)}`,
);
check(
  "update --yes no emite DeprecationWarning DEP0190",
  !/DEP0190|DeprecationWarning/.test(withYes.stderr),
  JSON.stringify(withYes.stderr.slice(-160)),
);

fs.rmSync(marker, { force: true });
const withPre = await runCli(["update", "--yes", "--pre"]);
captured = readMarker();
check(
  "update --yes --pre ejecuta npm con el tag next",
  withPre.status === 0 &&
    JSON.stringify(captured?.args) === JSON.stringify(["install", "-g", `${ROOT_PACKAGE}@next`]),
  `status=${withPre.status} args=${JSON.stringify(captured?.args)}`,
);

fs.rmSync(marker, { force: true });
const withoutYes = await runCli(["update"]);
const output = `${withoutYes.stdout}${withoutYes.stderr}`;
check(
  "update sin TTY y sin --yes sale con 1 y no invoca npm",
  withoutYes.status === 1 && !fs.existsSync(marker),
  `status=${withoutYes.status}`,
);
check(
  "update sin TTY y sin --yes imprime el comando manual",
  output.includes(`npm install -g ${ROOT_PACKAGE}@latest`),
  JSON.stringify(output.slice(-160)),
);

fs.rmSync(marker, { force: true });
const unknown = await runCli(["update", "--yes"], {
  npm_config_global: "",
  npm_config_user_agent: "npm/10.8.2 node/v20.0.0 win32 x64",
});
check(
  "update en modo desconocido no invoca npm ni con --yes (exit 1)",
  unknown.status === 1 && !fs.existsSync(marker),
  `status=${unknown.status} args=${JSON.stringify(readMarker())}`,
);
check(
  "update en modo desconocido imprime el comando manual",
  `${unknown.stdout}${unknown.stderr}`.includes(`npm install -g ${ROOT_PACKAGE}@latest`),
  JSON.stringify(`${unknown.stdout}${unknown.stderr}`.slice(-160)),
);

fs.rmSync(marker, { force: true });
const unknownJson = await runCli(["update", "--json"], {
  npm_config_global: "",
  npm_config_user_agent: "npm/10.8.2 node/v20.0.0 win32 x64",
});
const unknownPayload = JSON.parse(unknownJson.stdout);
check(
  "update --json (versión mayor, modo unknown) sale 0 con action null",
  unknownJson.status === 0 &&
    unknownPayload.updateAvailable === true &&
    unknownPayload.mode === "unknown" &&
    unknownPayload.action === null,
  `status=${unknownJson.status} payload=${JSON.stringify(unknownPayload)}`,
);

fs.rmSync(marker, { force: true });
const jsonYes = await runCli(["update", "--json", "--yes"]);
check(
  "update --json --yes no invoca npm y sale 0",
  jsonYes.status === 0 && !fs.existsSync(marker),
  `status=${jsonYes.status} marker=${fs.existsSync(marker)}`,
);

fs.rmSync(marker, { force: true });
const checkOnly = await runCli(["update", "--check"]);
check(
  "update --check con actualización disponible sale 0 e imprime available",
  checkOnly.status === 0 &&
    checkOnly.stdout.includes(stableVersion) &&
    !fs.existsSync(marker),
  `status=${checkOnly.status} ${JSON.stringify(checkOnly.stdout.slice(-160))}`,
);

fs.rmSync(marker, { force: true });
const dashFlags = await runCli(["update", "-check", "-json"]);
const dashPayload = JSON.parse(dashFlags.stdout);
check(
  "update -check -json acepta alias de un guion",
  dashFlags.status === 0 && dashPayload.updateAvailable === true && !fs.existsSync(marker),
  `status=${dashFlags.status} payload=${JSON.stringify(dashPayload)}`,
);

const appRuntimeDir = path.join(sandbox, "app-runtime");
const appPackageDir = path.join(appRuntimeDir, "node_modules", "@packet-tools-ai", "app");
const writeFakeApp = (version = "1.0.0") => {
  fs.mkdirSync(path.join(appPackageDir, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(appPackageDir, "package.json"),
    JSON.stringify({
      name: "@packet-tools-ai/app",
      version,
      bin: { "packet-tools-ai-app": "bin/launch.mjs" },
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(appPackageDir, "bin", "launch.mjs"), 'console.log("APP OK");\n', "utf8");
};
const appEnv = { PACKET_TOOLS_APP_RUNTIME_DIR: appRuntimeDir };

writeFakeApp("1.0.0");
const globalRootDir = path.join(sandbox, "global-root");
const globalAppDir = path.join(globalRootDir, "@packet-tools-ai", "app");
fs.mkdirSync(path.join(globalAppDir, "bin"), { recursive: true });
fs.writeFileSync(
  path.join(globalAppDir, "package.json"),
  JSON.stringify({ name: APP_PACKAGE, version: "1.0.0", bin: { "packet-tools-ai-app": "bin/launch.mjs" } }),
  "utf8",
);
fs.writeFileSync(path.join(globalAppDir, "bin", "launch.mjs"), 'console.log("GLOBAL APP OK");\n', "utf8");
const preferredApp = findInstalledApp({ globalRoot: globalRootDir });
check(
  "findInstalledApp: prefiere la app global aunque exista la managed",
  preferredApp?.kind === "global" &&
    normalizeDir(preferredApp.packageDir) === normalizeDir(globalAppDir),
  JSON.stringify(preferredApp),
);

fs.rmSync(marker, { force: true });
const appJson = await runCli(["update", "--json"], appEnv);
const appPayload = JSON.parse(appJson.stdout);
check(
  "update --json con app managed detecta la app y su actualización",
  appJson.status === 0 &&
    appPayload.app?.installed === true &&
    appPayload.app?.kind === "managed" &&
    normalizeDir(appPayload.app?.dir) === normalizeDir(appPackageDir) &&
    appPayload.app?.current === "1.0.0" &&
    appPayload.app?.latest === stableVersion &&
    appPayload.app?.updateAvailable === true &&
    String(appPayload.app?.action).includes("@packet-tools-ai/app@latest"),
  `status=${appJson.status} payload=${JSON.stringify(appPayload)}`,
);
check(
  "update --json con app devuelve claves top-level esperadas",
  JSON.stringify(Object.keys(appPayload).sort()) ===
    JSON.stringify(["action", "app", "current", "latest", "mode", "updateAvailable"]) &&
    !/\u001b\[/.test(appJson.stdout),
  JSON.stringify(Object.keys(appPayload)),
);
check(
  "update --json con app managed no invoca npm",
  !fs.existsSync(marker),
  `marker=${fs.existsSync(marker)}`,
);

fs.rmSync(marker, { force: true });
const appCheck = await runCli(["update", "--check", "--json"], appEnv);
const appCheckPayload = JSON.parse(appCheck.stdout);
check(
  "update --check --json con app managed informa la app sin invocar npm",
  appCheck.status === 0 &&
    appCheckPayload.app?.installed === true &&
    appCheckPayload.app?.kind === "managed" &&
    appCheckPayload.app?.current === "1.0.0" &&
    appCheckPayload.app?.latest === stableVersion &&
    appCheckPayload.app?.updateAvailable === true &&
    String(appCheckPayload.app?.action).includes("@packet-tools-ai/app@latest") &&
    !fs.existsSync(marker),
  `status=${appCheck.status} payload=${JSON.stringify(appCheckPayload)}`,
);

writeFakeApp("1.0.0");
fs.rmSync(marker, { force: true });
const appYes = await runCli(["update", "--yes"], {
  ...appEnv,
  PACKET_TOOLS_FAKE_NPM_INSTALL_VERSION: stableVersion,
});
const appYesCaptured = readMarker();
const appYesOutput = `${appYes.stdout}${appYes.stderr}`;
const appYesRootCall = appYesCaptured?.calls?.[0];
const appYesAppCall = appYesCaptured?.calls?.find((call) =>
  JSON.stringify(call.args).includes("@packet-tools-ai/app@"),
);
check(
  "update --yes actualiza root y app managed informando ambas",
  appYes.status === 0 &&
    appYesOutput.includes("Actualización disponible") &&
    appYesOutput.includes("App web actualizada") &&
    (appYesCaptured?.calls?.length ?? 0) >= 2,
  `status=${appYes.status} ${JSON.stringify(appYesOutput.slice(-200))}`,
);
check(
  "update --yes ejecuta npm para root en modo global",
  JSON.stringify(appYesRootCall?.args) === JSON.stringify(["install", "-g", `${ROOT_PACKAGE}@latest`]),
  `args=${JSON.stringify(appYesRootCall?.args)}`,
);
check(
  "update --yes instala la app managed con --no-audit --no-fund",
  Boolean(appYesAppCall) &&
    JSON.stringify(appYesAppCall.args) ===
      JSON.stringify(["install", "--no-audit", "--no-fund", "@packet-tools-ai/app@latest"]) &&
    normalizeDir(appYesAppCall.cwd) === normalizeDir(appRuntimeDir),
  `call=${JSON.stringify(appYesAppCall)}`,
);
check(
  "update --yes deja como última llamada la actualización de la app",
  JSON.stringify(appYesCaptured?.args) ===
    JSON.stringify(["install", "--no-audit", "--no-fund", "@packet-tools-ai/app@latest"]) &&
    normalizeDir(appYesCaptured?.cwd) === normalizeDir(appRuntimeDir),
  `marker=${JSON.stringify(appYesCaptured)}`,
);

writeFakeApp("1.0.0");
const appPreEnv = {
  ...appEnv,
  PACKET_TOOLS_REGISTRY_URL: `${baseUrl}/root-current-latest`,
  PACKET_TOOLS_REGISTRY_TAGS_URL: `${baseUrl}/root-current-tags`,
  PACKET_TOOLS_APP_REGISTRY_URL: `${baseUrl}/app-latest`,
  PACKET_TOOLS_APP_REGISTRY_TAGS_URL: `${baseUrl}/app-dist-tags`,
};
fs.rmSync(marker, { force: true });
const appPreJson = await runCli(["update", "--json", "--pre"], appPreEnv);
const appPrePayload = JSON.parse(appPreJson.stdout);
check(
  "update --json --pre usa el tag propio de la app (latest) aunque root use next",
  appPreJson.status === 0 &&
    appPrePayload.updateAvailable === true &&
    appPrePayload.latest === nextVersion &&
    appPrePayload.action === `npm install -g ${ROOT_PACKAGE}@next` &&
    appPrePayload.app?.installed === true &&
    appPrePayload.app?.current === "1.0.0" &&
    appPrePayload.app?.latest === appStableVersion &&
    appPrePayload.app?.updateAvailable === true &&
    String(appPrePayload.app?.action).includes("@packet-tools-ai/app@latest") &&
    !String(appPrePayload.app?.action).includes("@next"),
  `status=${appPreJson.status} payload=${JSON.stringify(appPrePayload)}`,
);
check(
  "update --json --pre no invoca npm",
  !fs.existsSync(marker),
  `marker=${fs.existsSync(marker)}`,
);

fs.rmSync(marker, { force: true });
const appPreYes = await runCli(["update", "--yes", "--pre"], {
  ...appPreEnv,
  PACKET_TOOLS_FAKE_NPM_INSTALL_VERSION: appStableVersion,
});
const appPreCaptured = readMarker();
const appPreRootCall = appPreCaptured?.calls?.[0];
const appPreAppCall = appPreCaptured?.calls?.find((call) =>
  JSON.stringify(call.args).includes("@packet-tools-ai/app@"),
);
check(
  "update --yes --pre instala root con @next pero la app con @latest",
  appPreYes.status === 0 &&
    JSON.stringify(appPreRootCall?.args) === JSON.stringify(["install", "-g", `${ROOT_PACKAGE}@next`]) &&
    JSON.stringify(appPreAppCall?.args) ===
      JSON.stringify(["install", "--no-audit", "--no-fund", "@packet-tools-ai/app@latest"]) &&
    !JSON.stringify(appPreAppCall?.args).includes("@next"),
  `status=${appPreYes.status} root=${JSON.stringify(appPreRootCall?.args)} app=${JSON.stringify(appPreAppCall?.args)}`,
);

const projectDir = path.join(sandbox, "proj");
const projectRoot = path.join(projectDir, "node_modules", "@packet-tools-ai", "root");
const projectSub = path.join(projectDir, "sub");
fs.mkdirSync(projectRoot, { recursive: true });
fs.cpSync(path.join(root, "bin"), path.join(projectRoot, "bin"), { recursive: true });
fs.copyFileSync(path.join(root, "package.json"), path.join(projectRoot, "package.json"));
fs.mkdirSync(projectSub, { recursive: true });
const projectCli = path.join(projectRoot, "bin", "cli.mjs");
const localEnv = {
  npm_config_global: "",
  npm_config_user_agent: "npm/10.8.2 node/v20.0.0 win32 x64",
};

fs.rmSync(marker, { force: true });
const localJson = await runCli(["update", "--json"], localEnv, { cli: projectCli, cwd: projectSub });
const localPayload = JSON.parse(localJson.stdout);
check(
  "E2E local: update --json desde proj/sub detecta mode local",
  localJson.status === 0 && localPayload.mode === "local" && localPayload.updateAvailable === true,
  `status=${localJson.status} payload=${JSON.stringify(localPayload)}`,
);

fs.rmSync(marker, { force: true });
const localUnverified = await runCli(["update", "--yes"], localEnv, { cli: projectCli, cwd: projectSub });
const unverifiedCaptured = readMarker();
check(
  "E2E local: update --yes sin resultado verificable sale 0 e informa unverified",
  localUnverified.status === 0 &&
    /no se pudo verificar/i.test(localUnverified.stdout) &&
    normalizeDir(unverifiedCaptured?.cwd) === normalizeDir(projectDir),
  `status=${localUnverified.status} cwd=${unverifiedCaptured?.cwd} ${JSON.stringify(localUnverified.stdout.slice(-160))}`,
);

fs.rmSync(marker, { force: true });
const localYes = await runCli(["update", "--yes"], { ...localEnv, PACKET_TOOLS_FAKE_NPM_INSTALL_VERSION: stableVersion }, {
  cli: projectCli,
  cwd: projectSub,
});
const localCaptured = readMarker();
check(
  "E2E local: update --yes instala sin -g en la raíz del proyecto",
  localYes.status === 0 &&
    JSON.stringify(localCaptured?.args) === JSON.stringify(["install", `${ROOT_PACKAGE}@latest`]) &&
    normalizeDir(localCaptured?.cwd) === normalizeDir(projectDir),
  `status=${localYes.status} args=${JSON.stringify(localCaptured?.args)} cwd=${localCaptured?.cwd}`,
);
check(
  "E2E local: update --yes verifica la versión instalada",
  localYes.status === 0 &&
    localYes.stdout.includes(`Actualizado a la versión ${stableVersion}`) &&
    !/no se pudo verificar/i.test(localYes.stdout),
  `status=${localYes.status} ${JSON.stringify(localYes.stdout.slice(-160))}`,
);

const missingNpm = path.join(sandbox, "missing-npm", "npm");
const missing = await runCli(["update", "--yes"], { PACKET_TOOLS_NPM_BIN: missingNpm });
check(
  "ENOENT de npm: sale 1, informa npmMissing y no rompe",
  missing.status === 1 &&
    /npm no está disponible/.test(`${missing.stdout}${missing.stderr}`) &&
    !missing.stderr.includes("Error inesperado"),
  `status=${missing.status} ${JSON.stringify(`${missing.stdout}${missing.stderr}`.slice(-160))}`,
);

const slowStart = path.join(sandbox, "slow-started");
const slowDone = path.join(sandbox, "slow-done");
fs.rmSync(slowStart, { force: true });
fs.rmSync(slowDone, { force: true });
const slowStartedAt = Date.now();
const slowResult = await runCli(["update", "--yes"], {
  PACKET_TOOLS_NPM_BIN: slowWrapper,
  PACKET_TOOLS_INSTALL_TIMEOUT_MS: "700",
  PACKET_TOOLS_FAKE_NPM_START: slowStart,
  PACKET_TOOLS_FAKE_NPM_DONE: slowDone,
});
const slowElapsed = Date.now() - slowStartedAt;
await new Promise((resolve) => setTimeout(resolve, 3500));
check(
  "timeout: aborta npm en menos de 5 s sin dejar proceso hijo",
  slowResult.status === 1 &&
    slowElapsed < 5000 &&
    fs.existsSync(slowStart) &&
    !fs.existsSync(slowDone),
  `status=${slowResult.status} elapsed=${slowElapsed} started=${fs.existsSync(slowStart)} done=${fs.existsSync(slowDone)}`,
);

check(
  "update --help imprime el uso y sale con 0",
  (await runCli(["update", "--help"])).status === 0,
);
check(
  "update -help imprime el uso y sale con 0",
  (await runCli(["update", "-help"])).status === 0,
);

const previousNpmBin = process.env.PACKET_TOOLS_NPM_BIN;
process.env.PACKET_TOOLS_NPM_BIN = path.join(sandbox, "override-npm");
check(
  "npmBin: override consistente entre version.mjs y spawn.mjs",
  npmBin() === process.env.PACKET_TOOLS_NPM_BIN && spawnNpmBin() === npmBin(),
);
if (previousNpmBin === undefined) delete process.env.PACKET_TOOLS_NPM_BIN;
else process.env.PACKET_TOOLS_NPM_BIN = previousNpmBin;

const probeRoot = path.join(sandbox, "npm-root-probe");
const probeScript = path.join(sandbox, "fake-npm-root.mjs");
fs.writeFileSync(probeScript, `console.log(${JSON.stringify(probeRoot)});\n`, "utf8");
let probeWrapper;
if (process.platform === "win32") {
  probeWrapper = path.join(sandbox, "fake-npm-root.cmd");
  fs.writeFileSync(probeWrapper, `@echo off\r\n"${process.execPath}" "%~dp0fake-npm-root.mjs" %*\r\n`, "utf8");
} else {
  probeWrapper = path.join(sandbox, "fake-npm-root");
  fs.writeFileSync(probeWrapper, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-npm-root.mjs" "$@"\n`, "utf8");
  fs.chmodSync(probeWrapper, 0o755);
}
const versionModuleUrl = pathToFileURL(path.join(root, "bin", "lib", "version.mjs")).href;
const probeEnv = { ...process.env, PACKET_TOOLS_HOME: "", PACKET_TOOLS_NPM_BIN: probeWrapper };
delete probeEnv.PACKET_TOOLS_GLOBAL_ROOT;
for (const [kind, expression] of [
  ["sync", "m.readGlobalRoot({ timeoutMs: 2000 })"],
  ["async", "await m.readGlobalRootAsync({ timeoutMs: 2000 })"],
]) {
  const code = `import(${JSON.stringify(versionModuleUrl)}).then(async (m) => {
    process.stdout.write(String(${expression}));
  }).catch((error) => { console.error(error); process.exitCode = 1; });`;
  const probe = spawnSync(process.execPath, ["-e", code], { env: probeEnv, encoding: "utf8" });
  check(
    `readGlobalRoot ${kind} usa PACKET_TOOLS_NPM_BIN para npm root -g`,
    probe.status === 0 && probe.stdout.trim() === probeRoot,
    `status=${probe.status} stdout=${JSON.stringify(probe.stdout)} stderr=${JSON.stringify(probe.stderr.slice(-160))}`,
  );
}
} finally {
  await new Promise((resolve) => registry.close(resolve));
}

console.log("");
if (failures === 0) {
  try {
    fs.rmSync(sandbox, { recursive: true, force: true });
  } catch {}
  console.log("✅ update verificado.");
  process.exitCode = 0;
} else {
  console.log(`❌ ${failures} comprobación(es) fallida(s). Sandbox: ${sandbox}`);
  process.exitCode = 1;
}
