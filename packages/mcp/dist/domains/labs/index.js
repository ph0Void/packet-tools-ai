"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.labsModule = void 0;
const zod_1 = require("zod");
const ToolRegistry_1 = require("../../core/ToolRegistry.js");
const errors_1 = require("../../core/errors.js");
const EnvConfig_1 = require("../../config/EnvConfig.js");
const adapters_1 = require("../../transports/adapters.js");
const LabsMcpClient_1 = require("./LabsMcpClient.js");
const providerSchema = zod_1.z
    .enum(["EVE_NG", "PNETLAB"])
    .optional()
    .describe("Lab platform; omit to use the default EVE-NG/PNetLab connection");
const providerIdSchema = zod_1.z
    .string()
    .optional()
    .describe("Id of the EVE-NG/PNetLab connection saved with connections_save");
const labPathSchema = zod_1.z
    .string()
    .min(1)
    .describe("Lab path returned by labs_list (for example /User/lab.unl)");
const nodeIdSchema = zod_1.z
    .string()
    .regex(/^\d+$/, "Usa el id numérico que devuelve labs_list_nodes")
    .optional()
    .describe("Id numérico del nodo devuelto por labs_list_nodes");
const nodeNameSchema = zod_1.z
    .string()
    .optional()
    .describe("Node name (exact first, then partial); alternative to nodeId");
async function clientFor(providerId, provider) {
    const connection = await (0, LabsMcpClient_1.resolveLabConnection)(providerId, provider);
    return new LabsMcpClient_1.LabsMcpClient(connection);
}
async function resolveNode(client, lab, nodeId, nodeName) {
    const nodes = await client.listNodes(lab);
    if (nodeId?.trim()) {
        if (!/^\d+$/.test(nodeId.trim())) {
            throw (0, errors_1.validationError)(`El id de nodo '${nodeId}' no es numérico.`, "Usa el id numérico que devuelve labs_list_nodes.");
        }
        const found = nodes.find((node) => node.id === nodeId.trim());
        if (!found) {
            throw new errors_1.McpToolError("NOT_FOUND", `There is no node with id '${nodeId}' in the lab.`, {
                suggestion: "Call labs_list_nodes to see the real node ids and names.",
            });
        }
        return found;
    }
    const wanted = nodeName?.trim().toLowerCase();
    if (!wanted) {
        throw (0, errors_1.validationError)("You must provide 'nodeId' or 'nodeName' to choose the node.", "Call labs_list_nodes first to see the real nodes.");
    }
    const exact = nodes.filter((node) => node.name.toLowerCase() === wanted);
    const candidates = exact.length > 0
        ? exact
        : nodes.filter((node) => node.name.toLowerCase().includes(wanted));
    if (candidates.length === 0) {
        throw new errors_1.McpToolError("NOT_FOUND", `No node matches '${nodeName}'.`, {
            suggestion: "Call labs_list_nodes to see the real names.",
        });
    }
    if (candidates.length > 1) {
        throw (0, errors_1.validationError)(`Several nodes match '${nodeName}': ${candidates
            .map((node) => `"${node.name}" (${node.id})`)
            .join(", ")}.`, "Repeat the call with 'nodeId' to choose one unambiguously.");
    }
    return candidates[0];
}
async function resolveSnapshot(client, lab, snapshotId, snapshotName) {
    const snapshots = await client.listSnapshots(lab);
    if (snapshots.length === 0) {
        throw new errors_1.McpToolError("NOT_FOUND", "The lab reports no snapshots (or this provider/version does not expose them).", { suggestion: "Call labs_snapshots_list first; do not retry in a loop if 'supported' is false." });
    }
    if (snapshotId?.trim()) {
        const found = snapshots.find((snapshot) => snapshot.id === snapshotId.trim());
        if (!found) {
            throw new errors_1.McpToolError("NOT_FOUND", `There is no snapshot '${snapshotId}'.`, {
                suggestion: "Call labs_snapshots_list to see the real ids.",
            });
        }
        return found;
    }
    const wanted = snapshotName?.trim().toLowerCase();
    if (!wanted) {
        throw (0, errors_1.validationError)("You must provide 'snapshotId' or 'snapshotName'.");
    }
    const exact = snapshots.filter((snapshot) => snapshot.name.toLowerCase() === wanted);
    const candidates = exact.length > 0
        ? exact
        : snapshots.filter((snapshot) => snapshot.name.toLowerCase().includes(wanted));
    if (candidates.length === 0) {
        throw new errors_1.McpToolError("NOT_FOUND", `No snapshot matches '${snapshotName}'.`, {
            suggestion: "Call labs_snapshots_list to see the real names.",
        });
    }
    if (candidates.length > 1) {
        throw (0, errors_1.validationError)(`Several snapshots match '${snapshotName}': ${candidates
            .map((snapshot) => `"${snapshot.name}" (${snapshot.id})`)
            .join(", ")}.`, "Repeat the call with 'snapshotId'.");
    }
    return candidates[0];
}
async function resolveBootConfig(client, lab, configId, configName) {
    const configs = await client.listBootConfigs(lab);
    if (configs.length === 0) {
        throw new errors_1.McpToolError("NOT_FOUND", "The lab reports no boot configuration sets (or this provider/version does not expose them).", { suggestion: "Call labs_boot_configs_list first and do not retry if it is empty." });
    }
    if (configId?.trim()) {
        const found = configs.find((config) => config.id === configId.trim());
        if (!found) {
            throw new errors_1.McpToolError("NOT_FOUND", `There is no boot configuration '${configId}'.`);
        }
        return found;
    }
    const wanted = configName?.trim().toLowerCase();
    if (!wanted)
        throw (0, errors_1.validationError)("You must provide 'configId' or 'configName'.");
    const found = configs.find((config) => config.name.toLowerCase() === wanted);
    if (!found) {
        throw new errors_1.McpToolError("NOT_FOUND", `There is no boot configuration '${configName}'.`);
    }
    return found;
}
const tools = [
    (0, ToolRegistry_1.defineTool)({
        name: "labs_list_servers",
        description: "Lists the EVE-NG and PNetLab servers configured in the MCP (id, name, provider, URL, username, TLS policy). Secrets are never returned. Use it when several lab servers exist.",
        inputSchema: {},
        handler: async () => {
            const servers = await (0, LabsMcpClient_1.listLabConnections)();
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
                message: servers.length === 0
                    ? "No EVE-NG/PNetLab server is configured. Save one with connections_save (protocol=SIMULATION, typeDevice=EVE_NG or PNETLAB, host, username, password)."
                    : "Pass the 'providerId' of one of these servers to target it.",
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_test_connection",
        description: "Checks login, API mode and response time against an EVE-NG/PNetLab server. Use it first when labs_list or a node operation fails.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
        },
        handler: async ({ providerId, provider }) => {
            const connection = await (0, LabsMcpClient_1.resolveLabConnection)(providerId, provider ?? null);
            const result = await (0, LabsMcpClient_1.testLabConnection)(connection);
            return {
                success: result.ok,
                server: connection.name,
                url: connection.baseUrl,
                ...result,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_list",
        description: "Lists the labs of an EVE-NG/PNetLab server with their real path, name, description and modified time. Use the returned 'path' with the rest of the labs_* tools.",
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_get",
        description: "Returns one lab's detail: metadata, nodes with real power status and console targets, running-node count.",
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_list_nodes",
        description: "Lists the nodes of a lab with id, name, type, real status, console protocol/host/port and interfaces. Use it to get node ids before power/console/config operations.",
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_start",
        description: "Powers on one node and confirms the real state through the API. Returns confirmed=false with the last status when the node did not reach 'running' before the timeout.",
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
                message: final?.statusText === "running"
                    ? `Node ${node.name} is running.`
                    : `The API accepted the start but the node is ${final?.statusText ?? "unknown"}.`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_stop",
        description: "Powers off one node and confirms the real state. A running node can lose unsaved configuration.",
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
                message: final?.statusText === "stopped"
                    ? `Node ${node.name} is stopped.`
                    : `The API accepted the stop but the node is ${final?.statusText ?? "unknown"}.`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_restart",
        description: "Restarts one node (stop + start) and confirms the real state. A running node can lose unsaved configuration.",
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
                message: final?.statusText === "running"
                    ? `Node ${node.name} restarted and is running.`
                    : `The API accepted the restart but the node is ${final?.statusText ?? "unknown"}.`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_wipe",
        description: "Wipes a node (clears NVRAM/user configuration) so the next boot uses the stored startup-config. Irreversible for unsaved changes; require explicit user confirmation before calling it.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            confirmation: zod_1.z.literal("wipe").describe("Must be exactly 'wipe' to confirm the destructive action"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
            const client = await clientFor(providerId, provider ?? null);
            const node = await resolveNode(client, lab, nodeId, nodeName);
            await client.nodeAction(lab, node.id, "wipe");
            return { success: true, node, message: `Node ${node.name} was wiped.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_create",
        description: "Creates a new empty lab on an EVE-NG/PNetLab server. This does not add nodes or topology. Require explicit user confirmation before calling it.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            name: zod_1.z.string().min(1).max(80).describe("New lab name (no slashes)"),
            folder: zod_1.z.string().optional().describe("Destination folder such as /User or /; default /"),
            description: zod_1.z.string().optional().describe("Optional description"),
            confirmation: zod_1.z.literal("create").describe("Must be exactly 'create' to confirm the new lab"),
        },
        handler: async ({ providerId, provider, name, folder, description }) => {
            if (/[\\/\0]/.test(name) || name === "." || name === "..") {
                throw (0, errors_1.validationError)("The lab name cannot contain slashes or '..'.", "Use a simple name such as 'lab-ospf'.");
            }
            const client = await clientFor(providerId, provider ?? null);
            const lab = await client.createLab(name, folder ?? "/", description ?? "");
            return { success: true, lab, server: client.connection.name };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_delete",
        description: "Permanently deletes a lab and its .unl file. Requires 'confirmation'='delete' and explicit user approval; never call it on a guess.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            confirmation: zod_1.z.literal("delete").describe("Must be exactly 'delete' to confirm the destructive action"),
        },
        handler: async ({ providerId, provider, lab }) => {
            const client = await clientFor(providerId, provider ?? null);
            await client.deleteLab(lab);
            return { success: true, lab, message: `Lab '${lab}' was deleted.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_console_info",
        description: "Returns the Telnet/SSH console target of a RUNNING node (protocol, host, port). Use it to connect with the terminal tools; it never returns credentials.",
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_console_commands",
        description: "Connects on demand to the TELNET console of a RUNNING node, sends 1-30 commands and returns the output. Does not close the console. If the console is held by a browser tab, ask the user to close it.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            commands: zod_1.z
                .array(zod_1.z.string())
                .min(1)
                .max(30)
                .describe("Console commands to send in order (1-30)"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeName, commands }) => {
            const client = await clientFor(providerId, provider ?? null);
            const node = await resolveNode(client, lab, nodeId, nodeName);
            const target = await client.console(lab, node.id);
            if (target.protocol !== "TELNET") {
                throw (0, errors_1.validationError)(`The console of '${node.name}' is ${target.protocol}; labs_console_commands only speaks Telnet.`, "Use labs_console_info to inspect it and open the console from the server UI for SSH.");
            }
            const transport = (0, adapters_1.createTransport)({
                protocol: "TELNET",
                host: target.host,
                port: target.port,
                typeDevice: client.connection.provider,
            });
            const outputs = [];
            try {
                await transport.connect();
                for (const command of commands) {
                    await transport.sendCommand(command);
                    outputs.push(await transport.readOutput({
                        idleMs: EnvConfig_1.envConfig.MCP_TERMINAL_IDLE_MS,
                        maxMs: EnvConfig_1.envConfig.MCP_TERMINAL_MAX_MS,
                    }));
                }
            }
            finally {
                await transport.disconnect().catch(() => undefined);
            }
            return {
                success: true,
                node: { id: node.id, name: node.name },
                console: target,
                commands,
                output: outputs.join("\n").slice(0, EnvConfig_1.envConfig.MCP_MAX_OUTPUT_CHARS),
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_config_get",
        description: "Returns a node's stored startup-config. Use it before editing a lab configuration.",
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_config_push",
        description: "Stores a startup-config for a node; it loads on the NEXT boot and does not change the running device. For PNetLab IOL L2 add 'vtp mode transparent' before VLANs; VPCS ignores startup-config.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            config: zod_1.z.string().min(1).max(500_000).describe("Startup configuration text"),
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_config_export",
        description: "Exports a RUNNING node's live configuration into its stored startup-config so changes survive a wipe/reopen.",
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
                throw new errors_1.McpToolError("OPERATION_FAILED", `The node '${node.name}' must be running to export its config.`);
            }
            await client.exportNodeConfig(lab, node.id);
            return {
                success: true,
                node: { id: node.id, name: node.name },
                message: "Running configuration exported to the node startup-config.",
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_snapshots_list",
        description: "Lists node snapshots of a lab (PNetLab QEMU/Docker; EVE-NG may not support them). An empty list means the provider/version does not expose snapshots; do not retry.",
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
                message: snapshots.length > 0
                    ? undefined
                    : "This server/version does not expose snapshots through the API, or the lab has none.",
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_snapshot_create",
        description: "Creates a snapshot of a lab node (PNetLab QEMU/Docker; slow and disk-consuming). Requires explicit user confirmation.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            name: zod_1.z.string().min(1).max(80).describe("Snapshot name"),
            confirmation: zod_1.z.literal("create").describe("Must be exactly 'create' to confirm the snapshot"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeName, name }) => {
            const client = await clientFor(providerId, provider ?? null);
            const node = await resolveNode(client, lab, nodeId, nodeName);
            const snapshot = await client.createSnapshot(lab, node.id, name);
            return { success: true, node: { id: node.id, name: node.name }, snapshot };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_snapshot_restore",
        description: "Restores a node snapshot, overwriting the current state. Requires explicit user confirmation; verify with labs_list_nodes afterwards.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            snapshotId: zod_1.z.string().optional().describe("Snapshot id from labs_snapshots_list"),
            snapshotName: zod_1.z.string().optional().describe("Snapshot name; alternative to snapshotId"),
            confirmation: zod_1.z.literal("restore").describe("Must be exactly 'restore'"),
        },
        handler: async ({ providerId, provider, lab, snapshotId, snapshotName }) => {
            const client = await clientFor(providerId, provider ?? null);
            const snapshot = await resolveSnapshot(client, lab, snapshotId, snapshotName);
            await client.restoreSnapshot(lab, snapshot.id, snapshot.nodeId);
            return { success: true, snapshot, message: "Snapshot restored." };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_snapshot_delete",
        description: "Permanently deletes a node snapshot. Requires 'confirmation'='delete'; it cannot be undone.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            snapshotId: zod_1.z.string().optional().describe("Snapshot id from labs_snapshots_list"),
            snapshotName: zod_1.z.string().optional().describe("Snapshot name; alternative to snapshotId"),
            confirmation: zod_1.z.literal("delete").describe("Must be exactly 'delete'"),
        },
        handler: async ({ providerId, provider, lab, snapshotId, snapshotName }) => {
            const client = await clientFor(providerId, provider ?? null);
            const snapshot = await resolveSnapshot(client, lab, snapshotId, snapshotName);
            await client.deleteSnapshot(lab, snapshot.id);
            return { success: true, snapshot, message: "Snapshot deleted." };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_boot_configs_list",
        description: "Lists the startup/boot configuration sets of a lab (PNetLab multi-config, EVE-NG Pro config sets). Empty means the server/version does not expose them.",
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
    (0, ToolRegistry_1.defineTool)({
        name: "labs_boot_config_select",
        description: "Selects the boot configuration set used on the NEXT boot. It does not change running nodes.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            configId: zod_1.z.string().optional().describe("Config id from labs_boot_configs_list"),
            configName: zod_1.z.string().optional().describe("Config name; alternative to configId"),
        },
        handler: async ({ providerId, provider, lab, configId, configName }) => {
            const client = await clientFor(providerId, provider ?? null);
            const config = await resolveBootConfig(client, lab, configId, configName);
            await client.selectBootConfig(lab, config.id);
            return { success: true, config, message: "Boot configuration selected for the next boot." };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_images_list",
        description: "Lista las plantillas e imágenes instaladas en el servidor de laboratorio (excluye las que están en estado .missing). Úsalo antes de labs_node_add para elegir un 'template' que exista de verdad.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
        },
        handler: async ({ providerId, provider }) => {
            const client = await clientFor(providerId, provider ?? null);
            const images = await client.listImages();
            return {
                success: true,
                total: images.length,
                images,
                message: images.length === 0
                    ? "El servidor no devolvió plantillas instaladas. Revisa las imágenes en la interfaz web del laboratorio."
                    : "Usa el campo 'name' como 'template' en labs_node_add y en labs_template_options.",
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_template_options",
        description: "Devuelve los valores válidos y por defecto (RAM, CPU, interfaces ethernet, nvram, imagen) de una plantilla concreta. Consúltalo antes de labs_node_add para no inventar parámetros; obtén el nombre de la plantilla con labs_images_list.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            template: zod_1.z.string().min(1).max(120).describe("Clave de plantilla devuelta por labs_images_list"),
        },
        handler: async ({ providerId, provider, template }) => {
            const client = await clientFor(providerId, provider ?? null);
            const options = await client.templateOptions(template);
            return { success: true, template, defaults: options };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_running_list",
        description: "Lista los laboratorios en ejecución en todo el servidor PNetLab: ruta del laboratorio, id de sesión, pod y nodos encendidos. Un laboratorio aparece aquí mientras tenga un pod abierto, aunque no tenga nodos encendidos, y eso es lo que bloquea borrarlo (error_lab_running).",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
        },
        handler: async ({ providerId, provider }) => {
            const client = await clientFor(providerId, provider ?? null);
            const running = await client.listRunningLabs();
            return {
                success: true,
                total: running.length,
                running,
                message: running.length === 0
                    ? "No hay laboratorios en ejecución en el servidor."
                    : "Usa labs_stop con la ruta del laboratorio si necesitas liberarlo antes de borrarlo.",
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_add",
        description: "Añade un nodo a un laboratorio de PNetLab. Plantillas habituales: 'vpcs' (type vpcs), 'i86bi_linux_l3' (router IOL, type iol), 'i86bi_linux_l2' (switch IOL, type iol), 'c3725' (type dynamips). El nodo se crea con startup-config activada para que labs_node_config_push cargue al arrancar. VPCS ignora el startup-config: configura su IP en la consola en vivo con labs_console_send. Añade todos los nodos ANTES de cablear: editar un nodo después de conectarlo puede perder sus enlaces.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            template: zod_1.z.string().min(1).max(120).describe("Plantilla instalada (ver labs_images_list)"),
            name: zod_1.z.string().max(80).optional().describe("Nombre visible del nodo; si se omite se usa la plantilla en mayúsculas"),
            type: zod_1.z
                .enum(["iol", "qemu", "dynamips", "docker", "vpcs"])
                .optional()
                .describe("Tipo de virtualización; por defecto iol"),
            ram: zod_1.z.number().int().min(64).max(65536).optional().describe("RAM en MB; por defecto 1024"),
            cpu: zod_1.z.number().int().min(1).max(64).optional().describe("vCPU; por defecto 1"),
            ethernet: zod_1.z
                .number()
                .int()
                .min(0)
                .max(16)
                .optional()
                .describe("Grupos de interfaces ethernet; en IOL 1 grupo son e0/0..e0/3"),
            serial: zod_1.z.number().int().min(0).max(16).optional().describe("Interfaces serie; por defecto 0"),
            nvram: zod_1.z.number().int().min(1).max(65536).optional().describe("NVRAM en KB para IOL/dynamips"),
            image: zod_1.z.string().max(200).optional().describe("Imagen concreta; si se omite se usa la de la plantilla"),
            icon: zod_1.z.string().max(120).optional().describe("Icono del lienzo (Router.png, Switch.png, Desktop.png)"),
            left: zod_1.z.number().int().min(0).max(100000).optional().describe("Posición X en el lienzo; por defecto 100"),
            top: zod_1.z.number().int().min(0).max(100000).optional().describe("Posición Y en el lienzo; por defecto 200"),
            delay: zod_1.z.number().int().min(0).max(3600).optional().describe("Retardo de arranque en segundos"),
        },
        handler: async ({ providerId, provider, lab, ...node }) => {
            const client = await clientFor(providerId, provider ?? null);
            const added = await client.addNode(lab, node);
            return {
                success: true,
                lab,
                node: added,
                message: `Nodo añadido (id ${String(added.id ?? "?")}). Añade el resto de nodos y después conéctalos con labs_link_connect; ` +
                    "no vuelvas a editar los nodos después de cablear. Recuerda que en IOL los índices de interfaz son 0, 16, 32 y 48 (e0/0=0, e0/1=16, e0/2=32, e0/3=48).",
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_node_delete",
        description: "Elimina un nodo de la topología de PNetLab y sus enlaces. Es irreversible: requiere 'confirmation'='delete' y aprobación explícita del usuario. Borra el nodo ANTES de recablear sus vecinos para no perder sus enlaces.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            confirmation: zod_1.z.literal("delete").describe("Debe ser exactamente 'delete' para confirmar"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeName }) => {
            const client = await clientFor(providerId, provider ?? null);
            const node = await resolveNode(client, lab, nodeId, nodeName);
            await client.deleteNode(lab, node.id);
            return { success: true, node: { id: node.id, name: node.name }, message: `Nodo '${node.name}' eliminado con sus enlaces.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_link_connect",
        description: "Crea un enlace punto a punto entre dos interfaces de nodos del laboratorio. Acepta el índice o el nombre ('e0/1'). IMPORTANTE en IOL los índices son 0, 16, 32 y 48 (e0/0=0, e0/1=16, e0/2=32, e0/3=48); VPCS usa 0. Consulta labs_list_nodes para ver el mapa de interfaces de cada nodo. No edites nodos después de cablear.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            node1Id: zod_1.z.string().regex(/^\d+$/, "Usa el id numérico de labs_list_nodes").describe("Id numérico del primer nodo"),
            node1Interface: zod_1.z.string().min(1).max(24).describe("Interfaz del primer nodo: 'e0/1' o índice (16)"),
            node2Id: zod_1.z.string().regex(/^\d+$/, "Usa el id numérico de labs_list_nodes").describe("Id numérico del segundo nodo"),
            node2Interface: zod_1.z.string().min(1).max(24).describe("Interfaz del segundo nodo: 'e0/0' o índice (0)"),
        },
        handler: async ({ providerId, provider, lab, node1Id, node1Interface, node2Id, node2Interface }) => {
            const client = await clientFor(providerId, provider ?? null);
            const index1 = (0, LabsMcpClient_1.iolInterfaceIndex)(node1Interface);
            const index2 = (0, LabsMcpClient_1.iolInterfaceIndex)(node2Interface);
            await client.connectNodes(lab, node1Id, index1, node2Id, index2);
            return {
                success: true,
                link: {
                    from: { nodeId: node1Id, interface: node1Interface, index: index1 },
                    to: { nodeId: node2Id, interface: node2Interface, index: index2 },
                },
                message: `Conectado ${node1Id} (${node1Interface}→${index1}) con ${node2Id} (${node2Interface}→${index2}). No edites los nodos después de cablear.`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_link_disconnect",
        description: "Desconecta la interfaz de un nodo eliminando la red asociada. En un enlace punto a punto se liberan AMBOS extremos, así que basta con indicar un lado. Acepta el nombre ('e0/1') o el índice (IOL 0/16/32/48). Requiere 'confirmation'='disconnect'.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: zod_1.z.string().regex(/^\d+$/, "Usa el id numérico de labs_list_nodes").describe("Id numérico del nodo"),
            nodeInterface: zod_1.z.string().min(1).max(24).describe("Interfaz a desconectar: 'e0/1' o índice (16)"),
            confirmation: zod_1.z.literal("disconnect").describe("Debe ser exactamente 'disconnect'"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeInterface }) => {
            const client = await clientFor(providerId, provider ?? null);
            const index = (0, LabsMcpClient_1.iolInterfaceIndex)(nodeInterface);
            const networkId = await client.disconnectNodes(lab, nodeId, index);
            return {
                success: true,
                nodeId,
                interface: nodeInterface,
                index,
                networkId,
                message: `Interfaz ${nodeInterface} (${index}) del nodo ${nodeId} desconectada (red ${networkId}).`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_folder_create",
        description: "Crea una carpeta de trabajo para organizar laboratorios. 'path' es la carpeta padre (por defecto '/') y 'name' el nombre nuevo, sin barras.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            path: zod_1.z.string().max(300).optional().describe("Carpeta padre, por ejemplo /User; por defecto /"),
            name: zod_1.z.string().min(1).max(80).describe("Nombre de la carpeta nueva, sin barras"),
        },
        handler: async ({ providerId, provider, path: parent, name }) => {
            const client = await clientFor(providerId, provider ?? null);
            await client.createFolder(parent ?? "/", name);
            const folderPath = `${(parent ?? "/").replace(/\/+$/, "")}/${name}`.replace(/\/{2,}/g, "/");
            return { success: true, path: folderPath, message: `Carpeta '${name}' creada.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_folder_delete",
        description: "Elimina una carpeta de trabajo y TODO su contenido (laboratorios incluidos). Es irreversible y PNetLab la bloquea con error_folder_running si algún laboratorio de dentro está en ejecución: páralo antes con labs_stop. Requiere 'confirmation'='delete'.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            folderPath: zod_1.z.string().min(1).max(300).describe("Ruta completa de la carpeta, por ejemplo /User/laboratorios"),
            confirmation: zod_1.z.literal("delete").describe("Debe ser exactamente 'delete'"),
        },
        handler: async ({ providerId, provider, folderPath }) => {
            const client = await clientFor(providerId, provider ?? null);
            await client.deleteFolder(folderPath);
            return { success: true, folderPath, message: `Carpeta '${folderPath}' eliminada.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_clone",
        description: "Clona un laboratorio completo (topología y configuraciones) en la MISMA carpeta con un nombre nuevo. Útil para replicar un laboratorio base varias veces. 'name' es el nombre del clon sin .unl.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            name: zod_1.z.string().min(1).max(80).describe("Nombre del laboratorio clonado, sin .unl ni barras"),
        },
        handler: async ({ providerId, provider, lab, name }) => {
            const client = await clientFor(providerId, provider ?? null);
            const created = await client.cloneLab(lab, name);
            return { success: true, source: lab, name: created, message: `Laboratorio clonado como '${created}'.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_move",
        description: "Mueve un laboratorio a otra carpeta de trabajo. La carpeta destino debe existir antes (labs_folder_create). Usa '/' para la raíz.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            folder: zod_1.z.string().min(1).max(300).describe("Carpeta destino, por ejemplo /User o /"),
        },
        handler: async ({ providerId, provider, lab, folder }) => {
            const client = await clientFor(providerId, provider ?? null);
            await client.moveLab(lab, folder);
            return { success: true, lab, folder, message: `Laboratorio movido a '${folder}'.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_rename",
        description: "Renombra un laboratorio (cambia el nombre del archivo .unl). PNetLab limpia los caracteres especiales. Indica el nombre nuevo sin .unl.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            newName: zod_1.z.string().min(1).max(80).describe("Nombre nuevo sin .unl ni barras"),
        },
        handler: async ({ providerId, provider, lab, newName }) => {
            const client = await clientFor(providerId, provider ?? null);
            const name = await client.renameLab(lab, newName);
            return { success: true, lab, name, message: `Laboratorio renombrado a '${name}'.` };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_backup_download",
        description: "Exporta un laboratorio a un .zip y lo guarda en el directorio de datos del MCP (subcarpeta labs). Devuelve la ruta local y el tamaño. Sirve de copia de seguridad y hace ida y vuelta con labs_backup_upload.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
        },
        handler: async ({ providerId, provider, lab }) => {
            const client = await clientFor(providerId, provider ?? null);
            const backup = await client.downloadLab(lab);
            return {
                success: true,
                lab,
                ...backup,
                message: `Respaldo guardado en ${backup.filePath} (${backup.sizeBytes} bytes).`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_backup_upload",
        description: "Importa un laboratorio desde un .zip guardado en el directorio de datos del MCP (subcarpeta labs). La carpeta destino debe existir. Hace ida y vuelta con labs_backup_download. Requiere 'confirmation'='import'.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            file: zod_1.z.string().min(1).max(140).describe("Nombre del .zip dentro del directorio de respaldos (sin rutas)"),
            folder: zod_1.z.string().max(300).optional().describe("Carpeta destino en el servidor; por defecto /"),
            confirmation: zod_1.z.literal("import").describe("Debe ser exactamente 'import'"),
        },
        handler: async ({ providerId, provider, file, folder }) => {
            const client = await clientFor(providerId, provider ?? null);
            const imported = await client.uploadLab(file, folder ?? "/");
            return {
                success: true,
                ...imported,
                message: `Respaldo '${imported.filename}' importado en '${imported.folder}' (${imported.sizeBytes} bytes).`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_stop",
        description: "Detiene por completo un laboratorio en TODAS sus sesiones/pods abiertos: apaga sus nodos y destruye los pods, incluso los abiertos por otro usuario. Úsalo para liberar el error_lab_running antes de borrar; localízalo con labs_running_list. Requiere 'confirmation'='stop'.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            confirmation: zod_1.z.literal("stop").describe("Debe ser exactamente 'stop'"),
        },
        handler: async ({ providerId, provider, lab }) => {
            const client = await clientFor(providerId, provider ?? null);
            const result = await client.stopLab(lab);
            return {
                success: true,
                ...result,
                message: result.stoppedSessions.length === 0
                    ? `El laboratorio '${result.labPath}' no estaba en ejecución.`
                    : `Laboratorio '${result.labPath}' detenido (${result.stoppedSessions.length} sesión(es)).`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_console_send",
        description: "Escribe comandos en la consola EN VIVO de un nodo mediante el túnel Guacamole (solo escritura, no devuelve la salida). Úsalo para lo que el startup-config no puede: IPs de VPCS, subinterfaces dot1Q de IOL, 'write memory'. El nodo debe estar en ejecución y su consola admite UNA sola conexión: cierra cualquier pestaña de consola del navegador. Verifica el resultado con labs_console_read o labs_node_config_export.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            commands: zod_1.z
                .array(zod_1.z.string().max(400))
                .min(1)
                .max(40)
                .describe("Líneas a escribir en orden; cada una se envía con Enter"),
            settleMs: zod_1.z.number().int().min(0).max(30000).optional().describe("Espera inicial en ms; por defecto 2500"),
            perLineMs: zod_1.z.number().int().min(0).max(10000).optional().describe("Espera tras cada línea en ms; por defecto 700"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeName, commands, settleMs, perLineMs }) => {
            const client = await clientFor(providerId, provider ?? null);
            const node = await resolveNode(client, lab, nodeId, nodeName);
            if (node.statusText !== "running") {
                throw new errors_1.McpToolError("OPERATION_FAILED", `El nodo '${node.name}' está ${node.statusText}; enciéndelo antes de usar su consola.`);
            }
            const result = await client.consoleSend(lab, node.id, commands, { settleMs, perLineMs });
            return {
                success: true,
                node: { id: node.id, name: node.name },
                ...result,
                message: `Enviadas ${result.linesSent} línea(s) a la consola de '${node.name}'. Verifica con labs_console_read o labs_node_config_export.`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "labs_console_read",
        description: "Lee la consola EN VIVO de un nodo y devuelve una captura PNG de la pantalla del terminal. Opcionalmente escribe primero 'commands' y captura la salida, en una sola conexión (evita el conflicto de consola única). El nodo debe estar en ejecución y sin otra consola abierta. Ideal para verificar 'show', pings y el estado de arranque. AVISO: la captura no reconstruye el historial de scroll; si el terminal se ha desplazado, limpia la pantalla (por ejemplo 'clear' o un salto de línea) antes de leer para evitar una imagen desfasada.",
        inputSchema: {
            providerId: providerIdSchema,
            provider: providerSchema,
            lab: labPathSchema,
            nodeId: nodeIdSchema,
            nodeName: nodeNameSchema,
            commands: zod_1.z
                .array(zod_1.z.string().max(400))
                .max(40)
                .optional()
                .describe("Líneas a escribir antes de capturar; si se omiten solo se captura la pantalla actual"),
            settleMs: zod_1.z.number().int().min(0).max(30000).optional().describe("Espera inicial en ms; por defecto 2500"),
            captureMs: zod_1.z.number().int().min(200).max(30000).optional().describe("Tiempo de captura en ms; por defecto 3000"),
        },
        handler: async ({ providerId, provider, lab, nodeId, nodeName, commands, settleMs, captureMs }) => {
            const client = await clientFor(providerId, provider ?? null);
            const node = await resolveNode(client, lab, nodeId, nodeName);
            if (node.statusText !== "running") {
                throw new errors_1.McpToolError("OPERATION_FAILED", `El nodo '${node.name}' está ${node.statusText}; enciéndelo antes de leer su consola.`);
            }
            const png = await client.consoleRead(lab, node.id, commands ?? [], { settleMs, captureMs });
            const binary = {
                __mcpBinary: true,
                data: png,
                mimeType: "image/png",
                filename: `labs-console-${node.id}.png`,
                uri: `urn:packet-tools:labs-console:${encodeURIComponent(node.id)}`,
            };
            return binary;
        },
    }),
];
exports.labsModule = {
    id: "labs",
    prefix: "labs_",
    description: "Servidores EVE-NG y PNetLab: laboratorios, nodos, alimentación, consolas, configuraciones de arranque, snapshots, plantillas, edición de topología, carpetas y respaldos .zip.",
    tools,
};
//# sourceMappingURL=index.js.map