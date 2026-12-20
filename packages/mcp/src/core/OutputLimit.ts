import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { envConfig } from "@/config/EnvConfig";
import { validationError } from "@/core/errors";


export interface McpBinaryResult {
  __mcpBinary: true;
  data: Buffer;
  mimeType: string;
  filename: string;
  uri?: string;
}


export function isMcpBinaryResult(value: unknown): value is McpBinaryResult {
  if (typeof value !== "object" || value === null) return false;

  const candidate = value as {
    __mcpBinary?: unknown;
    data?: unknown;
    mimeType?: unknown;
    filename?: unknown;
  };

  return (
    candidate.__mcpBinary === true &&
    Buffer.isBuffer(candidate.data) &&
    typeof candidate.mimeType === "string" &&
    typeof candidate.filename === "string"
  );
}


export interface McpPassThroughResult {
  __mcpPassThrough: true;
  result: CallToolResult;
}


export function passThroughResult(result: CallToolResult): McpPassThroughResult {
  return { __mcpPassThrough: true, result };
}


function isMcpPassThroughResult(value: unknown): value is McpPassThroughResult {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { __mcpPassThrough?: unknown; result?: unknown };
  return (
    candidate.__mcpPassThrough === true &&
    typeof candidate.result === "object" &&
    candidate.result !== null
  );
}


const OUTPUT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ARTIFACT_SUFFIX = ".log";
const ARTIFACT_TTL_MS = 24 * 60 * 60 * 1000;
const ARTIFACT_MAX_FILES = 50;
const PRUNE_INTERVAL_MS = 60_000;
const BOUNDARY_SLACK = 200;

const activeArtifactIds = new Set<string>();
let lastPruneAt = 0;


export function getOutputDir(): string {
  return path.join(os.tmpdir(), "packet-tools-mcp");
}


function ensureOutputDir(): string {
  const dir = getOutputDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
    }
  }
  return dir;
}


interface ArtifactFile {
  id: string;
  filePath: string;
  mtimeMs: number;
}


function listArtifactFiles(dir: string): ArtifactFile[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: ArtifactFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(ARTIFACT_SUFFIX)) continue;
    const id = entry.name.slice(0, -ARTIFACT_SUFFIX.length);
    if (!OUTPUT_ID_PATTERN.test(id)) continue;
    const filePath = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(filePath);
      files.push({ id, filePath, mtimeMs: stat.mtimeMs });
    } catch {
    }
  }
  return files;
}


export function pruneOutputArtifacts(now = Date.now()): void {
  try {
    const dir = getOutputDir();
    if (!fs.existsSync(dir)) return;
    const files = listArtifactFiles(dir).sort((a, b) => b.mtimeMs - a.mtimeMs);
    files.forEach((file, index) => {
      const expired = now - file.mtimeMs > ARTIFACT_TTL_MS;
      if (!expired && index < ARTIFACT_MAX_FILES) return;
      try {
        fs.unlinkSync(file.filePath);
        activeArtifactIds.delete(file.id);
      } catch {
      }
    });
    lastPruneAt = now;
  } catch {
  }
}


export function initOutputArtifacts(): void {
  try {
    ensureOutputDir();
  } catch {
  }
  pruneOutputArtifacts();
}


export function resetOutputTracking(): void {
  activeArtifactIds.clear();
  lastPruneAt = 0;
}


export function cleanupOutputArtifacts(options: { ownOnly?: boolean } = {}): void {
  try {
    const dir = getOutputDir();
    if (!fs.existsSync(dir)) return;
    const ownOnly = options.ownOnly === true;
    const files = ownOnly
      ? [...activeArtifactIds].map((id) => ({
          id,
          filePath: path.join(dir, `${id}${ARTIFACT_SUFFIX}`),
        }))
      : listArtifactFiles(dir);
    for (const file of files) {
      try {
        fs.unlinkSync(file.filePath);
      } catch {
      }
    }
    activeArtifactIds.clear();
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch {
    }
  } catch {
  }
}


function maybePruneArtifacts(): void {
  if (Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return;
  pruneOutputArtifacts();
}


interface WrittenArtifact {
  id: string;
  filePath: string;
}


function writeOutputArtifact(content: string): WrittenArtifact {
  const dir = ensureOutputDir();
  const id = randomUUID().replace(/-/g, "");
  const filePath = path.join(dir, `${id}${ARTIFACT_SUFFIX}`);
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
    }
  }
  activeArtifactIds.add(id);
  maybePruneArtifacts();
  return { id, filePath };
}


function safeEnd(text: string, end: number): number {
  if (end <= 0) return 0;
  if (end >= text.length) return text.length;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) return end - 1;
  return end;
}


function safeStart(text: string, start: number): number {
  if (start <= 0) return 0;
  if (start >= text.length) return text.length;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) return start + 1;
  return start;
}


function takeHead(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = safeEnd(text, maxChars);
  const newline = text.lastIndexOf("\n", end - 1);
  if (newline > 0 && end - newline <= BOUNDARY_SLACK) end = newline;
  return text.slice(0, end);
}


function takeTail(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let start = safeStart(text, text.length - maxChars);
  const newline = text.indexOf("\n", start);
  if (newline !== -1 && newline - start <= BOUNDARY_SLACK) start = newline + 1;
  return text.slice(start);
}


function takeRawChunk(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = safeEnd(text, maxChars);
  if (end <= 0) end = Math.min(text.length, 2);
  return text.slice(0, end);
}


function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r\n|\n|\r/).length;
}


function buildTruncatedPreview(text: string, stored: string, hardCapped: boolean): string {
  const headChars = envConfig.MCP_OUTPUT_HEAD_CHARS;
  const tailChars = envConfig.MCP_OUTPUT_TAIL_CHARS;
  const headerLines = [
    `[output truncated: ${text.length} chars, ${countLines(text)} lines]`,
  ];

  let artifact: WrittenArtifact | null = null;
  try {
    artifact = writeOutputArtifact(stored);
    headerLines.push(
      hardCapped
        ? `[output artifact (capped at ${stored.length} of ${text.length} chars): ${artifact.filePath}]`
        : `[full output artifact: ${artifact.filePath}]`,
    );
    headerLines.push(
      `[use read_output({ id: "${artifact.id}", startLine: 1, lineCount: 100, grep: "optional text" }) to read it; do not repeat the command]`,
    );
  } catch (error) {
    headerLines.push(
      `[artifact unavailable: ${error instanceof Error ? error.message : String(error)}]`,
    );
  }

  let body: string;
  if (stored.length <= headChars + tailChars) {
    body = stored;
  } else {
    const head = takeHead(stored, headChars);
    const tail = takeTail(stored, tailChars);
    const omitted = Math.max(0, stored.length - head.length - tail.length);
    body = `${head}\n...[${omitted} chars omitted]...\n${tail}`;
  }

  return `${headerLines.join("\n")}\n\n${body}`;
}


export function truncateOutputText(text: string): string {
  const truncateChars = envConfig.MCP_OUTPUT_TRUNCATE_CHARS;
  const maxChars = envConfig.MCP_MAX_OUTPUT_CHARS;
  const effective = Math.min(truncateChars, maxChars);
  if (text.length <= effective) return text;

  const hardCapped = text.length > maxChars;
  const stored = hardCapped ? text.slice(0, safeEnd(text, maxChars)) : text;
  return buildTruncatedPreview(text, stored, hardCapped);
}


export function formatCallToolResult(value: unknown, isError = false): CallToolResult {
  if (!isError && isMcpPassThroughResult(value)) {
    return value.result;
  }

  if (!isError && isMcpBinaryResult(value)) {
    return {
      content: [
        {
          type: "resource",
          resource: {
            uri:
              value.uri ??
              `urn:packet-tools:report:${createHash("sha256").update(value.data).digest("hex")}`,
            mimeType: value.mimeType,
            blob: value.data.toString("base64"),
          },
        },
      ],
    };
  }

  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  const processed = truncateOutputText(text);

  return {
    content: [{ type: "text" as const, text: processed }],
    ...(isError ? { isError: true } : {}),
  };
}


export interface ReadOutputArtifactArgs {
  id: string;
  startLine?: number;
  startChar?: number;
  lineCount?: number;
  grep?: string;
  regex?: boolean;
  caseSensitive?: boolean;
}


function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}


interface SelectedLine {
  line: number;
  text: string;
}


function resolveArtifactPath(id: string): string {
  if (!OUTPUT_ID_PATTERN.test(id)) {
    throw validationError(
      `Invalid output artifact id '${id.slice(0, 80)}'.`,
      "Use the id shown in the truncation header of the tool result.",
    );
  }
  const dir = path.resolve(getOutputDir());
  const filePath = path.resolve(dir, `${id}${ARTIFACT_SUFFIX}`);
  if (!filePath.startsWith(`${dir}${path.sep}`)) {
    throw validationError(
      "Invalid output artifact id.",
      "Use the id shown in the truncation header of the tool result.",
    );
  }
  return filePath;
}


function readArtifactText(id: string): string {
  const filePath = resolveArtifactPath(id);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw validationError(
      `Output artifact '${id}' was not found: it may have expired or been cleaned up.`,
      "Run the original tool again to regenerate the output.",
    );
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw validationError(
      `Output artifact '${id}' is not a regular file.`,
      "Run the original tool again to regenerate the output.",
    );
  }
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    throw validationError(
      `Output artifact '${id}' could not be read: it may have expired or been cleaned up.`,
      "Run the original tool again to regenerate the output.",
    );
  }
}


export function readOutputArtifact(args: ReadOutputArtifactArgs): string {
  const id = args.id;
  const text = readArtifactText(id);
  const rawLines = text.length === 0 ? [] : text.split(/\r\n|\n|\r/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  const totalLines = rawLines.length;

  const grep = args.grep;
  const regex = args.regex === true;
  const caseSensitive = args.caseSensitive === true;

  if (totalLines === 0) {
    return `Artifact ${id} is empty (0 lines).`;
  }

  let selected: SelectedLine[] = rawLines.map((lineText, index) => ({
    line: index + 1,
    text: lineText,
  }));

  let grepSuffix = "";
  if (grep !== undefined && grep.length > 0) {
    let matcher: RegExp;
    try {
      matcher = regex
        ? new RegExp(grep, caseSensitive ? "" : "i")
        : new RegExp(escapeRegExp(grep), caseSensitive ? "" : "i");
    } catch (error) {
      throw validationError(
        `Invalid regular expression in grep: ${error instanceof Error ? error.message : String(error)}`,
        "Fix the regex or call read_output with regex: false for a literal search.",
      );
    }
    selected = selected.filter((entry) => matcher.test(entry.text));
    grepSuffix = `, grep=${JSON.stringify(grep)}${regex ? ", regex" : ""}${caseSensitive ? ", caseSensitive" : ""}`;
  }

  if (selected.length === 0) {
    return `Artifact ${id}: ${totalLines} lines total, 0 matches${grepSuffix}.`;
  }

  const requestedStart = args.startLine ?? 1;
  const requestedChar = Math.max(0, Math.trunc(args.startChar ?? 0));
  const lineCount = Math.min(Math.max(Math.trunc(args.lineCount ?? 100), 1), 500);
  let startIndex = selected.findIndex((entry) => entry.line >= requestedStart);
  if (startIndex === -1) {
    return `Artifact ${id}: no lines at or after line ${requestedStart} (${totalLines} lines total, ${selected.length} selected${grepSuffix}).`;
  }

  let firstOffset = requestedChar;
  if (firstOffset > 0 && firstOffset >= selected[startIndex].text.length) {
    startIndex += 1;
    firstOffset = 0;
    if (startIndex >= selected.length) {
      return `Artifact ${id}: no more content at or after line ${requestedStart} (${totalLines} lines total, ${selected.length} selected${grepSuffix}).`;
    }
  }

  const page = selected.slice(startIndex, startIndex + lineCount);
  const baseHeader = `Artifact ${id}: ${totalLines} lines total, ${selected.length} selected${grepSuffix}`;
  const header = `${baseHeader}, lines ${page[0].line}-${page[page.length - 1].line}`;
  const budget = Math.max(500, envConfig.MCP_OUTPUT_TRUNCATE_CHARS - 400);
  const footerReserve = 220 + (grep !== undefined ? grep.length * 2 + 50 : 0);
  const contentBudget = Math.max(header.length + 1 + 96, budget - footerReserve);

  const outputLines: string[] = [header];
  let used = header.length + 1;
  let partialNext: { line: number; charOffset: number } | null = null;
  let stoppedEntry: SelectedLine | null = null;

  for (let index = 0; index < page.length; index++) {
    const entry = page[index];
    const offset = index === 0 ? firstOffset : 0;
    if (offset > 0 && offset >= entry.text.length) continue;
    const prefix = `${entry.line}: `;
    const raw = entry.text.slice(offset);
    const rendered = prefix + raw;
    if (used + rendered.length + 1 <= contentBudget) {
      outputLines.push(rendered);
      used += rendered.length + 1;
      continue;
    }
    const availableRaw = contentBudget - used - 3 - prefix.length;
    if (index > 0 && availableRaw < 16) {
      stoppedEntry = entry;
      break;
    }
    const chunk = takeRawChunk(raw, Math.max(1, availableRaw));
    if (chunk.length >= raw.length) {
      outputLines.push(rendered);
      used += rendered.length + 1;
      continue;
    }
    outputLines.push(`${prefix}${chunk}...`);
    used += prefix.length + chunk.length + 3 + 1;
    partialNext = { line: entry.line, charOffset: offset + chunk.length };
    break;
  }

  let next: { line: number; charOffset: number } | undefined;
  if (partialNext) {
    next = partialNext;
  } else if (stoppedEntry) {
    next = { line: stoppedEntry.line, charOffset: 0 };
  } else {
    const afterPage = selected[startIndex + page.length];
    if (afterPage) next = { line: afterPage.line, charOffset: 0 };
  }

  if (next) {
    const grepPart = grep !== undefined && grep.length > 0
      ? `, grep: ${JSON.stringify(grep)}${regex ? ", regex: true" : ""}${caseSensitive ? ", caseSensitive: true" : ""}`
      : "";
    const charPart = next.charOffset > 0 ? `, startChar: ${next.charOffset}` : "";
    outputLines.push(
      `More: read_output({ id: "${id}", startLine: ${next.line}${charPart}, lineCount: ${lineCount}${grepPart} })`,
    );
  }

  return outputLines.join("\n");
}
