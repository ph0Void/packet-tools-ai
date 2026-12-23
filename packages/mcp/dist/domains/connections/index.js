"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectionsModule = void 0;
const node_http_1 = __importDefault(require("node:http"));
const node_https_1 = __importDefault(require("node:https"));
const zod_1 = require("zod");
const ToolRegistry_1 = require("../../core/ToolRegistry.js");
const errors_1 = require("../../core/errors.js");
const ContainerlabClient_1 = require("../containerlab/ContainerlabClient.js");
const ConnectionStore_1 = require("../../connections/ConnectionStore.js");
const PacketTracerSettings_1 = require("../../connections/PacketTracerSettings.js");
const Gns3McpClient_1 = require("../gns3/Gns3McpClient.js");
const PacketTracerBridgeServer_1 = require("../packetTracer/PacketTracerBridgeServer.js");
const PrismaClient_1 = require("../../prisma/lib/PrismaClient.js");
const adapters_1 = require("../../transports/adapters.js");
const protocolSchema = zod_1.z.enum(ConnectionStore_1.CONNECTION_PROTOCOLS);
const deviceTypeSchema = zod_1.z.enum(ConnectionStore_1.CONNECTION_DEVICE_TYPES);
const tools = [
    (0, ToolRegistry_1.defineTool)({
        name: "connections_catalog",
        description: "Shows the connection protocols and device types the MCP accepts, plus the current default connection for each protocol and the Packet Tracer bridge settings. " +
            "Use it before creating a connection to know the valid values.",
        inputSchema: {},
        handler: async () => {
            const connections = await (0, ConnectionStore_1.listConnections)();
            const packetTracer = await (0, PacketTracerSettings_1.describePacketTracerSettings)();
            return {
                success: true,
                protocols: ConnectionStore_1.CONNECTION_PROTOCOLS,
                deviceTypes: ConnectionStore_1.CONNECTION_DEVICE_TYPES,
                defaults: connections
                    .filter((connection) => connection.isDefault)
                    .map((connection) => ({
                    id: connection.id,
                    name: connection.name,
                    protocol: connection.protocol,
                    typeDevice: connection.typeDevice,
                    containerlabMode: connection.containerlabMode,
                    wslDistro: connection.wslDistro,
                    containerlabBin: connection.containerlabBin,
                    dockerBin: connection.dockerBin,
                    labsRoot: connection.labsRoot,
                })),
                total: connections.length,
                packetTracer,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_list",
        description: "Lists the connections saved in the MCP (GNS3, EVE-NG, PNetLab, Containerlab, SSH, Telnet, serial), with their host, port, serial parameters, Containerlab runtime settings (mode, WSL distro, binaries, labs root), status and whether they have a stored password/key. " +
            "Secrets are never returned: only hasPassword/hasPrivateKey/hasEnablePassword.",
        inputSchema: {
            protocol: protocolSchema.optional().describe("Filter by protocol"),
            typeDevice: deviceTypeSchema.optional().describe("Filter by device vendor/type"),
        },
        handler: async ({ protocol, typeDevice }) => {
            const connections = await (0, ConnectionStore_1.listConnections)({ protocol, typeDevice });
            return {
                success: true,
                total: connections.length,
                connections,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_get",
        description: "Returns one saved connection by id or by name (without secrets). " +
            "Use it to confirm the host/port/user before operating on a device.",
        inputSchema: {
            reference: zod_1.z.string().describe("Connection id or exact name"),
        },
        handler: async ({ reference }) => {
            const row = await (0, ConnectionStore_1.getConnectionByReference)(reference);
            if (!row) {
                throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection '${reference}'.`, {
                    suggestion: "Call connections_list to see the saved ids and names.",
                });
            }
            return { success: true, connection: (0, ConnectionStore_1.describeConnection)(row) };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_save",
        description: "Creates or updates a saved connection (idempotent by name). " +
            "Lab platforms use protocol=SIMULATION and typeDevice GNS3, EVE_NG, PNETLAB or CONTAINERLAB; SSH/Telnet need host and may store username/password/privateKey/enablePassword; serial needs serialPort and optional baudrate. " +
            "EVE-NG/PNetLab store the web URL in host, the API login in username/password and insecureTls for self-signed certificates; Containerlab stores its whole runtime in the MCP database: host/user for SSH, or containerlabMode (auto/local/wsl) plus wslDistro, containerlabBin, dockerBin and labsRoot for the MCP machine. " +
            "The first connection of each protocol becomes the default automatically. Packet Tracer uses connections_packet_tracer_configure.",
        inputSchema: {
            id: zod_1.z.string().optional().describe("Id of an existing connection to update; omit to create/update by name"),
            name: zod_1.z.string().min(1).max(200).describe("Short unique name, for example 'core-switch', 'gns3-lab' or 'containerlab-wsl'"),
            protocol: protocolSchema.optional().describe("SIMULATION (GNS3/EVE-NG/PNetLab/Containerlab), SSH, TELNET or SERIAL; required for a new profile"),
            typeDevice: deviceTypeSchema.optional().describe("Vendor/type; defaults to GNS3 for SIMULATION and GENERIC otherwise"),
            host: zod_1.z.string().max(300).nullable().optional().describe("IP, hostname or URL (GNS3/EVE-NG/PNetLab accept http(s)://host:port). In CONTAINERLAB it selects SSH mode"),
            port: zod_1.z.number().int().min(1).max(65535).nullable().optional().describe("TCP/API port (SSH 22, Telnet 23, GNS3 3080 by default)"),
            insecureTls: zod_1.z
                .boolean()
                .optional()
                .describe("Accept self-signed TLS certificates (EVE-NG/PNetLab over HTTPS)"),
            defaultTarget: zod_1.z
                .string()
                .max(300)
                .nullable()
                .optional()
                .describe("Default lab/project/topology for this platform (for example the EVE-NG .unl path or the containerlab topology file)"),
            containerlabMode: zod_1.z
                .enum(["auto", "local", "wsl", "ssh"])
                .nullable()
                .optional()
                .describe("CONTAINERLAB only: where the CLI runs. auto = WSL2 on Windows and local elsewhere; ssh needs host; wsl uses wslDistro. Omit to fall back to MCP_CONTAINERLAB_MODE"),
            wslDistro: zod_1.z
                .string()
                .max(200)
                .nullable()
                .optional()
                .describe("CONTAINERLAB only: WSL2 distribution with containerlab and Docker (empty = auto-detect). Overrides MCP_CONTAINERLAB_WSL_DISTRO"),
            containerlabBin: zod_1.z
                .string()
                .max(300)
                .nullable()
                .optional()
                .describe("CONTAINERLAB only: path or name of the containerlab binary (default containerlab). Overrides MCP_CONTAINERLAB_BIN"),
            dockerBin: zod_1.z
                .string()
                .max(300)
                .nullable()
                .optional()
                .describe("CONTAINERLAB only: path or name of the docker binary (default docker). Overrides MCP_CONTAINERLAB_DOCKER_BIN"),
            labsRoot: zod_1.z
                .string()
                .max(300)
                .nullable()
                .optional()
                .describe("CONTAINERLAB only: folder for *.clab.yml topologies; wins over defaultTarget. Overrides MCP_CONTAINERLAB_LABS_DIR"),
            serialPort: zod_1.z.string().max(100).nullable().optional().describe("Serial port, for example COM3 or /dev/ttyUSB0"),
            serialBaudrate: zod_1.z.number().int().min(300).max(1_000_000).nullable().optional().describe("Serial baud rate (default 9600)"),
            username: zod_1.z.string().max(200).nullable().optional().describe("Login user for SSH/Telnet"),
            password: zod_1.z.string().nullable().optional().describe("Login password; omit to keep the stored one, null/empty to clear"),
            privateKey: zod_1.z.string().nullable().optional().describe("SSH private key in PEM text; omit to keep, null/empty to clear"),
            enablePassword: zod_1.z.string().nullable().optional().describe("Privileged-mode (enable) password; omit to keep, null/empty to clear"),
            isDefault: zod_1.z.boolean().optional().describe("Marks it as the default connection for its protocol"),
        },
        handler: async (input) => {
            const connection = await (0, ConnectionStore_1.saveConnection)(input);
            return {
                success: true,
                connection,
                message: connection.isDefault
                    ? `Connection '${connection.name}' saved and marked as the default for ${connection.protocol}.`
                    : `Connection '${connection.name}' saved.`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_set_default",
        description: "Marks a saved connection as the default for its protocol. The tools that use connectionId can then omit it.",
        inputSchema: {
            id: zod_1.z.string().describe("Id of the saved connection"),
        },
        handler: async ({ id }) => {
            const connection = await (0, ConnectionStore_1.setDefaultConnection)(id);
            return { success: true, connection };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_delete",
        description: "Deletes a saved connection and its cached vendor. If it was the default, the most recent remaining connection of the same protocol is promoted. " +
            "This does not disconnect any live session; use the *_disconnect tools for that.",
        inputSchema: {
            id: zod_1.z.string().describe("Id of the saved connection"),
        },
        handler: async ({ id }) => {
            const result = await (0, ConnectionStore_1.deleteConnection)(id);
            return {
                success: true,
                ...result,
                message: `Connection '${result.name}' deleted.` +
                    (result.promotedDefault
                        ? ` '${result.promotedDefault}' is now the default for its protocol.`
                        : ""),
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_test",
        description: "Tests a saved connection without changing any device configuration: opens and closes an SSH/Telnet session, checks that the serial port exists, asks GNS3 for its version, " +
            "queries the EVE-NG/PNetLab /api/status endpoint (HTTP or HTTPS, honoring insecureTls; 401/403 counts as API present because it may need login) or checks the real Containerlab environment " +
            "(the CLI and Docker of the profile: SSH when it has host, otherwise the local or WSL2 mode with the profile distro/binaries/labs folder, ignoring system distros such as docker-desktop). " +
            "The result is stored in the connection status (ONLINE/UNREACHABLE).",
        inputSchema: {
            id: zod_1.z.string().describe("Id of the saved connection"),
        },
        handler: async ({ id }) => {
            const row = await (0, ConnectionStore_1.getConnectionById)(id);
            if (!row) {
                throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection with id '${id}'.`, {
                    suggestion: "Call connections_list to see the saved ids.",
                });
            }
            try {
                if (row.protocol === "SIMULATION") {
                    if (row.typeDevice === "GNS3") {
                        const client = await (0, Gns3McpClient_1.createGns3Client)(row.id);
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
                        const status = await (0, ContainerlabClient_1.getContainerlabStatus)(row.id);
                        await prismaStatus(row.id, status.available ? "ONLINE" : "UNREACHABLE");
                        return {
                            success: status.available,
                            protocol: row.protocol,
                            platform: row.typeDevice,
                            mode: status.mode,
                            host: row.host,
                            port: row.host ? row.port ?? 22 : null,
                            wslDistro: status.wslDistro,
                            containerlabBin: row.containerlabBin,
                            dockerBin: row.dockerBin,
                            containerlabVersion: status.containerlabVersion,
                            dockerVersion: status.dockerVersion,
                            labsDir: status.labsDir,
                            requirements: status.requirements,
                            ...(!status.available
                                ? {
                                    error: status.requirements.join(" ") ||
                                        "Containerlab is not available in the local/WSL environment.",
                                }
                                : {}),
                        };
                    }
                    if (row.typeDevice === "PACKET_TRACER") {
                        const bridge = (0, PacketTracerBridgeServer_1.getBridgeState)();
                        await prismaStatus(row.id, bridge.active ? "ONLINE" : "UNREACHABLE");
                        return {
                            success: bridge.active,
                            protocol: row.protocol,
                            platform: row.typeDevice,
                            bridge,
                        };
                    }
                    throw new errors_1.McpToolError("VALIDATION", `Unsupported lab platform '${row.typeDevice}'.`, {
                        suggestion: "Use GNS3, EVE_NG, PNETLAB or CONTAINERLAB for simulation connections.",
                    });
                }
                if (row.protocol === "SERIAL") {
                    const ports = await (0, adapters_1.listSerialPorts)();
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
                const transport = (0, adapters_1.createTransport)({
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
                }
                finally {
                    await transport.disconnect().catch(() => undefined);
                }
            }
            catch (error) {
                await prismaStatus(row.id, "UNREACHABLE");
                return {
                    success: false,
                    protocol: row.protocol,
                    error: error instanceof Error ? error.message : String(error),
                };
            }
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_packet_tracer_status",
        description: "Shows the Packet Tracer bridge state, the actual bridge URL, the bound port and the saved bridge settings " +
            "(host, preferred port, enabled, whether a secret is set). The configured port is preferred: if it is busy the MCP " +
            "automatically uses the next free port and reports it in bridge.url and appliedConfig.boundPort. " +
            "Use it to know whether the MCP must be restarted after a configuration change.",
        inputSchema: {},
        handler: async () => {
            const settings = await (0, PacketTracerSettings_1.describePacketTracerSettings)();
            const bridge = (0, PacketTracerBridgeServer_1.getBridgeState)();
            const appliedConfig = (0, PacketTracerBridgeServer_1.getAppliedBridgeConfig)();
            const secretHash = await (0, PacketTracerSettings_1.packetTracerSecretHash)();
            const applied = appliedConfig !== null &&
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
                        boundPort: appliedConfig.boundPort,
                    }
                    : null,
                restartRequired: !applied,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "connections_packet_tracer_configure",
        description: "Saves the Packet Tracer bridge host, preferred port, enabled flag and/or extension secret in the MCP database. " +
            "The configured port is preferred: if it is busy at startup the MCP automatically uses the next free port " +
            "(skipping its own HTTP port). The bridge reads the settings when the MCP starts: restart the MCP server after saving. " +
            "Explicit MCP_BRIDGE_HOST/PORT/ENABLED/PT_EXTENSION_SECRET environment variables still win over the database.",
        inputSchema: {
            host: zod_1.z.string().max(200).nullable().optional().describe("Bridge host (default 127.0.0.1)"),
            port: zod_1.z
                .number()
                .int()
                .min(1)
                .max(65535)
                .nullable()
                .optional()
                .describe("Preferred bridge port (default 7532); if busy the MCP uses the next free port"),
            enabled: zod_1.z.boolean().nullable().optional().describe("Whether the bridge starts with the MCP"),
            extensionSecret: zod_1.z
                .string()
                .nullable()
                .optional()
                .describe("Shared secret with the Packet Tracer extension; null/empty clears it"),
        },
        handler: async (input) => {
            await (0, PacketTracerSettings_1.savePacketTracerSettings)(input);
            const settings = await (0, PacketTracerSettings_1.describePacketTracerSettings)();
            return {
                success: true,
                restartRequired: true,
                settings,
                message: "Packet Tracer bridge settings saved. Restart the MCP server so the bridge starts with them" +
                    (settings.envOverrides.length > 0
                        ? ` (note: environment overrides active for: ${settings.envOverrides.join(", ")}).`
                        : "."),
            };
        },
    }),
];
function parseLabUrl(host, port) {
    const raw = (host ?? "").trim();
    if (!raw) {
        throw new errors_1.McpToolError("VALIDATION", "The lab connection has no host URL.", {
            suggestion: "Save the EVE-NG/PNetLab connection with host=https://IP or host=http://IP.",
        });
    }
    let url;
    try {
        url = new URL(raw.includes("://") ? raw : `http://${raw}`);
    }
    catch {
        throw (0, errors_1.validationError)(`The lab URL '${raw}' is not valid.`, "Use host=https://IP, host=http://hostname:port or host=IP (http is assumed).");
    }
    const protocol = url.protocol === "https:" ? "https:" : "http:";
    const effectivePort = port ?? (url.port ? Number(url.port) : protocol === "https:" ? 443 : 80);
    return {
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        displayHost: url.hostname,
        port: effectivePort,
        protocol,
        basePath: url.pathname.replace(/\/+$/, ""),
    };
}
function probeLabApi(target, insecureTls) {
    const startedAt = Date.now();
    const path = `${target.basePath}/api/status`;
    return new Promise((resolve) => {
        const onResponse = (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
                if (body.length < 8192)
                    body += chunk;
            });
            res.on("end", () => {
                const status = res.statusCode ?? 0;
                const authRequired = status === 401 || status === 403;
                const bodyLooksApi = /"(status|ok)"|^ok\b/i.test(body.trim());
                const apiDetected = authRequired || (status >= 200 && status < 500 && bodyLooksApi);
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
        const request = target.protocol === "https:"
            ? node_https_1.default.request({ ...options, rejectUnauthorized: !insecureTls }, onResponse)
            : node_http_1.default.request(options, onResponse);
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
async function prismaStatus(id, status) {
    await PrismaClient_1.prismaClient.deviceProviderMcp
        .update({ where: { id }, data: { status } })
        .catch(() => undefined);
}
exports.connectionsModule = {
    id: "connections",
    prefix: "connections_",
    description: "Saved connections for GNS3, Packet Tracer, SSH, Telnet and serial: list, create, update, delete, choose the default and test them without repeating host/port/credentials in every call.",
    tools,
};
//# sourceMappingURL=index.js.map