"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.toolRegistry = exports.ToolRegistry = exports.isMcpBinaryResult = void 0;
exports.defineTool = defineTool;
exports.normalizeDomainKey = normalizeDomainKey;
exports.moduleDomainName = moduleDomainName;
exports.toMcpResponse = toMcpResponse;
const Logger_1 = require("../utils/Logger.js");
const EnvConfig_1 = require("../config/EnvConfig.js");
const OutputLimit_1 = require("./OutputLimit.js");
Object.defineProperty(exports, "isMcpBinaryResult", { enumerable: true, get: function () { return OutputLimit_1.isMcpBinaryResult; } });
const ToolSchema_1 = require("./ToolSchema.js");
const MetaTools_1 = require("./MetaTools.js");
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
function compareText(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}
function normalizeDomainKey(value) {
    return value
        .trim()
        .toLowerCase()
        .replace(/^@+/, "")
        .replace(/[*_\s]+$/g, "")
        .replace(/[-_\s]+/g, "_");
}
function compactDomainKey(value) {
    return normalizeDomainKey(value).replace(/_/g, "");
}
function moduleDomainName(module) {
    return module.prefix.endsWith("_")
        ? module.prefix.slice(0, -1)
        : module.prefix;
}
class ToolRegistry {
    modules = [];
    registeredNames = new Set();
    toolsByName = new Map();
    metaTools = null;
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
            this.toolsByName.set(tool.name, tool);
        }
        this.modules.push(module);
        Logger_1.Logger.debug(`Domain registered: ${module.id} (${module.tools.length} tools)`);
    }
    getModules() {
        return this.modules;
    }
    getDomains() {
        return this.modules
            .slice()
            .sort((a, b) => compareText(moduleDomainName(a), moduleDomainName(b)));
    }
    getTools() {
        return this.modules
            .flatMap((module) => module.tools)
            .slice()
            .sort((a, b) => compareText(a.name, b.name));
    }
    findTool(name) {
        return this.toolsByName.get(name);
    }
    findDomain(input) {
        const key = compactDomainKey(input);
        if (key.length === 0)
            return undefined;
        return this.modules.find((module) => compactDomainKey(module.id) === key ||
            compactDomainKey(module.prefix) === key);
    }
    getToolsForDomain(input) {
        const module = this.findDomain(input);
        if (!module)
            return [];
        return module.tools.slice().sort((a, b) => compareText(a.name, b.name));
    }
    getValidDomainNames() {
        return this.modules
            .map((module) => moduleDomainName(module))
            .sort(compareText);
    }
    countTools() {
        return this.registeredNames.size;
    }
    getMetaTools() {
        if (this.metaTools)
            return this.metaTools;
        const context = {
            getModules: () => this.getModules(),
            findTool: (name) => this.findTool(name),
            findDomain: (input) => this.findDomain(input),
            getToolsForDomain: (input) => this.getToolsForDomain(input),
            getValidDomainNames: () => this.getValidDomainNames(),
            runTool: (tool, args) => this.runTool(tool, args),
        };
        this.metaTools = (0, MetaTools_1.createMetaTools)(context);
        return this.metaTools;
    }
    registerToolOnServer(server, tool) {
        server.registerTool(tool.name, {
            description: tool.description,
            inputSchema: (0, ToolSchema_1.getToolStandardSchema)(tool),
        }, async (args) => this.runTool(tool, args));
    }
    connectToServer(server) {
        const metaTools = this.getMetaTools();
        if (EnvConfig_1.envConfig.MCP_MODE === "compact") {
            const sorted = metaTools.slice().sort((a, b) => compareText(a.name, b.name));
            for (const tool of sorted) {
                this.registerToolOnServer(server, tool);
            }
            return;
        }
        const readOutput = metaTools.find((tool) => tool.name === "read_output");
        const registered = [
            ...this.getTools(),
            ...(readOutput ? [readOutput] : []),
        ].sort((a, b) => compareText(a.name, b.name));
        for (const tool of registered) {
            this.registerToolOnServer(server, tool);
        }
    }
    async runTool(tool, args) {
        const startTime = Date.now();
        Logger_1.Logger.trace(`→ ${tool.name}`, redactArgs(args));
        try {
            const result = await tool.handler(args);
            Logger_1.Logger.trace(`← ${tool.name} OK (${Date.now() - startTime} ms)`);
            return (0, OutputLimit_1.formatCallToolResult)(result);
        }
        catch (error) {
            const message = redactText(error instanceof Error ? error.message : String(error));
            Logger_1.Logger.warning(`← ${tool.name} FAILED (${Date.now() - startTime} ms): ${message}`);
            const modelMessage = error && typeof error === "object" && "toModelMessage" in error
                ? error.toModelMessage()
                : `Unexpected error in '${tool.name}': ${message}`;
            return (0, OutputLimit_1.formatCallToolResult)(redactText(modelMessage), true);
        }
    }
}
exports.ToolRegistry = ToolRegistry;
function toMcpResponse(value, isError = false) {
    return (0, OutputLimit_1.formatCallToolResult)(value, isError);
}
exports.toolRegistry = new ToolRegistry();
//# sourceMappingURL=ToolRegistry.js.map