
import { z } from "zod";
import type { DomainModule, AnyToolDefinition } from "@/core/ToolRegistry";
import { defineTool } from "@/core/ToolRegistry";
import { createTransport, listSerialPorts } from "@/transports/adapters";
import { runCommands, conservativeVendorNote } from "@/transports/commandEngine";
import type { DeviceTransport } from "@/transports/DeviceTransport";
import { prismaClient } from "@/prisma/lib/PrismaClient";
import { Logger } from "@/utils/Logger";
import {
  findDefaultConnection,
  listConnections,
  resolveConnection,
} from "@/connections/ConnectionStore";
import type { ConnectionRecord } from "@/connections/ConnectionStore";
import { configurationError } from "@/core/errors";


const sessions = new Map<string, DeviceTransport>();


function sessionKey(port: string, baudRate: number): string {
  return `${port}@${baudRate}`;
}


interface SerialTarget {
  port: string;
  baudRate: number;
  typeDevice?: string;
  enablePassword?: string;
  connectionName?: string;
}


async function resolveSerialTarget(input: {
  connectionId?: string;
  path?: string;
  baudRate?: number;
}): Promise<SerialTarget> {
  let profile: ConnectionRecord | null = null;
  if (input.connectionId?.trim()) {
    profile = await resolveConnection(input.connectionId, "SERIAL");
  } else if (!input.path?.trim()) {
    profile = await findDefaultConnection("SERIAL");
  }

  const port = input.path?.trim() || profile?.serialPort || "";
  if (!port) {
    throw configurationError(
      "The serial connection needs a port: pass 'path' or a saved connectionId.",
      "Call serial_list_ports to see the ports and connections_list (protocol=SERIAL) to see the saved connections.",
    );
  }

  return {
    port,
    baudRate: input.baudRate ?? profile?.serialBaudrate ?? 9600,
    typeDevice: profile?.typeDevice ?? undefined,
    enablePassword: profile?.enablePassword ?? undefined,
    connectionName: profile?.name,
  };
}


async function getSession(
  port: string,
  baudRate: number,
  declaredTypeDevice?: string,
): Promise<{ transport: DeviceTransport; typeDevice: string | null }> {
  const key = sessionKey(port, baudRate);
  const existing = sessions.get(key);
  if (existing?.isConnected()) {
    return { transport: existing, typeDevice: declaredTypeDevice ?? (await typeDeviceForPort(port)) };
  }
  const transport = createTransport({
    protocol: "SERIAL",
    serialPort: port,
    baudRate,
    typeDevice: declaredTypeDevice,
  });
  await transport.connect();
  sessions.set(key, transport);
  return { transport, typeDevice: declaredTypeDevice ?? (await typeDeviceForPort(port)) };
}


async function typeDeviceForPort(port: string): Promise<string | null> {
  try {
    const row = await prismaClient.deviceProviderMcp.findFirst({
      where: { serialPort: port },
      select: { typeDevice: true },
    });
    return row?.typeDevice ?? null;
  } catch (error) {
    Logger.debug(`Could not read the declared device type of port ${port}.`, {
      error: String(error),
    });
    return null;
  }
}


export async function closeSerialSessions(): Promise<void> {
  for (const [key, transport] of sessions) {
    try {
      await transport.disconnect();
    } catch (error) {
      Logger.debug(`Error closing the serial session ${key}.`, { error: String(error) });
    }
  }
  sessions.clear();
}

const tools: AnyToolDefinition[] = [
  defineTool({
    name: "serial_list_ports",
    description:
      "Lists the serial ports available on THIS machine (COM3, /dev/ttyUSB0...), with the adapter manufacturer and serial number when the system exposes them. " +
      "Use it before connecting: it is the way to know the exact port name. " +
      "The 'manufacturer' field helps recognize the USB-serial adapter (for example an FTDI or Prolific console cable).",
    inputSchema: {},
    handler: async () => {
      const ports = await listSerialPorts();
      if (ports.length === 0) {
        return {
          success: true,
          ports: [],
          message:
            "No serial port was detected on this machine. Check that the USB-serial adapter is connected " +
            "and that its driver is installed; on Linux it may require permissions on /dev/ttyUSB*.",
        };
      }

      const saved = await listConnections({ protocol: "SERIAL" });
      const byPort = new Map(
        saved
          .filter((connection) => connection.serialPort)
          .map((connection) => [connection.serialPort!.toLowerCase(), connection]),
      );

      return {
        success: true,
        total: ports.length,
        ports: ports.map((port) => ({
          ...port,
          savedConnection: byPort.get(port.path.toLowerCase()) ?? null,
        })),
        help:
          "Use the 'path' field of a port in the serial_send_commands or serial_detect_vendor tools, " +
          "or save the connection with connections_save and use its connectionId. " +
          "Most network consoles work at 9600 baud (the default value).",
      };
    },
  }),
  defineTool({
    name: "serial_detect_vendor",
    description:
      "Opens the serial port, reads the device banner/prompt and determines its VENDOR (Cisco IOS, Huawei VRP, MikroTik RouterOS, ArubaOS, JunOS or generic). " +
      "It is the step that later lets it send the commands with the correct syntax. " +
      "Use it right after connecting the cable: if the device is booting, press Enter to trigger the prompt.",
    inputSchema: {
      connectionId: z
        .string()
        .optional()
        .describe("Id of a saved serial connection; omit it to use the default serial profile or an explicit path"),
      path: z
        .string()
        .optional()
        .describe("Serial port, exactly as returned by serial_list_ports (for example 'COM3' or '/dev/ttyUSB0')"),
      baudRate: z.number().int().positive().optional().describe("Baud rate (default 9600 or the saved one)"),
      sendEnter: z
        .boolean()
        .optional()
        .describe("Sends an Enter before reading to force the prompt to appear (default true)"),
    },
    handler: async ({ connectionId, path: requestedPath, baudRate, sendEnter }) => {
      const target = await resolveSerialTarget({ connectionId, path: requestedPath, baudRate });
      const { transport, typeDevice } = await getSession(target.port, target.baudRate, target.typeDevice);


      if (sendEnter !== false) {
        await transport.sendCommand("");
        await transport.readOutput({ idleMs: 700, maxMs: 4000 });
      }
      const result = await runCommands(
        transport,
        [],
        { typeDevice },
        { skipPreamble: true, enablePassword: target.enablePassword },
      );



      await saveDetection(target.port, result.vendorId, result.prompt);
      return {
        success: true,
        port: target.port,
        baudRate: target.baudRate,
        connection: target.connectionName,
        vendor: result.vendorId,
        vendorLabel: result.vendorLabel,
        detectedPrompt: result.prompt,
        reliable: result.vendorId !== "conservative",
        message:
          result.vendorId === "conservative"
            ? "The vendor could not be identified. The device may be off, booting, or its prompt may not reveal the brand. " +
              "If you know the brand, set it when configuring the device (typeDevice) so its syntax is used; meanwhile the commands will be sent as-is, without a preamble or mode transitions."
            : `Vendor identified: ${result.vendorLabel}. The commands will be sent with its syntax.`,
        note: conservativeVendorNote(result),
      };
    },
  }),
  defineTool({
    name: "serial_send_commands",
    description:
      "Sends one or more commands over the serial port and returns the output of each one. " +
      "Resolves the vendor before sending (or uses the one already detected), applies the profile preamble to disable pagination " +
      "and discards the commands that would close the session (exit, quit, logout). " +
      "Use it both to read ('show running-config') and to configure.",
    inputSchema: {
      connectionId: z
        .string()
        .optional()
        .describe("Id of a saved serial connection; omit it to use the default serial profile or an explicit path"),
      path: z
        .string()
        .optional()
        .describe("Serial port (the same one returned by serial_list_ports)"),
      commands: z
        .array(z.string())
        .min(1)
        .describe("Commands to send, one per element, in order"),
      baudRate: z.number().int().positive().optional().describe("Baud rate (default 9600 or the saved one)"),
      idleMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Milliseconds of silence to consider the output finished (default 700). Raise it if the output is cut off."),
      maxMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum wait time per command in milliseconds (default 20000)"),
    },
    handler: async ({ connectionId, path: requestedPath, commands, baudRate, idleMs, maxMs }) => {
      const target = await resolveSerialTarget({ connectionId, path: requestedPath, baudRate });
      const { transport, typeDevice } = await getSession(target.port, target.baudRate, target.typeDevice);
      const result = await runCommands(
        transport,
        commands,
        { typeDevice },
        { idleMs, maxMs, enablePassword: target.enablePassword },
      );
      await saveDetection(target.port, result.vendorId, result.prompt);
      return {
        success: true,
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
    name: "serial_read_console",
    description:
      "Reads what the device is emitting over the serial port WITHOUT sending any command. " +
      "Use it to see the device boot, log messages or check whether it is alive.",
    inputSchema: {
      connectionId: z
        .string()
        .optional()
        .describe("Id of a saved serial connection; omit it to use the default serial profile or an explicit path"),
      path: z.string().optional().describe("Serial port"),
      baudRate: z.number().int().positive().optional().describe("Baud rate (default 9600 or the saved one)"),
      maxMs: z.number().int().positive().optional().describe("How long to listen in milliseconds (default 3000)"),
    },
    handler: async ({ connectionId, path: requestedPath, baudRate, maxMs }) => {
      const target = await resolveSerialTarget({ connectionId, path: requestedPath, baudRate });
      const { transport } = await getSession(target.port, target.baudRate, target.typeDevice);
      const output = await transport.readOutput({
        idleMs: 500,
        maxMs: maxMs ?? 3000,
      });
      return {
        success: true,
        port: target.port,
        connection: target.connectionName,
        output,
        message:
          output.trim().length === 0
            ? "Nothing was received from the device. Check that it is powered on, that the cable is a console cable (not just a data one), and that the baud rate is correct."
            : "Output read successfully.",
      };
    },
  }),
  defineTool({
    name: "serial_disconnect",
    description:
      "Closes the serial port session to free it so another program (or the user) can use it. " +
      "Use it when you are done working with a physical device.",
    inputSchema: {
      connectionId: z
        .string()
        .optional()
        .describe("Id of a saved serial connection; omit it to use the default serial profile or an explicit path"),
      path: z.string().optional().describe("Serial port to release"),
      baudRate: z.number().int().positive().optional().describe("Baud rate it was opened at (default 9600 or the saved one)"),
    },
    handler: async ({ connectionId, path: requestedPath, baudRate }) => {
      const target = await resolveSerialTarget({ connectionId, path: requestedPath, baudRate });
      const key = sessionKey(target.port, target.baudRate);
      const transport = sessions.get(key);
      if (!transport) {
        return {
          success: true,
          released: false,
          message: `No open session on ${target.port}.`,
        };
      }
      await transport.disconnect();
      sessions.delete(key);
      return { success: true, released: true, message: `Port ${target.port} released.` };
    },
  }),
];


async function saveDetection(
  port: string,
  vendorId: string,
  prompt: string | null,
): Promise<void> {
  try {
    const device = await prismaClient.deviceProviderMcp.findFirst({
      where: { serialPort: port },
      select: { id: true },
    });
    if (!device) return;
    await prismaClient.vendorCacheMcp.upsert({
      where: { providerId: device.id },
      create: {
        providerId: device.id,
        vendorId,
        prompt,
        source: vendorId === "conservative" ? "conservative" : "prompt",
      },
      update: {
        vendorId,
        prompt,
        source: vendorId === "conservative" ? "conservative" : "prompt",
      },
    });
  } catch (error) {
    Logger.debug(`Could not cache the vendor detection for ${port}.`, {
      error: String(error),
    });
  }
}

export const serialModule: DomainModule = {
  id: "serial",
  prefix: "serial_",
  description:
    "Serial port / physical console (RS-232, USB): enumerate ports, detect the vendor of the connected device and send configuration commands.",
  tools,
};
