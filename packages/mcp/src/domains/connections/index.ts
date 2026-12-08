import http from "node:http";
import https from "node:https";
import net from "node:net";
import { z } from "zod";
import type { DomainModule, AnyToolDefinition } from "@/core/ToolRegistry";
import { defineTool } from "@/core/ToolRegistry";
import { McpToolError, validationError } from "@/core/errors";
import { getContainerlabStatus } from "@/domains/containerlab/ContainerlabClient";
import {
  CONNECTION_DEVICE_TYPES,
  CONNECTION_PROTOCOLS,
  deleteConnection,
  describeConnection,
  getConnectionById,
  getConnectionByReference,
  listConnections,
  saveConnection,
  setDefaultConnection,
} from "@/connections/ConnectionStore";
import {
  describePacketTracerSettings,
  packetTracerSecretHash,
  savePacketTracerSettings,
} from "@/connections/PacketTracerSettings";
import { createGns3Client } from "@/domains/gns3/Gns3McpClient";
import {
  getAppliedBridgeConfig,
  getBridgeState,
} from "@/domains/packetTracer/PacketTracerBridgeServer";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { createTransport, listSerialPorts } from "@/transports/adapters";


const protocolSchema = z.enum(CONNECTION_PROTOCOLS);
const deviceTypeSchema = z.enum(CONNECTION_DEVICE_TYPES);


const tools: AnyToolDefinition[] = [
  defineTool({
    name: "connections_catalog",
    description:
      "Shows the connection protocols and device types the MCP accepts, plus the current default connection for each protocol and the Packet Tracer bridge settings. " +
      "Use it before creating a connection to know the valid values.",
    inputSchema: {},
    handler: async () => {
      const connections = await listConnections();
      const packetTracer = await describePacketTracerSettings();
      return {
        success: true,
        protocols: CONNECTION_PROTOCOLS,
        deviceTypes: CONNECTION_DEVICE_TYPES,
        defaults: connections
          .filter((connection) => connection.isDefault)
          .map((connection) => ({
            id: connection.id,
            name: connection.name,
            protocol: connection.protocol,
            typeDevice: connection.typeDevice,
          })),
        total: connections.length,
        packetTracer,
      };
    },
  }),
  defineTool({
    name: "connections_list",
    description:
      "Lists the connections saved in the MCP (GNS3, SSH, Telnet, serial), with their host, port, serial parameters, status and whether they have a stored password/key. " +
      "Secrets are never returned: only hasPassword/hasPrivateKey/hasEnablePassword.",
    inputSchema: {
      protocol: protocolSchema.optional().describe("Filter by protocol"),
      typeDevice: deviceTypeSchema.optional().describe("Filter by device vendor/type"),
    },
    handler: async ({ protocol, typeDevice }) => {
      const connections = await listConnections({ protocol, typeDevice });
      return {
        success: true,
        total: connections.length,
        connections,
      };
    },
  }),
  defineTool({
    name: "connections_get",
    description:
      "Returns one saved connection by id or by name (without secrets). " +
      "Use it to confirm the host/port/user before operating on a device.",
    inputSchema: {
      reference: z.string().describe("Connection id or exact name"),
    },
    handler: async ({ reference }) => {
      const row = await getConnectionByReference(reference);
      if (!row) {
        throw new McpToolError("NOT_FOUND", `There is no saved connection '${reference}'.`, {
          suggestion: "Call connections_list to see the saved ids and names.",
        });
      }
      return { success: true, connection: describeConnection(row) };
    },
  }),
  defineTool({
    name: "connections_save",
    description:
      "Creates or updates a saved connection (idempotent by name). " +
      "Lab platforms use protocol=SIMULATION and typeDevice GNS3, EVE_NG, PNETLAB or CONTAINERLAB; SSH/Telnet need host and may store username/password/privateKey/enablePassword; serial needs serialPort and optional baudrate. " +
      "EVE-NG/PNetLab store the web URL in host, the API login in username/password and insecureTls for self-signed certificates; Containerlab stores the host/user used to reach the CLI (host empty = the local/WSL2 environment of the MCP). " +
      "The first connection of each protocol becomes the default automatically. Packet Tracer uses connections_packet_tracer_configure.",
    inputSchema: {
      id: z.string().optional().describe("Id of an existing connection to update; omit to create/update by name"),
      name: z.string().min(1).max(200).describe("Short unique name, for example 'core-switch' or 'gns3-lab'"),
      protocol: protocolSchema.optional().describe("SIMULATION (GNS3/EVE-NG/PNetLab/Containerlab), SSH, TELNET or SERIAL; required for a new profile"),
      typeDevice: deviceTypeSchema.optional().describe("Vendor/type; defaults to GNS3 for SIMULATION and GENERIC otherwise"),
      host: z.string().max(300).nullable().optional().describe("IP, hostname or URL (GNS3/EVE-NG/PNetLab accept http(s)://host:port)"),
      port: z.number().int().min(1).max(65535).nullable().optional().describe("TCP/API port (SSH 22, Telnet 23, GNS3 3080 by default)"),
      insecureTls: z
        .boolean()
        .optional()
        .describe("Accept self-signed TLS certificates (EVE-NG/PNetLab over HTTPS)"),
      defaultTarget: z
        .string()
        .max(300)
        .nullable()
        .optional()
        .describe("Default lab/project/topology for this platform (for example the EVE-NG .unl path or the containerlab topology file)"),
      serialPort: z.string().max(100).nullable().optional().describe("Serial port, for example COM3 or /dev/ttyUSB0"),
      serialBaudrate: z.number().int().min(300).max(1_000_000).nullable().optional().describe("Serial baud rate (default 9600)"),
      username: z.string().max(200).nullable().optional().describe("Login user for SSH/Telnet"),
      password: z.string().nullable().optional().describe("Login password; omit to keep the stored one, null/empty to clear"),
      privateKey: z.string().nullable().optional().describe("SSH private key in PEM text; omit to keep, null/empty to clear"),
      enablePassword: z.string().nullable().optional().describe("Privileged-mode (enable) password; omit to keep, null/empty to clear"),
      isDefault: z.boolean().optional().describe("Marks it as the default connection for its protocol"),
    },
    handler: async (input) => {
      const connection = await saveConnection(input);
      return {
        success: true,
        connection,
        message: connection.isDefault
          ? `Connection '${connection.name}' saved and marked as the default for ${connection.protocol}.`
          : `Connection '${connection.name}' saved.`,
      };
    },
  }),
  defineTool({
    name: "connections_set_default",
    description:
      "Marks a saved connection as the default for its protocol. The tools that use connectionId can then omit it.",
    inputSchema: {
      id: z.string().describe("Id of the saved connection"),
    },
    handler: async ({ id }) => {
      const connection = await setDefaultConnection(id);
      return { success: true, connection };
    },
  }),
  defineTool({
    name: "connections_delete",
    description:
      "Deletes a saved connection and its cached vendor. If it was the default, the most recent remaining connection of the same protocol is promoted. " +
      "This does not disconnect any live session; use the *_disconnect tools for that.",
    inputSchema: {
      id: z.string().describe("Id of the saved connection"),
    },
    handler: async ({ id }) => {
      const result = await deleteConnection(id);
      return {
        success: true,
        ...result,
        message:
          `Connection '${result.name}' deleted.` +
          (result.promotedDefault
            ? ` '${result.promotedDefault}' is now the default for its protocol.`
            : ""),
      };
    },
  }),
  defineTool({
    name: "connections_test",
    description:
      "Tests a saved connection without changing any device configuration: opens and closes an SSH/Telnet session, checks that the serial port exists, asks GNS3 for its version, " +
      "queries the EVE-NG/PNetLab /api/status endpoint (HTTP or HTTPS, honoring insecureTls; 401/403 counts as API present because it may need login) or checks the real Containerlab environment " +
      "(SSH port when the profile has host, otherwise the Docker and Containerlab CLI of the local or WSL2 environment, ignoring system distros such as docker-desktop). " +
      "The result is stored in the connection status (ONLINE/UNREACHABLE).",
    inputSchema: {
      id: z.string().describe("Id of the saved connection"),
    },
    handler: async ({ id }) => {
      const row = await getConnectionById(id);
      if (!row) {
        throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${id}'.`, {
          suggestion: "Call connections_list to see the saved ids.",
        });
      }

      try {
        if (row.protocol === "SIMULATION") {
          if (row.typeDevice === "GNS3") {
            const client = await createGns3Client(row.id);
            const version = await client.get("/version");
            await prismaStatus(row.id, "ONLINE");
            return { success: true, protocol: row.protocol, platform: row.typeDevice, url: client.url, version };
          }

          if (row.typeDevice === "EVE_NG" || row.typeDevice === "PNETLAB") {
            const target = parseLabUrl(row.host, row.port);
            const probe = await probeLabApi(target, row.insecureTls);
            await prismaStatus(row.id, probe.apiDetected ? "ONLINE" : "UNREACHABLE");
            return {
              success: probe.apiDetected,
              protocol: row.protocol,
              platform: row.typeDevice,
              url: row.host,
              host: target.displayHost,
              port: target.port,
              statusCode: probe.statusCode,
              authRequired: probe.authRequired ?? false,
              apiDetected: probe.apiDetected,
              latencyMs: probe.latencyMs,
              ...(probe.error ? { error: probe.error } : {}),
            };
          }

          if (row.typeDevice === "CONTAINERLAB") {
            if (row.host) {
              const target = parseLabTarget(row.host, row.port ?? 22);
              const probe = await tcpProbe(target.host, target.port);
              await prismaStatus(row.id, probe.ok ? "ONLINE" : "UNREACHABLE");
              return {
                success: probe.ok,
                protocol: row.protocol,
                platform: row.typeDevice,
                mode: "remote",
                host: target.host,
                port: target.port,
                latencyMs: probe.latencyMs,
                ...(probe.error ? { error: probe.error } : {}),
              };
            }

            const status = await getContainerlabStatus(row.id);
            await prismaStatus(row.id, status.available ? "ONLINE" : "UNREACHABLE");
            return {
              success: status.available,
              protocol: row.protocol,
              platform: row.typeDevice,
              mode: status.mode,
              wslDistro: status.wslDistro,
              containerlabVersion: status.containerlabVersion,
              dockerVersion: status.dockerVersion,
              labsDir: status.labsDir,
              requirements: status.requirements,
              ...(!status.available
                ? {
                    error:
                      status.requirements.join(" ") ||
                      "Containerlab is not available in the local/WSL environment.",
                  }
                : {}),
            };
          }

          if (row.typeDevice === "PACKET_TRACER") {
            const bridge = getBridgeState();
            await prismaStatus(row.id, bridge.active ? "ONLINE" : "UNREACHABLE");
            return {
              success: bridge.active,
              protocol: row.protocol,
              platform: row.typeDevice,
              bridge,
            };
          }

          throw new McpToolError("VALIDATION", `Unsupported lab platform '${row.typeDevice}'.`, {
            suggestion: "Use GNS3, EVE_NG, PNETLAB or CONTAINERLAB for simulation connections.",
          });
        }

        if (row.protocol === "SERIAL") {
          const ports = await listSerialPorts();
          const wanted = (row.serialPort ?? "").toLowerCase();
          const found = ports.some((port) => port.path.toLowerCase() === wanted);
          await prismaStatus(row.id, found ? "ONLINE" : "UNREACHABLE");
          return {
            success: found,
            protocol: row.protocol,
            serialPort: row.serialPort,
            available: found,
            ports: ports.map((port) => port.path),
            message: found
              ? `Serial port ${row.serialPort} is available.`
              : `Serial port ${row.serialPort} is not present on this machine.`,
          };
        }

        const transport = createTransport({
          protocol: row.protocol,
          host: row.host,
          port: row.port,
          username: row.username,
          password: row.password,
          privateKey: row.privateKey,
          typeDevice: row.typeDevice,
        });

        const startedAt = Date.now();
        try {
          await transport.connect();
          await prismaStatus(row.id, "ONLINE");
          return {
            success: true,
            protocol: row.protocol,
            host: row.host,
            port: row.port,
            latencyMs: Date.now() - startedAt,
          };
        } finally {
          await transport.disconnect().catch(() => undefined);
        }
      } catch (error) {
        await prismaStatus(row.id, "UNREACHABLE");
        return {
          success: false,
          protocol: row.protocol,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  }),
  defineTool({
    name: "connections_packet_tracer_status",
    description:
      "Shows the Packet Tracer bridge state and the saved bridge settings (host, port, enabled, whether a secret is set). " +
      "Use it to know whether the MCP must be restarted after a configuration change.",
    inputSchema: {},
    handler: async () => {
      const settings = await describePacketTracerSettings();
      const bridge = getBridgeState();
      const appliedConfig = getAppliedBridgeConfig();
      const secretHash = await packetTracerSecretHash();

      const applied =
        appliedConfig !== null &&
        appliedConfig.enabled === settings.effective.enabled &&
        appliedConfig.host === settings.effective.host &&
        appliedConfig.port === settings.effective.port &&
        appliedConfig.secretHash === secretHash &&
        (!settings.effective.enabled || bridge.active);

      return {
        success: true,
        bridge,
        settings,
        applied,
        appliedConfig: appliedConfig
          ? {
              enabled: appliedConfig.enabled,
              host: appliedConfig.host,
              port: appliedConfig.port,
            }
          : null,
        restartRequired: !applied,
      };
    },
  }),
  defineTool({
    name: "connections_packet_tracer_configure",
    description:
      "Saves the Packet Tracer bridge host, port, enabled flag and/or extension secret in the MCP database. " +
      "The bridge reads them when the MCP starts: restart the MCP server after saving. " +
      "Explicit MCP_BRIDGE_HOST/PORT/ENABLED/PT_EXTENSION_SECRET environment variables still win over the database.",
    inputSchema: {
      host: z.string().max(200).nullable().optional().describe("Bridge host (default 127.0.0.1)"),
      port: z.number().int().min(1).max(65535).nullable().optional().describe("Bridge port (default 7532)"),
      enabled: z.boolean().nullable().optional().describe("Whether the bridge starts with the MCP"),
      extensionSecret: z
        .string()
        .nullable()
        .optional()
        .describe("Shared secret with the Packet Tracer extension; null/empty clears it"),
    },
    handler: async (input) => {
      await savePacketTracerSettings(input);
      const settings = await describePacketTracerSettings();
      return {
        success: true,
        restartRequired: true,
        settings,
        message:
          "Packet Tracer bridge settings saved. Restart the MCP server so the bridge starts with them" +
          (settings.envOverrides.length > 0
            ? ` (note: environment overrides active for: ${settings.envOverrides.join(", ")}).`
            : "."),
      };
    },
  }),
];


interface LabHttpTarget {
  hostname: string;
  displayHost: string;
  port: number;
  protocol: "http:" | "https:";
  basePath: string;
}


function parseLabUrl(host: string | null, port: number | null): LabHttpTarget {
  const raw = (host ?? "").trim();
  if (!raw) {
    throw new McpToolError("VALIDATION", "The lab connection has no host URL.", {
      suggestion: "Save the EVE-NG/PNetLab connection with host=https://IP or host=http://IP.",
    });
  }

  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `http://${raw}`);
  } catch {
    throw validationError(
      `The lab URL '${raw}' is not valid.`,
      "Use host=https://IP, host=http://hostname:port or host=IP (http is assumed).",
    );
  }

  const protocol = url.protocol === "https:" ? "https:" : "http:";
  const effectivePort =
    port ?? (url.port ? Number(url.port) : protocol === "https:" ? 443 : 80);

  return {
    hostname: url.hostname.replace(/^\[|\]$/g, ""),
    displayHost: url.hostname,
    port: effectivePort,
    protocol,
    basePath: url.pathname.replace(/\/+$/, ""),
  };
}


function probeLabApi(
  target: LabHttpTarget,
  insecureTls: boolean,
): Promise<{
  apiDetected: boolean;
  statusCode?: number;
  authRequired?: boolean;
  latencyMs: number;
  error?: string;
}> {
  const startedAt = Date.now();
  const path = `${target.basePath}/api/status`;

  return new Promise((resolve) => {
    const onResponse = (res: http.IncomingMessage): void => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (body.length < 8192) body += chunk;
      });
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const authRequired = status === 401 || status === 403;
        const bodyLooksApi = /"(status|ok)"|^ok\b/i.test(body.trim());
        const apiDetected =
          authRequired || (status >= 200 && status < 500 && bodyLooksApi);

        resolve({
          apiDetected,
          statusCode: status,
          authRequired,
          latencyMs: Date.now() - startedAt,
          ...(!apiDetected
            ? { error: `HTTP ${status} from ${path}: the response does not look like the EVE-NG/PNetLab API.` }
            : {}),
        });
      });
    };

    const options = {
      hostname: target.hostname,
      port: target.port,
      path,
      method: "GET",
      timeout: 5000,
      headers: { Accept: "application/json, text/plain" },
    };

    const request =
      target.protocol === "https:"
        ? https.request({ ...options, rejectUnauthorized: !insecureTls }, onResponse)
        : http.request(options, onResponse);

    request.on("timeout", () => {
      request.destroy(new Error(`Timeout connecting to ${target.displayHost}:${target.port}`));
    });
    request.on("error", (error) => {
      resolve({
        apiDetected: false,
        latencyMs: Date.now() - startedAt,
        error: error.message,
      });
    });
    request.end();
  });
}


function parseLabTarget(
  host: string | null,
  port: number | null,
): { host: string; port: number } {
  const raw = (host ?? "").trim();
  const fallbackPort = port ?? 80;
  if (!raw) return { host: "127.0.0.1", port: fallbackPort };

  try {
    const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
    const parsedPort = url.port
      ? Number(url.port)
      : port ?? (url.protocol === "https:" ? 443 : 80);
    return {
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: parsedPort,
    };
  } catch {
    throw validationError(
      `The Containerlab host '${raw}' is not a valid URL.`,
      "Use a hostname or IP (optionally ssh://host:port) for the machine that runs Containerlab.",
    );
  }
}


function tcpProbe(
  host: string,
  port: number,
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;

    const finish = (ok: boolean, error?: string): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        ok,
        latencyMs: Date.now() - startedAt,
        ...(error ? { error } : {}),
      });
    };

    socket.setTimeout(4000);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false, `Timeout connecting to ${host}:${port}`));
    socket.once("error", (error) => finish(false, error.message));
  });
}


async function prismaStatus(id: string, status: string): Promise<void> {
  await prismaClient.deviceProviderMcp
    .update({ where: { id }, data: { status } })
    .catch(() => undefined);
}


export const connectionsModule: DomainModule = {
  id: "connections",
  prefix: "connections_",
  description:
    "Saved connections for GNS3, Packet Tracer, SSH, Telnet and serial: list, create, update, delete, choose the default and test them without repeating host/port/credentials in every call.",
  tools,
};
