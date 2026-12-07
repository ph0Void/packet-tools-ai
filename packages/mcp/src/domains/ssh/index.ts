
import { z } from "zod";
import type {
  DomainModule,
  AnyToolDefinition,
} from "@/core/ToolRegistry";
import { defineTool } from "@/core/ToolRegistry";
import { createTransport } from "@/transports/adapters";
import {
  runCommands,
  conservativeVendorNote,
} from "@/transports/commandEngine";
import type { DeviceTransport } from "@/transports/DeviceTransport";
import {
  findDefaultConnection,
  resolveConnection,
} from "@/connections/ConnectionStore";
import type { ConnectionRecord } from "@/connections/ConnectionStore";
import { configurationError } from "@/core/errors";


const sessions = new Map<string, DeviceTransport>();


interface SshTarget {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  enablePassword?: string;
  typeDevice?: string;
  connectionName?: string;
}


async function resolveSshTarget(input: {
  connectionId?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  privateKey?: string;
}): Promise<SshTarget> {
  let profile: ConnectionRecord | null = null;
  if (input.connectionId?.trim()) {
    profile = await resolveConnection(input.connectionId, "SSH");
  } else if (!input.host?.trim()) {
    profile = await findDefaultConnection("SSH");
  }

  const host = input.host?.trim() || profile?.host || "";
  const username = input.username?.trim() || profile?.username || "";

  if (!host) {
    throw configurationError(
      "The SSH connection needs a host: pass 'host' or a saved connectionId.",
      "Call connections_list (protocol=SSH) to see the saved connections, or pass host and username explicitly.",
    );
  }
  if (!username) {
    throw configurationError(
      `The SSH connection to ${host} needs a username.`,
      "Pass 'username' or save it in the connection profile with connections_save.",
    );
  }

  return {
    host,
    username,
    port: input.port ?? profile?.port ?? 22,
    password: input.password !== undefined ? input.password : profile?.password ?? undefined,
    privateKey: input.privateKey !== undefined ? input.privateKey : profile?.privateKey ?? undefined,
    enablePassword: profile?.enablePassword ?? undefined,
    typeDevice: profile?.typeDevice,
    connectionName: profile?.name,
  };
}


function sessionKey(host: string, port: number, username?: string): string {
  return `${username ?? "anon"}@${host}:${port}`;
}


async function getSession(
  host: string,
  port: number,
  credentials: { username?: string; password?: string; privateKey?: string; typeDevice?: string },
): Promise<DeviceTransport> {
  const key = sessionKey(host, port, credentials.username);
  const existing = sessions.get(key);
  if (existing?.isConnected()) return existing;

  const transport = createTransport({
    protocol: "SSH",
    host,
    port,
    username: credentials.username,
    password: credentials.password,
    privateKey: credentials.privateKey,
    typeDevice: credentials.typeDevice,
  });
  await transport.connect();
  sessions.set(key, transport);
  return transport;
}


export async function closeSshSessions(): Promise<void> {
  for (const transport of sessions.values()) {
    await transport.disconnect().catch(() => undefined);
  }
  sessions.clear();
}

const credentialsSchema = {
  connectionId: z
    .string()
    .optional()
    .describe("Id of a saved SSH connection; omit it to use the default SSH profile or explicit host/user"),
  host: z
    .string()
    .optional()
    .describe("Device IP or hostname (omit it to use the saved connection)"),
  username: z
    .string()
    .optional()
    .describe("SSH user (omit it to use the saved connection)"),
  password: z
    .string()
    .optional()
    .describe("Password (if you use a private key, omit it)"),
  privateKey: z
    .string()
    .optional()
    .describe("Private key in PEM format, as text"),
  port: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("SSH port (default 22 or the saved one)"),
};


const tools: AnyToolDefinition[] = [
  defineTool({
    name: "ssh_detect_vendor",
    description:
      "Connects to a device over SSH, reads its prompt and determines the VENDOR (Cisco IOS, Huawei VRP, MikroTik, ArubaOS, JunOS or generic). " +
      "Use it before configuring so the commands use the correct syntax. " +
      "It can use a connection saved with connections_save: pass connectionId or omit host to use the default SSH profile.",
    inputSchema: credentialsSchema,
    handler: async ({ connectionId, host, username, password, privateKey, port }) => {
      const target = await resolveSshTarget({ connectionId, host, username, password, privateKey, port });
      const transport = await getSession(target.host, target.port, {
        username: target.username,
        password: target.password,
        privateKey: target.privateKey,
        typeDevice: target.typeDevice,
      });
      const result = await runCommands(
        transport,
        [],
        { typeDevice: target.typeDevice },
        { skipPreamble: true, enablePassword: target.enablePassword },
      );
      return {
        success: true,
        host: target.host,
        port: target.port,
        connection: target.connectionName,
        vendor: result.vendorId,
        vendorLabel: result.vendorLabel,
        prompt: result.prompt,
        reliable: result.vendorId !== "conservative",
        note: conservativeVendorNote(result),
      };
    },
  }),
  defineTool({
    name: "ssh_send_commands",
    description:
      "Sends commands over SSH and returns the output of each one. " +
      "Detects the vendor, applies the profile preamble (for example 'terminal length 0' on Cisco) " +
      "and discards the commands that would close the session. It is the recommended path over Telnet. " +
      "It can use a connection saved with connections_save: pass connectionId or omit host to use the default SSH profile.",
    inputSchema: {
      ...credentialsSchema,
      commands: z
        .array(z.string())
        .min(1)
        .describe("Commands to send, in order"),
      idleMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Silence to consider the output finished (default 700 ms)"),
      maxMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum wait per command (default 20000 ms)"),
    },
    handler: async ({
      connectionId,
      host,
      username,
      commands,
      password,
      privateKey,
      port,
      idleMs,
      maxMs,
    }) => {
      const target = await resolveSshTarget({ connectionId, host, username, password, privateKey, port });
      const transport = await getSession(target.host, target.port, {
        username: target.username,
        password: target.password,
        privateKey: target.privateKey,
        typeDevice: target.typeDevice,
      });
      const result = await runCommands(
        transport,
        commands,
        { typeDevice: target.typeDevice },
        { idleMs, maxMs, enablePassword: target.enablePassword },
      );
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
        note: conservativeVendorNote(result),
      };
    },
  }),
  defineTool({
    name: "ssh_disconnect",
    description:
      "Closes the SSH session with a device to free it. " +
      "It accepts the same connectionId as the other SSH tools.",
    inputSchema: {
      connectionId: credentialsSchema.connectionId,
      host: credentialsSchema.host,
      username: credentialsSchema.username,
      port: credentialsSchema.port,
    },
    handler: async ({ connectionId, host, username, port }) => {
      const target = await resolveSshTarget({ connectionId, host, username, port });
      const key = sessionKey(target.host, target.port, target.username);
      const transport = sessions.get(key);
      if (!transport) {
        return {
          success: true,
          closed: false,
          message: `No open SSH session with ${target.host}:${target.port}.`,
        };
      }
      await transport.disconnect();
      sessions.delete(key);
      return {
        success: true,
        closed: true,
        message: `SSH session with ${target.host}:${target.port} closed.`,
      };
    },
  }),
];

export const sshModule: DomainModule = {
  id: "ssh",
  prefix: "ssh_",
  description:
    "SSH sessions against real devices: detect the vendor and send configuration commands in encrypted form.",
  tools,
};
