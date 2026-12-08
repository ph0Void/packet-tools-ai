import { prismaClient } from "@/prisma/lib/PrismaClient";
import type { Prisma } from "@/prisma/generated/client";
import {
  ConnectionProtocolMcp,
  TypeDeviceMcp,
} from "@/prisma/generated/enums";
import { McpToolError, validationError } from "@/core/errors";
import { Logger } from "@/utils/Logger";


export const CONNECTION_PROTOCOLS = [
  ConnectionProtocolMcp.SIMULATION,
  ConnectionProtocolMcp.SSH,
  ConnectionProtocolMcp.TELNET,
  ConnectionProtocolMcp.SERIAL,
] as const;

export const CONNECTION_DEVICE_TYPES = [
  TypeDeviceMcp.PACKET_TRACER,
  TypeDeviceMcp.GNS3,
  TypeDeviceMcp.EVE_NG,
  TypeDeviceMcp.PNETLAB,
  TypeDeviceMcp.CONTAINERLAB,
  TypeDeviceMcp.CISCO,
  TypeDeviceMcp.HUAWEI,
  TypeDeviceMcp.ARUBA,
  TypeDeviceMcp.MIKROTIK,
  TypeDeviceMcp.JUNOS,
  TypeDeviceMcp.FORTIGATE,
  TypeDeviceMcp.H3C,
  TypeDeviceMcp.PALO_ALTO,
  TypeDeviceMcp.ARISTA,
  TypeDeviceMcp.VYOS,
  TypeDeviceMcp.GENERIC,
] as const;


export type ConnectionProtocol = (typeof CONNECTION_PROTOCOLS)[number];
export type ConnectionDeviceType = (typeof CONNECTION_DEVICE_TYPES)[number];


export const CONTAINERLAB_MODES = ["auto", "local", "wsl", "ssh"] as const;
export type ContainerlabModeValue = (typeof CONTAINERLAB_MODES)[number];


const LAB_DEVICE_TYPES = new Set<ConnectionDeviceType>([
  TypeDeviceMcp.PACKET_TRACER,
  TypeDeviceMcp.GNS3,
  TypeDeviceMcp.EVE_NG,
  TypeDeviceMcp.PNETLAB,
  TypeDeviceMcp.CONTAINERLAB,
]);


export interface ConnectionInput {
  id?: string;
  name: string;
  protocol?: ConnectionProtocol;
  typeDevice?: ConnectionDeviceType;
  host?: string | null;
  port?: number | null;
  insecureTls?: boolean;
  defaultTarget?: string | null;
  containerlabMode?: string | null;
  wslDistro?: string | null;
  containerlabBin?: string | null;
  dockerBin?: string | null;
  labsRoot?: string | null;
  serialPort?: string | null;
  serialBaudrate?: number | null;
  username?: string | null;
  password?: string | null;
  privateKey?: string | null;
  enablePassword?: string | null;
  isDefault?: boolean;
}


export interface ConnectionRecord {
  id: string;
  name: string;
  protocol: ConnectionProtocol;
  typeDevice: ConnectionDeviceType;
  host: string | null;
  port: number | null;
  insecureTls: boolean;
  defaultTarget: string | null;
  containerlabMode: string | null;
  wslDistro: string | null;
  containerlabBin: string | null;
  dockerBin: string | null;
  labsRoot: string | null;
  serialPort: string | null;
  serialBaudrate: number | null;
  username: string | null;
  password: string | null;
  privateKey: string | null;
  enablePassword: string | null;
  status: string;
  isTemporary: boolean;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}


export interface PublicConnection {
  id: string;
  name: string;
  protocol: ConnectionProtocol;
  typeDevice: ConnectionDeviceType;
  host: string | null;
  port: number | null;
  insecureTls: boolean;
  defaultTarget: string | null;
  containerlabMode: ContainerlabModeValue | null;
  wslDistro: string | null;
  containerlabBin: string | null;
  dockerBin: string | null;
  labsRoot: string | null;
  serialPort: string | null;
  serialBaudrate: number | null;
  username: string | null;
  status: string;
  isTemporary: boolean;
  isDefault: boolean;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasEnablePassword: boolean;
  createdAt: Date;
  updatedAt: Date;
}


export const describeConnection = toPublicConnection;


export function toPublicConnection(row: ConnectionRecord): PublicConnection {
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


function cleanText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}


function cleanSecret(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.length > 0 ? value : null;
}


function normalizeProtocol(value: string): ConnectionProtocol | null {
  return CONNECTION_PROTOCOLS.includes(value as ConnectionProtocol)
    ? (value as ConnectionProtocol)
    : null;
}


function readContainerlabMode(
  value: string | null | undefined,
): ContainerlabModeValue | null {
  const normalized = (value ?? "").trim().toLowerCase();
  return CONTAINERLAB_MODES.includes(normalized as ContainerlabModeValue)
    ? (normalized as ContainerlabModeValue)
    : null;
}


function parseContainerlabMode(
  value: string | null | undefined,
): ContainerlabModeValue | null {
  const text = cleanText(value);
  if (!text) return null;
  const normalized = text.toLowerCase();
  if (!CONTAINERLAB_MODES.includes(normalized as ContainerlabModeValue)) {
    throw validationError(
      `The Containerlab mode '${text}' is not valid.`,
      `Use one of: ${CONTAINERLAB_MODES.join(", ")}.`,
    );
  }
  return normalized as ContainerlabModeValue;
}


function validateProfile(row: {
  protocol: ConnectionProtocol;
  typeDevice: ConnectionDeviceType;
  host: string | null;
  serialPort: string | null;
  containerlabMode: ContainerlabModeValue | null;
}): void {
  if (row.protocol === ConnectionProtocolMcp.SIMULATION) {
    if (!LAB_DEVICE_TYPES.has(row.typeDevice)) {
      throw validationError(
        `The typeDevice '${row.typeDevice}' is not a supported lab platform.`,
        `Use one of: ${[...LAB_DEVICE_TYPES].join(", ")}. Packet Tracer uses connections_packet_tracer_configure.`,
      );
    }
    if (row.typeDevice === TypeDeviceMcp.CONTAINERLAB) {
      if (row.containerlabMode === "ssh" && !row.host) {
        throw validationError(
          "A CONTAINERLAB profile with containerlabMode=ssh needs 'host' (the machine that runs the Containerlab CLI).",
          "Pass host=IP/hostname with username and password or privateKey, or use containerlabMode=auto, local or wsl to run on the MCP machine.",
        );
      }
      return;
    }
    if (
      (row.typeDevice === TypeDeviceMcp.EVE_NG ||
        row.typeDevice === TypeDeviceMcp.PNETLAB) &&
      !row.host
    ) {
      throw validationError(
        `An ${row.typeDevice} connection needs 'host' (the web URL of the lab server, for example https://eve.local).`,
        "Save the connection with host=https://IP or https://hostname and, if needed, username/password for the API login.",
      );
    }

    if (
      (row.typeDevice === TypeDeviceMcp.EVE_NG ||
        row.typeDevice === TypeDeviceMcp.PNETLAB) &&
      row.host
    ) {
      try {
        new URL(row.host.includes("://") ? row.host : `http://${row.host}`);
      } catch {
        throw validationError(
          `The ${row.typeDevice} host '${row.host}' is not a valid URL.`,
          "Use host=https://IP, host=http://hostname:port or host=IP (http is assumed).",
        );
      }
    }
    return;
  }

  if (row.protocol === ConnectionProtocolMcp.SERIAL) {
    if (!row.serialPort) {
      throw validationError(
        "A SERIAL connection needs 'serialPort' (for example 'COM3' or '/dev/ttyUSB0').",
        "Call serial_list_ports to see the available ports and save the connection with one of them.",
      );
    }
    return;
  }

  if (!row.host) {
    throw validationError(
      `A ${row.protocol} connection needs 'host' (IP or hostname of the device).`,
      "Pass the device IP/hostname, or save the profile with it and use connectionId in the tools.",
    );
  }
}


export async function getConnectionById(id: string): Promise<ConnectionRecord | null> {
  return (await prismaClient.deviceProviderMcp.findUnique({
    where: { id: id.trim() },
  })) as ConnectionRecord | null;
}


export async function getConnectionByName(name: string): Promise<ConnectionRecord | null> {
  return (await prismaClient.deviceProviderMcp.findFirst({
    where: { name: name.trim() },
    orderBy: { updatedAt: "desc" },
  })) as ConnectionRecord | null;
}


export async function getConnectionByReference(
  reference: string,
): Promise<ConnectionRecord | null> {
  const value = reference.trim();
  if (!value) return null;
  return (await getConnectionById(value)) ?? getConnectionByName(value);
}


export async function listConnections(filters: {
  protocol?: ConnectionProtocol;
  typeDevice?: ConnectionDeviceType;
} = {}): Promise<PublicConnection[]> {
  const rows = (await prismaClient.deviceProviderMcp.findMany({
    where: {
      ...(filters.protocol ? { protocol: filters.protocol } : {}),
      ...(filters.typeDevice ? { typeDevice: filters.typeDevice } : {}),
    },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
  })) as ConnectionRecord[];

  return rows.map(toPublicConnection);
}


export async function findDefaultConnection(
  protocol: ConnectionProtocol,
  typeDevice?: ConnectionDeviceType,
): Promise<ConnectionRecord | null> {
  const filters = {
    protocol,
    ...(typeDevice ? { typeDevice } : {}),
  };

  return (
    ((await prismaClient.deviceProviderMcp.findFirst({
      where: { ...filters, isDefault: true },
      orderBy: { updatedAt: "desc" },
    })) as ConnectionRecord | null) ??
    ((await prismaClient.deviceProviderMcp.findFirst({
      where: filters,
      orderBy: { updatedAt: "desc" },
    })) as ConnectionRecord | null)
  );
}


export async function resolveConnection(
  connectionId: string | null | undefined,
  protocol: ConnectionProtocol,
  typeDevice?: ConnectionDeviceType,
): Promise<ConnectionRecord> {
  let row: ConnectionRecord | null = null;

  if (connectionId?.trim()) {
    row = await getConnectionById(connectionId);
    if (!row) {
      throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${connectionId}'.`, {
        suggestion: "Call connections_list to see the saved ids.",
      });
    }
    if (row.protocol !== protocol) {
      throw validationError(
        `The connection '${row.name}' uses protocol ${row.protocol}, not ${protocol}.`,
        `Use a ${protocol} profile or call connections_list with protocol=${protocol}.`,
      );
    }
    return row;
  }

  row = await findDefaultConnection(protocol, typeDevice);

  if (!row) {
    throw new McpToolError("NOT_CONFIGURED", `There is no ${protocol} connection saved in the MCP.`, {
      suggestion:
        "Save one with connections_save (for example name='core-switch', protocol=SSH, host=..., username=...) " +
        "or pass host/user/password explicitly in this call.",
    });
  }

  return row;
}


function defaultScope(
  protocol: ConnectionProtocol,
  typeDevice: ConnectionDeviceType,
): { protocol: ConnectionProtocol; typeDevice?: ConnectionDeviceType } {
  return protocol === ConnectionProtocolMcp.SIMULATION
    ? { protocol, typeDevice }
    : { protocol };
}


async function clearOtherDefaults(
  client: Prisma.TransactionClient,
  protocol: ConnectionProtocol,
  typeDevice: ConnectionDeviceType,
  keepId?: string,
): Promise<void> {
  await client.deviceProviderMcp.updateMany({
    where: {
      ...defaultScope(protocol, typeDevice),
      isDefault: true,
      ...(keepId ? { id: { not: keepId } } : {}),
    },
    data: { isDefault: false },
  });
}


async function hasDefault(
  protocol: ConnectionProtocol,
  typeDevice: ConnectionDeviceType,
): Promise<boolean> {
  const count = await prismaClient.deviceProviderMcp.count({
    where: { ...defaultScope(protocol, typeDevice), isDefault: true },
  });
  return count > 0;
}


export async function saveConnection(input: ConnectionInput): Promise<PublicConnection> {
  const name = cleanText(input.name);
  if (!name) {
    throw validationError(
      "The connection needs a 'name'.",
      "Use a short, unique name such as 'core-switch' or 'gns3-lab'.",
    );
  }

  const existing = input.id
    ? await getConnectionById(input.id)
    : await getConnectionByName(name);

  if (input.id && !existing) {
    throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${input.id}'.`, {
      suggestion: "Call connections_list to see the saved ids.",
    });
  }

  if (existing && existing.name !== name) {
    const duplicate = await getConnectionByName(name);
    if (duplicate && duplicate.id !== existing.id) {
      throw validationError(
        `Another connection already uses the name '${name}'.`,
        "Choose a different name or update the existing connection.",
      );
    }
  }

  const protocol = input.protocol ?? existing?.protocol ?? null;
  if (!protocol) {
    throw validationError(
      "A new connection needs 'protocol'.",
      `Use one of: ${CONNECTION_PROTOCOLS.join(", ")}.`,
    );
  }
  if (!normalizeProtocol(protocol)) {
    throw validationError(
      `Unsupported protocol '${String(protocol)}'.`,
      `Use one of: ${CONNECTION_PROTOCOLS.join(", ")}.`,
    );
  }

  const protocolChanged = Boolean(
    existing && input.protocol && input.protocol !== existing.protocol,
  );
  const defaultTypeDevice =
    protocol === ConnectionProtocolMcp.SIMULATION
      ? TypeDeviceMcp.GNS3
      : TypeDeviceMcp.GENERIC;
  const typeDevice =
    input.typeDevice ??
    (protocolChanged ? defaultTypeDevice : existing?.typeDevice ?? defaultTypeDevice);

  if (!CONNECTION_DEVICE_TYPES.includes(typeDevice)) {
    throw validationError(
      `Unsupported typeDevice '${String(typeDevice)}'.`,
      `Use one of: ${CONNECTION_DEVICE_TYPES.join(", ")}.`,
    );
  }

  const defaultPort =
    protocol === ConnectionProtocolMcp.SSH
      ? 22
      : protocol === ConnectionProtocolMcp.TELNET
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
      ? protocol === ConnectionProtocolMcp.SERIAL ? 9600 : null
      : existing?.serialBaudrate ?? (protocol === ConnectionProtocolMcp.SERIAL ? 9600 : null);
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

  const shouldBeDefault =
    input.isDefault ?? existing?.isDefault ?? !(await hasDefault(protocol, typeDevice));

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

  const saved = await prismaClient.$transaction(async (tx) => {
    if (shouldBeDefault) {
      await clearOtherDefaults(tx, protocol, typeDevice, existing?.id);
    }

    if (existing) {
      const data: Record<string, unknown> = { ...common };
      if (input.password !== undefined) data.password = cleanSecret(input.password);
      if (input.privateKey !== undefined) data.privateKey = cleanSecret(input.privateKey);
      if (input.enablePassword !== undefined) data.enablePassword = cleanSecret(input.enablePassword);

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

  Logger.info(
    `Connection ${existing ? "updated" : "created"}: ${saved.name} (${saved.protocol}/${saved.typeDevice})${saved.isDefault ? " [default]" : ""}.`,
  );

  return toPublicConnection(saved);
}


export async function setDefaultConnection(id: string): Promise<PublicConnection> {
  const row = await getConnectionById(id);
  if (!row) {
    throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${id}'.`, {
      suggestion: "Call connections_list to see the saved ids.",
    });
  }

  const saved = await prismaClient.$transaction(async (tx) => {
    await clearOtherDefaults(tx, row.protocol, row.typeDevice, row.id);
    return tx.deviceProviderMcp.update({
      where: { id: row.id },
      data: { isDefault: true },
    });
  });

  return toPublicConnection(saved);
}


export async function deleteConnection(id: string): Promise<{ deleted: boolean; name: string; promotedDefault: string | null }> {
  const row = await getConnectionById(id);
  if (!row) {
    throw new McpToolError("NOT_FOUND", `There is no saved connection with id '${id}'.`, {
      suggestion: "Call connections_list to see the saved ids.",
    });
  }

  const promotedDefault = await prismaClient.$transaction(async (tx) => {
    await tx.deviceProviderMcp.delete({ where: { id: row.id } });
    if (!row.isDefault) return null;

    const next = await tx.deviceProviderMcp.findFirst({
      where: defaultScope(row.protocol, row.typeDevice),
      orderBy: { updatedAt: "desc" },
    });
    if (!next) return null;

    await tx.deviceProviderMcp.update({
      where: { id: next.id },
      data: { isDefault: true },
    });
    return next.name;
  });

  Logger.info(`Connection deleted: ${row.name} (${row.protocol}).`);

  return { deleted: true, name: row.name, promotedDefault };
}
