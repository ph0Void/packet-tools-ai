const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { io } = require("socket.io-client");

const entrypoint = path.join(__dirname, "..", "dist", "app.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-mcp-connections-"));
const HTTP_PORT = 7593;
const BRIDGE_PORT = 7592;
const EXTENSION_SECRET = "secreto-de-prueba-pt";

let failures = 0;
const running = [];

function check(description, ok, detail) {
  console.log(`  ${ok ? "✅" : "❌"} ${description}${!ok && detail ? ` → ${detail}` : ""}`);
  if (!ok) failures++;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function jsonRpc(method, id, params) {
  const message = { jsonrpc: "2.0", method };
  if (id !== undefined) message.id = id;
  if (params !== undefined) message.params = params;
  return JSON.stringify(message);
}

function httpRequest(method, requestPath, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: HTTP_PORT,
        method,
        path: requestPath,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      },
    );
    req.setTimeout(10000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function parseRpcResponse(response) {
  if (String(response.text).includes("event:") || String(response.text).includes("data:")) {
    const dataLines = response.text
      .split("\n")
      .filter((line) => line.startsWith("data:"));
    for (let index = dataLines.length - 1; index >= 0; index--) {
      const parsed = safeJson(dataLines[index].slice(5).trim());
      if (parsed !== null) return parsed;
    }
    return null;
  }
  return safeJson(response.text);
}

async function waitForHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await httpRequest("GET", "/health");
      if (response.status === 200) return true;
    } catch {}
    await delay(250);
  }
  return false;
}

function startServer(name, extraEnv) {
  const env = {
    ...process.env,
    MCP_BRIDGE_ENABLED: "",
    MCP_BRIDGE_HOST: "",
    MCP_BRIDGE_PORT: "",
    PT_EXTENSION_SECRET: "",
    MCP_GNS3_URL: "",
  };

  const child = spawn(process.execPath, [entrypoint], {
    env: {
      ...env,
      MCP_TRANSPORT: "http",
      MCP_MODE: "full",
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_HTTP_PORT: String(HTTP_PORT),
      MCP_HTTP_TOKEN: "",
      MCP_DATA_DIR: tempRoot,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const instance = { name, child, stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => (instance.stdout += chunk.toString()));
  child.stderr.on("data", (chunk) => (instance.stderr += chunk.toString()));
  running.push(instance);
  return instance;
}

function stopServer(instance) {
  return new Promise((resolve) => {
    if (instance.child.exitCode !== null || instance.child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), 5000);
    instance.child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
    instance.child.kill("SIGTERM");
  });
}

async function callTool(name, args) {
  await httpRequest("POST", "/mcp", jsonRpc("initialize", 1, {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "verificador-conexiones", version: "1.0" },
  }));
  const response = await httpRequest(
    "POST",
    "/mcp",
    jsonRpc("tools/call", 2, { name, arguments: args }),
  );
  return parseRpcResponse(response);
}

function connectExtension(secret) {
  return new Promise((resolve) => {
    const socket = io(`http://127.0.0.1:${BRIDGE_PORT}`, {
      transports: ["websocket"],
      auth: { secret },
      query: { clientType: "packet-tracer" },
      reconnection: false,
      timeout: 5000,
    });
    const timer = setTimeout(() => {
      socket.close();
      resolve({ connected: false, error: "timeout" });
    }, 6000);
    socket.on("connect", () => {
      clearTimeout(timer);
      socket.close();
      resolve({ connected: true });
    });
    socket.on("connect_error", (error) => {
      clearTimeout(timer);
      socket.close();
      resolve({ connected: false, error: error.message });
    });
  });
}


async function main() {
  console.log("\n=== Conexiones en BD: Packet Tracer se aplica al reiniciar ===\n");

  const first = startServer("instance-1", { MCP_BRIDGE_ENABLED: "false" });
  if (!(await waitForHealth(20000))) {
    check("la instancia 1 arranca en HTTP", false, "sin /health");
    return;
  }
  check("la instancia 1 arranca en HTTP", true);

  const configure = await callTool("connections_packet_tracer_configure", {
    host: "127.0.0.1",
    port: BRIDGE_PORT,
    enabled: true,
    extensionSecret: EXTENSION_SECRET,
  });
  const configureText = configure?.result?.content?.[0]?.text ?? "";
  const configureBody = safeJson(configureText);
  check(
    "connections_packet_tracer_configure guarda la configuración",
    configure?.result?.isError !== true &&
      configureBody?.success === true &&
      configureBody?.restartRequired === true,
    configureText.slice(0, 200),
  );

  const stoppedFirst = await stopServer(first);
  check("la instancia 1 se detiene", stoppedFirst);

  const second = startServer("instance-2", {});
  if (!(await waitForHealth(20000))) {
    check("la instancia 2 arranca en HTTP", false, "sin /health");
    return;
  }
  check("la instancia 2 arranca en HTTP", true);
  check(
    `el puente de Packet Tracer escucha en el puerto guardado (${BRIDGE_PORT})`,
    second.stderr.includes(`Packet Tracer bridge listening on http://127.0.0.1:${BRIDGE_PORT}`),
    second.stderr.split("\n").slice(-8).join(" | "),
  );

  const status = await callTool("connections_packet_tracer_status", {});
  const statusText = status?.result?.content?.[0]?.text ?? "";
  const statusBody = safeJson(statusText);
  check(
    "el estado confirma que la configuración está aplicada",
    status?.result?.isError !== true &&
      statusBody?.success === true &&
      statusBody?.applied === true &&
      statusBody?.restartRequired === false,
    statusText.slice(0, 240),
  );

  const wrongSecret = await connectExtension("secreto-incorrecto");
  check(
    "la extensión con secreto incorrecto es rechazada",
    !wrongSecret.connected &&
      String(wrongSecret.error ?? "").toLowerCase().includes("invalid extension secret"),
    wrongSecret.error,
  );

  const socketResult = await connectExtension(EXTENSION_SECRET);
  check(
    "la extensión se autentica con el secreto guardado en la BD",
    socketResult.connected,
    socketResult.error,
  );

  const stoppedSecond = await stopServer(second);
  check("la instancia 2 se detiene", stoppedSecond);
}

main()
  .catch((error) => {
    failures++;
    console.error(`\n❌ Error inesperado: ${error instanceof Error ? error.message : String(error)}`);
  })
  .then(async () => {
    for (const instance of running) await stopServer(instance);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      check("la carpeta temporal se limpia", false, String(error));
    }

    console.log(
      failures === 0
        ? "\n✅ La configuración de conexiones se guarda y se aplica al reiniciar.\n"
        : `\n❌ ${failures} comprobación(es) fallaron.\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  });
