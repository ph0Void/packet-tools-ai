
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


interface TelnetTarget {
  host: string;
  port: number;
  username?: string;
  password?: string;
  enablePassword?: string;
  typeDevice?: string;
  connectionName?: string;
}


async function resolveTelnetTarget(input: {
  connectionId?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
}): Promise<TelnetTarget> {
  let profile: ConnectionRecord | null = null;
  if (input.connectionId?.trim()) {
    profile = await resolveConnection(input.connectionId, "TELNET");
  } else if (!input.host?.trim()) {
    profile = await findDefaultConnection("TELNET");
  }

  const host = input.host?.trim() || profile?.host || "";
  if (!host) {
    throw configurationError(
      "The Telnet connection needs a host: pass 'host' or a saved connectionId.",
      "Call connections_list (protocol=TELNET) to see the saved connections, or pass host explicitly.",
    );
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


function sessionKey(host: string, port: number): string {
  return `${host}:${port}`;
}


async function getSession(
  host: string,
  port: number,
  credentials: { username?: string; password?: string },
): Promise<DeviceTransport> {
  const key = sessionKey(host, port);
  const existing = sessions.get(key);
  if (existing?.isConnected()) return existing;

  const transport = createTransport({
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


export async function closeTelnetSessions(): Promise<void> {
  for (const transport of sessions.values()) {
    await transport.disconnect().catch(() => undefined);
  }
  sessions.clear();
}

const credentialsSchema = {
  connectionId: z
    .string()
    .optional()
    .describe("Id of a saved Telnet connection; omit it to use the default Telnet profile or an explicit host"),
  host: z
    .string()
    .optional()
    .describe("Device IP or hostname (omit it to use the saved connection)"),
  port: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Telnet port (default 23 or the saved one)"),
  username: z
    .string()
    .optional()
    .describe("User, if the device requires one"),
  password: z
    .string()
    .optional()
    .describe("Password, if the device requires one"),
};


const tools: AnyToolDefinition[] = [
  defineTool({
    name: "telnet_detect_vendor",
    description:
      "Connects to a device over Telnet, reads its prompt and determines the VENDOR (Cisco IOS, Huawei VRP, MikroTik, ArubaOS, JunOS or generic). " +
      "Use it before configuring a device whose brand you do not know, so the commands are sent with the correct syntax. " +
      "It can use a connection saved with connections_save: pass connectionId or omit host to use the default Telnet profile.",
    inputSchema: credentialsSchema,
    handler: async ({ connectionId, host, port, username, password }) => {
      const target = await resolveTelnetTarget({ connectionId, host, port, username, password });
      const transport = await getSession(target.host, target.port, {
        username: target.username,
        password: target.password,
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
    name: "telnet_send_commands",
    description:
      "Sends commands over Telnet and returns the output of each one. " +
      "Detects the vendor, applies the preamble to disable pagination and discards the commands that would close the session. " +
      "The device must have Telnet enabled: if not, use the ssh_ domain. " +
      "It can use a connection saved with connections_save: pass connectionId or omit host to use the default Telnet profile.",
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
      commands,
      port,
      username,
      password,
      idleMs,
      maxMs,
    }) => {
      const target = await resolveTelnetTarget({ connectionId, host, port, username, password });
      const transport = await getSession(target.host, target.port, {
        username: target.username,
        password: target.password,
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
    name: "telnet_disconnect",
    description:
      "Closes the Telnet session with a device to free it. " +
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

export const telnetModule: DomainModule = {
  id: "telnet",
  prefix: "telnet_",
  description:
    "Telnet sessions against real devices: detect the vendor and send configuration commands with the correct syntax.",
  tools,
};
