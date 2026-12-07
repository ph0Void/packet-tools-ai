"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.telnetModule = void 0;
exports.closeTelnetSessions = closeTelnetSessions;
const zod_1 = require("zod");
const ToolRegistry_1 = require("../../core/ToolRegistry.js");
const adapters_1 = require("../../transports/adapters.js");
const commandEngine_1 = require("../../transports/commandEngine.js");
const ConnectionStore_1 = require("../../connections/ConnectionStore.js");
const errors_1 = require("../../core/errors.js");
const sessions = new Map();
async function resolveTelnetTarget(input) {
    let profile = null;
    if (input.connectionId?.trim()) {
        profile = await (0, ConnectionStore_1.resolveConnection)(input.connectionId, "TELNET");
    }
    else if (!input.host?.trim()) {
        profile = await (0, ConnectionStore_1.findDefaultConnection)("TELNET");
    }
    const host = input.host?.trim() || profile?.host || "";
    if (!host) {
        throw (0, errors_1.configurationError)("The Telnet connection needs a host: pass 'host' or a saved connectionId.", "Call connections_list (protocol=TELNET) to see the saved connections, or pass host explicitly.");
    }
    return {
        host,
        port: input.port ?? profile?.port ?? 23,
        username: input.username?.trim() || profile?.username || undefined,
        password: input.password !== undefined ? input.password : profile?.password ?? undefined,
        enablePassword: profile?.enablePassword ?? undefined,
        typeDevice: profile?.typeDevice,
        connectionName: profile?.name,
    };
}
function sessionKey(host, port) {
    return `${host}:${port}`;
}
async function getSession(host, port, credentials) {
    const key = sessionKey(host, port);
    const existing = sessions.get(key);
    if (existing?.isConnected())
        return existing;
    const transport = (0, adapters_1.createTransport)({
        protocol: "TELNET",
        host,
        port,
        username: credentials.username,
        password: credentials.password,
    });
    await transport.connect();
    sessions.set(key, transport);
    return transport;
}
async function closeTelnetSessions() {
    for (const transport of sessions.values()) {
        await transport.disconnect().catch(() => undefined);
    }
    sessions.clear();
}
const credentialsSchema = {
    connectionId: zod_1.z
        .string()
        .optional()
        .describe("Id of a saved Telnet connection; omit it to use the default Telnet profile or an explicit host"),
    host: zod_1.z
        .string()
        .optional()
        .describe("Device IP or hostname (omit it to use the saved connection)"),
    port: zod_1.z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Telnet port (default 23 or the saved one)"),
    username: zod_1.z
        .string()
        .optional()
        .describe("User, if the device requires one"),
    password: zod_1.z
        .string()
        .optional()
        .describe("Password, if the device requires one"),
};
const tools = [
    (0, ToolRegistry_1.defineTool)({
        name: "telnet_detect_vendor",
        description: "Connects to a device over Telnet, reads its prompt and determines the VENDOR (Cisco IOS, Huawei VRP, MikroTik, ArubaOS, JunOS or generic). " +
            "Use it before configuring a device whose brand you do not know, so the commands are sent with the correct syntax. " +
            "It can use a connection saved with connections_save: pass connectionId or omit host to use the default Telnet profile.",
        inputSchema: credentialsSchema,
        handler: async ({ connectionId, host, port, username, password }) => {
            const target = await resolveTelnetTarget({ connectionId, host, port, username, password });
            const transport = await getSession(target.host, target.port, {
                username: target.username,
                password: target.password,
            });
            const result = await (0, commandEngine_1.runCommands)(transport, [], { typeDevice: target.typeDevice }, { skipPreamble: true, enablePassword: target.enablePassword });
            return {
                success: true,
                host: target.host,
                port: target.port,
                connection: target.connectionName,
                vendor: result.vendorId,
                vendorLabel: result.vendorLabel,
                prompt: result.prompt,
                reliable: result.vendorId !== "conservative",
                note: (0, commandEngine_1.conservativeVendorNote)(result),
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "telnet_send_commands",
        description: "Sends commands over Telnet and returns the output of each one. " +
            "Detects the vendor, applies the preamble to disable pagination and discards the commands that would close the session. " +
            "The device must have Telnet enabled: if not, use the ssh_ domain. " +
            "It can use a connection saved with connections_save: pass connectionId or omit host to use the default Telnet profile.",
        inputSchema: {
            ...credentialsSchema,
            commands: zod_1.z
                .array(zod_1.z.string())
                .min(1)
                .describe("Commands to send, in order"),
            idleMs: zod_1.z
                .number()
                .int()
                .positive()
                .optional()
                .describe("Silence to consider the output finished (default 700 ms)"),
            maxMs: zod_1.z
                .number()
                .int()
                .positive()
                .optional()
                .describe("Maximum wait per command (default 20000 ms)"),
        },
        handler: async ({ connectionId, host, commands, port, username, password, idleMs, maxMs, }) => {
            const target = await resolveTelnetTarget({ connectionId, host, port, username, password });
            const transport = await getSession(target.host, target.port, {
                username: target.username,
                password: target.password,
            });
            const result = await (0, commandEngine_1.runCommands)(transport, commands, { typeDevice: target.typeDevice }, { idleMs, maxMs, enablePassword: target.enablePassword });
            return {
                success: true,
                host: target.host,
                port: target.port,
                connection: target.connectionName,
                vendor: result.vendorId,
                vendorLabel: result.vendorLabel,
                prompt: result.prompt,
                durationMs: result.durationMs,
                output: result.output,
                note: (0, commandEngine_1.conservativeVendorNote)(result),
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "telnet_disconnect",
        description: "Closes the Telnet session with a device to free it. " +
            "It accepts the same connectionId as the other Telnet tools.",
        inputSchema: {
            connectionId: credentialsSchema.connectionId,
            host: credentialsSchema.host,
            port: credentialsSchema.port,
        },
        handler: async ({ connectionId, host, port }) => {
            const target = await resolveTelnetTarget({ connectionId, host, port });
            const key = sessionKey(target.host, target.port);
            const transport = sessions.get(key);
            if (!transport) {
                return {
                    success: true,
                    closed: false,
                    message: `No open session with ${target.host}:${target.port}.`,
                };
            }
            await transport.disconnect();
            sessions.delete(key);
            return {
                success: true,
                closed: true,
                message: `Session with ${target.host}:${target.port} closed.`,
            };
        },
    }),
];
exports.telnetModule = {
    id: "telnet",
    prefix: "telnet_",
    description: "Telnet sessions against real devices: detect the vendor and send configuration commands with the correct syntax.",
    tools,
};
//# sourceMappingURL=index.js.map