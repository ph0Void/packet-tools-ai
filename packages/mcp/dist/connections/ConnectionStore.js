"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.describeConnection = exports.CONTAINERLAB_MODES = exports.CONNECTION_DEVICE_TYPES = exports.CONNECTION_PROTOCOLS = void 0;
exports.toPublicConnection = toPublicConnection;
exports.getConnectionById = getConnectionById;
exports.getConnectionByName = getConnectionByName;
exports.getConnectionByReference = getConnectionByReference;
exports.listConnections = listConnections;
exports.findDefaultConnection = findDefaultConnection;
exports.resolveConnection = resolveConnection;
exports.saveConnection = saveConnection;
exports.setDefaultConnection = setDefaultConnection;
exports.deleteConnection = deleteConnection;
const PrismaClient_1 = require("../prisma/lib/PrismaClient.js");
const enums_1 = require("../prisma/generated/enums.js");
const errors_1 = require("../core/errors.js");
const Logger_1 = require("../utils/Logger.js");
exports.CONNECTION_PROTOCOLS = [
    enums_1.ConnectionProtocolMcp.SIMULATION,
    enums_1.ConnectionProtocolMcp.SSH,
    enums_1.ConnectionProtocolMcp.TELNET,
    enums_1.ConnectionProtocolMcp.SERIAL,
];
exports.CONNECTION_DEVICE_TYPES = [
    enums_1.TypeDeviceMcp.PACKET_TRACER,
    enums_1.TypeDeviceMcp.GNS3,
    enums_1.TypeDeviceMcp.EVE_NG,
    enums_1.TypeDeviceMcp.PNETLAB,
    enums_1.TypeDeviceMcp.CONTAINERLAB,
    enums_1.TypeDeviceMcp.CISCO,
    enums_1.TypeDeviceMcp.HUAWEI,
    enums_1.TypeDeviceMcp.ARUBA,
    enums_1.TypeDeviceMcp.MIKROTIK,
    enums_1.TypeDeviceMcp.JUNOS,
    enums_1.TypeDeviceMcp.FORTIGATE,
    enums_1.TypeDeviceMcp.H3C,
    enums_1.TypeDeviceMcp.PALO_ALTO,
    enums_1.TypeDeviceMcp.ARISTA,
    enums_1.TypeDeviceMcp.VYOS,
    enums_1.TypeDeviceMcp.GENERIC,
];
exports.CONTAINERLAB_MODES = ["auto", "local", "wsl", "ssh"];
const LAB_DEVICE_TYPES = new Set([
    enums_1.TypeDeviceMcp.PACKET_TRACER,
    enums_1.TypeDeviceMcp.GNS3,
    enums_1.TypeDeviceMcp.EVE_NG,
    enums_1.TypeDeviceMcp.PNETLAB,
    enums_1.TypeDeviceMcp.CONTAINERLAB,
]);
exports.describeConnection = toPublicConnection;
function toPublicConnection(row) {
    return {
        id: row.id,
        name: row.name,
        protocol: row.protocol,
        typeDevice: row.typeDevice,
        host: row.host,
        port: row.port,
        insecureTls: row.insecureTls,
        defaultTarget: row.defaultTarget,
        containerlabMode: readContainerlabMode(row.containerlabMode),
        wslDistro: row.wslDistro,
        containerlabBin: row.containerlabBin,
        dockerBin: row.dockerBin,
        labsRoot: row.labsRoot,
        serialPort: row.serialPort,
        serialBaudrate: row.serialBaudrate,
        username: row.username,
        status: row.status,
        isTemporary: row.isTemporary,
        isDefault: row.isDefault,
        hasPassword: Boolean(row.password),
        hasPrivateKey: Boolean(row.privateKey),
        hasEnablePassword: Boolean(row.enablePassword),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}
function cleanText(value) {
    if (value === null || value === undefined)
        return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}
function cleanSecret(value) {
    if (value === null || value === undefined)
        return null;
    return value.length > 0 ? value : null;
}
function normalizeProtocol(value) {
    return exports.CONNECTION_PROTOCOLS.includes(value)
        ? value
        : null;
}
function readContainerlabMode(value) {
    const normalized = (value ?? "").trim().toLowerCase();
    return exports.CONTAINERLAB_MODES.includes(normalized)
        ? normalized
        : null;
}
function parseContainerlabMode(value) {
    const text = cleanText(value);
    if (!text)
        return null;
    const normalized = text.toLowerCase();
    if (!exports.CONTAINERLAB_MODES.includes(normalized)) {
        throw (0, errors_1.validationError)(`The Containerlab mode '${text}' is not valid.`, `Use one of: ${exports.CONTAINERLAB_MODES.join(", ")}.`);
    }
    return normalized;
}
function validateProfile(row) {
    if (row.protocol === enums_1.ConnectionProtocolMcp.SIMULATION) {
        if (!LAB_DEVICE_TYPES.has(row.typeDevice)) {
            throw (0, errors_1.validationError)(`The typeDevice '${row.typeDevice}' is not a supported lab platform.`, `Use one of: ${[...LAB_DEVICE_TYPES].join(", ")}. Packet Tracer uses connections_packet_tracer_configure.`);
        }
        if (row.typeDevice === enums_1.TypeDeviceMcp.CONTAINERLAB) {
            if (row.containerlabMode === "ssh" && !row.host) {
                throw (0, errors_1.validationError)("A CONTAINERLAB profile with containerlabMode=ssh needs 'host' (the machine that runs the Containerlab CLI).", "Pass host=IP/hostname with username and password or privateKey, or use containerlabMode=auto, local or wsl to run on the MCP machine.");
            }
            return;
        }
        if ((row.typeDevice === enums_1.TypeDeviceMcp.EVE_NG ||
            row.typeDevice === enums_1.TypeDeviceMcp.PNETLAB) &&
            !row.host) {
            throw (0, errors_1.validationError)(`An ${row.typeDevice} connection needs 'host' (the web URL of the lab server, for example https://eve.local).`, "Save the connection with host=https://IP or https://hostname and, if needed, username/password for the API login.");
        }
        if ((row.typeDevice === enums_1.TypeDeviceMcp.EVE_NG ||
            row.typeDevice === enums_1.TypeDeviceMcp.PNETLAB) &&
            row.host) {
            try {
                new URL(row.host.includes("://") ? row.host : `http://${row.host}`);
            }
            catch {
                throw (0, errors_1.validationError)(`The ${row.typeDevice} host '${row.host}' is not a valid URL.`, "Use host=https://IP, host=http://hostname:port or host=IP (http is assumed).");
            }
        }
        return;
    }
    if (row.protocol === enums_1.ConnectionProtocolMcp.SERIAL) {
        if (!row.serialPort) {
            throw (0, errors_1.validationError)("A SERIAL connection needs 'serialPort' (for example 'COM3' or '/dev/ttyUSB0').", "Call serial_list_ports to see the available ports and save the connection with one of them.");
        }
        return;
    }
    if (!row.host) {
        throw (0, errors_1.validationError)(`A ${row.protocol} connection needs 'host' (IP or hostname of the device).`, "Pass the device IP/hostname, or save the profile with it and use connectionId in the tools.");
    }
}
async function getConnectionById(id) {
    return (await PrismaClient_1.prismaClient.deviceProviderMcp.findUnique({
        where: { id: id.trim() },
    }));
}
async function getConnectionByName(name) {
    return (await PrismaClient_1.prismaClient.deviceProviderMcp.findFirst({
        where: { name: name.trim() },
        orderBy: { updatedAt: "desc" },
    }));
}
async function getConnectionByReference(reference) {
    const value = reference.trim();
    if (!value)
        return null;
    return (await getConnectionById(value)) ?? getConnectionByName(value);
}
async function listConnections(filters = {}) {
    const rows = (await PrismaClient_1.prismaClient.deviceProviderMcp.findMany({
        where: {
            ...(filters.protocol ? { protocol: filters.protocol } : {}),
            ...(filters.typeDevice ? { typeDevice: filters.typeDevice } : {}),
        },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    }));
    return rows.map(toPublicConnection);
}
async function findDefaultConnection(protocol, typeDevice) {
    const filters = {
        protocol,
        ...(typeDevice ? { typeDevice } : {}),
    };
    return ((await PrismaClient_1.prismaClient.deviceProviderMcp.findFirst({
        where: { ...filters, isDefault: true },
        orderBy: { updatedAt: "desc" },
    })) ??
        (await PrismaClient_1.prismaClient.deviceProviderMcp.findFirst({
            where: filters,
            orderBy: { updatedAt: "desc" },
        })));
}
async function resolveConnection(connectionId, protocol, typeDevice) {
    let row = null;
    if (connectionId?.trim()) {
        row = await getConnectionById(connectionId);
        if (!row) {
            throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection with id '${connectionId}'.`, {
                suggestion: "Call connections_list to see the saved ids.",
            });
        }
        if (row.protocol !== protocol) {
            throw (0, errors_1.validationError)(`The connection '${row.name}' uses protocol ${row.protocol}, not ${protocol}.`, `Use a ${protocol} profile or call connections_list with protocol=${protocol}.`);
        }
        return row;
    }
    row = await findDefaultConnection(protocol, typeDevice);
    if (!row) {
        throw new errors_1.McpToolError("NOT_CONFIGURED", `There is no ${protocol} connection saved in the MCP.`, {
            suggestion: "Save one with connections_save (for example name='core-switch', protocol=SSH, host=..., username=...) " +
                "or pass host/user/password explicitly in this call.",
        });
    }
    return row;
}
function defaultScope(protocol, typeDevice) {
    return protocol === enums_1.ConnectionProtocolMcp.SIMULATION
        ? { protocol, typeDevice }
        : { protocol };
}
async function clearOtherDefaults(client, protocol, typeDevice, keepId) {
    await client.deviceProviderMcp.updateMany({
        where: {
            ...defaultScope(protocol, typeDevice),
            isDefault: true,
            ...(keepId ? { id: { not: keepId } } : {}),
        },
        data: { isDefault: false },
    });
}
async function hasDefault(protocol, typeDevice) {
    const count = await PrismaClient_1.prismaClient.deviceProviderMcp.count({
        where: { ...defaultScope(protocol, typeDevice), isDefault: true },
    });
    return count > 0;
}
async function saveConnection(input) {
    const name = cleanText(input.name);
    if (!name) {
        throw (0, errors_1.validationError)("The connection needs a 'name'.", "Use a short, unique name such as 'core-switch' or 'gns3-lab'.");
    }
    const existing = input.id
        ? await getConnectionById(input.id)
        : await getConnectionByName(name);
    if (input.id && !existing) {
        throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection with id '${input.id}'.`, {
            suggestion: "Call connections_list to see the saved ids.",
        });
    }
    if (existing && existing.name !== name) {
        const duplicate = await getConnectionByName(name);
        if (duplicate && duplicate.id !== existing.id) {
            throw (0, errors_1.validationError)(`Another connection already uses the name '${name}'.`, "Choose a different name or update the existing connection.");
        }
    }
    const protocol = input.protocol ?? existing?.protocol ?? null;
    if (!protocol) {
        throw (0, errors_1.validationError)("A new connection needs 'protocol'.", `Use one of: ${exports.CONNECTION_PROTOCOLS.join(", ")}.`);
    }
    if (!normalizeProtocol(protocol)) {
        throw (0, errors_1.validationError)(`Unsupported protocol '${String(protocol)}'.`, `Use one of: ${exports.CONNECTION_PROTOCOLS.join(", ")}.`);
    }
    const protocolChanged = Boolean(existing && input.protocol && input.protocol !== existing.protocol);
    const defaultTypeDevice = protocol === enums_1.ConnectionProtocolMcp.SIMULATION
        ? enums_1.TypeDeviceMcp.GNS3
        : enums_1.TypeDeviceMcp.GENERIC;
    const typeDevice = input.typeDevice ??
        (protocolChanged ? defaultTypeDevice : existing?.typeDevice ?? defaultTypeDevice);
    if (!exports.CONNECTION_DEVICE_TYPES.includes(typeDevice)) {
        throw (0, errors_1.validationError)(`Unsupported typeDevice '${String(typeDevice)}'.`, `Use one of: ${exports.CONNECTION_DEVICE_TYPES.join(", ")}.`);
    }
    const defaultPort = protocol === enums_1.ConnectionProtocolMcp.SSH
        ? 22
        : protocol === enums_1.ConnectionProtocolMcp.TELNET
            ? 23
            : null;
    const host = input.host !== undefined ? cleanText(input.host) : existing?.host ?? null;
    const port = input.port !== undefined
        ? input.port
        : protocolChanged
            ? defaultPort
            : existing?.port ?? defaultPort;
    const serialPort = input.serialPort !== undefined
        ? cleanText(input.serialPort)
        : protocolChanged
            ? null
            : existing?.serialPort ?? null;
    const serialBaudrate = input.serialBaudrate !== undefined
        ? input.serialBaudrate
        : protocolChanged
            ? protocol === enums_1.ConnectionProtocolMcp.SERIAL ? 9600 : null
            : existing?.serialBaudrate ?? (protocol === enums_1.ConnectionProtocolMcp.SERIAL ? 9600 : null);
    const username = input.username !== undefined
        ? cleanText(input.username)
        : existing?.username ?? null;
    const insecureTls = input.insecureTls ?? existing?.insecureTls ?? false;
    const defaultTarget = input.defaultTarget !== undefined
        ? cleanText(input.defaultTarget)
        : existing?.defaultTarget ?? null;
    const containerlabMode = input.containerlabMode !== undefined
        ? parseContainerlabMode(input.containerlabMode)
        : readContainerlabMode(existing?.containerlabMode);
    const wslDistro = input.wslDistro !== undefined
        ? cleanText(input.wslDistro)
        : existing?.wslDistro ?? null;
    const containerlabBin = input.containerlabBin !== undefined
        ? cleanText(input.containerlabBin)
        : existing?.containerlabBin ?? null;
    const dockerBin = input.dockerBin !== undefined
        ? cleanText(input.dockerBin)
        : existing?.dockerBin ?? null;
    const labsRoot = input.labsRoot !== undefined
        ? cleanText(input.labsRoot)
        : existing?.labsRoot ?? null;
    validateProfile({
        protocol,
        typeDevice,
        host,
        serialPort,
        containerlabMode,
    });
    const shouldBeDefault = input.isDefault ?? existing?.isDefault ?? !(await hasDefault(protocol, typeDevice));
    const common = {
        name,
        protocol,
        typeDevice,
        host,
        port,
        insecureTls,
        defaultTarget,
        containerlabMode,
        wslDistro,
        containerlabBin,
        dockerBin,
        labsRoot,
        serialPort,
        serialBaudrate,
        username,
        isDefault: shouldBeDefault,
    };
    const saved = await PrismaClient_1.prismaClient.$transaction(async (tx) => {
        if (shouldBeDefault) {
            await clearOtherDefaults(tx, protocol, typeDevice, existing?.id);
        }
        if (existing) {
            const data = { ...common };
            if (input.password !== undefined)
                data.password = cleanSecret(input.password);
            if (input.privateKey !== undefined)
                data.privateKey = cleanSecret(input.privateKey);
            if (input.enablePassword !== undefined)
                data.enablePassword = cleanSecret(input.enablePassword);
            return tx.deviceProviderMcp.update({
                where: { id: existing.id },
                data,
            });
        }
        return tx.deviceProviderMcp.create({
            data: {
                ...common,
                password: cleanSecret(input.password),
                privateKey: cleanSecret(input.privateKey),
                enablePassword: cleanSecret(input.enablePassword),
            },
        });
    });
    Logger_1.Logger.info(`Connection ${existing ? "updated" : "created"}: ${saved.name} (${saved.protocol}/${saved.typeDevice})${saved.isDefault ? " [default]" : ""}.`);
    return toPublicConnection(saved);
}
async function setDefaultConnection(id) {
    const row = await getConnectionById(id);
    if (!row) {
        throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection with id '${id}'.`, {
            suggestion: "Call connections_list to see the saved ids.",
        });
    }
    const saved = await PrismaClient_1.prismaClient.$transaction(async (tx) => {
        await clearOtherDefaults(tx, row.protocol, row.typeDevice, row.id);
        return tx.deviceProviderMcp.update({
            where: { id: row.id },
            data: { isDefault: true },
        });
    });
    return toPublicConnection(saved);
}
async function deleteConnection(id) {
    const row = await getConnectionById(id);
    if (!row) {
        throw new errors_1.McpToolError("NOT_FOUND", `There is no saved connection with id '${id}'.`, {
            suggestion: "Call connections_list to see the saved ids.",
        });
    }
    const promotedDefault = await PrismaClient_1.prismaClient.$transaction(async (tx) => {
        await tx.deviceProviderMcp.delete({ where: { id: row.id } });
        if (!row.isDefault)
            return null;
        const next = await tx.deviceProviderMcp.findFirst({
            where: defaultScope(row.protocol, row.typeDevice),
            orderBy: { updatedAt: "desc" },
        });
        if (!next)
            return null;
        await tx.deviceProviderMcp.update({
            where: { id: next.id },
            data: { isDefault: true },
        });
        return next.name;
    });
    Logger_1.Logger.info(`Connection deleted: ${row.name} (${row.protocol}).`);
    return { deleted: true, name: row.name, promotedDefault };
}
//# sourceMappingURL=ConnectionStore.js.map