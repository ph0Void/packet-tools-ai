"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.toolRegistry = void 0;
exports.defineTool = defineTool;
exports.isMcpBinaryResult = isMcpBinaryResult;
exports.toMcpResponse = toMcpResponse;
const node_crypto_1 = require("node:crypto");
const zod_1 = require("zod");
const Logger_1 = require("../utils/Logger.js");
const SENSITIVE_ARG_KEYS = new Set([
    "password",
    "privatekey",
    "private_key",
    "enablepassword",
    "enable_password",
    "extensionsecret",
    "extension_secret",
    "secret",
    "token",
    "apikey",
    "api_key",
    "authorization",
]);
const REDACTABLE_TEXT_VALUE = /("?(?:password|privateKey|private_key|enablePassword|enable_password|extensionSecret|extension_secret|secret|token|apiKey|api_key|authorization)"?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,}\s]+)/gi;
function redactText(value) {
    return value.replace(REDACTABLE_TEXT_VALUE, '$1"***"');
}
function redactArgs(value, seen = new WeakSet()) {
    if (Array.isArray(value)) {
        return value.map((item) => redactArgs(item, seen));
    }
    if (typeof value !== "object" || value === null)
        return value;
    if (seen.has(value))
        return "[Circular]";
    seen.add(value);
    const redacted = {};
    for (const [key, item] of Object.entries(value)) {
        redacted[key] = SENSITIVE_ARG_KEYS.has(key.toLowerCase())
            ? "***"
            : redactArgs(item, seen);
    }
    return redacted;
}
function defineTool(tool) {
    return tool;
}
function isMcpBinaryResult(value) {
    if (typeof value !== "object" || value === null)
        return false;
    const candidate = value;
    return (candidate.__mcpBinary === true &&
        Buffer.isBuffer(candidate.data) &&
        typeof candidate.mimeType === "string" &&
        typeof candidate.filename === "string");
}
class ToolRegistry {
    modules = [];
    registeredNames = new Set();
    register(module) {
        if (module.tools.length === 0) {
            throw new Error(`The domain '${module.id}' exposes no tools: check that the module is declaring them.`);
        }
        for (const tool of module.tools) {
            if (!tool.name.startsWith(module.prefix)) {
                throw new Error(`Tool '${tool.name}' of domain '${module.id}' does not start with its prefix '${module.prefix}'. ` +
                    `The prefix is not decorative: it is what lets the model know which domain the tool belongs to.`);
            }
            if (this.registeredNames.has(tool.name)) {
                throw new Error(`Tool '${tool.name}' is already registered by another domain. Names must be unique across the whole server.`);
            }
            this.registeredNames.add(tool.name);
        }
        this.modules.push(module);
        Logger_1.Logger.debug(`Domain registered: ${module.id} (${module.tools.length} tools)`);
    }
    getModules() {
        return this.modules;
    }
    getTools() {
        return this.modules.flatMap((module) => module.tools);
    }
    countTools() {
        return this.registeredNames.size;
    }
    connectToServer(server) {
        for (const tool of this.getTools()) {
            server.registerTool(tool.name, {
                description: tool.description,
                inputSchema: zod_1.z.object(tool.inputSchema),
            }, async (args) => {
                const startTime = Date.now();
                Logger_1.Logger.trace(`→ ${tool.name}`, redactArgs(args));
                try {
                    const result = await tool.handler(args);
                    Logger_1.Logger.trace(`← ${tool.name} OK (${Date.now() - startTime} ms)`);
                    return toMcpResponse(result);
                }
                catch (error) {
                    const message = redactText(error instanceof Error ? error.message : String(error));
                    Logger_1.Logger.warning(`← ${tool.name} FAILED (${Date.now() - startTime} ms): ${message}`);
                    const modelMessage = error && typeof error === "object" && "toModelMessage" in error
                        ? error.toModelMessage()
                        : `Unexpected error in '${tool.name}': ${message}`;
                    return toMcpResponse(redactText(modelMessage), true);
                }
            });
        }
    }
}
function toMcpResponse(value, isError = false) {
    if (!isError && isMcpBinaryResult(value)) {
        return {
            content: [
                {
                    type: "resource",
                    resource: {
                        uri: value.uri ?? `urn:packet-tools:report:${(0, node_crypto_1.createHash)("sha256").update(value.data).digest("hex")}`,
                        mimeType: value.mimeType,
                        blob: value.data.toString("base64"),
                    },
                },
            ],
        };
    }
    const text = typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
    return {
        content: [{ type: "text", text }],
        ...(isError ? { isError: true } : {}),
    };
}
exports.toolRegistry = new ToolRegistry();
//# sourceMappingURL=ToolRegistry.js.map