import fs from "node:fs";
import path from "node:path";
import { McpServer, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { toolRegistry } from "@/core/ToolRegistry";
import { cleanupOutputArtifacts, initOutputArtifacts } from "@/core/OutputLimit";
import { envConfig, consumeConfigWarnings, PACKAGE_ROOT } from "@/config/EnvConfig";
import { Logger } from "@/utils/Logger";
import { disconnectPrisma } from "@/prisma/lib/PrismaClient";
import { registerDomains } from "@/domains/registry";

import { registerSkillsAsResources } from "@/skills/SkillResources";
import { startHttpServer, stopHttpServer } from "@/core/McpHttpServer";
import {
  stopBridge,
  getBridgeState,
  startBridge,
} from "@/domains/packetTracer/PacketTracerBridgeServer";
import { loadPacketTracerSettings } from "@/connections/PacketTracerSettings";


export const SERVER_NAME = "packet-tools-mcp";


function resolveServerVersion(): string {
  try {
    const raw = fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
  }
  return "0.0.0";
}


export const SERVER_VERSION = resolveServerVersion();


export function buildServer(): McpServer {
  registerDomains();

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
      supportedProtocolVersions: ["2026-07-28", ...SUPPORTED_PROTOCOL_VERSIONS],
      instructions: buildInstructions(),
    },
  );

  toolRegistry.connectToServer(server);
  registerSkillsAsResources(server);

  return server;
}


function buildInstructions(): string {
  const domains = toolRegistry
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

  if (envConfig.MCP_MODE === "compact") {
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


export async function startServer(): Promise<void> {
  for (const warning of consumeConfigWarnings()) {
    Logger.warning(warning);
  }

  registerDomains();
  initOutputArtifacts();

  const usesStdio = envConfig.MCP_TRANSPORT === "stdio" || envConfig.MCP_TRANSPORT === "both";
  const usesHttp = envConfig.MCP_TRANSPORT === "http" || envConfig.MCP_TRANSPORT === "both";

  const stdioHandle = usesStdio
    ? serveStdio(() => buildServer(), {
        onerror: (error) =>
          Logger.error("MCP stdio transport error.", { error: error.message }),
      })
    : null;

  const bridgeSettings = await loadPacketTracerSettings().catch((error: unknown) => {
    Logger.warning(
      "Could not read the Packet Tracer bridge settings from the MCP database; using environment/defaults.",
      { error: error instanceof Error ? error.message : String(error) },
    );
    return {
      host: envConfig.MCP_BRIDGE_HOST,
      port: envConfig.MCP_BRIDGE_PORT,
      enabled: envConfig.MCP_BRIDGE_ENABLED,
      extensionSecret: envConfig.PT_EXTENSION_SECRET,
    };
  });

  const bridgeReady = startBridge({
    ...bridgeSettings,
    excludePorts: usesHttp ? [envConfig.MCP_HTTP_PORT] : [],
  }).catch((error: unknown) => {
    Logger.error("Could not start the Packet Tracer bridge.", {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  const httpReady = usesHttp ? startHttpServer() : Promise.resolve();

  await Promise.all([bridgeReady, httpReady]);

  const compactSuffix =
    envConfig.MCP_MODE === "compact" ? " (compact mode: 4 meta-tools exposed)" : "";
  Logger.info(
    `MCP server ready (${envConfig.MCP_TRANSPORT}): ${toolRegistry.countTools()} tools from ${toolRegistry.getModules().length} domains.${compactSuffix}`,
  );
  const bridge = getBridgeState();
  Logger.info(
    bridge.active
      ? `Packet Tracer bridge listening on ${bridge.url} (extension connected: ${bridge.extensionConnected ? "yes" : "not yet"}).`
      : `Packet Tracer bridge INACTIVE: the packet_tracer_* tools will fail until a free bridge port is available near the preferred port (MCP_BRIDGE_PORT or connections_packet_tracer_configure).`,
  );

  let closing = false;
  const close = async (reason: string): Promise<void> => {
    if (closing) return;
    closing = true;
    Logger.info(`Closing MCP server (${reason}).`);
    await stopHttpServer().catch((error: unknown) => {
      Logger.debug("Error stopping the MCP HTTP server.", { error: String(error) });
    });
    await stopBridge().catch((error: unknown) => {
      Logger.debug("Error stopping the Packet Tracer bridge.", { error: String(error) });
    });
    if (stdioHandle) {
      try {
        await stdioHandle.close();
      } catch (error) {
        Logger.debug("Error closing the MCP stdio handle.", { error: String(error) });
      }
    }
    await disconnectPrisma().catch(() => undefined);
    cleanupOutputArtifacts({ ownOnly: true });
    process.exit(0);
  };

  process.on("SIGINT", () => void close("SIGINT"));
  process.on("SIGTERM", () => void close("SIGTERM"));

  if (usesStdio) {
    process.stdin.on("close", () => void close("stdin closed"));
  }
}
