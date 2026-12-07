"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadPacketTracerSettings = loadPacketTracerSettings;
exports.packetTracerSecretHash = packetTracerSecretHash;
exports.describePacketTracerSettings = describePacketTracerSettings;
exports.savePacketTracerSettings = savePacketTracerSettings;
const node_crypto_1 = require("node:crypto");
const PrismaClient_1 = require("../prisma/lib/PrismaClient.js");
const EnvConfig_1 = require("../config/EnvConfig.js");
const errors_1 = require("../core/errors.js");
const SETTINGS = {
    host: "packetTracer.bridgeHost",
    port: "packetTracer.bridgePort",
    enabled: "packetTracer.bridgeEnabled",
    secret: "packetTracer.extensionSecret",
};
function envValue(name) {
    const raw = process.env[name];
    if (raw === undefined || raw.trim().length === 0)
        return null;
    return raw.trim();
}
function envBoolean(name) {
    const raw = envValue(name);
    if (raw === null)
        return null;
    return raw.toLowerCase() !== "false";
}
function envPort(name) {
    const raw = Number(envValue(name));
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null;
}
function parseStoredPort(value) {
    const raw = Number(value);
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null;
}
async function readStoredSettings() {
    const rows = await PrismaClient_1.prismaClient.mcpSetting.findMany({
        where: { key: { in: Object.values(SETTINGS) } },
    });
    return new Map(rows.map((row) => [row.key, row.value]));
}
async function loadPacketTracerSettings() {
    const stored = await readStoredSettings();
    const host = envValue("MCP_BRIDGE_HOST") ??
        stored.get(SETTINGS.host) ??
        EnvConfig_1.envConfig.MCP_BRIDGE_HOST;
    const port = envPort("MCP_BRIDGE_PORT") ??
        parseStoredPort(stored.get(SETTINGS.port)) ??
        EnvConfig_1.envConfig.MCP_BRIDGE_PORT;
    const enabled = envBoolean("MCP_BRIDGE_ENABLED") ??
        (stored.get(SETTINGS.enabled) === undefined
            ? EnvConfig_1.envConfig.MCP_BRIDGE_ENABLED
            : stored.get(SETTINGS.enabled) !== "false");
    const extensionSecret = envValue("PT_EXTENSION_SECRET") ??
        stored.get(SETTINGS.secret) ??
        EnvConfig_1.envConfig.PT_EXTENSION_SECRET;
    return { host, port, enabled, extensionSecret };
}
async function packetTracerSecretHash() {
    const settings = await loadPacketTracerSettings();
    return (0, node_crypto_1.createHash)("sha256").update(settings.extensionSecret).digest("hex");
}
async function describePacketTracerSettings() {
    const stored = await readStoredSettings();
    const effective = await loadPacketTracerSettings();
    const envOverrides = [];
    if (envValue("MCP_BRIDGE_HOST"))
        envOverrides.push("host");
    if (envPort("MCP_BRIDGE_PORT"))
        envOverrides.push("port");
    if (envBoolean("MCP_BRIDGE_ENABLED") !== null)
        envOverrides.push("enabled");
    if (envValue("PT_EXTENSION_SECRET") !== null)
        envOverrides.push("extensionSecret");
    return {
        effective: {
            host: effective.host,
            port: effective.port,
            enabled: effective.enabled,
        },
        stored: {
            host: stored.get(SETTINGS.host) ?? null,
            port: parseStoredPort(stored.get(SETTINGS.port)),
            enabled: stored.get(SETTINGS.enabled) === undefined
                ? null
                : stored.get(SETTINGS.enabled) !== "false",
            extensionSecretSet: (stored.get(SETTINGS.secret) ?? "").length > 0,
        },
        envOverrides,
        hasSecret: effective.extensionSecret.length > 0,
    };
}
async function savePacketTracerSettings(input) {
    const updates = [];
    if (input.host !== undefined) {
        const host = (input.host ?? "").trim();
        if (!host) {
            throw (0, errors_1.validationError)("The Packet Tracer bridge host cannot be empty.", "Use 127.0.0.1 for a local Packet Tracer or the IP where the extension will connect.");
        }
        updates.push(upsertSetting(SETTINGS.host, host));
    }
    if (input.port !== undefined) {
        const port = Number(input.port);
        if (!Number.isFinite(port) || port < 1 || port > 65535) {
            throw (0, errors_1.validationError)("The Packet Tracer bridge port must be between 1 and 65535.", "Use the port where the Packet Tracer extension will connect, for example 7532.");
        }
        updates.push(upsertSetting(SETTINGS.port, String(Math.trunc(port))));
    }
    if (input.enabled !== undefined) {
        updates.push(upsertSetting(SETTINGS.enabled, input.enabled ? "true" : "false"));
    }
    if (input.extensionSecret !== undefined) {
        updates.push(upsertSetting(SETTINGS.secret, input.extensionSecret ?? ""));
    }
    if (updates.length === 0) {
        throw (0, errors_1.validationError)("There is nothing to save: pass host, port, enabled or extensionSecret.", "For example: connections_packet_tracer_configure(port=7532, enabled=true).");
    }
    await Promise.all(updates);
}
async function upsertSetting(key, value) {
    return PrismaClient_1.prismaClient.mcpSetting.upsert({
        where: { key },
        create: { key, value },
        update: { value },
    });
}
//# sourceMappingURL=PacketTracerSettings.js.map