import { z } from "zod";
import type { AnyToolDefinition, DomainModule } from "@/core/ToolRegistry";
import { defineTool } from "@/core/ToolRegistry";
import { McpToolError, validationError } from "@/core/errors";
import { envConfig } from "@/config/EnvConfig";
import { createTransport } from "@/transports/adapters";
import {
  LabsMcpClient,
  listLabConnections,
  resolveLabConnection,
  testLabConnection,
  type LabBootConfig,
  type LabNode,
  type LabProvider,
  type LabSnapshot,
} from "./LabsMcpClient";

const providerSchema = z
  .enum(["EVE_NG", "PNETLAB"])
  .optional()
  .describe("Lab platform; omit to use the default EVE-NG/PNetLab connection");

const providerIdSchema = z
  .string()
  .optional()
  .describe("Id of the EVE-NG/PNetLab connection saved with connections_save");

const labPathSchema = z
  .string()
  .min(1)
  .describe("Lab path returned by labs_list (for example /User/lab.unl)");

const nodeIdSchema = z
  .string()
  .optional()
  .describe("Node id returned by labs_list_nodes");

const nodeNameSchema = z
  .string()
  .optional()
  .describe("Node name (exact first, then partial); alternative to nodeId");

async function clientFor(
  providerId?: string | null,
  provider?: LabProvider | null,
): Promise<LabsMcpClient> {
  const connection = await resolveLabConnection(providerId, provider);
  return new LabsMcpClient(connection);
}

async function resolveNode(
  client: LabsMcpClient,
  lab: string,
  nodeId?: string,
  nodeName?: string,
): Promise<LabNode> {
  const nodes = await client.listNodes(lab);
  if (nodeId?.trim()) {
    const found = nodes.find((node) => node.id === nodeId.trim());
    if (!found) {
      throw new McpToolError("NOT_FOUND", `There is no node with id '${nodeId}' in the lab.`, {
        suggestion: "Call labs_list_nodes to see the real node ids and names.",
      });
    }
    return found;
  }
  const wanted = nodeName?.trim().toLowerCase();
  if (!wanted) {
    throw validationError(
      "You must provide 'nodeId' or 'nodeName' to choose the node.",
      "Call labs_list_nodes first to see the real nodes.",
    );
  }
  const exact = nodes.filter((node) => node.name.toLowerCase() === wanted);
  const candidates =
    exact.length > 0
      ? exact
      : nodes.filter((node) => node.name.toLowerCase().includes(wanted));
  if (candidates.length === 0) {
    throw new McpToolError("NOT_FOUND", `No node matches '${nodeName}'.`, {
      suggestion: "Call labs_list_nodes to see the real names.",
    });
  }
  if (candidates.length > 1) {
    throw validationError(
      `Several nodes match '${nodeName}': ${candidates
        .map((node) => `"${node.name}" (${node.id})`)
        .join(", ")}.`,
      "Repeat the call with 'nodeId' to choose one unambiguously.",
    );
  }
  return candidates[0];
}

async function resolveSnapshot(
  client: LabsMcpClient,
  lab: string,
  snapshotId?: string,
  snapshotName?: string,
): Promise<LabSnapshot> {
  const snapshots = await client.listSnapshots(lab);
  if (snapshots.length === 0) {
    throw new McpToolError(
      "NOT_FOUND",
      "The lab reports no snapshots (or this provider/version does not expose them).",
      { suggestion: "Call labs_snapshots_list first; do not retry in a loop if 'supported' is false." },
    );
  }
  if (snapshotId?.trim()) {
    const found = snapshots.find((snapshot) => snapshot.id === snapshotId.trim());
    if (!found) {
      throw new McpToolError("NOT_FOUND", `There is no snapshot '${snapshotId}'.`, {
        suggestion: "Call labs_snapshots_list to see the real ids.",
      });
    }
    return found;
  }
  const wanted = snapshotName?.trim().toLowerCase();
  if (!wanted) {
    throw validationError("You must provide 'snapshotId' or 'snapshotName'.");
  }
  const exact = snapshots.filter((snapshot) => snapshot.name.toLowerCase() === wanted);
  const candidates =
    exact.length > 0
      ? exact
      : snapshots.filter((snapshot) => snapshot.name.toLowerCase().includes(wanted));
  if (candidates.length === 0) {
    throw new McpToolError("NOT_FOUND", `No snapshot matches '${snapshotName}'.`, {
      suggestion: "Call labs_snapshots_list to see the real names.",
    });
  }
  if (candidates.length > 1) {
    throw validationError(
      `Several snapshots match '${snapshotName}': ${candidates
        .map((snapshot) => `"${snapshot.name}" (${snapshot.id})`)
        .join(", ")}.`,
      "Repeat the call with 'snapshotId'.",
    );
  }
  return candidates[0];
}

async function resolveBootConfig(
  client: LabsMcpClient,
  lab: string,
  configId?: string,
  configName?: string,
): Promise<LabBootConfig> {
  const configs = await client.listBootConfigs(lab);
  if (configs.length === 0) {
    throw new McpToolError(
      "NOT_FOUND",
      "The lab reports no boot configuration sets (or this provider/version does not expose them).",
      { suggestion: "Call labs_boot_configs_list first and do not retry if it is empty." },
    );
  }
  if (configId?.trim()) {
    const found = configs.find((config) => config.id === configId.trim());
    if (!found) {
      throw new McpToolError("NOT_FOUND", `There is no boot configuration '${configId}'.`);
    }
    return found;
  }
  const wanted = configName?.trim().toLowerCase();
  if (!wanted) throw validationError("You must provide 'configId' or 'configName'.");
  const found = configs.find((config) => config.name.toLowerCase() === wanted);
  if (!found) {
    throw new McpToolError("NOT_FOUND", `There is no boot configuration '${configName}'.`);
  }
  return found;
}

const tools: AnyToolDefinition[] = [
  defineTool({
    name: "labs_list_servers",
    description:
      "Lists the EVE-NG and PNetLab servers configured in the MCP (id, name, provider, URL, username, TLS policy). Secrets are never returned. Use it when several lab servers exist.",
    inputSchema: {},
    handler: async () => {
      const servers = await listLabConnections();
      return {
        success: true,
        total: servers.length,
        servers: servers.map((server) => ({
          providerId: server.id,
          name: server.name,
          provider: server.provider,
          url: server.baseUrl,
          username: server.username,
          verifyTls: server.tlsVerify,
        })),
        message:
          servers.length === 0
            ? "No EVE-NG/PNetLab server is configured. Save one with connections_save (protocol=SIMULATION, typeDevice=EVE_NG or PNETLAB, host, username, password)."
            : "Pass the 'providerId' of one of these servers to target it.",
      };
    },
  }),
  defineTool({
    name: "labs_test_connection",
    description:
      "Checks login, API mode and response time against an EVE-NG/PNetLab server. Use it first when labs_list or a node operation fails.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
    },
    handler: async ({ providerId, provider }) => {
      const connection = await resolveLabConnection(providerId, provider ?? null);
      const result = await testLabConnection(connection);
      return {
        success: result.ok,
        server: connection.name,
        url: connection.baseUrl,
        ...result,
      };
    },
  }),
  defineTool({
    name: "labs_list",
    description:
      "Lists the labs of an EVE-NG/PNetLab server with their real path, name, description and modified time. Use the returned 'path' with the rest of the labs_* tools.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
    },
    handler: async ({ providerId, provider }) => {
      const client = await clientFor(providerId, provider ?? null);
      const labs = await client.listLabs();
      return {
        success: true,
        provider: client.connection.provider,
        server: client.connection.name,
        total: labs.length,
        labs,
      };
    },
  }),
  defineTool({
    name: "labs_get",
    description:
      "Returns one lab's detail: metadata, nodes with real power status and console targets, running-node count.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
    },
    handler: async ({ providerId, provider, lab }) => {
      const client = await clientFor(providerId, provider ?? null);
      const detail = await client.getLab(lab);
      return { success: true, server: client.connection.name, lab: detail };
    },
  }),
  defineTool({
    name: "labs_list_nodes",
    description:
      "Lists the nodes of a lab with id, name, type, real status, console protocol/host/port and interfaces. Use it to get node ids before power/console/config operations.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
    },
    handler: async ({ providerId, provider, lab }) => {
      const client = await clientFor(providerId, provider ?? null);
      const nodes = await client.listNodes(lab);
      return { success: true, nodes };
    },
  }),
  defineTool({
    name: "labs_node_start",
    description:
      "Powers on one node and confirms the real state through the API. Returns confirmed=false with the last status when the node did not reach 'running' before the timeout.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      await client.nodeAction(lab, node.id, "start");
      const final = await client.waitNodeState(lab, node.id, "running");
      return {
        success: true,
        confirmed: final?.statusText === "running",
        node: final ?? node,
        message:
          final?.statusText === "running"
            ? `Node ${node.name} is running.`
            : `The API accepted the start but the node is ${final?.statusText ?? "unknown"}.`,
      };
    },
  }),
  defineTool({
    name: "labs_node_stop",
    description:
      "Powers off one node and confirms the real state. A running node can lose unsaved configuration.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      await client.nodeAction(lab, node.id, "stop");
      const final = await client.waitNodeState(lab, node.id, "stopped");
      return {
        success: true,
        confirmed: final?.statusText === "stopped",
        node: final ?? node,
        message:
          final?.statusText === "stopped"
            ? `Node ${node.name} is stopped.`
            : `The API accepted the stop but the node is ${final?.statusText ?? "unknown"}.`,
      };
    },
  }),
  defineTool({
    name: "labs_node_restart",
    description:
      "Restarts one node (stop + start) and confirms the real state. A running node can lose unsaved configuration.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      await client.nodeAction(lab, node.id, "restart");
      const final = await client.waitNodeState(lab, node.id, "running");
      return {
        success: true,
        confirmed: final?.statusText === "running",
        node: final ?? node,
        message:
          final?.statusText === "running"
            ? `Node ${node.name} restarted and is running.`
            : `The API accepted the restart but the node is ${final?.statusText ?? "unknown"}.`,
      };
    },
  }),
  defineTool({
    name: "labs_node_wipe",
    description:
      "Wipes a node (clears NVRAM/user configuration) so the next boot uses the stored startup-config. Irreversible for unsaved changes; require explicit user confirmation before calling it.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
      confirmation: z.literal("wipe").describe("Must be exactly 'wipe' to confirm the destructive action"),
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      await client.nodeAction(lab, node.id, "wipe");
      return { success: true, node, message: `Node ${node.name} was wiped.` };
    },
  }),
  defineTool({
    name: "labs_create",
    description:
      "Creates a new empty lab on an EVE-NG/PNetLab server. This does not add nodes or topology. Require explicit user confirmation before calling it.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      name: z.string().min(1).max(80).describe("New lab name (no slashes)"),
      folder: z.string().optional().describe("Destination folder such as /User or /; default /"),
      description: z.string().optional().describe("Optional description"),
      confirmation: z.literal("create").describe("Must be exactly 'create' to confirm the new lab"),
    },
    handler: async ({ providerId, provider, name, folder, description }) => {
      if (/[\\/\0]/.test(name) || name === "." || name === "..") {
        throw validationError("The lab name cannot contain slashes or '..'.", "Use a simple name such as 'lab-ospf'.");
      }
      const client = await clientFor(providerId, provider ?? null);
      const lab = await client.createLab(name, folder ?? "/", description ?? "");
      return { success: true, lab, server: client.connection.name };
    },
  }),
  defineTool({
    name: "labs_delete",
    description:
      "Permanently deletes a lab and its .unl file. Requires 'confirmation'='delete' and explicit user approval; never call it on a guess.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      confirmation: z.literal("delete").describe("Must be exactly 'delete' to confirm the destructive action"),
    },
    handler: async ({ providerId, provider, lab }) => {
      const client = await clientFor(providerId, provider ?? null);
      await client.deleteLab(lab);
      return { success: true, lab, message: `Lab '${lab}' was deleted.` };
    },
  }),
  defineTool({
    name: "labs_console_info",
    description:
      "Returns the Telnet/SSH console target of a RUNNING node (protocol, host, port). Use it to connect with the terminal tools; it never returns credentials.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      const target = await client.console(lab, node.id);
      return { success: true, node: { id: node.id, name: node.name }, console: target };
    },
  }),
  defineTool({
    name: "labs_console_commands",
    description:
      "Connects on demand to the TELNET console of a RUNNING node, sends 1-30 commands and returns the output. Does not close the console. If the console is held by a browser tab, ask the user to close it.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
      commands: z
        .array(z.string())
        .min(1)
        .max(30)
        .describe("Console commands to send in order (1-30)"),
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName, commands }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      const target = await client.console(lab, node.id);
      if (target.protocol !== "TELNET") {
        throw validationError(
          `The console of '${node.name}' is ${target.protocol}; labs_console_commands only speaks Telnet.`,
          "Use labs_console_info to inspect it and open the console from the server UI for SSH.",
        );
      }
      const transport = createTransport({
        protocol: "TELNET",
        host: target.host,
        port: target.port,
        typeDevice: client.connection.provider,
      });
      const outputs: string[] = [];
      try {
        await transport.connect();
        for (const command of commands) {
          await transport.sendCommand(command);
          outputs.push(await transport.readOutput({
            idleMs: envConfig.MCP_TERMINAL_IDLE_MS,
            maxMs: envConfig.MCP_TERMINAL_MAX_MS,
          }));
        }
      } finally {
        await transport.disconnect().catch(() => undefined);
      }
      return {
        success: true,
        node: { id: node.id, name: node.name },
        console: target,
        commands,
        output: outputs.join("\n").slice(0, envConfig.MCP_MAX_OUTPUT_CHARS),
      };
    },
  }),
  defineTool({
    name: "labs_node_config_get",
    description:
      "Returns a node's stored startup-config. Use it before editing a lab configuration.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      const config = await client.getNodeConfig(lab, node.id);
      return {
        success: true,
        node: { id: node.id, name: node.name },
        config: config.slice(0, 20000),
        truncated: config.length > 20000,
      };
    },
  }),
  defineTool({
    name: "labs_node_config_push",
    description:
      "Stores a startup-config for a node; it loads on the NEXT boot and does not change the running device. For PNetLab IOL L2 add 'vtp mode transparent' before VLANs; VPCS ignores startup-config.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
      config: z.string().min(1).max(500_000).describe("Startup configuration text"),
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName, config }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      await client.pushNodeConfig(lab, node.id, config);
      return {
        success: true,
        node: { id: node.id, name: node.name },
        message: "Startup configuration saved; it applies on the next boot.",
      };
    },
  }),
  defineTool({
    name: "labs_node_config_export",
    description:
      "Exports a RUNNING node's live configuration into its stored startup-config so changes survive a wipe/reopen.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      if (node.statusText !== "running") {
        throw new McpToolError("OPERATION_FAILED", `The node '${node.name}' must be running to export its config.`);
      }
      await client.exportNodeConfig(lab, node.id);
      return {
        success: true,
        node: { id: node.id, name: node.name },
        message: "Running configuration exported to the node startup-config.",
      };
    },
  }),
  defineTool({
    name: "labs_snapshots_list",
    description:
      "Lists node snapshots of a lab (PNetLab QEMU/Docker; EVE-NG may not support them). An empty list means the provider/version does not expose snapshots; do not retry.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
    },
    handler: async ({ providerId, provider, lab, nodeId }) => {
      const client = await clientFor(providerId, provider ?? null);
      const snapshots = await client.listSnapshots(lab, nodeId);
      return {
        success: true,
        supported: snapshots.length > 0,
        snapshots,
        message:
          snapshots.length > 0
            ? undefined
            : "This server/version does not expose snapshots through the API, or the lab has none.",
      };
    },
  }),
  defineTool({
    name: "labs_snapshot_create",
    description:
      "Creates a snapshot of a lab node (PNetLab QEMU/Docker; slow and disk-consuming). Requires explicit user confirmation.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      nodeId: nodeIdSchema,
      nodeName: nodeNameSchema,
      name: z.string().min(1).max(80).describe("Snapshot name"),
      confirmation: z.literal("create").describe("Must be exactly 'create' to confirm the snapshot"),
    },
    handler: async ({ providerId, provider, lab, nodeId, nodeName, name }) => {
      const client = await clientFor(providerId, provider ?? null);
      const node = await resolveNode(client, lab, nodeId, nodeName);
      const snapshot = await client.createSnapshot(lab, node.id, name);
      return { success: true, node: { id: node.id, name: node.name }, snapshot };
    },
  }),
  defineTool({
    name: "labs_snapshot_restore",
    description:
      "Restores a node snapshot, overwriting the current state. Requires explicit user confirmation; verify with labs_list_nodes afterwards.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      snapshotId: z.string().optional().describe("Snapshot id from labs_snapshots_list"),
      snapshotName: z.string().optional().describe("Snapshot name; alternative to snapshotId"),
      confirmation: z.literal("restore").describe("Must be exactly 'restore'"),
    },
    handler: async ({ providerId, provider, lab, snapshotId, snapshotName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const snapshot = await resolveSnapshot(client, lab, snapshotId, snapshotName);
      await client.restoreSnapshot(lab, snapshot.id, snapshot.nodeId);
      return { success: true, snapshot, message: "Snapshot restored." };
    },
  }),
  defineTool({
    name: "labs_snapshot_delete",
    description:
      "Permanently deletes a node snapshot. Requires 'confirmation'='delete'; it cannot be undone.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      snapshotId: z.string().optional().describe("Snapshot id from labs_snapshots_list"),
      snapshotName: z.string().optional().describe("Snapshot name; alternative to snapshotId"),
      confirmation: z.literal("delete").describe("Must be exactly 'delete'"),
    },
    handler: async ({ providerId, provider, lab, snapshotId, snapshotName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const snapshot = await resolveSnapshot(client, lab, snapshotId, snapshotName);
      await client.deleteSnapshot(lab, snapshot.id);
      return { success: true, snapshot, message: "Snapshot deleted." };
    },
  }),
  defineTool({
    name: "labs_boot_configs_list",
    description:
      "Lists the startup/boot configuration sets of a lab (PNetLab multi-config, EVE-NG Pro config sets). Empty means the server/version does not expose them.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
    },
    handler: async ({ providerId, provider, lab }) => {
      const client = await clientFor(providerId, provider ?? null);
      const configs = await client.listBootConfigs(lab);
      return { success: true, supported: configs.length > 0, configs };
    },
  }),
  defineTool({
    name: "labs_boot_config_select",
    description:
      "Selects the boot configuration set used on the NEXT boot. It does not change running nodes.",
    inputSchema: {
      providerId: providerIdSchema,
      provider: providerSchema,
      lab: labPathSchema,
      configId: z.string().optional().describe("Config id from labs_boot_configs_list"),
      configName: z.string().optional().describe("Config name; alternative to configId"),
    },
    handler: async ({ providerId, provider, lab, configId, configName }) => {
      const client = await clientFor(providerId, provider ?? null);
      const config = await resolveBootConfig(client, lab, configId, configName);
      await client.selectBootConfig(lab, config.id);
      return { success: true, config, message: "Boot configuration selected for the next boot." };
    },
  }),
];

export const labsModule: DomainModule = {
  id: "labs",
  prefix: "labs_",
  description:
    "EVE-NG and PNetLab lab servers: labs, nodes, power, consoles, startup configs, snapshots and boot config sets.",
  tools,
};
