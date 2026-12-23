
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const entrypoint = path.join(__dirname, "..", "dist", "app.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-mcp-http-"));

const INSTANCE_1_PORT = 7599;
const INSTANCE_2_PORT = 7598;
const INSTANCE_2_TOKEN = "cadena-de-prueba";

const PREFIXES = [
  "packet_tracer_",
  "gns3_",
  "labs_",
  "serial_",
  "telnet_",
  "ssh_",
  "plan_",
  "report_",
  "skills_",
  "connections_",
  "containerlab_",
];

const JSON_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

const INITIALIZE_PARAMS = {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "verifier", version: "1.0" },
};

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

function httpRequest(port, method, requestPath, options = {}) {
  const { headers = {}, body, timeoutMs = 10000 } = options;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: requestPath, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, text }),
        );
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout tras ${timeoutMs} ms`)));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function parseRpcResponse(res) {
  const contentType = res.headers["content-type"] || "";
  if (contentType.includes("text/event-stream")) {
    const dataLines = res.text.split("\n").filter((line) => line.startsWith("data:"));
    for (let index = dataLines.length - 1; index >= 0; index--) {
      const parsed = safeJson(dataLines[index].slice(5).trim());
      if (parsed !== null) return parsed;
    }
    return null;
  }
  return safeJson(res.text);
}

function startFakeLab(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}


function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}


async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpRequest(port, "GET", "/health", { timeoutMs: 2000 });
      if (res.status === 200) return true;
    } catch {
    }
    await delay(250);
  }
  return false;
}

function openSseStream(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: requestPath }, (res) => {
      const state = { req, res, events: [], waiters: [], buffer: "" };
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        state.buffer += chunk;
        let index;
        while ((index = state.buffer.indexOf("\n\n")) !== -1) {
          const raw = state.buffer.slice(0, index);
          state.buffer = state.buffer.slice(index + 2);
          const event = { event: "message", data: "" };
          for (const line of raw.split("\n")) {
            if (line.startsWith("event:")) event.event = line.slice(6).trim();
            else if (line.startsWith("data:")) event.data += line.slice(5).trim();
          }
          state.events.push(event);
          for (const waiter of [...state.waiters]) {
            if (waiter.predicate(event)) {
              state.waiters = state.waiters.filter((item) => item !== waiter);
              waiter.resolve(event);
            }
          }
        }
      });
      res.on("close", () => {
        for (const waiter of state.waiters) waiter.resolve(null);
        state.waiters = [];
      });
      resolve(state);
    });
    req.on("error", reject);
  });
}

function waitForSseEvent(state, predicate, timeoutMs) {
  const existing = state.events.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const waiter = { predicate, resolve };
    state.waiters.push(waiter);
    setTimeout(() => {
      state.waiters = state.waiters.filter((item) => item !== waiter);
      resolve(null);
    }, timeoutMs);
  });
}

function startInstance(name, extraEnv, args) {
  const child = spawn(process.execPath, [entrypoint, ...args], {
    env: {
      ...process.env,
      MCP_MODE: "full",
      MCP_BRIDGE_ENABLED: "false",
      MCP_BRIDGE_HOST: "127.0.0.1",
      MCP_BRIDGE_PORT: "",
      PT_EXTENSION_SECRET: "",
      MCP_GNS3_URL: "",
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_HTTP_TOKEN: "",
      MCP_DATA_DIR: path.join(tempRoot, name),
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const instance = { name, child, stderr: "", stdout: "" };
  child.stdout.on("data", (chunk) => (instance.stdout += chunk.toString()));
  child.stderr.on("data", (chunk) => (instance.stderr += chunk.toString()));
  running.push(instance);
  return instance;
}

function stopInstance(instance) {
  return new Promise((resolve) => {
    const { child } = instance;
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(child.exitCode !== null || child.signalCode !== null), 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
    child.kill("SIGTERM");
  });
}

function printStderrTail(instance, lines) {
  const tail = instance.stderr.trim().split("\n").filter(Boolean).slice(-lines);
  if (tail.length === 0) return;
  console.log(`\n  últimas líneas de stderr de ${instance.name}:`);
  for (const line of tail) console.log(`    ${line}`);
}

async function checkStreamableInstance(port) {
  const health = await httpRequest(port, "GET", "/health");
  const healthBody = safeJson(health.text);
  check("/health responde 200", health.status === 200, `status ${health.status}`);
  check(
    "/health declara name packet-tools-mcp",
    healthBody?.name === "packet-tools-mcp",
    JSON.stringify(healthBody),
  );
  check(
    "/health reporta tools > 0",
    typeof healthBody?.tools === "number" && healthBody.tools > 0,
    `${healthBody?.tools}`,
  );
  check(
    "/health reporta transport http y sesiones",
    healthBody?.transport === "http" && typeof healthBody?.sessions?.streamable === "number",
    JSON.stringify(healthBody?.sessions),
  );

  const init = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
  });
  check(
    "POST /mcp initialize (cliente 2025) responde 200",
    init.status === 200,
    `status ${init.status}: ${init.text.slice(0, 120)}`,
  );
  check(
    "el modo legacy stateless no devuelve mcp-session-id",
    init.headers["mcp-session-id"] === undefined,
    String(init.headers["mcp-session-id"]),
  );
  const initRpc = parseRpcResponse(init);
  check(
    "initialize negocia una versión 2025 soportada",
    typeof initRpc?.result?.protocolVersion === "string" &&
      initRpc.result.protocolVersion.startsWith("2025-"),
    initRpc?.result?.protocolVersion,
  );
  check(
    "initialize reporta serverInfo.name packet-tools-mcp",
    initRpc?.result?.serverInfo?.name === "packet-tools-mcp",
    JSON.stringify(initRpc?.result?.serverInfo),
  );
  check(
    "initialize declara la capacidad tools",
    Boolean(initRpc?.result?.capabilities?.tools),
    JSON.stringify(initRpc?.result?.capabilities),
  );
  check(
    "initialize incluye instructions para el modelo",
    typeof initRpc?.result?.instructions === "string" && initRpc.result.instructions.length > 50,
    `${initRpc?.result?.instructions?.length ?? 0} caracteres`,
  );

  const notification = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("notifications/initialized"),
  });
  check(
    "POST /mcp notifications/initialized responde 202",
    notification.status === 202,
    `status ${notification.status}`,
  );

  const list = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/list", 2),
  });
  check("POST /mcp tools/list responde 200", list.status === 200, `status ${list.status}`);
  const tools = parseRpcResponse(list)?.result?.tools ?? [];
  check("tools/list devuelve las 178 herramientas", tools.length === 178, `${tools.length}`);
  const toolNames = tools.map((tool) => tool.name);
  const sortedToolNames = toolNames.slice().sort();
  check(
    "tools/list está ordenado alfabéticamente",
    toolNames.every((name, index) => name === sortedToolNames[index]),
    toolNames.find((name, index) => name !== sortedToolNames[index]),
  );
  check("tools/list incluye read_output", toolNames.includes("read_output"));

  const domains = new Map();
  const orphans = [];
  for (const tool of tools) {
    if (tool.name === "read_output") continue;
    const prefix = PREFIXES.find((candidate) => tool.name.startsWith(candidate));
    if (!prefix) {
      orphans.push(tool.name);
      continue;
    }
    domains.set(prefix, (domains.get(prefix) ?? 0) + 1);
  }
  console.log("\n  Herramientas por dominio:");
  for (const [prefix, count] of [...domains.entries()].sort()) {
    console.log(`    ${prefix.padEnd(16)} ${String(count).padStart(3)}`);
  }
  check("las herramientas cubren los 11 dominios", domains.size === 11, `${domains.size}`);
  check("no hay herramientas huérfanas", orphans.length === 0, orphans.join(", "));

  const call = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 3, { name: "skills_directory", arguments: {} }),
  });
  const callRpc = parseRpcResponse(call);
  check(
    "tools/call skills_directory responde sin isError",
    call.status === 200 && callRpc?.result?.isError !== true,
    `status ${call.status}: ${JSON.stringify(callRpc?.result)?.slice(0, 140)}`,
  );
  check(
    "tools/call devuelve contenido de texto",
    Array.isArray(callRpc?.result?.content) &&
      callRpc.result.content[0]?.type === "text" &&
      callRpc.result.content[0].text.length > 0,
  );

  const savedResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 20, {
      name: "connections_save",
      arguments: {
        name: "perfil-http",
        protocol: "SSH",
        typeDevice: "CISCO",
        host: "127.0.0.1",
        port: 1,
        username: "demo",
        password: "secreto-http",
        privateKey: "-----BEGIN PRIVATE KEY-----secreto-privado",
        enablePassword: "enable-http",
        isDefault: true,
      },
    }),
  });
  const savedConnection = parseRpcResponse(savedResponse)?.result?.content?.[0]?.text ?? "";
  let savedConnectionId = null;
  try {
    savedConnectionId = JSON.parse(savedConnection)?.connection?.id ?? null;
  } catch {
    savedConnectionId = null;
  }
  check(
    "connections_save crea un perfil y no devuelve secretos",
    Boolean(savedConnectionId) &&
      !savedConnection.includes("secreto-http") &&
      !savedConnection.includes("enable-http") &&
      savedConnection.includes('"hasPassword":true'),
    savedConnection.slice(0, 200),
  );

  const listConnectionsResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 21, { name: "connections_list", arguments: {} }),
  });
  const listConnectionsText = parseRpcResponse(listConnectionsResponse)?.result?.content?.[0]?.text ?? "";
  check(
    "connections_list devuelve el perfil sin contraseñas",
    listConnectionsText.includes("perfil-http") &&
      !listConnectionsText.includes("secreto-http") &&
      !listConnectionsText.includes("enable-http"),
    listConnectionsText.slice(0, 200),
  );

  if (savedConnectionId) {
    const getConnectionResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 22, {
        name: "connections_get",
        arguments: { reference: savedConnectionId },
      }),
    });
    const getConnectionText =
      parseRpcResponse(getConnectionResponse)?.result?.content?.[0]?.text ?? "";
    check(
      "connections_get resuelve por id y mantiene el secreto oculto",
      getConnectionText.includes("perfil-http") && !getConnectionText.includes("secreto-http"),
      getConnectionText.slice(0, 200),
    );

    const defaultResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 23, {
        name: "connections_set_default",
        arguments: { id: savedConnectionId },
      }),
    });
    check(
      "connections_set_default marca el perfil",
      defaultResponse.status === 200 &&
        (parseRpcResponse(defaultResponse)?.result?.content?.[0]?.text ?? "").includes('"isDefault":true'),
      defaultResponse.text.slice(0, 160),
    );

    const sshProfileResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 30, {
        name: "ssh_send_commands",
        arguments: { connectionId: savedConnectionId, commands: ["show version"] },
      }),
    });
    const sshProfileRpc = parseRpcResponse(sshProfileResponse);
    const sshProfileText = sshProfileRpc?.result?.content?.[0]?.text ?? "";
    check(
      "ssh_send_commands resuelve host/usuario del perfil guardado",
      sshProfileRpc?.result?.isError === true &&
        !sshProfileText.includes("needs a host") &&
        !sshProfileText.includes("needs a username"),
      sshProfileText.slice(0, 200),
    );

    const updateWithoutSecret = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 40, {
        name: "connections_save",
        arguments: {
          id: savedConnectionId,
          name: "perfil-http",
          host: "127.0.0.1",
          port: 2,
        },
      }),
    });
    const updateText =
      parseRpcResponse(updateWithoutSecret)?.result?.content?.[0]?.text ?? "";
    check(
      "connections_save conserva la contraseña si se omite",
      updateText.includes('"hasPassword":true') && updateText.includes('"port":2'),
      updateText.slice(0, 200),
    );

    const clearSecret = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 41, {
        name: "connections_save",
        arguments: {
          id: savedConnectionId,
          name: "perfil-http",
          password: null,
          privateKey: null,
          enablePassword: null,
        },
      }),
    });
    const clearText =
      parseRpcResponse(clearSecret)?.result?.content?.[0]?.text ?? "";
    check(
      "connections_save borra los secretos con null",
      clearText.includes('"hasPassword":false') &&
        clearText.includes('"hasPrivateKey":false') &&
        clearText.includes('"hasEnablePassword":false'),
      clearText.slice(0, 220),
    );

    const secondSshResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 42, {
        name: "connections_save",
        arguments: {
          name: "perfil-http-2",
          protocol: "SSH",
          host: "127.0.0.1",
          port: 3,
          username: "demo-2",
        },
      }),
    });
    let secondSshId = null;
    try {
      secondSshId =
        JSON.parse(
          parseRpcResponse(secondSshResponse)?.result?.content?.[0]?.text ?? "{}",
        )?.connection?.id ?? null;
    } catch {
      secondSshId = null;
    }

    const deleteResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 24, {
        name: "connections_delete",
        arguments: { id: savedConnectionId },
      }),
    });
    const deleteText = parseRpcResponse(deleteResponse)?.result?.content?.[0]?.text ?? "";
    check(
      "connections_delete elimina el perfil y promociona otro default",
      deleteResponse.status === 200 &&
        deleteText.includes('"deleted":true') &&
        deleteText.includes('"promotedDefault":"perfil-http-2"'),
      deleteText.slice(0, 200),
    );

    if (secondSshId) {
      await httpRequest(port, "POST", "/mcp", {
        headers: JSON_HEADERS,
        body: jsonRpc("tools/call", 43, {
          name: "connections_delete",
          arguments: { id: secondSshId },
        }),
      });
    }
  } else {
    check("connections_get/set_default/delete se omiten por falta de id", false);
  }

  const savedTelnetResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 37, {
      name: "connections_save",
      arguments: {
        name: "perfil-telnet",
        protocol: "TELNET",
        typeDevice: "CISCO",
        host: "127.0.0.1",
        port: 1,
        username: "demo-telnet",
        password: "secreto-telnet",
        isDefault: true,
      },
    }),
  });
  let savedTelnetId = null;
  try {
    savedTelnetId =
      JSON.parse(
        parseRpcResponse(savedTelnetResponse)?.result?.content?.[0]?.text ?? "{}",
      )?.connection?.id ?? null;
  } catch {
    savedTelnetId = null;
  }

  if (savedTelnetId) {
    const telnetProfileResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 38, {
        name: "telnet_send_commands",
        arguments: { connectionId: savedTelnetId, commands: ["show version"] },
      }),
    });
    const telnetProfileRpc = parseRpcResponse(telnetProfileResponse);
    const telnetProfileText = telnetProfileRpc?.result?.content?.[0]?.text ?? "";
    check(
      "telnet_send_commands resuelve host/usuario del perfil guardado",
      telnetProfileRpc?.result?.isError === true &&
        !telnetProfileText.includes("needs a host"),
      telnetProfileText.slice(0, 200),
    );

    await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 39, {
        name: "connections_delete",
        arguments: { id: savedTelnetId },
      }),
    });
  } else {
    check("telnet_send_commands se omite por falta de id", false);
  }

  const savedGns3Response = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 31, {
      name: "connections_save",
      arguments: {
        name: "gns3-local",
        protocol: "SIMULATION",
        typeDevice: "GNS3",
        host: "127.0.0.1",
        port: 1,
        isDefault: true,
      },
    }),
  });
  let savedGns3Id = null;
  try {
    savedGns3Id =
      JSON.parse(
        parseRpcResponse(savedGns3Response)?.result?.content?.[0]?.text ?? "{}",
      )?.connection?.id ?? null;
  } catch {
    savedGns3Id = null;
  }

  if (savedGns3Id) {
    const gns3TestResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 32, {
        name: "gns3_test_connection",
        arguments: { providerId: savedGns3Id },
      }),
    });
    const gns3TestRpc = parseRpcResponse(gns3TestResponse);
    const gns3TestText = gns3TestRpc?.result?.content?.[0]?.text ?? "";
    let gns3TestBody = null;
    try {
      gns3TestBody = JSON.parse(gns3TestText);
    } catch {
      gns3TestBody = null;
    }
    check(
      "gns3_test_connection usa el host y el puerto guardados",
      gns3TestRpc?.result?.isError !== true &&
        gns3TestBody?.success === false &&
        String(gns3TestBody?.url ?? "").includes("127.0.0.1:1"),
      gns3TestText.slice(0, 200),
    );

    await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 33, {
        name: "connections_delete",
        arguments: { id: savedGns3Id },
      }),
    });

    const gns3EnvResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 44, {
        name: "gns3_test_connection",
        arguments: {},
      }),
    });
    const gns3EnvRpc = parseRpcResponse(gns3EnvResponse);
    const gns3EnvText = gns3EnvRpc?.result?.content?.[0]?.text ?? "";
    let gns3EnvBody = null;
    try {
      gns3EnvBody = JSON.parse(gns3EnvText);
    } catch {
      gns3EnvBody = null;
    }
    check(
      "sin perfiles GNS3 se usa MCP_GNS3_URL como respaldo",
      gns3EnvBody?.success === false &&
        String(gns3EnvBody?.url ?? "").includes("127.0.0.1:1"),
      gns3EnvText.slice(0, 200),
    );
  } else {
    check("gns3_test_connection se omite por falta de id", false);
  }

  const savedEveResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 34, {
      name: "connections_save",
      arguments: {
        name: "eve-local",
        protocol: "SIMULATION",
        typeDevice: "EVE_NG",
        host: "http://127.0.0.1:1",
        insecureTls: true,
        defaultTarget: "/lab.unl",
        username: "admin",
        password: "eve-secreto",
        isDefault: true,
      },
    }),
  });
  let savedEveId = null;
  try {
    savedEveId =
      JSON.parse(
        parseRpcResponse(savedEveResponse)?.result?.content?.[0]?.text ?? "{}",
      )?.connection?.id ?? null;
  } catch {
    savedEveId = null;
  }

  if (savedEveId) {
    const eveTestResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 35, {
        name: "connections_test",
        arguments: { id: savedEveId },
      }),
    });
    const eveTestRpc = parseRpcResponse(eveTestResponse);
    const eveTestText = eveTestRpc?.result?.content?.[0]?.text ?? "";
    check(
      "connections_test sondea una plataforma EVE-NG/PNetLab",
      eveTestResponse.status === 200 &&
        eveTestText.includes('"platform":"EVE_NG"') &&
        eveTestText.includes('"port":1') &&
        !eveTestText.includes("eve-secreto"),
      eveTestText.slice(0, 220),
    );

    await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 36, {
        name: "connections_delete",
        arguments: { id: savedEveId },
      }),
    });
  } else {
    check("connections_test de EVE-NG se omite por falta de id", false);
  }

  const labApi = await startFakeLab((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"status":"success"}');
  });
  const labHtml = await startFakeLab((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<html><body>nginx</body></html>");
  });
  const labAuth = await startFakeLab((_req, res) => {
    res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Basic" });
    res.end('{"error":"login required"}');
  });

  async function saveEveProfile(name, labPort, id) {
    const response = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", id, {
        name: "connections_save",
        arguments: {
          name,
          protocol: "SIMULATION",
          typeDevice: "EVE_NG",
          host: `http://127.0.0.1:${labPort}`,
          username: "admin",
          password: `secreto-${name}`,
          isDefault: true,
        },
      }),
    });
    try {
      return JSON.parse(
        parseRpcResponse(response)?.result?.content?.[0]?.text ?? "{}",
      )?.connection?.id ?? null;
    } catch {
      return null;
    }
  }

  async function testEveProfile(profileId, id) {
    const response = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", id, {
        name: "connections_test",
        arguments: { id: profileId },
      }),
    });
    const text = parseRpcResponse(response)?.result?.content?.[0]?.text ?? "";
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async function deleteProfile(profileId, id) {
    await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", id, {
        name: "connections_delete",
        arguments: { id: profileId },
      }),
    });
  }

  const eveApiId = await saveEveProfile("eve-api", labApi.port, 45);
  const eveHtmlId = await saveEveProfile("eve-html", labHtml.port, 46);
  const eveAuthId = await saveEveProfile("eve-auth", labAuth.port, 47);

  if (eveApiId && eveHtmlId && eveAuthId) {
    const apiResult = await testEveProfile(eveApiId, 48);
    check(
      "connections_test reconoce una API EVE-NG real",
      apiResult?.success === true &&
        apiResult.apiDetected === true &&
        apiResult.statusCode === 200 &&
        !JSON.stringify(apiResult).includes("secreto-eve-api"),
      JSON.stringify(apiResult)?.slice(0, 200),
    );

    const htmlResult = await testEveProfile(eveHtmlId, 49);
    check(
      "connections_test rechaza un HTML que no es la API EVE-NG",
      htmlResult?.success === false &&
        htmlResult.apiDetected === false &&
        htmlResult.statusCode === 200,
      JSON.stringify(htmlResult)?.slice(0, 220),
    );

    const authResult = await testEveProfile(eveAuthId, 50);
    check(
      "connections_test reconoce la API cuando exige login",
      authResult?.success === true &&
        authResult.apiDetected === true &&
        authResult.authRequired === true &&
        authResult.statusCode === 401,
      JSON.stringify(authResult)?.slice(0, 220),
    );

    await deleteProfile(eveApiId, 51);
    await deleteProfile(eveHtmlId, 52);
    await deleteProfile(eveAuthId, 53);
  } else {
    check("las pruebas de API EVE-NG se omiten por falta de id", false);
  }

  await closeServer(labApi.server);
  await closeServer(labHtml.server);
  await closeServer(labAuth.server);

  const savedSerialResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 27, {
      name: "connections_save",
      arguments: {
        name: "perfil-serial",
        protocol: "SERIAL",
        typeDevice: "CISCO",
        serialPort: "COM_INEXISTENTE",
        serialBaudrate: 9600,
        isDefault: true,
      },
    }),
  });
  let savedSerialId = null;
  try {
    savedSerialId =
      JSON.parse(
        parseRpcResponse(savedSerialResponse)?.result?.content?.[0]?.text ?? "{}",
      )?.connection?.id ?? null;
  } catch {
    savedSerialId = null;
  }

  if (savedSerialId) {
    const serialTestResponse = await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 28, {
        name: "connections_test",
        arguments: { id: savedSerialId },
      }),
    });
    const serialTestText =
      parseRpcResponse(serialTestResponse)?.result?.content?.[0]?.text ?? "";
    check(
      "connections_test detecta un puerto serie inexistente",
      serialTestResponse.status === 200 &&
        serialTestText.includes('"success":false') &&
        serialTestText.includes('"available":false'),
      serialTestText.slice(0, 200),
    );

    await httpRequest(port, "POST", "/mcp", {
      headers: JSON_HEADERS,
      body: jsonRpc("tools/call", 29, {
        name: "connections_delete",
        arguments: { id: savedSerialId },
      }),
    });
  } else {
    check("connections_test de serie se omite por falta de id", false);
  }

  const ptConfigureResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 25, {
      name: "connections_packet_tracer_configure",
      arguments: {
        host: "127.0.0.1",
        port: 7532,
        enabled: true,
        extensionSecret: "secreto-packet-tracer",
      },
    }),
  });
  const ptConfigureText =
    parseRpcResponse(ptConfigureResponse)?.result?.content?.[0]?.text ?? "";
  check(
    "connections_packet_tracer_configure guarda y pide reinicio",
    ptConfigureResponse.status === 200 &&
      ptConfigureText.includes('"restartRequired":true') &&
      !ptConfigureText.includes("secreto-packet-tracer"),
    ptConfigureText.slice(0, 200),
  );

  const ptStatusResponse = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 26, {
      name: "connections_packet_tracer_status",
      arguments: {},
    }),
  });
  const ptStatusText = parseRpcResponse(ptStatusResponse)?.result?.content?.[0]?.text ?? "";
  check(
    "connections_packet_tracer_status muestra el secreto como configurado, no su valor",
    ptStatusResponse.status === 200 &&
      ptStatusText.includes('"extensionSecretSet":true') &&
      !ptStatusText.includes("secreto-packet-tracer"),
    ptStatusText.slice(0, 200),
  );
  check(
    "connections_packet_tracer_status detecta el cambio no aplicado",
    ptStatusText.includes('"applied":false') &&
      ptStatusText.includes('"restartRequired":true'),
    ptStatusText.slice(0, 200),
  );

  const invalidJson = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: "{",
  });
  check(
    "JSON inválido responde 400 con -32700",
    invalidJson.status === 400 && parseRpcResponse(invalidJson)?.error?.code === -32700,
    `status ${invalidJson.status}: ${invalidJson.text.slice(0, 120)}`,
  );

  const tooLarge = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: "x".repeat(2 * 1024 * 1024 + 1024),
  });
  check(
    "un cuerpo mayor de 2 MB responde 413",
    tooLarge.status === 413,
    `status ${tooLarge.status}: ${tooLarge.text.slice(0, 120)}`,
  );

  const badHost = await httpRequest(port, "POST", "/mcp", {
    headers: { ...JSON_HEADERS, Host: "evil.example" },
    body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
  });
  check(
    "un Host no permitido responde 403",
    badHost.status === 403,
    `status ${badHost.status}: ${badHost.text.slice(0, 120)}`,
  );

  const tunnelHost = await httpRequest(port, "POST", "/mcp", {
    headers: { ...JSON_HEADERS, Host: "tunel.example" },
    body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
  });
  check(
    "un Host de túnel permitido en MCP_HTTP_ALLOWED_HOSTS responde 200",
    tunnelHost.status === 200,
    `status ${tunnelHost.status}: ${tunnelHost.text.slice(0, 120)}`,
  );

  const invalidArgs = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/call", 10, {
      name: "report_create_document",
      arguments: { title: 123, format: "pdf", markdown: "x" },
    }),
  });
  const invalidArgsRpc = parseRpcResponse(invalidArgs);
  const invalidArgsText = invalidArgsRpc?.result?.content?.[0]?.text ?? "";
  check(
    "unos argumentos inválidos contra inputSchema se rechazan",
    invalidArgs.status === 200 &&
      invalidArgsRpc?.result?.isError === true &&
      invalidArgsText.includes("Input validation error"),
    `status ${invalidArgs.status}: ${invalidArgs.text.slice(0, 160)}`,
  );

  const getMcp = await httpRequest(port, "GET", "/mcp", {
    headers: { Accept: "text/event-stream" },
  });
  check(
    "GET /mcp en modo legacy stateless responde 405",
    getMcp.status === 405,
    `status ${getMcp.status}: ${getMcp.text.slice(0, 120)}`,
  );

  const deleteMcp = await httpRequest(port, "DELETE", "/mcp", { headers: JSON_HEADERS });
  check(
    "DELETE /mcp en modo legacy stateless responde 405",
    deleteMcp.status === 405,
    `status ${deleteMcp.status}: ${deleteMcp.text.slice(0, 120)}`,
  );

  const options = await httpRequest(port, "OPTIONS", "/mcp", {
    headers: { Origin: "https://ejemplo.test", "Access-Control-Request-Method": "POST" },
  });
  check(
    "OPTIONS /mcp responde 204 con cabeceras CORS",
    options.status === 204 &&
      String(options.headers["access-control-allow-methods"] || "").includes("POST") &&
      Boolean(options.headers["access-control-allow-headers"]),
    `status ${options.status}`,
  );
  const healthCors = await httpRequest(port, "GET", "/health", {
    headers: { Origin: "https://ejemplo.test" },
  });
  check(
    "GET /health con Origin incluye Access-Control-Allow-Origin",
    Boolean(healthCors.headers["access-control-allow-origin"]),
    String(healthCors.headers["access-control-allow-origin"]),
  );

  const invalidSession = await httpRequest(port, "POST", "/messages?sessionId=no-existe", {
    headers: JSON_HEADERS,
    body: jsonRpc("tools/list", 11),
  });
  check(
    "POST /messages con sessionId inválido responde 400",
    invalidSession.status === 400 && invalidSession.text.includes("No valid session"),
    `status ${invalidSession.status}: ${invalidSession.text.slice(0, 120)}`,
  );

  const sse = await openSseStream(port, "/sse");
  check(
    "GET /sse abre el stream text/event-stream (MCP_LEGACY_SSE=true)",
    sse.res.statusCode === 200 &&
      String(sse.res.headers["content-type"] || "").includes("text/event-stream"),
    `status ${sse.res.statusCode}: ${sse.res.headers["content-type"]}`,
  );
  const endpointEvent = await waitForSseEvent(sse, (event) => event.event === "endpoint", 5000);
  check(
    "el primer evento SSE es endpoint apuntando a /messages",
    Boolean(endpointEvent && endpointEvent.data.startsWith("/messages")),
    endpointEvent?.data,
  );
  let sseSessionId = null;
  if (endpointEvent) {
    try {
      sseSessionId = new URL(endpointEvent.data, "http://127.0.0.1").searchParams.get("sessionId");
    } catch {
      sseSessionId = null;
    }
  }
  check("el evento endpoint incluye el sessionId", Boolean(sseSessionId), endpointEvent?.data);

  if (endpointEvent) {
    const ssePost = await httpRequest(port, "POST", endpointEvent.data, {
      headers: JSON_HEADERS,
      body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
    });
    check(
      "POST /messages?sessionId=... initialize responde 202",
      ssePost.status === 202,
      `status ${ssePost.status}: ${ssePost.text.slice(0, 120)}`,
    );
    const sseAnswer = await waitForSseEvent(
      sse,
      (event) => event.event === "message" && safeJson(event.data)?.id === 1,
      5000,
    );
    const sseAnswerBody = sseAnswer ? safeJson(sseAnswer.data) : null;
    check(
      "la respuesta JSON-RPC (id 1) del initialize llega por el stream SSE",
      sseAnswerBody?.result?.serverInfo?.name === "packet-tools-mcp",
      sseAnswer?.data?.slice(0, 140),
    );
  }

  sse.req.destroy();
  await delay(300);
  const healthAfterSse = await httpRequest(port, "GET", "/health");
  check(
    "tras cerrar el SSE el servidor sigue sano (/health 200)",
    healthAfterSse.status === 200,
    `status ${healthAfterSse.status}`,
  );

  const missingRoute = await httpRequest(port, "GET", "/ruta-inexistente");
  check(
    "GET /ruta-inexistente responde 404",
    missingRoute.status === 404,
    `status ${missingRoute.status}`,
  );
}

async function checkTokenInstance(port) {
  const unauthorized = await httpRequest(port, "POST", "/mcp", {
    headers: JSON_HEADERS,
    body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
  });
  check(
    "POST /mcp initialize sin token responde 401",
    unauthorized.status === 401,
    `status ${unauthorized.status}: ${unauthorized.text.slice(0, 120)}`,
  );
  check(
    "el 401 incluye WWW-Authenticate: Bearer",
    String(unauthorized.headers["www-authenticate"] || "")
      .toLowerCase()
      .startsWith("bearer"),
    unauthorized.headers["www-authenticate"],
  );

  const wrongToken = await httpRequest(port, "POST", "/mcp", {
    headers: { ...JSON_HEADERS, Authorization: "Bearer token-incorrecto" },
    body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
  });
  check(
    "un token incorrecto responde 401",
    wrongToken.status === 401,
    `status ${wrongToken.status}: ${wrongToken.text.slice(0, 120)}`,
  );

  const authorized = await httpRequest(
    port,
    "POST",
    `/mcp?token=${encodeURIComponent(INSTANCE_2_TOKEN)}`,
    { headers: JSON_HEADERS, body: jsonRpc("initialize", 1, INITIALIZE_PARAMS) },
  );
  check(
    "POST /mcp initialize con ?token= responde 200",
    authorized.status === 200,
    `status ${authorized.status}: ${authorized.text.slice(0, 120)}`,
  );
  check(
    "el modo legacy stateless no devuelve mcp-session-id",
    authorized.headers["mcp-session-id"] === undefined,
    String(authorized.headers["mcp-session-id"]),
  );

  const legacySse = await httpRequest(
    port,
    "GET",
    `/sse?token=${encodeURIComponent(INSTANCE_2_TOKEN)}`,
  );
  check(
    "GET /sse responde 404 cuando MCP_LEGACY_SSE está desactivado",
    legacySse.status === 404 && legacySse.text.includes("MCP_LEGACY_SSE"),
    `status ${legacySse.status}: ${legacySse.text.slice(0, 140)}`,
  );

  const legacyMessages = await httpRequest(
    port,
    "POST",
    `/messages?sessionId=no-existe&token=${encodeURIComponent(INSTANCE_2_TOKEN)}`,
    { headers: JSON_HEADERS, body: jsonRpc("tools/list", 12) },
  );
  check(
    "POST /messages responde 404 cuando MCP_LEGACY_SSE está desactivado",
    legacyMessages.status === 404 && legacyMessages.text.includes("MCP_LEGACY_SSE"),
    `status ${legacyMessages.status}: ${legacyMessages.text.slice(0, 140)}`,
  );

  const forbiddenOrigin = await httpRequest(
    port,
    "POST",
    `/mcp?token=${encodeURIComponent(INSTANCE_2_TOKEN)}`,
    {
      headers: { ...JSON_HEADERS, Origin: "https://evil.example" },
      body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
    },
  );
  check(
    "un Origin fuera de MCP_HTTP_CORS_ORIGIN responde 403",
    forbiddenOrigin.status === 403,
    `status ${forbiddenOrigin.status}: ${forbiddenOrigin.text.slice(0, 120)}`,
  );

  const allowedOrigin = await httpRequest(
    port,
    "POST",
    `/mcp?token=${encodeURIComponent(INSTANCE_2_TOKEN)}`,
    {
      headers: { ...JSON_HEADERS, Origin: "https://permitido.test" },
      body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
    },
  );
  check(
    "un Origin permitido responde 200 y refleja CORS",
    allowedOrigin.status === 200 &&
      allowedOrigin.headers["access-control-allow-origin"] === "https://permitido.test",
    `status ${allowedOrigin.status}: ${allowedOrigin.headers["access-control-allow-origin"]}`,
  );

  const wrongSchemeOrigin = await httpRequest(
    port,
    "POST",
    `/mcp?token=${encodeURIComponent(INSTANCE_2_TOKEN)}`,
    {
      headers: { ...JSON_HEADERS, Origin: "http://permitido.test" },
      body: jsonRpc("initialize", 1, INITIALIZE_PARAMS),
    },
  );
  check(
    "un Origin con otro esquema responde 403",
    wrongSchemeOrigin.status === 403,
    `status ${wrongSchemeOrigin.status}: ${wrongSchemeOrigin.text.slice(0, 120)}`,
  );

  const health = await httpRequest(port, "GET", "/health");
  check("GET /health no requiere token", health.status === 200, `status ${health.status}`);
}

async function main() {
  console.log("\n=== MCP sobre HTTP: Streamable HTTP + HTTP+SSE (procesos reales) ===\n");

  console.log(`Instancia 1: --transport=http --http-port=${INSTANCE_1_PORT} (flags CLI)\n`);
  const instance1 = startInstance(
    "instance-1",
    {
      MCP_LEGACY_SSE: "true",
      MCP_HTTP_ALLOWED_HOSTS: "tunel.example",
      MCP_GNS3_URL: "http://127.0.0.1:1",
      MCP_DEBUG: "true",
      MCP_TRACE_TOOLS: "true",
    },
    ["--transport=http", `--http-port=${INSTANCE_1_PORT}`],
  );
  const ready1 = await waitForHealth(INSTANCE_1_PORT, 20000);
  check(
    "la instancia 1 arranca en HTTP con los flags --transport/--http-port",
    ready1,
    "sin respuesta en /health tras 20 s",
  );
  if (!ready1) return;

  await checkStreamableInstance(INSTANCE_1_PORT);

  const leakedSecrets = [
    "secreto-http",
    "secreto-privado",
    "enable-http",
    "eve-secreto",
    "secreto-eve-api",
    "secreto-eve-html",
    "secreto-eve-auth",
    "secreto-telnet",
    "secreto-packet-tracer",
  ].filter((secret) => instance1.stderr.includes(secret));
  check(
    "los secretos de conexión no aparecen en los logs con MCP_TRACE_TOOLS",
    leakedSecrets.length === 0,
    leakedSecrets.join(", "),
  );

  console.log(
    `\nInstancia 2: MCP_TRANSPORT=http + MCP_HTTP_TOKEN en el entorno, puerto ${INSTANCE_2_PORT} (sin flags)\n`,
  );
  const instance2 = startInstance(
    "instance-2",
    {
      MCP_TRANSPORT: "http",
      MCP_HTTP_PORT: String(INSTANCE_2_PORT),
      MCP_HTTP_TOKEN: INSTANCE_2_TOKEN,
      MCP_HTTP_CORS_ORIGIN: "https://permitido.test",
    },
    [],
  );
  const ready2 = await waitForHealth(INSTANCE_2_PORT, 20000);
  check(
    "la instancia 2 arranca con MCP_TRANSPORT=http desde el entorno",
    ready2,
    "sin respuesta en /health tras 20 s",
  );
  if (ready2) {
    await checkTokenInstance(INSTANCE_2_PORT);
    instance2.child.stdin.end();
    await delay(500);
    const healthAfterStdin = await httpRequest(INSTANCE_2_PORT, "GET", "/health");
    check(
      "cerrar stdin no tumba el modo http (/health sigue 200)",
      healthAfterStdin.status === 200,
      `status ${healthAfterStdin.status}`,
    );
  }

  console.log("\n=== Cierre ===\n");
  const stopped1 = await stopInstance(instance1);
  const stopped2 = await stopInstance(instance2);
  check("las dos instancias terminan tras SIGTERM (sin quedarse colgadas)", stopped1 && stopped2);

  if (failures > 0) {
    printStderrTail(instance1, 12);
    printStderrTail(instance2, 12);
  }
}

main()
  .catch((error) => {
    failures++;
    console.error(`\n❌ Error inesperado durante la verificación: ${error instanceof Error ? error.message : String(error)}`);
  })
  .then(async () => {
    for (const instance of running) await stopInstance(instance);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      check("la carpeta temporal se limpia", false, String(error));
    }

    console.log(
      failures === 0
        ? "\n✅ El servidor MCP habla HTTP correctamente (Streamable HTTP + HTTP+SSE).\n"
        : `\n❌ ${failures} comprobación(es) fallaron.\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  });
