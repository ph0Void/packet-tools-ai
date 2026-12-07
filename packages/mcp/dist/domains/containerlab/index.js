"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.containerlabModule = void 0;
const zod_1 = require("zod");
const ToolRegistry_1 = require("../../core/ToolRegistry.js");
const errors_1 = require("../../core/errors.js");
const ContainerlabClient_1 = require("./ContainerlabClient.js");
const topology_1 = require("./topology.js");
const connectionIdSchema = zod_1.z
    .string()
    .optional()
    .describe("Id of a SIMULATION/CONTAINERLAB profile saved with connections_save. Omit to use the default profile or the local/WSL environment.");
const labSchema = zod_1.z
    .string()
    .min(1)
    .max(63)
    .describe("Lab name (letters, numbers, '_' and '-'). The topology file is <labsDir>/<lab>.clab.yml.");
const nodeSchema = zod_1.z
    .string()
    .min(1)
    .max(128)
    .describe("Node name from containerlab_nodes_list");
const ifaceSchema = zod_1.z
    .string()
    .min(1)
    .max(64)
    .describe("Container interface name, for example eth1 or Ethernet1");
const yamlSchema = zod_1.z
    .string()
    .min(1)
    .max(1_000_000)
    .describe("Containerlab topology YAML");
async function withClient(connectionId, action) {
    const config = await (0, ContainerlabClient_1.resolveContainerlabConfig)(connectionId ?? null);
    const client = await ContainerlabClient_1.ContainerlabClient.create(config);
    try {
        return await action(client);
    }
    finally {
        await client.close().catch(() => undefined);
    }
}
function nodeActionTool(name, action, description) {
    return (0, ToolRegistry_1.defineTool)({
        name,
        description,
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: nodeSchema,
        },
        handler: async ({ connectionId, lab, node }) => withClient(connectionId, async (client) => {
            const result = await client.nodeAction(lab, node, action);
            return { success: true, ...result };
        }),
    });
}
const tools = [
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_capabilities",
        description: "Reports whether Containerlab is usable from this MCP: mode (local, WSL2 or SSH), platform, WSL distribution, Docker and Containerlab versions, labs directory and the Spanish requirements that are missing. It never claims availability when a check fails.",
        inputSchema: {
            connectionId: connectionIdSchema,
        },
        handler: async ({ connectionId }) => {
            const status = await (0, ContainerlabClient_1.getContainerlabStatus)(connectionId ?? null);
            return {
                success: true,
                ...status,
                message: status.available
                    ? `Containerlab disponible en modo ${status.mode}.`
                    : `Containerlab no está disponible todavía: ${status.requirements.join(" ")}`,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_list",
        description: "Lists the Containerlab topology files (*.clab.yml) in the labs directory with node/link counts and whether the YAML is valid.",
        inputSchema: {
            connectionId: connectionIdSchema,
        },
        handler: async ({ connectionId }) => withClient(connectionId, async (client) => {
            const labs = await client.list();
            return {
                success: true,
                mode: client.runner.mode,
                total: labs.length,
                labs,
            };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_inspect",
        description: "Runs 'containerlab inspect --format json' on a deployed lab and returns its containers with derived node names, state, health and IPv4 addresses.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const nodes = await client.inspect(lab);
            return { success: true, lab, total: nodes.length, nodes };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_nodes_list",
        description: "Lists the deployed nodes of a lab (container name, node name, kind, image, state, health and IPv4). Use it before node operations.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const nodes = await client.inspect(lab);
            return { success: true, lab, total: nodes.length, nodes };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_get_topology",
        description: "Reads the raw YAML of a lab topology. If the file does not exist it lists the available labs.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const content = await client.getTopology(lab);
            return {
                success: true,
                lab,
                file: (0, topology_1.labFileName)(lab),
                bytes: Buffer.byteLength(content, "utf8"),
                content,
            };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_save_topology",
        description: "Validates and writes <labsDir>/<lab>.clab.yml. It never overwrites an invalid YAML. Requires explicit user approval.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            content: yamlSchema,
            confirmation: zod_1.z
                .literal("save")
                .describe("Must be exactly 'save' to confirm writing the topology file"),
        },
        handler: async ({ connectionId, lab, content }) => withClient(connectionId, async (client) => {
            const result = await client.saveTopology(lab, content);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_delete_topology",
        description: "Deletes the topology file of a lab. It does not destroy running containers. Requires explicit user approval.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            confirmation: zod_1.z
                .literal("delete")
                .describe("Must be exactly 'delete' to confirm deleting the topology file"),
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const result = await client.deleteTopology(lab);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_validate_topology",
        description: "Validates a topology YAML without touching the system: lab/node names, node/link counts, endpoints, and node > group > kind > defaults resolution. Returns errors and warnings with line/column.",
        inputSchema: {
            yaml: yamlSchema,
        },
        handler: async ({ yaml }) => {
            const parsed = (0, topology_1.parseTopology)(yaml);
            return {
                success: true,
                valid: parsed.errors.length === 0,
                name: parsed.name,
                prefix: parsed.prefix,
                errors: parsed.errors,
                warnings: parsed.warnings,
                nodes: parsed.nodes.map((node) => ({
                    name: node.name,
                    kind: node.kind,
                    image: node.image,
                    type: node.type,
                    startupConfig: node.startupConfig,
                    group: node.group,
                    position: node.position,
                    level: node.level,
                })),
                links: parsed.links,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_layout_topology",
        description: "Assigns deterministic graph positions (280x190 grid, 40px margin) to nodes without graph-posX/graph-posY and returns the comment-preserving YAML with the labels applied. Levels: super-spine 0, spine 1, leaf 2, host/linux 3, rest 2.",
        inputSchema: {
            yaml: yamlSchema,
        },
        handler: async ({ yaml }) => {
            const parsed = (0, topology_1.parseTopology)(yaml);
            if (parsed.errors.length > 0) {
                const first = parsed.errors[0];
                throw (0, errors_1.validationError)(`No se puede calcular el layout de un YAML inválido: ${first.message}${first.line ? ` (línea ${first.line}, columna ${first.column})` : ""}`, "Corrige el YAML con containerlab_validate_topology y vuelve a intentarlo.");
            }
            const positions = (0, topology_1.layoutTopology)(parsed);
            const updated = (0, topology_1.applyPositions)(yaml, positions);
            return {
                success: true,
                moved: Object.keys(positions).length,
                positions,
                yaml: updated,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_generate_topology",
        description: "Generates a valid Containerlab topology YAML with graph positions: blank, frr-pair, linux-pair or spine-leaf (2 Arista cEOS + 3 Nokia SR Linux, spines fully meshed to leaves).",
        inputSchema: {
            template: zod_1.z
                .enum(["blank", "frr-pair", "linux-pair", "spine-leaf"])
                .describe("Topology template to generate"),
            name: zod_1.z
                .string()
                .min(1)
                .max(63)
                .describe("Lab name (letters, numbers, '_' and '-')"),
        },
        handler: async ({ template, name }) => {
            const yaml = (0, topology_1.generateTopology)(template, name);
            const parsed = (0, topology_1.parseTopology)(yaml);
            return {
                success: true,
                template,
                name: parsed.name,
                yaml,
                valid: parsed.errors.length === 0,
                nodes: parsed.nodes.length,
                links: parsed.links.length,
                errors: parsed.errors,
            };
        },
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_deploy",
        description: "Deploys a lab with 'containerlab deploy -t <file>' (optionally --reconfigure). Requires explicit user approval. The deploy timeout is MCP_CONTAINERLAB_DEPLOY_TIMEOUT_MS.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            reconfigure: zod_1.z
                .boolean()
                .optional()
                .describe("Pass --reconfigure to recreate changed containers"),
            confirmation: zod_1.z
                .literal("deploy")
                .describe("Must be exactly 'deploy' to confirm the deployment"),
        },
        handler: async ({ connectionId, lab, reconfigure }) => withClient(connectionId, async (client) => {
            const result = await client.deploy(lab, { reconfigure });
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_destroy",
        description: "Destroys a lab with 'containerlab destroy -t <file>' and optionally removes its data with --cleanup. Requires explicit user approval.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            cleanup: zod_1.z
                .boolean()
                .optional()
                .describe("Pass --cleanup to remove the lab directory and saved data"),
            confirmation: zod_1.z
                .literal("destroy")
                .describe("Must be exactly 'destroy' to confirm the destructive action"),
        },
        handler: async ({ connectionId, lab, cleanup }) => withClient(connectionId, async (client) => {
            const result = await client.destroy(lab, { cleanup });
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_start",
        description: "Starts all containers of a deployed lab with 'docker start'. Use containerlab_deploy for a new deployment.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const result = await client.start(lab);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_stop",
        description: "Stops all containers of a deployed lab with 'docker stop'. Requires explicit user approval when used on a lab with unsaved configuration.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const result = await client.stop(lab);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_restart",
        description: "Restarts all containers of a deployed lab with 'docker restart'. Requires explicit user approval when used on a lab with unsaved configuration.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
        },
        handler: async ({ connectionId, lab }) => withClient(connectionId, async (client) => {
            const result = await client.restart(lab);
            return { success: true, ...result };
        }),
    }),
    nodeActionTool("containerlab_node_start", "start", "Starts one lab node with the Containerlab node lifecycle commands (requires Containerlab >= 0.75). Prefer containerlab_start to start the whole lab."),
    nodeActionTool("containerlab_node_stop", "stop", "Stops one lab node with the Containerlab node lifecycle commands (requires Containerlab >= 0.75). It can lose unsaved configuration; require explicit user approval."),
    nodeActionTool("containerlab_node_restart", "restart", "Restarts one lab node with the Containerlab node lifecycle commands (requires Containerlab >= 0.75). It can lose unsaved configuration; require explicit user approval."),
    nodeActionTool("containerlab_node_pause", "pause", "Pauses one node container with 'docker pause'. Running sessions may stall."),
    nodeActionTool("containerlab_node_unpause", "unpause", "Resumes one paused node container with 'docker unpause'."),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_node_logs",
        description: "Returns the last N Docker log lines (1-1000) of one lab node container.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: nodeSchema,
            tail: zod_1.z
                .number()
                .int()
                .min(1)
                .max(1000)
                .optional()
                .describe("Number of lines to return (default 200)"),
        },
        handler: async ({ connectionId, lab, node, tail }) => withClient(connectionId, async (client) => {
            const result = await client.nodeLogs(lab, node, tail ?? 200);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_exec",
        description: "Runs a shell command inside a node container with 'docker exec <ctr> sh -lc <command>'. Destructive host commands are blocked. Requires explicit user approval.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: nodeSchema,
            command: zod_1.z
                .string()
                .min(1)
                .max(2000)
                .describe("Command to run inside the container, for example 'ip addr show'"),
            confirmation: zod_1.z
                .literal("exec")
                .describe("Must be exactly 'exec' to confirm running the command"),
        },
        handler: async ({ connectionId, lab, node, command }) => withClient(connectionId, async (client) => {
            const result = await client.exec(lab, node, command);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_save_config",
        description: "Saves the running configuration of all lab nodes or of one node ('containerlab save -t <file> [--node-filter <node>]').",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: zod_1.z
                .string()
                .max(128)
                .optional()
                .describe("Node filter; omit it to save every node"),
        },
        handler: async ({ connectionId, lab, node }) => withClient(connectionId, async (client) => {
            const result = await client.saveConfig(lab, node);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_interfaces",
        description: "Inspects the links and interfaces of a deployed lab with 'containerlab inspect interfaces -f json', optionally filtered to one node.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: zod_1.z
                .string()
                .max(128)
                .optional()
                .describe("Node name or container name; omit it for every node"),
        },
        handler: async ({ connectionId, lab, node }) => withClient(connectionId, async (client) => {
            const result = await client.interfaces(lab, node);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_images",
        description: "Lists the Docker images available in the configured environment with 'docker images --format {{json .}}', including their labels and sizes.",
        inputSchema: {
            connectionId: connectionIdSchema,
        },
        handler: async ({ connectionId }) => withClient(connectionId, async (client) => {
            const result = await client.images();
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_set_link_impairment",
        description: "Applies a netem qdisc (delay, jitter, loss %, corruption %, rate) to a container interface with 'tc qdisc replace'. It changes lab traffic immediately.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: nodeSchema,
            interface: ifaceSchema,
            delay: zod_1.z
                .string()
                .optional()
                .describe("Delay with unit, for example 100ms, 1s or 500us"),
            jitter: zod_1.z
                .string()
                .optional()
                .describe("Jitter with unit, for example 10ms"),
            loss: zod_1.z.number().min(0).max(100).optional().describe("Packet loss percentage"),
            corruption: zod_1.z
                .number()
                .min(0)
                .max(100)
                .optional()
                .describe("Packet corruption percentage"),
            rate: zod_1.z
                .number()
                .min(0)
                .max(100_000_000)
                .optional()
                .describe("Bandwidth limit in bytes per second"),
        },
        handler: async ({ connectionId, lab, node, interface: iface, ...netem }) => withClient(connectionId, async (client) => {
            const result = await client.netemSet(lab, node, iface, netem);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_show_link_impairments",
        description: "Shows the current qdisc of a container interface with 'tc qdisc show dev <iface>'.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: nodeSchema,
            interface: ifaceSchema,
        },
        handler: async ({ connectionId, lab, node, interface: iface }) => withClient(connectionId, async (client) => {
            const result = await client.netemShow(lab, node, iface);
            return { success: true, ...result };
        }),
    }),
    (0, ToolRegistry_1.defineTool)({
        name: "containerlab_reset_link_impairment",
        description: "Removes the netem qdisc from a container interface with 'tc qdisc del dev <iface> root'. Requires explicit user approval when used on a lab under test.",
        inputSchema: {
            connectionId: connectionIdSchema,
            lab: labSchema,
            node: nodeSchema,
            interface: ifaceSchema,
        },
        handler: async ({ connectionId, lab, node, interface: iface }) => withClient(connectionId, async (client) => {
            const result = await client.netemReset(lab, node, iface);
            return { success: true, ...result };
        }),
    }),
];
exports.containerlabModule = {
    id: "containerlab",
    prefix: "containerlab_",
    description: "Containerlab labs: topology YAML, deploy/destroy, nodes, consoles, interfaces, images and link impairments.",
    tools,
};
//# sourceMappingURL=index.js.map