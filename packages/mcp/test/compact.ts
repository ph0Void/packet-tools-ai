import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { envConfig } from "../src/config/EnvConfig";
import { toolRegistry } from "../src/core/ToolRegistry";
import { registerDomains } from "../src/domains/registry";
import { getToolSchemaCache } from "../src/core/ToolSchema";
import {
  cleanupOutputArtifacts,
  formatCallToolResult,
  getOutputDir,
  initOutputArtifacts,
  pruneOutputArtifacts,
  readOutputArtifact,
  resetOutputTracking,
  truncateOutputText,
} from "../src/core/OutputLimit";


let failures = 0;


function check(description: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  OK    ${description}`);
  } else {
    failures++;
    console.log(
      `  FALLO ${description}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`,
    );
  }
}


const packageRoot = path.resolve(__dirname, "..");
const entrypoint = path.join(packageRoot, "dist", "app.js");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "packet-tools-mcp-compact-"));
const isolatedTmp = path.join(tempRoot, "tmp");
fs.mkdirSync(isolatedTmp, { recursive: true });
process.env.TMPDIR = isolatedTmp;
process.env.TMP = isolatedTmp;
process.env.TEMP = isolatedTmp;

const skillsDir = path.join(tempRoot, "skills");
fs.mkdirSync(skillsDir, { recursive: true });

function fixtureSkill(
  slug: string,
  title: string,
  description: string,
  content: string,
): string {
  return [
    "---",
    `title: ${title}`,
    `description: ${description}`,
    `slug: ${slug}`,
    "---",
    content,
    "",
  ].join("\n");
}

const bigContent = `BEGIN-BIG ${"0123456789".repeat(500)} END-BIG`;
fs.writeFileSync(
  path.join(skillsDir, "small-skill.md"),
  fixtureSkill(
    "small-skill",
    "Small skill",
    "Tiny fixture for catalog checks",
    "Small skill content.",
  ),
  "utf8",
);
fs.writeFileSync(
  path.join(skillsDir, "big-skill.md"),
  fixtureSkill(
    "big-skill",
    "Big skill",
    "Large fixture for truncation checks",
    bigContent,
  ),
  "utf8",
);

const expectedSmallSkillText = JSON.stringify({
  success: true,
  slug: "small-skill",
  title: "Small skill",
  description: "Tiny fixture for catalog checks",
  source: "file",
  content: "Small skill content.",
});

const expectedBigSkillText = JSON.stringify({
  success: true,
  slug: "big-skill",
  title: "Big skill",
  description: "Large fixture for truncation checks",
  source: "file",
  content: bigContent,
});

const runningChildren = new Set<ChildProcessWithoutNullStreams>();


function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


function buildEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string") continue;
    if (key.startsWith("MCP_") || key === "PT_EXTENSION_SECRET") continue;
    env[key] = value;
  }
  return {
    ...env,
    MCP_BRIDGE_ENABLED: "false",
    MCP_BRIDGE_HOST: "127.0.0.1",
    MCP_BRIDGE_PORT: "",
    PT_EXTENSION_SECRET: "",
    MCP_GNS3_URL: "",
    MCP_DATA_DIR: path.join(tempRoot, "data"),
    MCP_SKILLS_DIR: skillsDir,
    MCP_PLANS_DIR: path.join(tempRoot, "plans"),
    MCP_REPORTS_DIR: path.join(tempRoot, "reports"),
    TMPDIR: isolatedTmp,
    TMP: isolatedTmp,
    TEMP: isolatedTmp,
    ...overrides,
  };
}


function extractText(result: any): string {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content
    .filter((item: any) => item?.type === "text" && typeof item.text === "string")
    .map((item: any) => item.text)
    .join("\n");
}


class StdioRpc {
  child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private nextId = 0;
  stderr = "";
  strayStdout: string[] = [];
  exitPromise: Promise<number | null>;
  exited = false;

  constructor(envOverrides: Record<string, string>, args: string[] = []) {
    this.child = spawn(process.execPath, [entrypoint, ...args], {
      env: buildEnv(envOverrides),
      stdio: ["pipe", "pipe", "pipe"],
    });
    runningChildren.add(this.child);
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString();
    });
    this.child.stdout.on("data", (chunk) => this.onStdout(chunk.toString()));
    this.exitPromise = new Promise((resolve) => {
      this.child.once("exit", (code) => {
        this.exited = true;
        runningChildren.delete(this.child);
        this.rejectPending(new Error(`MCP process exited with code ${code ?? "null"}.`));
        resolve(code ?? null);
      });
    });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length === 0) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        this.strayStdout.push(line);
        continue;
      }
      if (message?.id !== undefined && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id)!;
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        entry.resolve(message);
      }
    }
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  request(method: string, params?: unknown, timeoutMs = 30000): Promise<any> {
    if (this.exited) {
      return Promise.reject(new Error(`Cannot send '${method}' to an exited MCP process.`));
    }
    const id = ++this.nextId;
    const payload: Record<string, unknown> = { jsonrpc: "2.0", id, method };
    if (params !== undefined) payload.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout after ${timeoutMs} ms waiting for '${method}' (id ${id}).`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.exited) return;
    const payload: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (params !== undefined) payload.params = params;
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async initialize(protocolVersion = "2024-11-05"): Promise<any> {
    const response = await this.request("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "compact-test", version: "1.0" },
    });
    if (response.error) {
      throw new Error(`initialize failed: ${JSON.stringify(response.error)}`);
    }
    this.notify("notifications/initialized");
    return response.result;
  }

  async listToolsResult(): Promise<any> {
    const response = await this.request("tools/list");
    if (response.error) {
      throw new Error(`tools/list failed: ${JSON.stringify(response.error)}`);
    }
    return response.result;
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<{
    response: any;
    result: any;
    error: any;
    isError: boolean;
    text: string;
  }> {
    const response = await this.request("tools/call", { name, arguments: args });
    const result = response.result;
    return {
      response,
      result,
      error: response.error,
      isError: result?.isError === true,
      text: extractText(result),
    };
  }

  async close(): Promise<boolean> {
    if (this.exited) return true;
    this.child.stdin.end();
    const exited = await Promise.race([
      this.exitPromise.then(() => true),
      delay(5000).then(() => false),
    ]);
    if (!exited) {
      try {
        this.child.kill("SIGTERM");
      } catch {
      }
      const killed = await Promise.race([
        this.exitPromise.then(() => true),
        delay(3000).then(() => false),
      ]);
      if (!killed) {
        try {
          this.child.kill("SIGKILL");
        } catch {
        }
        await Promise.race([this.exitPromise, delay(2000)]);
      }
      return false;
    }
    return true;
  }
}


function sortedIssue(value: unknown, parentKey: string | undefined, trail: string): string | null {
  if (Array.isArray(value)) {
    if (
      parentKey === "required" &&
      value.every((item) => typeof item === "string")
    ) {
      const sorted = value.slice().sort();
      if (JSON.stringify(value) !== JSON.stringify(sorted)) {
        return `${trail}: required array is not sorted`;
      }
    }
    for (let index = 0; index < value.length; index++) {
      const issue = sortedIssue(value[index], undefined, `${trail}[${index}]`);
      if (issue) return issue;
    }
    return null;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const sorted = keys.slice().sort();
    if (JSON.stringify(keys) !== JSON.stringify(sorted)) {
      return `${trail}: keys are not sorted (${keys.join(",")})`;
    }
    for (const key of keys) {
      const issue = sortedIssue(record[key], key, `${trail}.${key}`);
      if (issue) return issue;
    }
  }
  return null;
}


function toolsListSchemaIssue(schema: any, toolName: string): string | null {
  if (!schema || typeof schema !== "object") {
    return `${toolName}: missing inputSchema`;
  }
  const keys = Object.keys(schema);
  if (schema.type !== "object") {
    return `${toolName}: inputSchema.type must be object`;
  }
  const remaining = keys.filter((key) => key !== "type");
  const sorted = remaining.slice().sort();
  if (JSON.stringify(remaining) !== JSON.stringify(sorted)) {
    return `${toolName}: root keys are not sorted (${keys.join(",")})`;
  }
  for (const key of remaining) {
    const issue = sortedIssue(schema[key], key, `${toolName}.${key}`);
    if (issue) return issue;
  }
  return null;
}


function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[key] = canonical(record[key]);
    }
    return out;
  }
  return value;
}


function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}


function errorMessage(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}


function parseArtifactRef(preview: string): { id: string; filePath: string } {
  const idMatch = /id: "([A-Za-z0-9_-]{1,64})"/.exec(preview);
  const pathMatch = /artifact(?: \(capped at \d+ of \d+ chars\))?: ([^\]\r\n]+)\]/.exec(preview);
  if (!idMatch) throw new Error(`No artifact id found in preview: ${preview.slice(0, 200)}`);
  if (!pathMatch) throw new Error(`No artifact path found in preview: ${preview.slice(0, 200)}`);
  return { id: idMatch[1], filePath: pathMatch[1].trim() };
}


function writeRawArtifact(id: string, content: string): string {
  fs.mkdirSync(getOutputDir(), { recursive: true });
  const filePath = path.join(getOutputDir(), `${id}.log`);
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}


function countArtifactFiles(): number {
  const dir = getOutputDir();
  if (!fs.existsSync(dir)) return 0;
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".log")).length;
}


interface ParsedMoreHint {
  startLine: number;
  startChar: number;
  lineCount: number;
  grep?: string;
  regex?: boolean;
  caseSensitive?: boolean;
}


function parseMoreHint(text: string): ParsedMoreHint | null {
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith("More: read_output("));
  if (!line) return null;
  const startLine = /startLine:\s*(\d+)/.exec(line);
  const startChar = /startChar:\s*(\d+)/.exec(line);
  const lineCount = /lineCount:\s*(\d+)/.exec(line);
  const grep = /grep:\s*("(?:[^"\\]|\\.)*")/.exec(line);
  if (!startLine || !lineCount) {
    throw new Error(`Could not parse More hint: ${line}`);
  }
  return {
    startLine: Number(startLine[1]),
    startChar: startChar ? Number(startChar[1]) : 0,
    lineCount: Number(lineCount[1]),
    ...(grep ? { grep: JSON.parse(grep[1]) as string } : {}),
    ...(line.includes(", regex: true") ? { regex: true } : {}),
    ...(line.includes(", caseSensitive: true") ? { caseSensitive: true } : {}),
  };
}


function mergeReadPages(pages: string[]): {
  text: string;
  lines: Map<number, string>;
  hints: Array<ParsedMoreHint | null>;
} {
  const chunks = new Map<number, string>();
  const hints: Array<ParsedMoreHint | null> = [];
  for (const page of pages) {
    const rawLines = page.split(/\r?\n/);
    const hintLineIndex = rawLines.findIndex((line) => line.startsWith("More: read_output("));
    const hint = hintLineIndex === -1 ? null : parseMoreHint(rawLines[hintLineIndex]);
    hints.push(hint);
    const contentLines = rawLines.slice(1, hintLineIndex === -1 ? rawLines.length : hintLineIndex);
    for (const contentLine of contentLines) {
      const match = /^(\d+): ([\s\S]*)$/.exec(contentLine);
      if (!match) continue;
      const lineNumber = Number(match[1]);
      let content = match[2];
      if (hint && hint.startChar > 0 && lineNumber === hint.startLine) {
        if (content.endsWith("...")) content = content.slice(0, -3);
      }
      chunks.set(lineNumber, `${chunks.get(lineNumber) ?? ""}${content}`);
    }
  }
  const sortedNumbers = [...chunks.keys()].sort((a, b) => a - b);
  return {
    text: sortedNumbers.map((lineNumber) => chunks.get(lineNumber) ?? "").join("\n"),
    lines: chunks,
    hints,
  };
}


async function collectReadPages(
  callPage: (args: Record<string, unknown>) => Promise<string> | string,
  initialArgs: Record<string, unknown>,
  maxPages = 100,
): Promise<{
  pages: string[];
  text: string;
  lines: Map<number, string>;
  hints: Array<ParsedMoreHint | null>;
  iterations: number;
}> {
  const pages: string[] = [];
  let args: Record<string, unknown> = { ...initialArgs };
  for (let index = 0; index < maxPages; index++) {
    const page = await callPage(args);
    pages.push(page);
    const hint = parseMoreHint(page);
    if (!hint) {
      const merged = mergeReadPages(pages);
      return { pages, ...merged, iterations: index + 1 };
    }
    args = {
      startLine: hint.startLine,
      lineCount: hint.lineCount,
      ...(hint.startChar > 0 ? { startChar: hint.startChar } : {}),
      ...(hint.grep !== undefined ? { grep: hint.grep } : {}),
      ...(hint.regex ? { regex: true } : {}),
      ...(hint.caseSensitive ? { caseSensitive: true } : {}),
    };
  }
  throw new Error(`Exceeded ${maxPages} read_output pages without reaching the end.`);
}


async function runUntilExit(
  envOverrides: Record<string, string>,
  args: string[],
  timeoutMs = 20000,
): Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [entrypoint, ...args], {
    env: buildEnv(envOverrides),
    stdio: ["pipe", "pipe", "pipe"],
  });
  runningChildren.add(child);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }, timeoutMs);
  const result = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  runningChildren.delete(child);
  return { ...result, stdout, stderr };
}


function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}


function listenNetServer(server: net.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}


function closeNetServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}


async function findConsecutiveFreePorts(count: number): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const base = await getFreePort();
    if (base + count - 1 > 65535) continue;
    const servers: net.Server[] = [];
    try {
      for (let offset = 0; offset < count; offset++) {
        const server = net.createServer();
        await listenNetServer(server, base + offset);
        servers.push(server);
      }
      for (const server of servers) await closeNetServer(server);
      return base;
    } catch {
      for (const server of servers) await closeNetServer(server);
    }
  }
  throw new Error(`Could not find ${count} consecutive free ports.`);
}


async function stopProcess(child: ChildProcessWithoutNullStreams, timeoutMs = 6000): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  const exited = new Promise<boolean>((resolve) => {
    child.once("exit", () => resolve(true));
  });
  try {
    child.kill("SIGTERM");
  } catch {
  }
  const finished = await Promise.race([exited, delay(timeoutMs).then(() => false)]);
  if (!finished) {
    try {
      child.kill("SIGKILL");
    } catch {
    }
    await Promise.race([exited, delay(2000)]);
    return false;
  }
  return true;
}


async function waitForHealth(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.status === 200) return true;
    } catch {
    }
    await delay(150);
  }
  return false;
}


async function httpRpc(
  port: number,
  message: Record<string, unknown>,
): Promise<{ status: number; parsed: any; text: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(message),
  });
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  let parsed: any = null;
  if (contentType.includes("text/event-stream")) {
    const dataLines = text.split("\n").filter((line) => line.startsWith("data:"));
    for (let index = dataLines.length - 1; index >= 0; index--) {
      try {
        parsed = JSON.parse(dataLines[index].slice(5).trim());
        if (parsed) break;
      } catch {
      }
    }
  } else {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  return { status: response.status, parsed, text };
}


let httpRpcId = 0;


async function httpInitialize(
  port: number,
  protocolVersion = "2025-03-26",
): Promise<{ status: number; parsed: any; statusNotification: number }> {
  const init = await httpRpc(port, {
    jsonrpc: "2.0",
    id: ++httpRpcId,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "compact-http-test", version: "1.0" },
    },
  });
  const notification = await httpRpc(port, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  return { ...init, statusNotification: notification.status };
}


async function httpToolCall(
  port: number,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; parsed: any; result: any; isError: boolean; text: string }> {
  const response = await httpRpc(port, {
    jsonrpc: "2.0",
    id: ++httpRpcId,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const result = response.parsed?.result;
  return {
    ...response,
    result,
    isError: result?.isError === true,
    text: extractText(result),
  };
}


interface HttpServerHandle {
  child: ChildProcessWithoutNullStreams;
  port: number;
  ready: boolean;
  stderr: () => string;
  stdout: () => string;
}


async function startHttpServer(
  port: number,
  envOverrides: Record<string, string>,
  args: string[],
): Promise<HttpServerHandle> {
  const child = spawn(process.execPath, [entrypoint, ...args], {
    env: buildEnv(envOverrides),
    stdio: ["pipe", "pipe", "pipe"],
  });
  runningChildren.add(child);
  child.once("exit", () => runningChildren.delete(child));
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  const ready = await waitForHealth(port, 20000);
  return {
    child,
    port,
    ready,
    stderr: () => stderr,
    stdout: () => stdout,
  };
}


let fullTools: any[] = [];
let fullToolsByName = new Map<string, any>();
let fullInstructions = "";
let compactToolsSerialized = "";
let compactInstructions = "";
let planListSchema: any = null;
let planListSchemaText = "";


async function testFullCatalogAndDeterminism(): Promise<void> {
  console.log("\n=== 1. Catálogo completo, orden, esquemas e instrucciones (stdio) ===");
  const session = new StdioRpc(
    {
      MCP_OUTPUT_TRUNCATE_CHARS: "1000",
      MCP_OUTPUT_HEAD_CHARS: "300",
      MCP_OUTPUT_TAIL_CHARS: "150",
    },
    ["--full"],
  );
  try {
    const init = await session.initialize();
    fullInstructions = init.instructions;
    check("full: initialize returns instructions", typeof fullInstructions === "string" && fullInstructions.length > 100);
    check("full: instructions name plan_execute", fullInstructions.includes("plan_execute"));
    check("full: instructions name skills_list", fullInstructions.includes("skills_list"));
    check("full: instructions name skills_read", fullInstructions.includes("skills_read"));
    check("full: instructions are not compact", !fullInstructions.includes("Compact mode:"));
    await delay(150);
    check(
      "full: startup log omits the compact mode suffix",
      session.stderr.includes("MCP server ready (stdio):") &&
        !session.stderr.includes("(compact mode: 4 meta-tools exposed)"),
      session.stderr.split("\n").find((line) => line.includes("MCP server ready")),
    );

    const list1 = await session.listToolsResult();
    fullTools = list1.tools;
    fullToolsByName = new Map(fullTools.map((tool) => [tool.name, tool]));
    check("full: tools/list returns 178 tools", fullTools.length === 178, fullTools.length);
    const names = fullTools.map((tool) => tool.name);
    const sortedNames = names.slice().sort();
    check(
      "full: tool names are sorted alphabetically",
      names.every((name, index) => name === sortedNames[index]),
      names.find((name, index) => name !== sortedNames[index]),
    );
    check("full: read_output is exposed", names.includes("read_output"));
    check("full: keeps all 177 domain tools", names.filter((name) => name !== "read_output").length === 177);
    check("full: contains plan_execute and skills_read", names.includes("plan_execute") && names.includes("skills_read"));

    const list2 = await session.listToolsResult();
    check(
      "full: repeated tools/list serializes identically",
      JSON.stringify(list1) === JSON.stringify(list2),
    );

    const schemaIssues: string[] = [];
    for (const tool of fullTools) {
      const issue = toolsListSchemaIssue(tool.inputSchema, tool.name);
      if (issue) schemaIssues.push(issue);
    }
    check(
      "full: every tools/list inputSchema has sorted keys (nested) and sorted required arrays",
      schemaIssues.length === 0,
      schemaIssues.slice(0, 3).join(" | "),
    );

    check(
      "full: session stdout has only JSON-RPC lines",
      session.strayStdout.length === 0,
      session.strayStdout.slice(0, 2),
    );

    const small = await session.callTool("skills_read", { slug: "small-skill" });
    check("full: native skills_read small is not an error", !small.isError && !small.error);
    check(
      "full: native skills_read small equals the expected JSON",
      small.text === expectedSmallSkillText,
      small.text.slice(0, 180),
    );

    const big = await session.callTool("skills_read", { slug: "big-skill" });
    check("full: skills_read big returns a truncated preview", !big.isError && !big.error);
    const preview = big.text;
    check(
      "full: truncated preview reports char and line counts",
      preview.includes(`[output truncated: ${expectedBigSkillText.length} chars, 1 lines]`),
      preview.slice(0, 160),
    );
    check(
      "full: preview contains the head of the full output",
      preview.includes(expectedBigSkillText.slice(0, 300)),
    );
    check(
      "full: preview contains the tail of the full output",
      preview.includes(expectedBigSkillText.slice(-150)),
    );
    const omitted = expectedBigSkillText.length - 300 - 150;
    check(
      "full: preview reports the omitted char count",
      preview.includes(`...[${omitted} chars omitted]...`),
      omitted,
    );
    check(
      "full: preview contains a read_output hint with the id",
      /\[use read_output\(\{ id: "[A-Za-z0-9_-]+", startLine: 1, lineCount: 100, grep: "optional text" \}\) to read it; do not repeat the command\]/.test(
        preview,
      ),
      preview.slice(0, 260),
    );
    const ref = parseArtifactRef(preview);
    const resolvedPath = path.resolve(ref.filePath);
    const resolvedDir = path.resolve(getOutputDir());
    check(
      "full: artifact path is inside the temp output directory",
      resolvedPath.startsWith(`${resolvedDir}${path.sep}`),
      ref.filePath,
    );
    check("full: artifact file exists", fs.existsSync(ref.filePath));
    const artifactContent = fs.readFileSync(ref.filePath, "utf8");
    check(
      "full: artifact stores the full sample output",
      artifactContent === expectedBigSkillText,
      { artifactLength: artifactContent.length, expected: expectedBigSkillText.length },
    );
    check(
      "full: preview declares the full output artifact path",
      preview.includes(`[full output artifact: ${ref.filePath}]`),
    );
    const fileStat = fs.statSync(ref.filePath);
    const dirStat = fs.statSync(getOutputDir());
    if (process.platform !== "win32") {
      check(
        "full: artifact directory permissions are 0700 (POSIX)",
        (dirStat.mode & 0o777) === 0o700,
        (dirStat.mode & 0o777).toString(8),
      );
      check(
        "full: artifact file permissions are 0600 (POSIX)",
        (fileStat.mode & 0o777) === 0o600,
        (fileStat.mode & 0o777).toString(8),
      );
    } else {
      check("full: artifact permission assertions are skipped on win32", true);
    }

    const countBeforeRead = countArtifactFiles();
    check("full: only one artifact exists after the truncated call", countBeforeRead === 1, countBeforeRead);

    const collected = await collectReadPages(
      async (args) => {
        const page = await session.callTool("read_output", { id: ref.id, ...args });
        check("full: read_output page is not an error", !page.isError && !page.error, page.text.slice(0, 180));
        return page.text;
      },
      { startLine: 1, lineCount: 100 },
    );
    check(
      "full: read_output reconstructs the single-line artifact with no loss",
      collected.text === expectedBigSkillText,
      { got: collected.text.length, expected: expectedBigSkillText.length },
    );
    check("full: single-line artifact needs multiple read_output pages", collected.iterations > 1, collected.iterations);
    check(
      "full: read_output pages stay bounded below the output threshold",
      collected.pages.every((page) => page.length <= 1000),
      collected.pages.map((page) => page.length),
    );
    check(
      "full: read_output pages carry More hints with startChar",
      collected.hints.length > 1 &&
        collected.hints[0] !== null &&
        collected.hints[0].startLine === 1 &&
        collected.hints[0].startChar > 0,
      collected.hints.slice(0, 2),
    );
    check(
      "full: read_output does not create a new artifact",
      countArtifactFiles() === countBeforeRead,
      { before: countBeforeRead, after: countArtifactFiles() },
    );

    for (const badId of ["../x", "a/b", "..", "bad id", "x".repeat(65)]) {
      const bad = await session.callTool("read_output", { id: badId });
      check(
        `full: read_output rejects invalid id ${JSON.stringify(badId.slice(0, 20))}`,
        bad.isError === true && (bad.text.includes("read_output") || bad.text.includes("id")),
        bad.text.slice(0, 160),
      );
    }
    const missing = await session.callTool("read_output", { id: "doesnotexist" });
    check(
      "full: read_output reports a missing artifact",
      missing.isError === true && missing.text.includes("was not found"),
      missing.text.slice(0, 180),
    );
    const tooMany = await session.callTool("read_output", { id: ref.id, lineCount: 501 });
    check(
      "full: read_output rejects lineCount above 500",
      tooMany.isError === true && tooMany.text.includes("lineCount") && tooMany.text.includes("500"),
      tooMany.text.slice(0, 180),
    );
    const badRegex = await session.callTool("read_output", { id: ref.id, grep: "[", regex: true });
    check(
      "full: read_output rejects an invalid regex",
      badRegex.isError === true && badRegex.text.includes("Invalid regular expression"),
      badRegex.text.slice(0, 200),
    );
    const literalRegex = await session.callTool("read_output", { id: ref.id, grep: "[", regex: false });
    check(
      "full: read_output treats grep literally when regex is false",
      !literalRegex.isError && literalRegex.text.includes("0 matches") && literalRegex.text.includes('grep="["'),
      literalRegex.text.slice(0, 180),
    );

    const dirGuardPath = path.join(getOutputDir(), "dirguard01.log");
    fs.mkdirSync(dirGuardPath, { recursive: true });
    try {
      const dirGuard = await session.callTool("read_output", { id: "dirguard01" });
      check(
        "full: read_output rejects a directory artifact",
        dirGuard.isError === true && dirGuard.text.includes("not a regular file"),
        dirGuard.text.slice(0, 180),
      );
    } finally {
      fs.rmdirSync(dirGuardPath);
    }
  } finally {
    const closed = await session.close();
    check("full: stdio process closes cleanly", closed);
  }

  console.log("\n=== 2. Determinismo entre procesos e instrucciones estáticas ===");
  const second = new StdioRpc(
    {
      MCP_OUTPUT_TRUNCATE_CHARS: "1000",
      MCP_OUTPUT_HEAD_CHARS: "300",
      MCP_OUTPUT_TAIL_CHARS: "150",
    },
    ["--full"],
  );
  try {
    const init = await second.initialize();
    check("second process: instructions are identical across independent runs", init.instructions === fullInstructions);
    const list = await second.listToolsResult();
    check(
      "second process: tools/list serializes identically with the same env",
      JSON.stringify(list.tools) === JSON.stringify(fullTools),
    );
  } finally {
    await second.close();
  }

  const overridden = new StdioRpc(
    {
      MCP_MODE: "compact",
      MCP_BRIDGE_PORT: "7654",
    },
    ["--compact=false"],
  );
  try {
    const init = await overridden.initialize();
    check("flag \(-\): MCP_MODE=compact + --compact=false falls back to full mode", init.instructions === fullInstructions);
    check("flag \(-\): instructions do not expose the dynamic bridge port", !init.instructions.includes("7654"));
    const list = await overridden.listToolsResult();
    check("flag \(-\): full mode exposes 178 tools", list.tools.length === 178, list.tools.length);
  } finally {
    await overridden.close();
  }
}


async function testCompactCatalogAndMetaTools(): Promise<void> {
  console.log("\n=== 3. Modo compacto: catálogo y meta-herramientas ===");
  const defaultSession = new StdioRpc({}, []);
  try {
    const init = await defaultSession.initialize();
    compactInstructions = init.instructions;
    check(
      "default (no flags/env): exposes compact instructions",
      compactInstructions.includes("Compact mode: only 4 meta-tools are exposed"),
      compactInstructions.split("\n").slice(0, 4),
    );
    check(
      "default (no flags/env): instructions name the 4 meta-tools",
      ["list_tools", "get_tool_schema", "execute_tool", "read_output"].every((name) =>
        compactInstructions.includes(name),
      ),
    );
    const list = await defaultSession.listToolsResult();
    check(
      "default (no flags/env): exposes exactly the 4 sorted meta-tools",
      JSON.stringify(list.tools.map((tool: any) => tool.name)) ===
        JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
      list.tools.map((tool: any) => tool.name),
    );
    await delay(150);
    check(
      "default (no flags/env): startup log includes the compact mode suffix",
      defaultSession.stderr.includes(
        "(compact mode: 4 meta-tools exposed)",
      ),
      defaultSession.stderr.split("\n").find((line) => line.includes("MCP server ready")),
    );
  } finally {
    await defaultSession.close();
  }

  const overrideCompact = new StdioRpc({ MCP_MODE: "full", MCP_BRIDGE_PORT: "7655" }, ["--compact"]);
  try {
    const init = await overrideCompact.initialize();
    check("flag compact: MCP_MODE=full + --compact exposes compact instructions", init.instructions === compactInstructions);
    check("flag compact: instructions name plan_execute", compactInstructions.includes("plan_execute"));
    check("flag compact: instructions name skills_list", compactInstructions.includes("skills_list"));
    check("flag compact: instructions name skills_read", compactInstructions.includes("skills_read"));
    check("flag compact: instructions do not expose the dynamic bridge port", !compactInstructions.includes("7655"));
    const list = await overrideCompact.listToolsResult();
    check(
      "flag compact: exposes exactly the 4 sorted meta-tools",
      JSON.stringify(list.tools.map((tool: any) => tool.name)) ===
        JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
      list.tools.map((tool: any) => tool.name),
    );
  } finally {
    await overrideCompact.close();
  }

  const session = new StdioRpc(
    {
      MCP_MODE: "compact",
      MCP_OUTPUT_TRUNCATE_CHARS: "30000",
      MCP_MAX_OUTPUT_CHARS: "40000",
    },
    [],
  );
  try {
    const init = await session.initialize();
    check("compact env: instructions are static across runs", init.instructions === compactInstructions);
    const list1 = await session.listToolsResult();
    compactToolsSerialized = JSON.stringify(list1.tools);
    const names = list1.tools.map((tool: any) => tool.name);
    check(
      "compact: tools/list returns the 4 sorted meta-tools",
      JSON.stringify(names) === JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
      names,
    );
    const list2 = await session.listToolsResult();
    check("compact: repeated tools/list serializes identically", JSON.stringify(list1) === JSON.stringify(list2));
    const schemaIssues = list1.tools
      .map((tool: any) => toolsListSchemaIssue(tool.inputSchema, tool.name))
      .filter(Boolean);
    check(
      "compact: meta-tool inputSchemas have sorted nested keys and required arrays",
      schemaIssues.length === 0,
      schemaIssues,
    );

    const index = await session.callTool("list_tools", {});
    check("compact: list_tools() returns the domain index", !index.isError && index.text.startsWith("Available domains"));
    const indexLines = index.text.split("\n").slice(1);
    const domainNames = indexLines
      .map((line) => /^- ([a-z0-9_]+) \(/.exec(line)?.[1])
      .filter(Boolean) as string[];
    const expectedDomains = [
      "connections",
      "containerlab",
      "gns3",
      "labs",
      "packet_tracer",
      "plan",
      "report",
      "serial",
      "skills",
      "ssh",
      "telnet",
    ];
    check(
      "compact: list_tools() index lists the 11 sorted domains",
      JSON.stringify(domainNames) === JSON.stringify(expectedDomains),
      domainNames,
    );
    check(
      "compact: list_tools() returns domain index lines, not tool lines",
      indexLines.every((line) => /^- [a-z0-9_]+ \(\d+ tools\) — .+$/.test(line)),
      indexLines.slice(0, 2),
    );
    const counts = indexLines.map((line) => Number(/\((\d+) tools\)/.exec(line)?.[1] ?? 0));
    check(
      "compact: list_tools() domain counts add up to 177 domain tools",
      counts.reduce((sum, value) => sum + value, 0) === 177,
      counts,
    );

    const planDomain = await session.callTool("list_tools", { domain: "plan" });
    const planLines = planDomain.text.split("\n");
    const planNames = planLines.map((line) => /^([a-z0-9_]+) — /.exec(line)?.[1]).filter(Boolean);
    check(
      "compact: list_tools({domain:'plan'}) returns 4 sorted compact lines",
      !planDomain.isError &&
        JSON.stringify(planNames) === JSON.stringify(["plan_execute", "plan_list", "plan_mark_step", "plan_task"]),
      planNames,
    );
    check(
      "compact: list_tools lines are one-line compact descriptions",
      planLines.every((line) => /^[a-z0-9_]+ — \S.+$/.test(line) && line.length <= 240),
      planLines,
    );
    const planPrefix = await session.callTool("list_tools", { domain: "plan_" });
    check("compact: list_tools({domain:'plan_'}) accepts a prefix", planPrefix.text === planDomain.text);

    const queryCap = await session.callTool("list_tools", { query: "e" });
    const queryLines = queryCap.text.split("\n");
    check(
      "compact: list_tools({query}) caps results at 60",
      !queryCap.isError &&
        /^Matched (\d+) tool\(s\) for "e" \(showing first 60\):$/.test(queryLines[0]) &&
        queryLines.length === 61,
      { first: queryLines[0], lines: queryLines.length },
    );
    const queryNames = queryLines.slice(1).map((line) => /^([a-z0-9_]+) — /.exec(line)?.[1]).filter(Boolean);
    const sortedQueryNames = queryNames.slice().sort();
    check(
      "compact: list_tools({query}) lines are sorted compact tool lines",
      queryNames.length === 60 &&
        queryNames.every((name, i) => name === sortedQueryNames[i]) &&
        queryLines.slice(1).every((line) => /^[a-z0-9_]+ — \S.+$/.test(line) && line.length <= 260),
      queryNames.slice(0, 3),
    );
    const noMatch = await session.callTool("list_tools", { query: "zzzznotfound" });
    check("compact: list_tools({query}) reports no matches", !noMatch.isError && noMatch.text.startsWith('No tools matched "zzzznotfound"'));
    const badDomain = await session.callTool("list_tools", { domain: "nope" });
    check(
      "compact: list_tools({domain}) rejects unknown domains with the valid list",
      badDomain.isError === true &&
        badDomain.text.includes("Unknown domain 'nope'") &&
        badDomain.text.includes("Valid domains:") &&
        badDomain.text.includes("packet_tracer"),
      badDomain.text.slice(0, 220),
    );

    const schemaSingle = await session.callTool("get_tool_schema", { name: "plan_list" });
    planListSchemaText = schemaSingle.text;
    planListSchema = JSON.parse(schemaSingle.text);
    check("compact: get_tool_schema({name}) is not an error", !schemaSingle.isError && !schemaSingle.error);
    check(
      "compact: get_tool_schema single schema deeply equals tools/list inputSchema",
      deepEqual(planListSchema, fullToolsByName.get("plan_list")?.inputSchema),
    );
    check(
      "compact: get_tool_schema single schema JSON keys are recursively sorted",
      sortedIssue(planListSchema, undefined, "plan_list") === null,
      sortedIssue(planListSchema, undefined, "plan_list"),
    );

    const schemaBatch = await session.callTool("get_tool_schema", {
      names: ["plan_list", "plan_task", "skills_list"],
    });
    check("compact: get_tool_schema({names}) is not an error", !schemaBatch.isError && !schemaBatch.error);
    const batchMap = JSON.parse(schemaBatch.text);
    check(
      "compact: get_tool_schema batch returns a name=>schema map",
      Object.keys(batchMap).length === 3 &&
        deepEqual(batchMap.plan_list, fullToolsByName.get("plan_list")?.inputSchema) &&
        deepEqual(batchMap.plan_task, fullToolsByName.get("plan_task")?.inputSchema) &&
        deepEqual(batchMap.skills_list, fullToolsByName.get("skills_list")?.inputSchema),
      Object.keys(batchMap),
    );

    const combined = await session.callTool("get_tool_schema", {
      name: "plan_list",
      names: ["plan_task", "plan_execute", "plan_mark_step", "skills_list"],
    });
    const combinedMap = JSON.parse(combined.isError ? "{}" : combined.text);
    check(
      "compact: get_tool_schema accepts name + names up to 5 unique tools",
      !combined.isError &&
        Object.keys(combinedMap).length === 5 &&
        deepEqual(combinedMap.skills_list, fullToolsByName.get("skills_list")?.inputSchema),
      combined.text.slice(0, 180),
    );

    const combinedSix = await session.callTool("get_tool_schema", {
      name: "plan_list",
      names: ["plan_task", "plan_execute", "plan_mark_step", "skills_list", "skills_read"],
    });
    check(
      "compact: get_tool_schema rejects more than 5 unique names (name + names)",
      combinedSix.isError === true && combinedSix.text.includes("At most 5"),
      combinedSix.text.slice(0, 200),
    );

    const schemaEmpty = await session.callTool("get_tool_schema", {});
    check(
      "compact: get_tool_schema rejects an empty request",
      schemaEmpty.isError === true && schemaEmpty.text.includes("Provide 'name' or 'names'"),
      schemaEmpty.text.slice(0, 180),
    );
    const schemaMeta = await session.callTool("get_tool_schema", { name: "list_tools" });
    check(
      "compact: get_tool_schema rejects meta-tool names",
      schemaMeta.isError === true && schemaMeta.text.includes("is a meta-tool"),
      schemaMeta.text.slice(0, 180),
    );
    const schemaUnknown = await session.callTool("get_tool_schema", { name: "no_existe" });
    check(
      "compact: get_tool_schema rejects unknown tools",
      schemaUnknown.isError === true && schemaUnknown.text.includes("Unknown tool 'no_existe'"),
      schemaUnknown.text.slice(0, 180),
    );

    const executed = await session.callTool("execute_tool", {
      name: "skills_read",
      args: { slug: "small-skill" },
    });
    check(
      "compact: execute_tool runs a valid domain tool like native",
      !executed.isError && executed.text === expectedSmallSkillText,
      executed.text.slice(0, 180),
    );

    const invalidArgs = await session.callTool("execute_tool", {
      name: "skills_create",
      args: { title: 123 },
    });
    check(
      "compact: execute_tool reports zod issue paths",
      invalidArgs.isError === true &&
        invalidArgs.text.includes("title:") &&
        invalidArgs.text.includes("content:"),
      invalidArgs.text.slice(0, 260),
    );
    check(
      "compact: execute_tool points to get_tool_schema on validation errors",
      invalidArgs.text.includes('get_tool_schema({ name: "skills_create" })'),
    );

    const unknownTool = await session.callTool("execute_tool", { name: "no_existe", args: {} });
    check(
      "compact: execute_tool rejects unknown tools",
      unknownTool.isError === true && unknownTool.text.includes("Unknown tool 'no_existe'"),
      unknownTool.text.slice(0, 180),
    );
    const metaExec = await session.callTool("execute_tool", { name: "execute_tool", args: {} });
    check(
      "compact: execute_tool rejects meta-tools",
      metaExec.isError === true && metaExec.text.includes("is a meta-tool"),
      metaExec.text.slice(0, 180),
    );

    const artifactsBeforeBinary = countArtifactFiles();
    const binary = await session.callTool("execute_tool", {
      name: "report_create_document",
      args: {
        title: "Compact PDF",
        format: "pdf",
        markdown: "# Hi\n\n| A | B |\n| --- | --- |\n| 1 | 2 |",
        returnMode: "base64",
      },
    });
    const binaryContent = binary.result?.content ?? [];
    const binaryBlob = binaryContent[0]?.resource?.blob;
    const binaryBuffer = typeof binaryBlob === "string" ? Buffer.from(binaryBlob, "base64") : Buffer.alloc(0);
    check(
      "compact: execute_tool binary result remains a resource",
      !binary.isError &&
        binaryContent.length === 1 &&
        binaryContent[0]?.type === "resource" &&
        binaryContent[0]?.resource?.mimeType === "application/pdf",
      { types: binaryContent.map((item: any) => item?.type), isError: binary.isError },
    );
    check(
      "compact: binary resource blob is a complete PDF (not double-wrapped)",
      binaryBuffer.length > 100 && binaryBuffer.subarray(0, 4).toString("latin1") === "%PDF",
      binaryBuffer.length,
    );
    check(
      "compact: binary execute_tool does not create output artifacts",
      countArtifactFiles() === artifactsBeforeBinary,
      { before: artifactsBeforeBinary, after: countArtifactFiles() },
    );

    const directToolsError = await session.callTool("skills_read", { slug: "small-skill" });
    check(
      "compact: domain tools are not registered directly",
      Boolean(directToolsError.error) && directToolsError.text === "",
      directToolsError.error,
    );

    const metaText = Array.from(
      { length: 30 },
      (_item, index) => `meta-line-${String(index + 1).padStart(2, "0")}`,
    ).join("\n");
    writeRawArtifact("metaread01", metaText);
    const countBeforeMetaRead = countArtifactFiles();
    const metaPage1 = await session.callTool("read_output", {
      id: "metaread01",
      startLine: 5,
      lineCount: 3,
    });
    check(
      "compact: read_output paginates numbered original lines",
      !metaPage1.isError &&
        metaPage1.text.startsWith("Artifact metaread01: 30 lines total, 30 selected, lines 5-7") &&
        metaPage1.text.includes("5: meta-line-05") &&
        metaPage1.text.includes("6: meta-line-06") &&
        metaPage1.text.includes("7: meta-line-07"),
      metaPage1.text.slice(0, 260),
    );
    const metaHint1 = parseMoreHint(metaPage1.text);
    check(
      "compact: read_output More hint advances startLine",
      metaHint1 !== null && metaHint1.startLine === 8 && metaHint1.startChar === 0 && metaHint1.lineCount === 3,
      metaHint1,
    );
    const metaPage2 = await session.callTool("read_output", {
      id: "metaread01",
      ...(metaHint1 ?? {}),
    });
    check(
      "compact: read_output next page continues at line 8",
      !metaPage2.isError &&
        metaPage2.text.startsWith("Artifact metaread01: 30 lines total, 30 selected, lines 8-10") &&
        metaPage2.text.includes("8: meta-line-08"),
      metaPage2.text.slice(0, 200),
    );
    check(
      "compact: read_output does not create a new artifact",
      countArtifactFiles() === countBeforeMetaRead,
      { before: countBeforeMetaRead, after: countArtifactFiles() },
    );
  } finally {
    await session.close();
  }
}


async function testDomainFiltersAndFlags(): Promise<void> {
  console.log("\n=== 4. Filtro de dominios y precedencia de flags ===");
  const fullNames = fullTools.map((tool) => tool.name);

  const filteredFull = new StdioRpc(
    { MCP_DOMAINS: "gns3" },
    ["--full", "--domains=packet-tracer, skills_"],
  );
  try {
    const init = await filteredFull.initialize();
    check(
      "full filter: CLI --domains overrides MCP_DOMAINS and accepts id/prefix with comma+space",
      init.instructions.includes("- packet_tracer_*") &&
        init.instructions.includes("- skills_*") &&
        !init.instructions.includes("- gns3_*"),
      init.instructions.split("\n").filter((line) => line.startsWith("- ")).slice(0, 5),
    );
    const list = await filteredFull.listToolsResult();
    const names = list.tools.map((tool: any) => tool.name);
    const expected = fullNames.filter(
      (name) => name === "read_output" || name.startsWith("packet_tracer_") || name.startsWith("skills_"),
    );
    check(
      "full filter: tools/list exposes only the selected domains plus read_output",
      JSON.stringify(names) === JSON.stringify(expected),
      { got: names.length, expected: expected.length },
    );
    check("full filter: read_output stays available", names.includes("read_output"));
    check("full filter: gns3 tools are excluded", !names.some((name: string) => name.startsWith("gns3_")));
  } finally {
    await filteredFull.close();
  }

  const filteredCompact = new StdioRpc(
    { MCP_DOMAINS: "labs, plan" },
    [],
  );
  try {
    await filteredCompact.initialize();
    const list = await filteredCompact.listToolsResult();
    check(
      "compact filter: still exposes the 4 meta-tools",
      JSON.stringify(list.tools.map((tool: any) => tool.name)) ===
        JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
      list.tools.map((tool: any) => tool.name),
    );
    const index = await filteredCompact.callTool("list_tools", {});
    check(
      "compact filter: list_tools() index lists only filtered domains",
      !index.isError &&
        index.text.includes("- labs (") &&
        index.text.includes("- plan (") &&
        !index.text.includes("- gns3 (") &&
        index.text.split("\n").length === 3,
      index.text,
    );
    const filteredPlan = await filteredCompact.callTool("list_tools", { domain: "plan" });
    check(
      "compact filter: list_tools({domain:'plan'}) works",
      !filteredPlan.isError &&
        JSON.stringify(
          filteredPlan.text.split("\n").map((line) => /^([a-z0-9_]+) — /.exec(line)?.[1]),
        ) === JSON.stringify(["plan_execute", "plan_list", "plan_mark_step", "plan_task"]),
      filteredPlan.text,
    );
    const rejectedDomain = await filteredCompact.callTool("list_tools", { domain: "gns3" });
    check(
      "compact filter: out-of-filter domain is rejected with valid domains",
      rejectedDomain.isError === true &&
        rejectedDomain.text.includes("Unknown domain 'gns3'") &&
        rejectedDomain.text.includes("labs, plan"),
      rejectedDomain.text.slice(0, 220),
    );
    const allowedExecute = await filteredCompact.callTool("execute_tool", {
      name: "plan_list",
      args: { all: true },
    });
    const allowedPayload = JSON.parse(allowedExecute.isError ? "{}" : allowedExecute.text);
    check(
      "compact filter: execute_tool allows an in-filter tool",
      !allowedExecute.isError && allowedPayload.success === true && allowedPayload.total === 0,
      allowedExecute.text.slice(0, 200),
    );
    const rejectedExecute = await filteredCompact.callTool("execute_tool", {
      name: "gns3_test_connection",
      args: {},
    });
    check(
      "compact filter: execute_tool rejects out-of-filter tools",
      rejectedExecute.isError === true && rejectedExecute.text.includes("Unknown tool 'gns3_test_connection'"),
      rejectedExecute.text.slice(0, 200),
    );
    const rejectedSchema = await filteredCompact.callTool("get_tool_schema", {
      name: "gns3_test_connection",
    });
    check(
      "compact filter: get_tool_schema rejects out-of-filter tools",
      rejectedSchema.isError === true && rejectedSchema.text.includes("Unknown tool 'gns3_test_connection'"),
      rejectedSchema.text.slice(0, 200),
    );
  } finally {
    await filteredCompact.close();
  }

  const invalidMode = new StdioRpc({ MCP_MODE: "bogus_mode" }, []);
  try {
    const init = await invalidMode.initialize();
    check("invalid MCP_MODE: falls back to compact instructions", init.instructions === compactInstructions);
    const list = await invalidMode.listToolsResult();
    check(
      "invalid MCP_MODE: falls back to compact mode (4 meta-tools)",
      JSON.stringify(list.tools.map((tool: any) => tool.name)) ===
        JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
      list.tools.map((tool: any) => tool.name),
    );
    check(
      "invalid MCP_MODE: logs a warning saying it falls back to compact",
      invalidMode.stderr.includes("Invalid MCP_MODE value 'bogus_mode'") &&
        invalidMode.stderr.includes("Falling back to compact."),
      invalidMode.stderr.split("\n").find((line) => line.includes("MCP_MODE")),
    );
  } finally {
    await invalidMode.close();
  }

  const modeCases: Array<{
    label: string;
    env: Record<string, string>;
    args: string[];
    mode: "full" | "compact";
  }> = [
    { label: "env MCP_MODE=full", env: { MCP_MODE: "full" }, args: [], mode: "full" },
    { label: "env MCP_MODE=native", env: { MCP_MODE: "native" }, args: [], mode: "full" },
    { label: "env MCP_MODE=compact", env: { MCP_MODE: "compact" }, args: [], mode: "compact" },
    { label: "env MCP_MODE empty defaults to compact", env: { MCP_MODE: "" }, args: [], mode: "compact" },
    { label: "flag --full", env: {}, args: ["--full"], mode: "full" },
    { label: "flag --full=true", env: {}, args: ["--full=true"], mode: "full" },
    { label: "flag --full=1", env: {}, args: ["--full=1"], mode: "full" },
    { label: "flag --full=full", env: {}, args: ["--full=full"], mode: "full" },
    { label: "flag --full=native", env: {}, args: ["--full=native"], mode: "full" },
    { label: "flag --full=false", env: {}, args: ["--full=false"], mode: "compact" },
    { label: "flag --full=0", env: {}, args: ["--full=0"], mode: "compact" },
    { label: "flag --full=compact", env: {}, args: ["--full=compact"], mode: "compact" },
    { label: "flag --compact", env: {}, args: ["--compact"], mode: "compact" },
    { label: "flag --compact=true", env: {}, args: ["--compact=true"], mode: "compact" },
    { label: "flag --compact=1", env: {}, args: ["--compact=1"], mode: "compact" },
    { label: "flag --compact=false", env: {}, args: ["--compact=false"], mode: "full" },
    { label: "flag --compact=0", env: {}, args: ["--compact=0"], mode: "full" },
    { label: "flag --compact=full", env: {}, args: ["--compact=full"], mode: "full" },
    { label: "flag --compact=native", env: {}, args: ["--compact=native"], mode: "full" },
    {
      label: "flag --full overrides MCP_MODE=compact",
      env: { MCP_MODE: "compact" },
      args: ["--full"],
      mode: "full",
    },
    {
      label: "flag --compact overrides MCP_MODE=full",
      env: { MCP_MODE: "full" },
      args: ["--compact"],
      mode: "compact",
    },
    {
      label: "flag --compact=false overrides MCP_MODE=compact",
      env: { MCP_MODE: "compact" },
      args: ["--compact=false"],
      mode: "full",
    },
    {
      label: "flag --full=false overrides MCP_MODE=full",
      env: { MCP_MODE: "full" },
      args: ["--full=false"],
      mode: "compact",
    },
    {
      label: "last flag wins: --full --compact",
      env: {},
      args: ["--full", "--compact"],
      mode: "compact",
    },
    {
      label: "last flag wins: --compact --full",
      env: {},
      args: ["--compact", "--full"],
      mode: "full",
    },
    {
      label: "last flag wins: --full --full=false",
      env: {},
      args: ["--full", "--full=false"],
      mode: "compact",
    },
    {
      label: "last flag wins: --compact --compact=false",
      env: {},
      args: ["--compact", "--compact=false"],
      mode: "full",
    },
  ];
  for (const entry of modeCases) {
    const modeSession = new StdioRpc(entry.env, entry.args);
    try {
      const init = await modeSession.initialize();
      const list = await modeSession.listToolsResult();
      const names = list.tools.map((tool: any) => tool.name);
      if (entry.mode === "full") {
        check(
          `mode ${entry.label}: full instructions and 178 tools`,
          init.instructions === fullInstructions && names.length === 178,
          { tools: names.length, compact: init.instructions.includes("Compact mode:") },
        );
      } else {
        check(
          `mode ${entry.label}: compact instructions and 4 meta-tools`,
          init.instructions === compactInstructions &&
            JSON.stringify(names) ===
              JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
          { tools: names, compact: init.instructions.includes("Compact mode:") },
        );
      }
    } finally {
      await modeSession.close();
    }
  }

  const unknownDomain = await runUntilExit({ MCP_DOMAINS: "no_such_domain" }, []);
  check(
    "invalid MCP_DOMAINS: exits fast with code 1",
    unknownDomain.code === 1,
    { code: unknownDomain.code, signal: unknownDomain.signal },
  );
  check(
    "invalid MCP_DOMAINS: stderr names the unknown value and valid domains",
    unknownDomain.stderr.includes("Unknown MCP_DOMAINS value(s): no_such_domain") &&
      unknownDomain.stderr.includes("Valid domains:") &&
      unknownDomain.stderr.includes("packet_tracer") &&
      unknownDomain.stderr.includes("telnet"),
    unknownDomain.stderr.slice(0, 320),
  );

  const unknownFlagDomain = await runUntilExit({ MCP_DOMAINS: "plan" }, ["--domains=nope"]);
  check(
    "invalid --domains flag: exits with code 1 and valid domain list",
    unknownFlagDomain.code === 1 &&
      unknownFlagDomain.stderr.includes("Unknown MCP_DOMAINS value(s): nope") &&
      unknownFlagDomain.stderr.includes("Valid domains:"),
    { code: unknownFlagDomain.code, stderr: unknownFlagDomain.stderr.slice(0, 260) },
  );
}


async function testHardCapAndLowThresholdBinary(): Promise<void> {
  console.log("\n=== 5. Límite duro de salida y binario bajo umbral bajo ===");
  const capped = new StdioRpc(
    {
      MCP_MAX_OUTPUT_CHARS: "1000",
      MCP_OUTPUT_TRUNCATE_CHARS: "8000",
    },
    ["--full"],
  );
  try {
    await capped.initialize();
    const result = await capped.callTool("skills_read", { slug: "big-skill" });
    check("hard cap: call is not an error", !result.isError && !result.error);
    const preview = result.text;
    check(
      "hard cap: preview reports the capped artifact header",
      preview.includes(
        `[output artifact (capped at 1000 of ${expectedBigSkillText.length} chars):`,
      ),
      preview.slice(0, 240),
    );
    check(
      "hard cap: preview does not claim a full output artifact",
      !preview.includes("[full output artifact:"),
    );
    const ref = parseArtifactRef(preview);
    const stored = fs.readFileSync(ref.filePath, "utf8");
    check("hard cap: artifact stores at most MCP_MAX_OUTPUT_CHARS chars", stored.length === 1000, stored.length);
    check(
      "hard cap: artifact stores the first 1000 chars of the output",
      stored === expectedBigSkillText.slice(0, 1000),
    );
    check("hard cap: artifact exists in the temp output directory", fs.existsSync(ref.filePath));
    const read = await capped.callTool("read_output", { id: ref.id });
    check(
      "hard cap: read_output returns the capped artifact",
      !read.isError && read.text.includes(`Artifact ${ref.id}: 1 lines total, 1 selected, lines 1-1`),
      read.text.slice(0, 180),
    );
    const page = mergeReadPages([read.text]);
    check("hard cap: read_output reconstructs the stored capped sample", page.text === stored);
  } finally {
    await capped.close();
  }

  const lowBinary = new StdioRpc(
    {
      MCP_MODE: "compact",
      MCP_OUTPUT_TRUNCATE_CHARS: "200",
      MCP_MAX_OUTPUT_CHARS: "200",
    },
    [],
  );
  try {
    await lowBinary.initialize();
    const artifactsBefore = countArtifactFiles();
    const binary = await lowBinary.callTool("execute_tool", {
      name: "report_create_document",
      args: {
        title: "Low threshold PDF",
        format: "pdf",
        markdown: "# Low\n\nSmall report.",
        returnMode: "base64",
      },
    });
    const content = binary.result?.content ?? [];
    const blob = content[0]?.resource?.blob;
    const buffer = typeof blob === "string" ? Buffer.from(blob, "base64") : Buffer.alloc(0);
    check(
      "low threshold: binary execute_tool stays a resource and is not truncated",
      !binary.isError &&
        content.length === 1 &&
        content[0]?.type === "resource" &&
        content[0]?.resource?.mimeType === "application/pdf" &&
        buffer.length > 200 &&
        buffer.subarray(0, 4).toString("latin1") === "%PDF",
      { types: content.map((item: any) => item?.type), bytes: buffer.length, isError: binary.isError },
    );
    check(
      "low threshold: binary output bypasses artifact storage",
      countArtifactFiles() === artifactsBefore,
      { before: artifactsBefore, after: countArtifactFiles() },
    );
  } finally {
    await lowBinary.close();
  }
}


async function testOutputLimitUnit(): Promise<void> {
  console.log("\n=== 6. OutputLimit: truncado, paginación, grep y rutas ===");
  cleanupOutputArtifacts();
  resetOutputTracking();
  initOutputArtifacts();
  check("unit: output directory resolves under the isolated temp dir", getOutputDir().startsWith(isolatedTmp), getOutputDir());
  check(
    "unit: default output thresholds are 8000/3000/1500 with max 20000",
    envConfig.MCP_OUTPUT_TRUNCATE_CHARS === 8000 &&
      envConfig.MCP_OUTPUT_HEAD_CHARS === 3000 &&
      envConfig.MCP_OUTPUT_TAIL_CHARS === 1500 &&
      envConfig.MCP_MAX_OUTPUT_CHARS === 20000,
    {
      truncate: envConfig.MCP_OUTPUT_TRUNCATE_CHARS,
      head: envConfig.MCP_OUTPUT_HEAD_CHARS,
      tail: envConfig.MCP_OUTPUT_TAIL_CHARS,
      max: envConfig.MCP_MAX_OUTPUT_CHARS,
    },
  );
  check("unit: short text is returned unchanged", truncateOutputText("short") === "short");
  const exactBoundary = "y".repeat(8000);
  check("unit: text at the truncate threshold is unchanged", truncateOutputText(exactBoundary) === exactBoundary);
  const boundaryPreview = truncateOutputText("y".repeat(8001));
  check(
    "unit: text one char over the threshold is truncated into an artifact preview",
    boundaryPreview.startsWith("[output truncated: 8001 chars, 1 lines]") &&
      boundaryPreview.includes("[full output artifact:"),
    boundaryPreview.slice(0, 160),
  );
  cleanupOutputArtifacts();
  resetOutputTracking();
  initOutputArtifacts();

  const multilineText = Array.from(
    { length: 100 },
    (_item, index) => `item-${String(index + 1).padStart(3, "0")}: ${"x".repeat(75)}`,
  ).join("\n");
  const multilinePreview = (formatCallToolResult(multilineText) as any).content[0].text as string;
  const multiRef = parseArtifactRef(multilinePreview);
  check(
    "unit: multiline preview reports the exact char and line count",
    multilinePreview.includes(`[output truncated: ${multilineText.length} chars, 100 lines]`),
    multilinePreview.slice(0, 120),
  );
  check(
    "unit: multiline artifact stores the complete sample",
    fs.readFileSync(multiRef.filePath, "utf8") === multilineText,
  );
  check("unit: artifact path is inside the output directory", path.resolve(multiRef.filePath).startsWith(`${path.resolve(getOutputDir())}${path.sep}`));
  check("unit: multiline preview contains the head", multilinePreview.includes(multilineText.slice(0, 2000)));
  check("unit: multiline preview contains the tail", multilinePreview.includes(multilineText.slice(-1000)));
  if (process.platform !== "win32") {
    const fileStat = fs.statSync(multiRef.filePath);
    const dirStat = fs.statSync(getOutputDir());
    check("unit: artifact file mode is 0600", (fileStat.mode & 0o777) === 0o600, (fileStat.mode & 0o777).toString(8));
    check("unit: artifact directory mode is 0700", (dirStat.mode & 0o777) === 0o700, (dirStat.mode & 0o777).toString(8));
  }

  const countBeforeReads = countArtifactFiles();
  const page = readOutputArtifact({ id: multiRef.id, startLine: 5, lineCount: 3 });
  const pageLines = page.split("\n");
  check(
    "unit: read_output startLine/lineCount pages original numbered lines",
    pageLines[0] === `Artifact ${multiRef.id}: 100 lines total, 100 selected, lines 5-7` &&
      pageLines[1].startsWith("5: item-005: ") &&
      pageLines[2].startsWith("6: item-006: ") &&
      pageLines[3].startsWith("7: item-007: "),
    pageLines.slice(0, 5),
  );
  const pageHint = parseMoreHint(page);
  check(
    "unit: pagination More hint points to line 8",
    pageHint !== null && pageHint.startLine === 8 && pageHint.startChar === 0 && pageHint.lineCount === 3,
    pageHint,
  );
  check("unit: read_output page is bounded by the output threshold", page.length <= envConfig.MCP_OUTPUT_TRUNCATE_CHARS, page.length);
  const nextPage = readOutputArtifact({ id: multiRef.id, startLine: 8, lineCount: 3 });
  check(
    "unit: next page starts at line 8 with original numbers",
    nextPage.startsWith(`Artifact ${multiRef.id}: 100 lines total, 100 selected, lines 8-10`) &&
      nextPage.includes("8: item-008: "),
    nextPage.slice(0, 160),
  );
  const beyond = readOutputArtifact({ id: multiRef.id, startLine: 200, lineCount: 3 });
  check(
    "unit: startLine beyond the end reports no lines at or after it",
    beyond.includes("no lines at or after line 200") && beyond.includes("100 lines total"),
    beyond,
  );
  check(
    "unit: readOutputArtifact does not create artifacts",
    countArtifactFiles() === countBeforeReads,
    { before: countBeforeReads, after: countArtifactFiles() },
  );

  const longLine = "0123456789".repeat(950);
  writeRawArtifact("longline01", longLine);
  const longPages = await collectReadPages(
    (args) => readOutputArtifact({ id: "longline01", ...args } as any),
    { startLine: 1, lineCount: 100 },
  );
  check("unit: long single-line artifact reconstructs exactly with no loss or duplication", longPages.text === longLine, {
    got: longPages.text.length,
    expected: longLine.length,
  });
  check("unit: long single-line artifact paginates with startChar", longPages.iterations > 1 && longPages.hints[0] !== null && longPages.hints[0].startChar > 0, longPages.iterations);
  check(
    "unit: long single-line pages stay bounded below the threshold",
    longPages.pages.every((entry) => entry.length <= envConfig.MCP_OUTPUT_TRUNCATE_CHARS),
    longPages.pages.map((entry) => entry.length),
  );
  check(
    "unit: long single-line reconstruction has no trailing newline loss",
    longPages.text.split("\n").length === 1,
  );

  const mixedText = `${"A".repeat(9000)}\nsecond line\nthird line`;
  writeRawArtifact("longfirst1", mixedText);
  const mixedPages = await collectReadPages(
    (args) => readOutputArtifact({ id: "longfirst1", ...args } as any),
    { startLine: 1, lineCount: 100 },
  );
  check("unit: long first line does not skip later lines", mixedPages.text === mixedText, {
    got: mixedPages.text.length,
    expected: mixedText.length,
    lines: mixedPages.lines.size,
  });
  check(
    "unit: later lines after a long first line are intact",
    mixedPages.lines.get(2) === "second line" && mixedPages.lines.get(3) === "third line",
    [...mixedPages.lines.entries()].map(([number, text]) => [number, text.length]),
  );

  const grepLines = [
    "Alpha Needle one",
    "beta needle two",
    "gamma nothing",
    "delta NEEDLE three",
    "epsilon literal [bracket]",
  ].join("\n");
  writeRawArtifact("grepcase01", grepLines);
  const grepInsensitive = readOutputArtifact({ id: "grepcase01", grep: "needle" });
  check(
    "unit: literal grep is case-insensitive by default",
    grepInsensitive.includes("5 lines total, 3 selected, grep=\"needle\"") &&
      grepInsensitive.includes("1: Alpha Needle one") &&
      grepInsensitive.includes("2: beta needle two") &&
      grepInsensitive.includes("4: delta NEEDLE three") &&
      !grepInsensitive.includes("gamma nothing"),
    grepInsensitive.slice(0, 320),
  );
  const grepSensitive = readOutputArtifact({ id: "grepcase01", grep: "needle", caseSensitive: true });
  check(
    "unit: caseSensitive grep matches only the exact case",
    grepSensitive.includes("5 lines total, 1 selected, grep=\"needle\", caseSensitive") &&
      grepSensitive.includes("2: beta needle two") &&
      !grepSensitive.includes("Alpha Needle"),
    grepSensitive.slice(0, 260),
  );
  const regexGrep = readOutputArtifact({ id: "grepcase01", grep: "needle (one|two|three)", regex: true });
  check(
    "unit: regex grep applies a JavaScript regular expression",
    regexGrep.includes("5 lines total, 3 selected, grep=\"needle (one|two|three)\", regex") &&
      regexGrep.includes("1: Alpha Needle one") &&
      regexGrep.includes("4: delta NEEDLE three"),
    regexGrep.slice(0, 280),
  );
  const literalBracket = readOutputArtifact({ id: "grepcase01", grep: "[" });
  check(
    "unit: literal grep escapes regex metacharacters",
    literalBracket.includes("5 lines total, 1 selected, grep=\"[\"") &&
      literalBracket.includes("5: epsilon literal [bracket]"),
    literalBracket.slice(0, 220),
  );
  const literalMetachar = readOutputArtifact({ id: "grepcase01", grep: "needle (one|two|three)" });
  check("unit: regex syntax is literal text when regex is false", literalMetachar.includes("0 matches"), literalMetachar);
  const badRegexError = errorMessage(() => readOutputArtifact({ id: "grepcase01", grep: "[", regex: true }));
  check(
    "unit: invalid regex throws a validation error",
    badRegexError !== null && badRegexError.includes("Invalid regular expression in grep"),
    badRegexError,
  );

  const longGrepLine = `needle-start ${"z".repeat(9050)} needle-end`;
  const longGrepText = `${longGrepLine}\nother line\nneedle second`;
  writeRawArtifact("greplong1", longGrepText);
  const longGrepPages = await collectReadPages(
    (args) => readOutputArtifact({ id: "greplong1", ...args } as any),
    { startLine: 1, lineCount: 100, grep: "needle" },
  );
  check(
    "unit: grep matching a long line reconstructs the matched line exactly",
    longGrepPages.lines.get(1) === longGrepLine &&
      longGrepPages.lines.get(3) === "needle second" &&
      !longGrepPages.lines.has(2),
    [...longGrepPages.lines.entries()].map(([number, text]) => [number, text.length]),
  );
  check(
    "unit: grep pagination More hint keeps grep and startChar",
    longGrepPages.iterations > 1 &&
      longGrepPages.pages[0].includes('grep: "needle"') &&
      longGrepPages.pages[0].includes("startChar:"),
    longGrepPages.hints[0],
  );
  check(
    "unit: reconstructed grep text equals the matching lines joined",
    longGrepPages.text === `${longGrepLine}\nneedle second`,
  );

  const clampText = Array.from({ length: 600 }, () => "x").join("\n");
  writeRawArtifact("clamp5001", clampText);
  const clamped = readOutputArtifact({ id: "clamp5001", lineCount: 999 });
  const clampedLines = clamped.split("\n");
  const clampedContent = clampedLines.slice(1).filter((line) => /^\d+: x$/.test(line));
  const clampHint = parseMoreHint(clamped);
  check(
    "unit: read_output clamps lineCount to 500",
    clampedLines[0] === "Artifact clamp5001: 600 lines total, 600 selected, lines 1-500" &&
      clampedContent.length === 500 &&
      clampedContent[0] === "1: x" &&
      clampedContent[499] === "500: x",
    { header: clampedLines[0], content: clampedContent.length },
  );
  check(
    "unit: clamped page hint continues at line 501 with lineCount 500",
    clampHint !== null && clampHint.startLine === 501 && clampHint.startChar === 0 && clampHint.lineCount === 500,
    clampHint,
  );

  writeRawArtifact("emptyone1", "");
  const emptyRead = readOutputArtifact({ id: "emptyone1" });
  check("unit: empty artifact is reported clearly", emptyRead === "Artifact emptyone1 is empty (0 lines).", emptyRead);

  for (const badId of ["../x", "a/b", "..", "a b", "x".repeat(65), "a\\b", "x.log"]) {
    const message = errorMessage(() => readOutputArtifact({ id: badId }));
    check(
      `unit: readOutputArtifact rejects traversal/invalid id ${JSON.stringify(badId.slice(0, 20))}`,
      message !== null && message.includes("Invalid output artifact id"),
      message,
    );
  }
  const dirGuardPath = path.join(getOutputDir(), "dirtestid.log");
  fs.mkdirSync(dirGuardPath, { recursive: true });
  try {
    const message = errorMessage(() => readOutputArtifact({ id: "dirtestid" }));
    check(
      "unit: directory artifact is rejected by the lstat guard",
      message !== null && message.includes("not a regular file"),
      message,
    );
  } finally {
    fs.rmdirSync(dirGuardPath);
  }
  if (process.platform !== "win32") {
    const symlinkPath = path.join(getOutputDir(), "symlinkid.log");
    try {
      fs.symlinkSync(path.join(getOutputDir(), "longline01.log"), symlinkPath);
      const message = errorMessage(() => readOutputArtifact({ id: "symlinkid" }));
      check(
        "unit: symlink artifact is rejected by the lstat guard",
        message !== null && message.includes("not a regular file"),
        message,
      );
    } catch {
    } finally {
      try {
        fs.unlinkSync(symlinkPath);
      } catch {
      }
    }
  }

  const errorResult = formatCallToolResult("E".repeat(9000), true) as any;
  check(
    "unit: errors keep isError and are still truncated",
    errorResult.isError === true &&
      errorResult.content[0].text.startsWith(`[output truncated: 9000 chars, 1 lines]`),
    errorResult.content[0].text.slice(0, 140),
  );

  cleanupOutputArtifacts();
  resetOutputTracking();
  initOutputArtifacts();
  fs.writeFileSync(path.join(getOutputDir(), "otherproc1.log"), "another process output", "utf8");
  const trackedPreview = (formatCallToolResult("T".repeat(9000)) as any).content[0].text as string;
  const trackedRef = parseArtifactRef(trackedPreview);
  check("unit: tracked own artifact exists before cleanup", fs.existsSync(trackedRef.filePath));
  check(
    "unit: other process-style artifact exists before cleanup",
    fs.existsSync(path.join(getOutputDir(), "otherproc1.log")),
  );
  cleanupOutputArtifacts({ ownOnly: true });
  check("unit: ownOnly cleanup removes the tracked artifact", !fs.existsSync(trackedRef.filePath));
  check(
    "unit: ownOnly cleanup keeps another process-style artifact",
    fs.existsSync(path.join(getOutputDir(), "otherproc1.log")),
  );
  cleanupOutputArtifacts();
  check(
    "unit: full cleanup removes untracked artifacts",
    !fs.existsSync(path.join(getOutputDir(), "otherproc1.log")),
  );

  cleanupOutputArtifacts();
  resetOutputTracking();
  initOutputArtifacts();
  const now = Date.now();
  const expiredPath = writeRawArtifact("expired001", "expired");
  const oldTime = new Date(now - 25 * 60 * 60 * 1000);
  fs.utimesSync(expiredPath, oldTime, oldTime);
  const recentPaths: string[] = [];
  for (let index = 0; index < 55; index++) {
    const id = `recent${String(index).padStart(3, "0")}`;
    const filePath = writeRawArtifact(id, `recent ${index}`);
    const time = new Date(now - index * 1000);
    fs.utimesSync(filePath, time, time);
    recentPaths.push(filePath);
  }
  pruneOutputArtifacts(now);
  check("unit: prune removes expired artifacts past the TTL", !fs.existsSync(expiredPath));
  const keptRecent = recentPaths.slice(0, 50).filter((filePath) => fs.existsSync(filePath)).length;
  const prunedRecent = recentPaths.slice(50).filter((filePath) => !fs.existsSync(filePath)).length;
  check("unit: prune keeps the 50 newest recent artifacts", keptRecent === 50, keptRecent);
  check("unit: prune removes artifacts over the max count", prunedRecent === 5, prunedRecent);
  check("unit: prune leaves exactly 50 artifact files", countArtifactFiles() === 50, countArtifactFiles());
  cleanupOutputArtifacts();
  resetOutputTracking();
}


async function testSchemaCacheInProcess(): Promise<void> {
  console.log("\n=== 7. Caché determinista de esquemas ===");
  registerDomains();
  const planTool = toolRegistry.findTool("plan_list");
  if (!planTool) throw new Error("plan_list tool was not registered.");
  const cacheA = getToolSchemaCache(planTool);
  const cacheB = getToolSchemaCache(planTool);
  check(
    "cache: getToolSchemaCache returns the same entry and references",
    cacheA === cacheB && cacheA.jsonSchema === cacheB.jsonSchema && cacheA.jsonText === cacheB.jsonText,
  );
  check(
    "cache: cached jsonText matches get_tool_schema output",
    cacheA.jsonText === planListSchemaText && cacheA.jsonText === JSON.stringify(planListSchema),
    { cached: cacheA.jsonText.length, meta: planListSchemaText.length },
  );
  check(
    "cache: cached schema keys and required arrays are recursively sorted",
    sortedIssue(cacheA.jsonSchema, undefined, "plan_list") === null,
    sortedIssue(cacheA.jsonSchema, undefined, "plan_list"),
  );
  check(
    "cache: cached schema deeply equals the tools/list inputSchema",
    deepEqual(cacheA.jsonSchema, fullToolsByName.get("plan_list")?.inputSchema),
  );
}


async function testHttpStdioConsistency(): Promise<void> {
  console.log("\n=== 8. HTTP /mcp compacto, filtro y consistencia con stdio ===");
  const metaReadText = Array.from(
    { length: 120 },
    (_item, index) => `http-line-${String(index + 1).padStart(3, "0")} ${"q".repeat(60)}`,
  ).join("\n");
  const metaReadPreview = (formatCallToolResult(metaReadText) as any).content[0].text as string;
  const metaReadRef = parseArtifactRef(metaReadPreview);

  const portCompact = await getFreePort();
  const compactServer = await startHttpServer(
    portCompact,
    { MCP_DATA_DIR: path.join(tempRoot, "data-http-compact") },
    ["--transport=http", `--http-port=${portCompact}`],
  );
  try {
    check(`HTTP default: server starts on port ${portCompact}`, compactServer.ready, compactServer.stderr().slice(0, 260));
    if (compactServer.ready) {
      const health = await fetch(`http://127.0.0.1:${portCompact}/health`);
      const healthBody = await health.json();
      check(
        "HTTP default: /health is ok and declares packet-tools-mcp",
        health.status === 200 && healthBody.name === "packet-tools-mcp" && healthBody.transport === "http",
        healthBody,
      );
      const init = await httpInitialize(portCompact);
      check(
        "HTTP default (no flags): initialize responds 200 and exposes compact instructions",
        init.status === 200 &&
          init.statusNotification === 202 &&
          init.parsed?.result?.serverInfo?.name === "packet-tools-mcp" &&
          init.parsed?.result?.instructions?.includes("Compact mode: only 4 meta-tools are exposed") &&
          init.parsed?.result?.instructions === compactInstructions,
        { status: init.status, notification: init.statusNotification },
      );
      const list1 = await httpRpc(portCompact, { jsonrpc: "2.0", id: ++httpRpcId, method: "tools/list" });
      const tools1 = list1.parsed?.result?.tools ?? [];
      check(
        "HTTP default: tools/list returns the 4 sorted meta-tools",
        JSON.stringify(tools1.map((tool: any) => tool.name)) ===
          JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
        tools1.map((tool: any) => tool.name),
      );
      check(
        "HTTP default: tools serialization matches stdio compact exactly",
        JSON.stringify(tools1) === compactToolsSerialized,
      );
      const list2 = await httpRpc(portCompact, { jsonrpc: "2.0", id: ++httpRpcId, method: "tools/list" });
      check(
        "HTTP default: repeated tools/list serializes identically across per-request builds",
        JSON.stringify(list1.parsed?.result) === JSON.stringify(list2.parsed?.result),
      );
      const schema = await httpToolCall(portCompact, "get_tool_schema", { name: "plan_list" });
      check(
        "HTTP default: get_tool_schema matches the tools/list inputSchema",
        !schema.isError && deepEqual(JSON.parse(schema.text), planListSchema),
        schema.text.slice(0, 180),
      );
      const batch = await httpToolCall(portCompact, "get_tool_schema", {
        names: ["plan_list", "skills_list"],
      });
      const batchMap = JSON.parse(batch.isError ? "{}" : batch.text);
      check(
        "HTTP default: get_tool_schema batch matches tools/list schemas",
        !batch.isError &&
          deepEqual(batchMap.plan_list, planListSchema) &&
          deepEqual(batchMap.skills_list, fullToolsByName.get("skills_list")?.inputSchema),
      );
      const planList = await httpToolCall(portCompact, "list_tools", { domain: "plan" });
      check(
        "HTTP default: list_tools({domain:'plan'}) returns compact sorted lines",
        !planList.isError &&
          JSON.stringify(
            planList.text.split("\n").map((line) => /^([a-z0-9_]+) — /.exec(line)?.[1]),
          ) === JSON.stringify(["plan_execute", "plan_list", "plan_mark_step", "plan_task"]),
        planList.text,
      );
      const exec1 = await httpToolCall(portCompact, "execute_tool", {
        name: "skills_read",
        args: { slug: "small-skill" },
      });
      const exec2 = await httpToolCall(portCompact, "execute_tool", {
        name: "skills_read",
        args: { slug: "small-skill" },
      });
      check(
        "HTTP default: execute_tool runs the domain tool deterministically across requests",
        !exec1.isError &&
          exec1.text === expectedSmallSkillText &&
          exec2.text === exec1.text,
        exec1.text.slice(0, 180),
      );
      const artifactsBefore = countArtifactFiles();
      const read = await httpToolCall(portCompact, "read_output", {
        id: metaReadRef.id,
        startLine: 1,
        lineCount: 2,
      });
      check(
        "HTTP default: read_output works over HTTP",
        !read.isError &&
          read.text.startsWith(`Artifact ${metaReadRef.id}: 120 lines total, 120 selected, lines 1-2`) &&
          read.text.includes("1: http-line-001") &&
          read.text.includes("2: http-line-002"),
        read.text.slice(0, 220),
      );
      check(
        "HTTP default: read_output does not create artifacts",
        countArtifactFiles() === artifactsBefore,
        { before: artifactsBefore, after: countArtifactFiles() },
      );
    }
  } finally {
    const stopped = await stopProcess(compactServer.child);
    check("HTTP default: process stops on SIGTERM", stopped);
  }

  const portFullFilter = await getFreePort();
  const fullFilterServer = await startHttpServer(
    portFullFilter,
    { MCP_DATA_DIR: path.join(tempRoot, "data-http-full") },
    ["--transport=http", `--http-port=${portFullFilter}`, "--full", "--domains=plan,report"],
  );
  try {
    check(
      `HTTP full filter: server starts on port ${portFullFilter}`,
      fullFilterServer.ready,
      fullFilterServer.stderr().slice(0, 260),
    );
    if (fullFilterServer.ready) {
      const init = await httpInitialize(portFullFilter);
      check("HTTP full filter: initialize responds 200", init.status === 200);
      const list = await httpRpc(portFullFilter, { jsonrpc: "2.0", id: ++httpRpcId, method: "tools/list" });
      const tools = list.parsed?.result?.tools ?? [];
      const names = tools.map((tool: any) => tool.name);
      const expected = fullTools
        .map((tool) => tool.name)
        .filter(
          (name) => name === "read_output" || name.startsWith("plan_") || name.startsWith("report_"),
        );
      check(
        "HTTP full filter: tools/list exposes only the selected domains plus read_output",
        JSON.stringify(names) === JSON.stringify(expected),
        { got: names.length, expected: expected.length },
      );
      check(
        "HTTP full filter: sorted and includes plan/report/read_output",
        names.every((name: string, index: number) => name === expected[index]) &&
          names.includes("plan_list") &&
          names.includes("report_create_document") &&
          names.includes("read_output") &&
          !names.some((name: string) => name.startsWith("gns3_")),
      );
    }
  } finally {
    const stopped = await stopProcess(fullFilterServer.child);
    check("HTTP full filter: process stops on SIGTERM", stopped);
  }

  const portCompactFilter = await getFreePort();
  const compactFilterServer = await startHttpServer(
    portCompactFilter,
    { MCP_DATA_DIR: path.join(tempRoot, "data-http-compact-filter") },
    ["--transport=http", `--http-port=${portCompactFilter}`, "--compact", "--domains=labs"],
  );
  try {
    check(
      `HTTP compact filter: server starts on port ${portCompactFilter}`,
      compactFilterServer.ready,
      compactFilterServer.stderr().slice(0, 260),
    );
    if (compactFilterServer.ready) {
      await httpInitialize(portCompactFilter);
      const list = await httpRpc(portCompactFilter, { jsonrpc: "2.0", id: ++httpRpcId, method: "tools/list" });
      const names = (list.parsed?.result?.tools ?? []).map((tool: any) => tool.name);
      check(
        "HTTP compact filter: still exposes the 4 meta-tools",
        JSON.stringify(names) === JSON.stringify(["execute_tool", "get_tool_schema", "list_tools", "read_output"]),
        names,
      );
      const index = await httpToolCall(portCompactFilter, "list_tools", {});
      check(
        "HTTP compact filter: list_tools() index is limited to labs",
        !index.isError && index.text.includes("- labs (") && !index.text.includes("- plan ("),
        index.text.slice(0, 220),
      );
      const badDomain = await httpToolCall(portCompactFilter, "list_tools", { domain: "gns3" });
      check(
        "HTTP compact filter: unknown domain is rejected",
        badDomain.isError === true && badDomain.text.includes("Unknown domain 'gns3'"),
        badDomain.text.slice(0, 180),
      );
      const labsTool = fullTools.map((tool) => tool.name).find((name) => name.startsWith("labs_"));
      check("HTTP compact filter: labs tool exists in the full catalog", Boolean(labsTool));
      if (labsTool) {
        const schema = await httpToolCall(portCompactFilter, "get_tool_schema", { name: labsTool });
        check(
          "HTTP compact filter: in-filter schema is available",
          !schema.isError && JSON.parse(schema.text).type === "object",
          schema.text.slice(0, 160),
        );
      }
      const outOfFilter = await httpToolCall(portCompactFilter, "execute_tool", {
        name: "gns3_test_connection",
        args: {},
      });
      check(
        "HTTP compact filter: execute_tool rejects out-of-filter tools",
        outOfFilter.isError === true && outOfFilter.text.includes("Unknown tool 'gns3_test_connection'"),
        outOfFilter.text.slice(0, 180),
      );
    }
  } finally {
    const stopped = await stopProcess(compactFilterServer.child);
    check("HTTP compact filter: process stops on SIGTERM", stopped);
  }
}


async function testBridgePortFallbackE2e(): Promise<void> {
  console.log("\n=== 9. Fallback dinámico de puerto del puente Packet Tracer ===");
  const preferred = await findConsecutiveFreePorts(3);
  const httpPort = preferred + 1;
  const expectedBridgePort = preferred + 2;
  const blocker = net.createServer();
  await listenNetServer(blocker, preferred);
  const server = await startHttpServer(
    httpPort,
    {
      MCP_TRANSPORT: "http",
      MCP_HTTP_PORT: String(httpPort),
      MCP_HTTP_HOST: "127.0.0.1",
      MCP_HTTP_TOKEN: "",
      MCP_BRIDGE_ENABLED: "true",
      MCP_BRIDGE_PORT: String(preferred),
      MCP_DATA_DIR: path.join(tempRoot, "data-bridge-fallback"),
    },
    [],
  );
  try {
    check(
      `bridge fallback: HTTP server becomes healthy on ${httpPort}`,
      server.ready,
      server.stderr().slice(0, 400),
    );
    if (server.ready) {
      await delay(200);
      const stderr = server.stderr();
      const bridgeLogs = stderr
        .split("\n")
        .filter((line) => line.includes("Packet Tracer bridge"));
      check(
        "bridge fallback: stderr warns the preferred port is busy with the actual URL",
        stderr.includes(`preferred port ${preferred} is busy`) &&
          stderr.includes(`http://127.0.0.1:${expectedBridgePort}`),
        bridgeLogs.slice(-4),
      );
      check(
        "bridge fallback: stderr logs the bridge listening on preferred+2, not the HTTP port",
        stderr.includes(
          `Packet Tracer bridge listening on http://127.0.0.1:${expectedBridgePort}`,
        ) &&
          !stderr.includes(
            `Packet Tracer bridge listening on http://127.0.0.1:${httpPort}`,
          ),
        bridgeLogs.slice(-4),
      );
      const init = await httpInitialize(httpPort);
      check(
        "bridge fallback: HTTP initialize keeps compact static instructions",
        init.status === 200 &&
          init.parsed?.result?.instructions === compactInstructions &&
          !init.parsed?.result?.instructions?.includes(String(expectedBridgePort)) &&
          !init.parsed?.result?.instructions?.includes(String(preferred)),
        { status: init.status },
      );
      const statusResult = await httpToolCall(httpPort, "execute_tool", {
        name: "connections_packet_tracer_status",
        args: {},
      });
      const statusBody = statusResult.isError ? null : JSON.parse(statusResult.text);
      check(
        "bridge fallback: connections_packet_tracer_status reports actual URL and boundPort",
        !statusResult.isError &&
          statusBody?.success === true &&
          statusBody?.bridge?.active === true &&
          statusBody?.bridge?.url === `http://127.0.0.1:${expectedBridgePort}` &&
          statusBody?.settings?.effective?.port === preferred &&
          statusBody?.appliedConfig?.port === preferred &&
          statusBody?.appliedConfig?.boundPort === expectedBridgePort,
        statusResult.text.slice(0, 500),
      );
      check(
        "bridge fallback: applied config does not require a restart",
        statusBody?.applied === true && statusBody?.restartRequired === false,
        statusResult.text.slice(0, 400),
      );
      const ptStatus = await httpToolCall(httpPort, "execute_tool", {
        name: "packet_tracer_connection_status",
        args: {},
      });
      const ptBody = ptStatus.isError ? null : JSON.parse(ptStatus.text);
      check(
        "bridge fallback: packet_tracer_connection_status returns the actual bridge URL",
        !ptStatus.isError &&
          ptBody?.bridge === `http://127.0.0.1:${expectedBridgePort}` &&
          ptBody?.connected === false &&
          typeof ptBody?.error === "string" &&
          ptBody.error.includes(`http://127.0.0.1:${expectedBridgePort}`),
        ptStatus.text.slice(0, 400),
      );
    }
  } finally {
    const stopped = await stopProcess(server.child);
    check("bridge fallback: HTTP process stops on SIGTERM", stopped);
    await closeNetServer(blocker);
  }

  const stdioPreferred = await findConsecutiveFreePorts(2);
  const stdioBlocker = net.createServer();
  await listenNetServer(stdioBlocker, stdioPreferred);
  const stdioSession = new StdioRpc(
    {
      MCP_BRIDGE_ENABLED: "true",
      MCP_BRIDGE_PORT: String(stdioPreferred),
      MCP_DATA_DIR: path.join(tempRoot, "data-bridge-fallback-stdio"),
    },
    [],
  );
  try {
    const init = await stdioSession.initialize();
    check(
      "bridge fallback stdio: default instructions remain static",
      init.instructions === compactInstructions &&
        !init.instructions.includes(String(stdioPreferred)) &&
        !init.instructions.includes(String(stdioPreferred + 1)),
    );
    await delay(200);
    const stdioBridgeLogs = stdioSession.stderr
      .split("\n")
      .filter((line) => line.includes("Packet Tracer bridge"));
    check(
      "bridge fallback stdio: the bridge uses preferred+1 when preferred is busy",
      stdioSession.stderr.includes(
        `Packet Tracer bridge listening on http://127.0.0.1:${stdioPreferred + 1}`,
      ) &&
        stdioSession.stderr.includes(`preferred port ${stdioPreferred} is busy`),
      stdioBridgeLogs.slice(-4),
    );
  } finally {
    await stdioSession.close();
    await closeNetServer(stdioBlocker);
  }
}


async function main(): Promise<void> {
  await testFullCatalogAndDeterminism();
  await testCompactCatalogAndMetaTools();
  await testDomainFiltersAndFlags();
  await testHardCapAndLowThresholdBinary();
  await testOutputLimitUnit();
  await testSchemaCacheInProcess();
  await testHttpStdioConsistency();
  await testBridgePortFallbackE2e();
}


main()
  .catch((error) => {
    failures++;
    console.error(
      `\n❌ Error inesperado durante la prueba compact: ${error instanceof Error ? error.stack ?? error.message : String(error)}`,
    );
  })
  .then(async () => {
    for (const child of [...runningChildren]) {
      await stopProcess(child);
    }
    try {
      cleanupOutputArtifacts();
    } catch {
    }
    try {
      resetOutputTracking();
    } catch {
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      check("the temporary directory is cleaned up", false, tempRoot);
    }
    console.log(
      failures === 0
        ? "\n✅ Todas las comprobaciones de compact/contexto pasaron.\n"
        : `\n❌ ${failures} comprobación(es) fallaron.\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  });
