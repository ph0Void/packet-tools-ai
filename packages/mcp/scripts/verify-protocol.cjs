
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const entrypoint = path.join(__dirname, "..", "dist", "app.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-mcp-protocol-"));
const skillsDir = path.join(tempRoot, "skills");
fs.mkdirSync(skillsDir, { recursive: true });
fs.writeFileSync(
  path.join(skillsDir, "convencion-prueba.md"),
  [
    "---",
    "title: Convención de prueba",
    "description: Fixture de la suite de protocolo",
    "slug: convencion-nombres",
    "---",
    "",
    "# Convención de prueba",
    "",
    "Contenido de prueba para resources/read.",
    "",
  ].join("\n"),
  "utf8",
);


const requests = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "verifier", version: "1.0" },
    },
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  { jsonrpc: "2.0", id: 3, method: "resources/list" },
  {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "skills_directory", arguments: {} },
  },
  {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "no_existe_esta_tool", arguments: {} },
  },
  {
    jsonrpc: "2.0",
    id: 6,
    method: "resources/read",
    params: { uri: "skill://convencion-nombres" },
  },
  {
    jsonrpc: "2.0",
    id: 7,
    method: "resources/read",
    params: { uri: "skill://no-existe" },
  },
  { jsonrpc: "2.0", id: 8, method: "tools/list" },
];

const child = spawn(process.execPath, [entrypoint], {
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    MCP_TRANSPORT: "stdio",
    MCP_MODE: "full",
    MCP_BRIDGE_ENABLED: "false",
    MCP_DATA_DIR: tempRoot,
    MCP_SKILLS_DIR: skillsDir,
  },
});

const expectedIds = new Set(requests.filter((request) => request.id !== undefined).map((request) => request.id));
const seenIds = new Set();
let closing = false;

const closeStdin = () => {
  if (closing) return;
  closing = true;
  child.stdin.end();
};

const safetyTimer = setTimeout(closeStdin, 15000);

let stdout = "";
let stderr = "";
child.stdout.on("data", (chunk) => {
  stdout += chunk.toString();
  for (const line of stdout.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed.id !== undefined) seenIds.add(parsed.id);
    } catch {
    }
  }
  if ([...expectedIds].every((id) => seenIds.has(id))) {
    clearTimeout(safetyTimer);
    closeStdin();
  }
});
child.stderr.on("data", (chunk) => (stderr += chunk.toString()));

for (const request of requests) {
  child.stdin.write(`${JSON.stringify(request)}\n`);
}

child.on("close", () => {
  let failures = 0;
  const check = (description, ok, detail) => {
    console.log(`  ${ok ? "OK  " : "FALLO"} ${description}${!ok && detail ? ` → ${detail}` : ""}`);
    if (!ok) failures++;
  };

  console.log("\n=== Protocolo MCP sobre stdio (proceso real) ===\n");

  const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
  const nonJson = lines.filter((l) => {
    try {
      JSON.parse(l);
      return false;
    } catch {
      return true;
    }
  });
  check(
    `All stdout lines are valid JSON (${lines.length} lines)`,
    nonJson.length === 0,
    nonJson.length > 0 ? `first non-JSON line: ${JSON.stringify(nonJson[0].slice(0, 120))}` : undefined,
  );

  const responses = lines
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  const byId = new Map(responses.filter((r) => r.id !== undefined).map((r) => [r.id, r]));

  const init = byId.get(1);
  check("initialize responds", Boolean(init));
  check(
    "declares the tools capability",
    Boolean(init?.result?.capabilities?.tools),
    JSON.stringify(init?.result?.capabilities),
  );
  check(
    "declares the resources capability",
    Boolean(init?.result?.capabilities?.resources),
  );
  check(
    "reports the server as packet-tools-mcp",
    init?.result?.serverInfo?.name === "packet-tools-mcp",
    init?.result?.serverInfo?.name,
  );
  check(
    "includes instructions for the model",
    typeof init?.result?.instructions === "string" && init.result.instructions.length > 50,
  );

  const listResult = byId.get(2);
  const tools = listResult?.result?.tools ?? [];
  check("tools/list returns tools", tools.length > 0, `${tools.length}`);
  check("the 178 tools are exposed", tools.length === 178, `${tools.length}`);
  const toolNames = tools.map((tool) => tool.name);
  const sortedToolNames = toolNames.slice().sort();
  check(
    "tools/list is sorted alphabetically",
    toolNames.every((name, index) => name === sortedToolNames[index]),
    toolNames.find((name, index) => name !== sortedToolNames[index]),
  );
  check(
    "read_output is exposed in full mode",
    toolNames.includes("read_output"),
    toolNames.filter((name) => !name.includes("_")).join(", "),
  );

  const withoutSchema = tools.filter(
    (t) => !t.inputSchema || t.inputSchema.type !== "object",
  );
  check(
    "all tools provide an object-type inputSchema",
    withoutSchema.length === 0,
    withoutSchema.map((t) => t.name).join(", "),
  );

  const withoutDescription = tools.filter((t) => !t.description || t.description.length < 20);
  check(
    "all tools provide a useful description",
    withoutDescription.length === 0,
    withoutDescription.map((t) => t.name).join(", "),
  );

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
  const BUILTIN_TOOLS = new Set(["read_output"]);
  const domains = new Map();
  const orphans = [];
  for (const t of tools) {
    const prefix = PREFIXES.find((p) => t.name.startsWith(p));
    if (!prefix) {
      if (!BUILTIN_TOOLS.has(t.name)) orphans.push(t.name);
      continue;
    }
    domains.set(prefix, (domains.get(prefix) ?? 0) + 1);
  }
  console.log("\n  Herramientas por dominio:");
  for (const [prefix, n] of [...domains.entries()].sort()) {
    console.log(`    ${prefix.padEnd(16)} ${String(n).padStart(3)}`);
  }
  check(
    "all tools belong to a known domain",
    orphans.length === 0,
    orphans.join(", "),
  );
  check("the 11 domains are covered", domains.size === 11, `${domains.size}`);

  const resources = byId.get(3);
  check("resources/list responds without error", resources && !resources.error, JSON.stringify(resources?.error));
  check(
    "resources/list exposes skill://<slug>",
    (resources?.result?.resources ?? []).some(
      (resource) => resource.uri === "skill://convencion-nombres",
    ),
    JSON.stringify(resources?.result?.resources)?.slice(0, 180),
  );

  const callResult = byId.get(4);
  check("tools/call executes skills_directory", Boolean(callResult?.result));
  check(
    "the response provides text content",
    Array.isArray(callResult?.result?.content) &&
      callResult.result.content[0]?.type === "text" &&
      callResult.result.content[0].text.length > 0,
  );
  check(
    "the call is not marked as an error",
    callResult?.result?.isError !== true,
    callResult?.result?.content?.[0]?.text?.slice(0, 160),
  );

  const missing = byId.get(5);
  const missingMessage = String(missing?.error?.message ?? "");
  check(
    "an unknown tool responds with a JSON-RPC error",
    missing?.error?.code === -32602,
    JSON.stringify(missing?.error)?.slice(0, 140),
  );
  check(
    "the error names the tool that does not exist",
    missingMessage.includes("no_existe_esta_tool"),
    missingMessage.slice(0, 140),
  );

  const skillRead = byId.get(6);
  const skillContents = skillRead?.result?.contents ?? [];
  check(
    "resources/read returns skill://<slug>",
    skillContents[0]?.mimeType === "text/markdown" &&
      typeof skillContents[0]?.text === "string" &&
      skillContents[0].text.length > 20,
    JSON.stringify(skillRead?.error ?? skillContents[0])?.slice(0, 160),
  );

  const missingSkill = byId.get(7);
  const missingSkillText = missingSkill?.result?.contents?.[0]?.text ?? "";
  check(
    "an unknown skill returns the available slugs",
    missingSkillText.includes("no-existe") && missingSkillText.includes("Available skills"),
    missingSkillText.slice(0, 160),
  );

  const liveList = byId.get(8);
  check(
    "the server stays alive after an invalid call (tools/list still responds)",
    liveList?.result?.tools?.length === 178,
    `${liveList?.result?.tools?.length ?? "sin result"}`,
  );
  check(
    "repeated tools/list (ids 2 and 8) serializes identically",
    Boolean(listResult?.result) && JSON.stringify(listResult.result) === JSON.stringify(liveList?.result),
  );

  console.log(`\n  stderr: ${stderr.trim().split("\n").filter(Boolean).length} línea(s) de log`);
  check(
    "logs do NOT mix with stdout",
    !stdout.includes("[MCP]"),
    "'[MCP]' was found in stdout",
  );

  clearTimeout(safetyTimer);
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
  }

  console.log(
    failures === 0
      ? "\n✅ El servidor MCP habla el protocolo correctamente.\n"
      : `\n❌ ${failures} comprobación(es) fallaron.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
});

child.on("error", (error) => {
  console.error("Could not launch the server:", error);
  process.exit(1);
});
