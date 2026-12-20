
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");
const { StdioClientTransport } = require("@modelcontextprotocol/client/stdio");

const entrypoint = path.join(__dirname, "..", "dist", "app.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-mcp-client-"));
const reportsDir = path.join(tempRoot, "reports");

const HTTP_PORT = 7597;
const HTTP_TOKEN = "token-de-prueba";
const EXPECTED_TOOLS = 178;

const MARKDOWN = "# Informe\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
const PDF_MAGIC = "%PDF";

let failures = 0;
const children = [];

function check(description, ok, detail) {
  console.log(`  ${ok ? "✅" : "❌"} ${description}${!ok && detail ? ` → ${detail}` : ""}`);
  if (!ok) failures++;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function serverEnv(overrides) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string") continue;
    if (key.startsWith("MCP_") || key === "PT_EXTENSION_SECRET") continue;
    env[key] = value;
  }
  return {
    ...env,
    MCP_MODE: "full",
    MCP_BRIDGE_ENABLED: "false",
    MCP_DATA_DIR: tempRoot,
    MCP_REPORTS_DIR: reportsDir,
    ...overrides,
  };
}

function pdfBuffer(content) {
  const blob = content?.[0]?.resource?.blob;
  if (typeof blob !== "string") return Buffer.alloc(0);
  return Buffer.from(blob, "base64");
}

function startsWithPdf(buffer) {
  return buffer.length > 4 && buffer.subarray(0, 4).toString("latin1") === PDF_MAGIC;
}

function stderrTail(lines) {
  return lines
    .join("")
    .trim()
    .split("\n")
    .filter(Boolean)
    .slice(-12);
}

async function checkToolList(label, client) {
  const listed = await client.listTools();
  const names = (listed.tools ?? []).map((tool) => tool.name);
  check(`${label}: listTools devuelve las ${EXPECTED_TOOLS} herramientas`, names.length === EXPECTED_TOOLS, `${names.length}`);
  check(`${label}: report_create_document está expuesta`, names.includes("report_create_document"));
}

async function checkInlineReport(label, client) {
  const result = await client.callTool({
    name: "report_create_document",
    arguments: {
      title: "Cliente stdio",
      format: "pdf",
      markdown: MARKDOWN,
      returnMode: "base64",
    },
  });
  const content = result.content ?? [];
  check(`${label}: la llamada no está marcada como error`, result.isError !== true, JSON.stringify(content[0]).slice(0, 160));
  check(`${label}: content[0] es de tipo resource`, content[0]?.type === "resource", content[0]?.type);
  check(
    `${label}: el recurso declara mimeType application/pdf`,
    content[0]?.resource?.mimeType === "application/pdf",
    content[0]?.resource?.mimeType,
  );
  const buffer = pdfBuffer(content);
  check(`${label}: el blob base64 decodifica a %PDF`, startsWithPdf(buffer), `${buffer.length} bytes`);
  return buffer.length;
}

async function runStdio() {
  console.log("\n=== Cliente real sobre stdio (SDK oficial) ===\n");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entrypoint],
    env: serverEnv({ MCP_TRANSPORT: "stdio" }),
    stderr: "pipe",
  });
  const logs = [];
  transport.stderr?.on("data", (chunk) => logs.push(chunk.toString()));

  const client = new Client(
    { name: "verificador-informes", version: "1.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  try {
    await client.connect(transport);
    check("stdio: client.connect completa el initialize", Boolean(client.getServerVersion()));
    check(
      "stdio: negocia el protocolo 2026-07-28",
      client.getNegotiatedProtocolVersion() === "2026-07-28",
      client.getNegotiatedProtocolVersion(),
    );
    await checkToolList("stdio", client);
    const inlineSize = await checkInlineReport("stdio", client);

    const pathResult = await client.callTool({
      name: "report_create_document",
      arguments: {
        title: "Cliente stdio ruta",
        format: "pdf",
        markdown: MARKDOWN,
        returnMode: "path",
      },
    });
    const text = pathResult.content?.[0]?.type === "text" ? pathResult.content[0].text : "";
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    check("stdio path: la respuesta es texto JSON con la ruta", payload?.success === true, text.slice(0, 160));
    check("stdio path: el modo reportado es path", payload?.mode === "path", payload?.mode);

    const filePath = typeof payload?.filePath === "string" ? payload.filePath : "";
    check("stdio path: devuelve un filePath", filePath.length > 0, filePath);
    const insideReports = filePath.startsWith(reportsDir + path.sep);
    check("stdio path: el archivo queda dentro de MCP_REPORTS_DIR", insideReports, filePath);
    check("stdio path: el archivo existe en disco", Boolean(filePath) && fs.existsSync(filePath), filePath);
    const onDisk = filePath && fs.existsSync(filePath) ? fs.readFileSync(filePath) : Buffer.alloc(0);
    check("stdio path: el archivo empieza por %PDF", startsWithPdf(onDisk), `${onDisk.length} bytes`);
    check(
      "stdio path: el tamaño coincide con sizeBytes",
      typeof payload?.sizeBytes === "number" && payload.sizeBytes === onDisk.length,
      `${payload?.sizeBytes} vs ${onDisk.length}`,
    );
    console.log(`\n  PDF incrustado: ${inlineSize} bytes · PDF en disco: ${onDisk.length} bytes`);
  } finally {
    await client.close().catch(() => undefined);
    if (failures > 0) {
      const tail = stderrTail(logs);
      if (tail.length > 0) {
        console.log("\n  últimas líneas de stderr del servidor stdio:");
        for (const line of tail) console.log(`    ${line}`);
      }
    }
  }
}

async function waitForHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${HTTP_PORT}/health`);
      if (response.ok) return true;
    } catch {
    }
    await delay(250);
  }
  return false;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  const exited = new Promise((resolve) => child.once("exit", () => resolve(true)));
  child.kill("SIGTERM");
  const timeout = delay(5000).then(() => false);
  return Promise.race([exited, timeout]);
}

async function runHttp() {
  console.log("\n=== Cliente real sobre HTTP Streamable (SDK oficial) ===\n");
  const child = spawn(process.execPath, [entrypoint], {
    env: serverEnv({
      MCP_TRANSPORT: "http",
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_HTTP_PORT: String(HTTP_PORT),
      MCP_HTTP_TOKEN: HTTP_TOKEN,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const logs = [];
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));

  const ready = await waitForHealth(20000);
  check(`HTTP: el servidor arranca en el puerto ${HTTP_PORT}`, ready, "sin respuesta en /health tras 20 s");
  if (!ready) {
    const tail = stderrTail(logs);
    for (const line of tail) console.log(`    ${line}`);
    return;
  }

  const mcpUrl = new URL(`http://127.0.0.1:${HTTP_PORT}/mcp`);
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: { headers: { Authorization: `Bearer ${HTTP_TOKEN}` } },
  });
  const client = new Client(
    { name: "verificador-informes-http", version: "1.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  try {
    await client.connect(transport);
    check("HTTP: client.connect autentica con Bearer", Boolean(client.getServerVersion()));
    check(
      "HTTP: negocia el protocolo 2026-07-28",
      client.getNegotiatedProtocolVersion() === "2026-07-28",
      client.getNegotiatedProtocolVersion(),
    );
    await checkToolList("HTTP", client);
    await checkInlineReport("HTTP", client);
  } finally {
    await client.close().catch(() => undefined);
  }

  const legacyTransport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: { headers: { Authorization: `Bearer ${HTTP_TOKEN}` } },
  });
  const legacyClient = new Client(
    { name: "verificador-informes-legacy", version: "1.0" },
    { versionNegotiation: { mode: "legacy" } },
  );
  try {
    await legacyClient.connect(legacyTransport);
    check(
      "HTTP legacy: negocia una versión 2025 soportada",
      typeof legacyClient.getNegotiatedProtocolVersion() === "string" &&
        legacyClient.getNegotiatedProtocolVersion().startsWith("2025-"),
      legacyClient.getNegotiatedProtocolVersion(),
    );
    await checkToolList("HTTP legacy", legacyClient);
  } finally {
    await legacyClient.close().catch(() => undefined);
  }

  const stopped = await stopChild(child);
  check("HTTP: el proceso termina tras cerrar el cliente y enviar SIGTERM", stopped);
}

async function main() {
  console.log("\n=== Informes del MCP desde un cliente MCP real (SDK oficial) ===\n");
  await runStdio();
  await runHttp();
}

main()
  .catch((error) => {
    failures++;
    console.error(`\n❌ Error inesperado durante la verificación: ${error instanceof Error ? error.message : String(error)}`);
  })
  .then(async () => {
    for (const child of children) await stopChild(child);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      check("la carpeta temporal se limpia", false, String(error));
    }

    console.log(
      failures === 0
        ? "\n✅ Un cliente MCP real genera informes PDF por stdio y por HTTP.\n"
        : `\n❌ ${failures} comprobación(es) fallaron.\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  });
