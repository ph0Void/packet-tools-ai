"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SERVER_VERSION = exports.SERVER_NAME = void 0;
exports.buildServer = buildServer;
exports.startServer = startServer;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const server_1 = require("@modelcontextprotocol/server");
const stdio_1 = require("@modelcontextprotocol/server/stdio");
const ToolRegistry_1 = require("./ToolRegistry.js");
const OutputLimit_1 = require("./OutputLimit.js");
const EnvConfig_1 = require("../config/EnvConfig.js");
const Logger_1 = require("../utils/Logger.js");
const PrismaClient_1 = require("../prisma/lib/PrismaClient.js");
const registry_1 = require("../domains/registry.js");
const SkillResources_1 = require("../skills/SkillResources.js");
const McpHttpServer_1 = require("./McpHttpServer.js");
const PacketTracerBridgeServer_1 = require("../domains/packetTracer/PacketTracerBridgeServer.js");
const PacketTracerSettings_1 = require("../connections/PacketTracerSettings.js");
exports.SERVER_NAME = "packet-tools-mcp";
function resolveServerVersion() {
    try {
        const raw = node_fs_1.default.readFileSync(node_path_1.default.join(EnvConfig_1.PACKAGE_ROOT, "package.json"), "utf8");
        const parsed = JSON.parse(raw);
        if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
            return parsed.version.trim();
        }
    }
    catch {
    }
    return "0.0.0";
}
exports.SERVER_VERSION = resolveServerVersion();
function buildServer() {
    (0, registry_1.registerDomains)();
    const server = new server_1.McpServer({ name: exports.SERVER_NAME, version: exports.SERVER_VERSION }, {
        capabilities: {
            tools: {},
            resources: {},
        },
        supportedProtocolVersions: ["2026-07-28", ...server_1.SUPPORTED_PROTOCOL_VERSIONS],
        instructions: buildInstructions(),
    });
    ToolRegistry_1.toolRegistry.connectToServer(server);
    (0, SkillResources_1.registerSkillsAsResources)(server);
    return server;
}
function buildInstructions() {
    const domains = ToolRegistry_1.toolRegistry
        .getDomains()
        .map((module) => `- ${module.prefix}* — ${module.description}`)
        .join("\n");
    const conventions = [
        "Conventions:",
        "- Tool names carry their domain prefix: use it to know which tool matches the user's request.",
        "- Packet Tracer needs the Packet Tracer extension connected to the bridge hosting THIS MCP server. Port `7532` is only the preferred default: if it is busy the MCP automatically uses the next free port (skipping its own HTTP port). Call `packet_tracer_connection_status` to read the actual bridge URL and point the extension's MCP endpoint to that exact URL; no other service is required.",
        "- Before configuring a real device, identify its vendor: `serial_list_ports` / `*_detect_vendor` tell you which syntax to use when talking to it.",
        "- For multi-step tasks use `plan_task` to agree on the plan and `plan_execute` to run it; that way you get an auditable record in markdown.",
        "- The user's own instructions live in skills: list them with `skills_list`, inspect their files with `skills_directory` and read them with `skills_read` before acting in their domain.",
        "- When a tool result was truncated, its header includes the artifact id: call `read_output({ id, startLine?, lineCount?, grep? })` to read the rest instead of repeating the command.",
    ];
    if (EnvConfig_1.envConfig.MCP_MODE === "compact") {
        return [
            "Packet Tools MCP server: automates network topologies on Cisco Packet Tracer, GNS3 and real devices (serial, telnet, ssh).",
            "",
            "Compact mode: only 4 meta-tools are exposed (list_tools, get_tool_schema, execute_tool, read_output).",
            "Workflow:",
            "- list_tools() returns the domain index; list_tools({ domain }) or list_tools({ query }) returns a compact tool list.",
            "- get_tool_schema({ name }) or get_tool_schema({ names }) returns the exact JSON input schema.",
            "- execute_tool({ name, args }) validates the arguments and runs the domain tool.",
            "- read_output({ id, startLine?, lineCount?, grep? }) reads truncated outputs without repeating the command.",
            "",
            "Available domains:",
            domains,
            "",
            ...conventions,
            "",
            "Errors return a code and an explicit suggestion of what to do next: read it before retrying.",
        ].join("\n");
    }
    return [
        "Packet Tools MCP server: automates network topologies on Cisco Packet Tracer, GNS3 and real devices (serial, telnet, ssh).",
        "",
        "Available domains (each tool's prefix indicates its domain):",
        domains,
        "",
        ...conventions,
        "",
        "Errors return a code and an explicit suggestion of what to do next: read it before retrying.",
    ].join("\n");
}
async function startServer() {
    for (const warning of (0, EnvConfig_1.consumeConfigWarnings)()) {
        Logger_1.Logger.warning(warning);
    }
    (0, registry_1.registerDomains)();
    (0, OutputLimit_1.initOutputArtifacts)();
    const usesStdio = EnvConfig_1.envConfig.MCP_TRANSPORT === "stdio" || EnvConfig_1.envConfig.MCP_TRANSPORT === "both";
    const usesHttp = EnvConfig_1.envConfig.MCP_TRANSPORT === "http" || EnvConfig_1.envConfig.MCP_TRANSPORT === "both";
    const stdioHandle = usesStdio
        ? (0, stdio_1.serveStdio)(() => buildServer(), {
            onerror: (error) => Logger_1.Logger.error("MCP stdio transport error.", { error: error.message }),
        })
        : null;
    const bridgeSettings = await (0, PacketTracerSettings_1.loadPacketTracerSettings)().catch((error) => {
        Logger_1.Logger.warning("Could not read the Packet Tracer bridge settings from the MCP database; using environment/defaults.", { error: error instanceof Error ? error.message : String(error) });
        return {
            host: EnvConfig_1.envConfig.MCP_BRIDGE_HOST,
            port: EnvConfig_1.envConfig.MCP_BRIDGE_PORT,
            enabled: EnvConfig_1.envConfig.MCP_BRIDGE_ENABLED,
            extensionSecret: EnvConfig_1.envConfig.PT_EXTENSION_SECRET,
        };
    });
    const bridgeReady = (0, PacketTracerBridgeServer_1.startBridge)({
        ...bridgeSettings,
        excludePorts: usesHttp ? [EnvConfig_1.envConfig.MCP_HTTP_PORT] : [],
    }).catch((error) => {
        Logger_1.Logger.error("Could not start the Packet Tracer bridge.", {
            error: error instanceof Error ? error.message : String(error),
        });
    });
    const httpReady = usesHttp ? (0, McpHttpServer_1.startHttpServer)() : Promise.resolve();
    await Promise.all([bridgeReady, httpReady]);
    const compactSuffix = EnvConfig_1.envConfig.MCP_MODE === "compact" ? " (compact mode: 4 meta-tools exposed)" : "";
    Logger_1.Logger.info(`MCP server ready (${EnvConfig_1.envConfig.MCP_TRANSPORT}): ${ToolRegistry_1.toolRegistry.countTools()} tools from ${ToolRegistry_1.toolRegistry.getModules().length} domains.${compactSuffix}`);
    const bridge = (0, PacketTracerBridgeServer_1.getBridgeState)();
    Logger_1.Logger.info(bridge.active
        ? `Packet Tracer bridge listening on ${bridge.url} (extension connected: ${bridge.extensionConnected ? "yes" : "not yet"}).`
        : `Packet Tracer bridge INACTIVE: the packet_tracer_* tools will fail until a free bridge port is available near the preferred port (MCP_BRIDGE_PORT or connections_packet_tracer_configure).`);
    let closing = false;
    const close = async (reason) => {
        if (closing)
            return;
        closing = true;
        Logger_1.Logger.info(`Closing MCP server (${reason}).`);
        await (0, McpHttpServer_1.stopHttpServer)().catch((error) => {
            Logger_1.Logger.debug("Error stopping the MCP HTTP server.", { error: String(error) });
        });
        await (0, PacketTracerBridgeServer_1.stopBridge)().catch((error) => {
            Logger_1.Logger.debug("Error stopping the Packet Tracer bridge.", { error: String(error) });
        });
        if (stdioHandle) {
            try {
                await stdioHandle.close();
            }
            catch (error) {
                Logger_1.Logger.debug("Error closing the MCP stdio handle.", { error: String(error) });
            }
        }
        await (0, PrismaClient_1.disconnectPrisma)().catch(() => undefined);
        (0, OutputLimit_1.cleanupOutputArtifacts)({ ownOnly: true });
        process.exit(0);
    };
    process.on("SIGINT", () => void close("SIGINT"));
    process.on("SIGTERM", () => void close("SIGTERM"));
    if (usesStdio) {
        process.stdin.on("close", () => void close("stdin closed"));
    }
}
//# sourceMappingURL=McpServer.js.map