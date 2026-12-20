"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isMcpBinaryResult = isMcpBinaryResult;
exports.passThroughResult = passThroughResult;
exports.getOutputDir = getOutputDir;
exports.pruneOutputArtifacts = pruneOutputArtifacts;
exports.initOutputArtifacts = initOutputArtifacts;
exports.resetOutputTracking = resetOutputTracking;
exports.cleanupOutputArtifacts = cleanupOutputArtifacts;
exports.truncateOutputText = truncateOutputText;
exports.formatCallToolResult = formatCallToolResult;
exports.readOutputArtifact = readOutputArtifact;
const node_fs_1 = __importDefault(require("node:fs"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
const EnvConfig_1 = require("../config/EnvConfig.js");
const errors_1 = require("./errors.js");
function isMcpBinaryResult(value) {
    if (typeof value !== "object" || value === null)
        return false;
    const candidate = value;
    return (candidate.__mcpBinary === true &&
        Buffer.isBuffer(candidate.data) &&
        typeof candidate.mimeType === "string" &&
        typeof candidate.filename === "string");
}
function passThroughResult(result) {
    return { __mcpPassThrough: true, result };
}
function isMcpPassThroughResult(value) {
    if (typeof value !== "object" || value === null)
        return false;
    const candidate = value;
    return (candidate.__mcpPassThrough === true &&
        typeof candidate.result === "object" &&
        candidate.result !== null);
}
const OUTPUT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ARTIFACT_SUFFIX = ".log";
const ARTIFACT_TTL_MS = 24 * 60 * 60 * 1000;
const ARTIFACT_MAX_FILES = 50;
const PRUNE_INTERVAL_MS = 60_000;
const BOUNDARY_SLACK = 200;
const activeArtifactIds = new Set();
let lastPruneAt = 0;
function getOutputDir() {
    return node_path_1.default.join(node_os_1.default.tmpdir(), "packet-tools-mcp");
}
function ensureOutputDir() {
    const dir = getOutputDir();
    node_fs_1.default.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
        try {
            node_fs_1.default.chmodSync(dir, 0o700);
        }
        catch {
        }
    }
    return dir;
}
function listArtifactFiles(dir) {
    const entries = node_fs_1.default.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        if (!entry.isFile())
            continue;
        if (!entry.name.endsWith(ARTIFACT_SUFFIX))
            continue;
        const id = entry.name.slice(0, -ARTIFACT_SUFFIX.length);
        if (!OUTPUT_ID_PATTERN.test(id))
            continue;
        const filePath = node_path_1.default.join(dir, entry.name);
        try {
            const stat = node_fs_1.default.statSync(filePath);
            files.push({ id, filePath, mtimeMs: stat.mtimeMs });
        }
        catch {
        }
    }
    return files;
}
function pruneOutputArtifacts(now = Date.now()) {
    try {
        const dir = getOutputDir();
        if (!node_fs_1.default.existsSync(dir))
            return;
        const files = listArtifactFiles(dir).sort((a, b) => b.mtimeMs - a.mtimeMs);
        files.forEach((file, index) => {
            const expired = now - file.mtimeMs > ARTIFACT_TTL_MS;
            if (!expired && index < ARTIFACT_MAX_FILES)
                return;
            try {
                node_fs_1.default.unlinkSync(file.filePath);
                activeArtifactIds.delete(file.id);
            }
            catch {
            }
        });
        lastPruneAt = now;
    }
    catch {
    }
}
function initOutputArtifacts() {
    try {
        ensureOutputDir();
    }
    catch {
    }
    pruneOutputArtifacts();
}
function resetOutputTracking() {
    activeArtifactIds.clear();
    lastPruneAt = 0;
}
function cleanupOutputArtifacts(options = {}) {
    try {
        const dir = getOutputDir();
        if (!node_fs_1.default.existsSync(dir))
            return;
        const ownOnly = options.ownOnly === true;
        const files = ownOnly
            ? [...activeArtifactIds].map((id) => ({
                id,
                filePath: node_path_1.default.join(dir, `${id}${ARTIFACT_SUFFIX}`),
            }))
            : listArtifactFiles(dir);
        for (const file of files) {
            try {
                node_fs_1.default.unlinkSync(file.filePath);
            }
            catch {
            }
        }
        activeArtifactIds.clear();
        try {
            if (node_fs_1.default.readdirSync(dir).length === 0)
                node_fs_1.default.rmdirSync(dir);
        }
        catch {
        }
    }
    catch {
    }
}
function maybePruneArtifacts() {
    if (Date.now() - lastPruneAt < PRUNE_INTERVAL_MS)
        return;
    pruneOutputArtifacts();
}
function writeOutputArtifact(content) {
    const dir = ensureOutputDir();
    const id = (0, node_crypto_1.randomUUID)().replace(/-/g, "");
    const filePath = node_path_1.default.join(dir, `${id}${ARTIFACT_SUFFIX}`);
    node_fs_1.default.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
    if (process.platform !== "win32") {
        try {
            node_fs_1.default.chmodSync(filePath, 0o600);
        }
        catch {
        }
    }
    activeArtifactIds.add(id);
    maybePruneArtifacts();
    return { id, filePath };
}
function safeEnd(text, end) {
    if (end <= 0)
        return 0;
    if (end >= text.length)
        return text.length;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff)
        return end - 1;
    return end;
}
function safeStart(text, start) {
    if (start <= 0)
        return 0;
    if (start >= text.length)
        return text.length;
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff)
        return start + 1;
    return start;
}
function takeHead(text, maxChars) {
    if (maxChars <= 0)
        return "";
    if (text.length <= maxChars)
        return text;
    let end = safeEnd(text, maxChars);
    const newline = text.lastIndexOf("\n", end - 1);
    if (newline > 0 && end - newline <= BOUNDARY_SLACK)
        end = newline;
    return text.slice(0, end);
}
function takeTail(text, maxChars) {
    if (maxChars <= 0)
        return "";
    if (text.length <= maxChars)
        return text;
    let start = safeStart(text, text.length - maxChars);
    const newline = text.indexOf("\n", start);
    if (newline !== -1 && newline - start <= BOUNDARY_SLACK)
        start = newline + 1;
    return text.slice(start);
}
function takeRawChunk(text, maxChars) {
    if (maxChars <= 0)
        return "";
    if (text.length <= maxChars)
        return text;
    let end = safeEnd(text, maxChars);
    if (end <= 0)
        end = Math.min(text.length, 2);
    return text.slice(0, end);
}
function countLines(text) {
    if (text.length === 0)
        return 0;
    return text.split(/\r\n|\n|\r/).length;
}
function buildTruncatedPreview(text, stored, hardCapped) {
    const headChars = EnvConfig_1.envConfig.MCP_OUTPUT_HEAD_CHARS;
    const tailChars = EnvConfig_1.envConfig.MCP_OUTPUT_TAIL_CHARS;
    const headerLines = [
        `[output truncated: ${text.length} chars, ${countLines(text)} lines]`,
    ];
    let artifact = null;
    try {
        artifact = writeOutputArtifact(stored);
        headerLines.push(hardCapped
            ? `[output artifact (capped at ${stored.length} of ${text.length} chars): ${artifact.filePath}]`
            : `[full output artifact: ${artifact.filePath}]`);
        headerLines.push(`[use read_output({ id: "${artifact.id}", startLine: 1, lineCount: 100, grep: "optional text" }) to read it; do not repeat the command]`);
    }
    catch (error) {
        headerLines.push(`[artifact unavailable: ${error instanceof Error ? error.message : String(error)}]`);
    }
    let body;
    if (stored.length <= headChars + tailChars) {
        body = stored;
    }
    else {
        const head = takeHead(stored, headChars);
        const tail = takeTail(stored, tailChars);
        const omitted = Math.max(0, stored.length - head.length - tail.length);
        body = `${head}\n...[${omitted} chars omitted]...\n${tail}`;
    }
    return `${headerLines.join("\n")}\n\n${body}`;
}
function truncateOutputText(text) {
    const truncateChars = EnvConfig_1.envConfig.MCP_OUTPUT_TRUNCATE_CHARS;
    const maxChars = EnvConfig_1.envConfig.MCP_MAX_OUTPUT_CHARS;
    const effective = Math.min(truncateChars, maxChars);
    if (text.length <= effective)
        return text;
    const hardCapped = text.length > maxChars;
    const stored = hardCapped ? text.slice(0, safeEnd(text, maxChars)) : text;
    return buildTruncatedPreview(text, stored, hardCapped);
}
function formatCallToolResult(value, isError = false) {
    if (!isError && isMcpPassThroughResult(value)) {
        return value.result;
    }
    if (!isError && isMcpBinaryResult(value)) {
        return {
            content: [
                {
                    type: "resource",
                    resource: {
                        uri: value.uri ??
                            `urn:packet-tools:report:${(0, node_crypto_1.createHash)("sha256").update(value.data).digest("hex")}`,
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
        content: [{ type: "text", text: processed }],
        ...(isError ? { isError: true } : {}),
    };
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function resolveArtifactPath(id) {
    if (!OUTPUT_ID_PATTERN.test(id)) {
        throw (0, errors_1.validationError)(`Invalid output artifact id '${id.slice(0, 80)}'.`, "Use the id shown in the truncation header of the tool result.");
    }
    const dir = node_path_1.default.resolve(getOutputDir());
    const filePath = node_path_1.default.resolve(dir, `${id}${ARTIFACT_SUFFIX}`);
    if (!filePath.startsWith(`${dir}${node_path_1.default.sep}`)) {
        throw (0, errors_1.validationError)("Invalid output artifact id.", "Use the id shown in the truncation header of the tool result.");
    }
    return filePath;
}
function readArtifactText(id) {
    const filePath = resolveArtifactPath(id);
    let stat;
    try {
        stat = node_fs_1.default.lstatSync(filePath);
    }
    catch {
        throw (0, errors_1.validationError)(`Output artifact '${id}' was not found: it may have expired or been cleaned up.`, "Run the original tool again to regenerate the output.");
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw (0, errors_1.validationError)(`Output artifact '${id}' is not a regular file.`, "Run the original tool again to regenerate the output.");
    }
    try {
        return node_fs_1.default.readFileSync(filePath, "utf8");
    }
    catch {
        throw (0, errors_1.validationError)(`Output artifact '${id}' could not be read: it may have expired or been cleaned up.`, "Run the original tool again to regenerate the output.");
    }
}
function readOutputArtifact(args) {
    const id = args.id;
    const text = readArtifactText(id);
    const rawLines = text.length === 0 ? [] : text.split(/\r\n|\n|\r/);
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "")
        rawLines.pop();
    const totalLines = rawLines.length;
    const grep = args.grep;
    const regex = args.regex === true;
    const caseSensitive = args.caseSensitive === true;
    if (totalLines === 0) {
        return `Artifact ${id} is empty (0 lines).`;
    }
    let selected = rawLines.map((lineText, index) => ({
        line: index + 1,
        text: lineText,
    }));
    let grepSuffix = "";
    if (grep !== undefined && grep.length > 0) {
        let matcher;
        try {
            matcher = regex
                ? new RegExp(grep, caseSensitive ? "" : "i")
                : new RegExp(escapeRegExp(grep), caseSensitive ? "" : "i");
        }
        catch (error) {
            throw (0, errors_1.validationError)(`Invalid regular expression in grep: ${error instanceof Error ? error.message : String(error)}`, "Fix the regex or call read_output with regex: false for a literal search.");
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
    const budget = Math.max(500, EnvConfig_1.envConfig.MCP_OUTPUT_TRUNCATE_CHARS - 400);
    const footerReserve = 220 + (grep !== undefined ? grep.length * 2 + 50 : 0);
    const contentBudget = Math.max(header.length + 1 + 96, budget - footerReserve);
    const outputLines = [header];
    let used = header.length + 1;
    let partialNext = null;
    let stoppedEntry = null;
    for (let index = 0; index < page.length; index++) {
        const entry = page[index];
        const offset = index === 0 ? firstOffset : 0;
        if (offset > 0 && offset >= entry.text.length)
            continue;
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
    let next;
    if (partialNext) {
        next = partialNext;
    }
    else if (stoppedEntry) {
        next = { line: stoppedEntry.line, charOffset: 0 };
    }
    else {
        const afterPage = selected[startIndex + page.length];
        if (afterPage)
            next = { line: afterPage.line, charOffset: 0 };
    }
    if (next) {
        const grepPart = grep !== undefined && grep.length > 0
            ? `, grep: ${JSON.stringify(grep)}${regex ? ", regex: true" : ""}${caseSensitive ? ", caseSensitive: true" : ""}`
            : "";
        const charPart = next.charOffset > 0 ? `, startChar: ${next.charOffset}` : "";
        outputLines.push(`More: read_output({ id: "${id}", startLine: ${next.line}${charPart}, lineCount: ${lineCount}${grepPart} })`);
    }
    return outputLines.join("\n");
}
//# sourceMappingURL=OutputLimit.js.map