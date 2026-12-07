import { z } from "zod";
import { tool } from "@/agent/tools/defineTool";
import { requestContext } from "@/utils/RequestContext";
import {
  containerlabService,
  type ContainerlabActor,
} from "@/labs/containerlab/ContainerlabService";
import {
  applyPositionsToYaml,
  buildTopologyFromSpec,
  editTopologyYaml,
  generateTopologyTemplate,
  kindCatalog,
  layoutTopology,
  parseContainerlabTopology,
} from "@/labs/containerlab/topology";
import { envConfig } from "@/config/EnvConfig";

export function actorContainerlab(): ContainerlabActor {
  const ctx = requestContext.getStore();
  if (!ctx?.id) {
    throw new Error("No hay un usuario autenticado en este turno.");
  }
  return { id: ctx.id, role: String(ctx.role ?? "USER") };
}

function json(valor: unknown): string {
  return JSON.stringify(valor);
}

function resumenOperacion(operation: {
  lab: string;
  action: string;
  status: string;
  error: string | null;
  finishedAt: string | null;
  lines: Array<{ line: string; stream: string }>;
}) {
  return {
    lab: operation.lab,
    action: operation.action,
    status: operation.status,
    error: operation.error,
    finishedAt: operation.finishedAt,
    tail: operation.lines.slice(-40).map((line) => `[${line.stream}] ${line.line}`),
  };
}

function resumenLab(lab: {
  name: string;
  file: string;
  status: string;
  kindCounts: Record<string, number>;
  nodeCount: number;
  linkCount: number;
  deployed: boolean;
  runningNodes: number;
  totalNodes: number;
  needsRedeploy: boolean;
  issues: { errors: number; warnings: number };
  error: string | null;
}) {
  return {
    name: lab.name,
    file: lab.file,
    status: lab.status,
    kindCounts: lab.kindCounts,
    nodes: lab.nodeCount,
    links: lab.linkCount,
    deployed: lab.deployed,
    runningNodes: lab.runningNodes,
    totalNodes: lab.totalNodes,
    needsRedeploy: lab.needsRedeploy,
    issues: lab.issues,
    error: lab.error,
  };
}

const nameSchema = z
  .string()
  .min(1)
  .describe("Lab file name without the .clab.yml suffix (letters, numbers, '-' and '_')");

const nodeSchema = z.string().min(1).describe("Node name as declared in topology.nodes");

const yamlSchema = z.string().min(1).max(1024 * 1024).describe("Full .clab.yml content");

const positionSchema = z.object({
  x: z.number().finite().describe("Canvas X coordinate"),
  y: z.number().finite().describe("Canvas Y coordinate"),
});

const topologyNodeSchema = z.object({
  name: z
    .string()
    .min(1)
    .describe("Unique node name (letters, numbers, '-' and '_')"),
  kind: z
    .string()
    .min(1)
    .describe("Containerlab kind, for example frr, linux, nokia_srlinux or arista_ceos"),
  image: z
    .string()
    .min(1)
    .optional()
    .describe("Container image; defaults to the kind catalog image"),
  group: z.string().min(1).optional().describe("Group declared in 'groups'"),
  mgmtIpv4: z
    .string()
    .min(1)
    .optional()
    .describe("Management IPv4 address, optionally with /prefix"),
  labels: z.record(z.string(), z.string()).optional().describe("Extra node labels"),
  position: positionSchema.optional().describe("Canvas position; omitted nodes get an auto-layout"),
});

const topologyLinkSchema = z.object({
  from: z.string().min(1).describe('First endpoint, "node:interface" or "node"'),
  to: z.string().min(1).describe('Second endpoint, "node:interface" or "node"'),
  type: z.string().min(1).optional().describe("Link type, for example veth or macvlan"),
});

const topologyGroupSchema = z.object({
  name: z.string().min(1).describe("Group name referenced by topologyNodeSchema.group"),
  kind: z.string().min(1).optional().describe("Default kind for the group nodes"),
  image: z.string().min(1).optional().describe("Default image for the group nodes"),
});

export const clabCapabilitiesTool = tool(
  async () => {
    const capabilities = await containerlabService.capabilities(true);
    return json({ success: capabilities.containerlab.available, capabilities });
  },
  {
    name: "clab_capabilities",
    description:
      "Checks the Containerlab environment: enabled flag, local/WSL/SSH mode, Docker and containerlab versions, labs root and pending requirements. Use it before blaming a lab operation.",
    schema: z.object({}),
  },
);

export const clabListTool = tool(
  async () => {
    const actor = actorContainerlab();
    const labs = await containerlabService.listLabs(actor);
    return json({
      success: true,
      labs: labs.map(resumenLab),
      message:
        labs.length === 0
          ? "No hay laboratorios .clab.yml en la raíz configurada."
          : "El estado 'deployed' proviene de 'containerlab inspect', no de la base de datos.",
    });
  },
  {
    name: "clab_list",
    description:
      "Lists Containerlab labs found as .clab.yml files, with node/link counts, parsed issue counters and live deployed state from 'containerlab inspect --all'.",
    schema: z.object({}),
  },
);

export const clabGetTool = tool(
  async ({ name }) => {
    const actor = actorContainerlab();
    const lab = await containerlabService.getLab(actor, name);
    return json({
      success: true,
      lab: lab.lab,
      topology: lab.topology,
      status: lab.status,
      operation: lab.operation ? resumenOperacion(lab.operation) : null,
      needsRedeploy: lab.needsRedeploy,
    });
  },
  {
    name: "clab_get",
    description:
      "Returns one Containerlab lab: parsed topology, live runtime status (nodes, state, health, IPs) and the last operation. Does not return the raw YAML; use clab_get_topology for that.",
    schema: z.object({ name: nameSchema }),
  },
);

export const clabGetTopologyTool = tool(
  async ({ name }) => {
    const actor = actorContainerlab();
    const lab = await containerlabService.getLab(actor, name);
    return json({
      success: true,
      name: lab.name,
      yaml: lab.yaml,
      topology: lab.topology,
      issues: lab.topology.issues,
    });
  },
  {
    name: "clab_get_topology",
    description:
      "Returns the raw YAML of a saved Containerlab lab plus the parsed topology (nodes, links, positions, kinds, issues). Read it before editing the file.",
    schema: z.object({ name: nameSchema }),
  },
);

export const clabValidateTool = tool(
  async ({ yaml }) => {
    const topology = parseContainerlabTopology(yaml, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    const errors = topology.issues.filter((issue) => issue.severity === "error");
    return json({
      success: errors.length === 0,
      valid: errors.length === 0,
      name: topology.name,
      nodes: topology.nodes.length,
      links: topology.links.length,
      issues: topology.issues,
      message:
        errors.length === 0
          ? "El YAML es válido."
          : `El YAML tiene ${errors.length} error(es); corrígelos antes de guardar o desplegar.`,
    });
  },
  {
    name: "clab_validate",
    description:
      "Validates Containerlab YAML without touching disk: lab/node names, node count, links in brief and extended format, inheritance (node > group > kind > defaults) and YAML syntax with line/column.",
    schema: z.object({ yaml: yamlSchema }),
  },
);

export const clabTemplatesTool = tool(
  async () =>
    json({ success: true, templates: containerlabService.templates(), kinds: kindCatalog() }),
  {
    name: "clab_templates",
    description:
      "Lists the available topology templates (blank, frr-pair, linux-pair, spine-leaf) and the kind catalog with default images and console commands.",
    schema: z.object({}),
  },
);

export const clabGenerateTopologyTool = tool(
  async ({ template, name }) => {
    const yaml = generateTopologyTemplate(template, name);
    const topology = parseContainerlabTopology(yaml, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    return json({
      success: topology.issues.every((issue) => issue.severity !== "error"),
      yaml,
      topology,
      message: "Plantilla generada. Revísala y guárdala con clab_save_topology.",
    });
  },
  {
    name: "clab_generate_topology",
    description:
      "Generates a valid .clab.yml from a template (blank, frr-pair, linux-pair, spine-leaf) with graph-posX/graph-posY labels. Pure: it does not write files.",
    schema: z.object({
      template: z.enum(["blank", "frr-pair", "linux-pair", "spine-leaf"]),
      name: nameSchema,
    }),
  },
);

export const clabLayoutTool = tool(
  async ({ name, yaml }) => {
    let contenido = yaml ?? null;
    let labName = name ?? null;
    if (!contenido) {
      if (!labName) throw new Error("Indica 'name' (laboratorio guardado) o 'yaml'.");
      const actor = actorContainerlab();
      const lab = await containerlabService.getLab(actor, labName);
      contenido = lab.yaml;
      labName = lab.name;
    }
    const topology = parseContainerlabTopology(contenido, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    const errores = topology.issues.filter((issue) => issue.severity === "error");
    if (errores.length > 0) {
      throw new Error(`No se puede hacer layout de un YAML inválido: ${errores[0].message}`);
    }
    const positions = layoutTopology(topology);
    const finalYaml = applyPositionsToYaml(contenido, positions);
    const finalTopology = parseContainerlabTopology(finalYaml, {
      maxNodes: envConfig.CONTAINERLAB_MAX_NODES,
    });
    return json({
      success: true,
      name: labName ?? finalTopology.name,
      yaml: finalYaml,
      positions,
      topology: finalTopology,
      message:
        "Layout calculado sin escribir en disco. Usa clab_save_topology (o positions en la UI) para persistirlo.",
    });
  },
  {
    name: "clab_layout",
    description:
      "Computes a deterministic auto-layout (280x190 grid, centered per layer) for nodes without graph-posX/graph-posY and returns the YAML with positions applied. Pure: it does not save.",
    schema: z.object({ name: nameSchema.optional(), yaml: yamlSchema.optional() }),
  },
);

export const clabDesignTopologyTool = tool(
  async ({ name, nodes, links, groups, save, overwrite }) => {
    const actor = actorContainerlab();
    const resultado = buildTopologyFromSpec(
      { name, nodes, links, groups, autoLayout: true },
      { maxNodes: envConfig.CONTAINERLAB_MAX_NODES },
    );
    let saved = false;
    if (save !== false) {
      await containerlabService.saveLab(actor, {
        name: resultado.name,
        yaml: resultado.yaml,
        overwrite: overwrite === true,
      });
      saved = true;
    }
    return json({
      success: true,
      name: resultado.name,
      yaml: resultado.yaml,
      topology: resultado.topology,
      issues: resultado.topology.issues,
      saved,
      message: saved
        ? `Esquema '${resultado.name}' guardado en disco. Ábrelo en /dashboard/containerlab o despliégalo con clab_deploy (requiere aprobación).`
        : `Esquema '${resultado.name}' generado sin guardar (save=false).`,
    });
  },
  {
    name: "clab_design_topology",
    description:
      "Designs a complete Containerlab topology from structured nodes, links and groups and returns a valid .clab.yml with canvas positions (graph-posX/graph-posY). Uses catalog default images when 'image' is omitted, validates names, kinds and links, and saves the lab by default (atomic write, no deploy). Set overwrite=true only when the user agreed to replace an existing lab.",
    schema: z.object({
      name: nameSchema,
      nodes: z.array(topologyNodeSchema).min(1),
      links: z.array(topologyLinkSchema).optional(),
      groups: z.array(topologyGroupSchema).optional(),
      save: z
        .boolean()
        .optional()
        .describe("Save the file under the labs root (default true). false only previews the YAML"),
      overwrite: z
        .boolean()
        .optional()
        .describe("Replace an existing lab file; only with explicit user consent"),
    }),
  },
);

export const clabEditTopologyTool = tool(
  async ({ name, yaml, addNodes, addLinks, removeNodes, removeLinks, overwrite, save }) => {
    const actor = actorContainerlab();
    const edits = { addNodes, addLinks, removeNodes, removeLinks };
    const maxNodes = envConfig.CONTAINERLAB_MAX_NODES;
    if (!name && !yaml) throw new Error("Indica 'name' (laboratorio guardado) o 'yaml'.");

    if (yaml && name) {
      if (overwrite !== true) {
        throw new Error(
          `Para reemplazar el lab '${name}' con YAML externo pasa overwrite=true; para editarlo en su sitio omite 'yaml' y usa solo 'name'.`,
        );
      }
      const editado = editTopologyYaml(yaml, edits, { maxNodes });
      if (save === false) {
        return json({
          success: true,
          name,
          yaml: editado.yaml,
          topology: editado.topology,
          issues: editado.topology.issues,
          saved: false,
          changes: editado.changes,
          message: "Esquema editado en memoria sin escribir (save=false).",
        });
      }
      await containerlabService.saveLab(actor, {
        name,
        yaml: editado.yaml,
        overwrite: true,
      });
      return json({
        success: true,
        name,
        yaml: editado.yaml,
        topology: editado.topology,
        issues: editado.topology.issues,
        saved: true,
        changes: editado.changes,
        message: `Lab '${name}' reemplazado con el YAML editado. Despliega con clab_deploy (requiere aprobación) para aplicar los cambios.`,
      });
    }

    if (name) {
      if (save === false) {
        const lab = await containerlabService.getLab(actor, name);
        const editado = editTopologyYaml(lab.yaml, edits, { maxNodes });
        return json({
          success: true,
          name: lab.name,
          yaml: editado.yaml,
          topology: editado.topology,
          issues: editado.topology.issues,
          saved: false,
          changes: editado.changes,
          message: "Esquema editado en memoria sin escribir (save=false).",
        });
      }
      const resultado = await containerlabService.editLab(actor, name, edits);
      return json({
        success: true,
        name,
        yaml: resultado.yaml,
        topology: resultado.topology,
        issues: resultado.topology.issues,
        saved: true,
        changes: resultado.changes,
        message: `Esquema '${name}' editado y guardado. Despliega con clab_deploy (requiere aprobación) para aplicar los cambios.`,
      });
    }

    const editado = editTopologyYaml(String(yaml), edits, { maxNodes });
    return json({
      success: true,
      name: editado.topology.name,
      yaml: editado.yaml,
      topology: editado.topology,
      issues: editado.topology.issues,
      saved: false,
      changes: editado.changes,
      message: "Esquema editado en memoria (sin 'name' no se escribe en disco).",
    });
  },
  {
    name: "clab_edit_topology",
    description:
      "Edits an existing Containerlab topology without rewriting the YAML by hand: adds nodes/links and removes nodes (with their links) or links, preserving comments and order. With only 'name' it reads, edits and writes the saved lab atomically (one lock, no read-modify-write race) and reports real change counts. With only 'yaml' it edits in memory and does not save. With both, it replaces the saved lab and requires overwrite=true; otherwise it fails and asks to omit 'yaml' and use 'name' to edit in place. It never deploys.",
    schema: z.object({
      name: nameSchema.optional(),
      yaml: yamlSchema.optional(),
      addNodes: z.array(topologyNodeSchema).optional(),
      addLinks: z.array(topologyLinkSchema).optional(),
      removeNodes: z.array(z.string().min(1)).optional(),
      removeLinks: z.array(topologyLinkSchema.pick({ from: true, to: true })).optional(),
      overwrite: z
        .boolean()
        .optional()
        .describe("Required only with both 'name' and 'yaml': replace that saved lab with the external YAML"),
      save: z
        .boolean()
        .optional()
        .describe("Write the result (default true when 'name' is known); false edits in memory"),
    }),
  },
);

export const clabSaveTopologyTool = tool(
  async ({ name, yaml, overwrite }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.saveLab(actor, {
      name: name ?? null,
      yaml,
      overwrite: overwrite === true,
    });
    return json({
      success: true,
      lab: resumenLab(resultado.lab),
      topology: resultado.topology,
      yaml: resultado.yaml,
      message: "Laboratorio guardado en disco (escritura atómica).",
    });
  },
  {
    name: "clab_save_topology",
    description:
      "Validates and saves a .clab.yml under the labs root (atomic write). Reversible file write; it does not deploy. Set overwrite=true only when the user agreed to replace an existing lab.",
    schema: z.object({
      name: nameSchema.optional(),
      yaml: yamlSchema,
      overwrite: z.boolean().optional(),
    }),
  },
);

export const clabDeployTool = tool(
  async ({ name, reconfigure }) => {
    const actor = actorContainerlab();
    const operation = await containerlabService.deployAndWait(actor, name, {
      reconfigure: reconfigure === true,
    });
    return json({
      success: operation.status === "succeeded",
      operation: resumenOperacion(operation),
      message:
        operation.status === "succeeded"
          ? "Despliegue completado. El inventario temporal se sincronizó si CONTAINERLAB_SYNC_INVENTORY está activo."
          : "El despliegue no terminó correctamente; revisa 'tail' y el estado real con clab_get.",
    });
  },
  {
    name: "clab_deploy",
    description:
      "Deploys a Containerlab lab from its .clab.yml and waits for the result (long operation). Requires explicit approval because it creates containers. Use reconfigure=true to recreate containers whose config changed.",
    schema: z.object({
      name: nameSchema,
      reconfigure: z.boolean().optional(),
    }),
  },
);

export const clabDestroyTool = tool(
  async ({ name, confirmName }) => {
    const actor = actorContainerlab();
    const confirmacion = String(confirmName ?? "").trim();
    if (confirmacion !== name) {
      throw new Error(
        `Confirmación incorrecta: para destruir '${name}' repite el nombre exacto en 'confirmName'.`,
      );
    }
    const operation = await containerlabService.destroyAndWait(actor, name, {
      confirmation: confirmacion,
    });
    return json({
      success: operation.status === "succeeded",
      operation: resumenOperacion(operation),
      message:
        operation.status === "succeeded"
          ? "Laboratorio destruido y conexiones temporales eliminadas. El archivo .clab.yml se conserva."
          : "La destrucción no terminó correctamente; revisa 'tail'.",
    });
  },
  {
    name: "clab_destroy",
    description:
      "Destroys the running containers of a Containerlab lab (keeps the .clab.yml). Dangerous and irreversible for runtime state: requires 'confirmName' exactly equal to the lab name and HITL approval.",
    schema: z.object({
      name: nameSchema,
      confirmName: z.string().describe("Exact lab name as destructive confirmation"),
    }),
  },
);

async function accionLab(name: string, accion: "start" | "stop" | "restart") {
  const actor = actorContainerlab();
  const status = await containerlabService.lifecycle(actor, name, accion);
  return json({
    success: true,
    action: accion,
    status,
    message: `Acción '${accion}' aplicada. El estado mostrado es el real de 'containerlab inspect'.`,
  });
}

export const clabStartTool = tool(
  async ({ name }) => accionLab(name, "start"),
  {
    name: "clab_start",
    description:
      "Starts the containers of an existing (already deployed) Containerlab lab. Reversible; it does not redeploy configuration.",
    schema: z.object({ name: nameSchema }),
  },
);

export const clabStopTool = tool(
  async ({ name }) => accionLab(name, "stop"),
  {
    name: "clab_stop",
    description:
      "Stops the containers of a Containerlab lab without destroying them. Running configurations can be lost if the node does not persist state.",
    schema: z.object({ name: nameSchema }),
  },
);

export const clabRestartTool = tool(
  async ({ name }) => accionLab(name, "restart"),
  {
    name: "clab_restart",
    description:
      "Restarts the containers of a Containerlab lab (stop + start) and returns the real state afterwards.",
    schema: z.object({ name: nameSchema }),
  },
);

export const clabNodeActionTool = tool(
  async ({ name, node, action }) => {
    const actor = actorContainerlab();
    const status = await containerlabService.nodeAction(actor, name, node, action);
    return json({
      success: true,
      node,
      action,
      status,
      message: `Acción '${action}' aplicada al nodo '${node}'.`,
    });
  },
  {
    name: "clab_node_action",
    description:
      "Starts, stops, restarts, pauses or unpauses a single Containerlab node. pause/unpause use docker pause/unpause; the rest use 'containerlab <action> --node'.",
    schema: z.object({
      name: nameSchema,
      node: nodeSchema,
      action: z.enum(["start", "stop", "restart", "pause", "unpause"]),
    }),
  },
);

export const clabNodeLogsTool = tool(
  async ({ name, node, tail }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.nodeLogs(actor, name, node, tail ?? 200);
    return json({
      success: true,
      node: resultado.node,
      container: resultado.container,
      logs: resultado.logs.slice(-20_000),
      message: "Logs del contenedor del nodo. Diagnostica antes de cambiar el YAML.",
    });
  },
  {
    name: "clab_node_logs",
    description:
      "Returns the last N lines of the Docker logs of a Containerlab node container. Use it to diagnose why a node failed to start before changing the topology.",
    schema: z.object({
      name: nameSchema,
      node: nodeSchema,
      tail: z.number().int().min(1).max(5000).optional(),
    }),
  },
);

export const clabExecTool = tool(
  async ({ name, node, command }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.exec(actor, name, node, command);
    return json({
      success: true,
      node: resultado.node,
      container: resultado.container,
      command: resultado.command,
      output: resultado.output.slice(-20_000),
      message:
        "Lee la salida devuelta: no des por aplicado un comando que no aparezca en ella.",
    });
  },
  {
    name: "clab_exec",
    description:
      "Runs one shell command inside a Containerlab node container (docker exec sh -lc) and returns its output. Dangerous and requires HITL approval; a blocklist rejects mass deletion, host reboot and runtime manipulation.",
    schema: z.object({
      name: nameSchema,
      node: nodeSchema,
      command: z.string().min(1).max(4000),
    }),
  },
);

export const clabSaveConfigTool = tool(
  async ({ name, node }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.saveConfig(actor, name, node ?? null);
    return json({
      success: true,
      name,
      node: node ?? null,
      output: resultado.output.slice(-20_000),
      message: resultado.message,
    });
  },
  {
    name: "clab_save_config",
    description:
      "Runs 'containerlab save' to copy running node configurations into startup-config (optionally filtered to one node). Reversible; it does not restart nodes.",
    schema: z.object({ name: nameSchema, node: nodeSchema.optional() }),
  },
);

export const clabImpairmentSetTool = tool(
  async ({ name, node, interface: iface, delay, jitter, loss, rate, corruption }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.setImpairment(actor, name, {
      node,
      interface: iface,
      delay,
      jitter,
      loss,
      rate,
      corruption,
    });
    return json({
      success: true,
      node: resultado.node,
      interface: iface,
      output: resultado.output,
      message: "Emulación de red aplicada con containerlab tools netem.",
    });
  },
  {
    name: "clab_impairment_set",
    description:
      "Applies netem impairments (delay, jitter, loss, rate, corruption) to a node interface. Reversible with clab_impairment_reset.",
    schema: z.object({
      name: nameSchema,
      node: nodeSchema,
      interface: z.string().min(1).describe("Interface name or alias, for example eth1 or e1-1"),
      delay: z.union([z.string(), z.number()]).optional(),
      jitter: z.union([z.string(), z.number()]).optional(),
      loss: z.union([z.string(), z.number()]).optional(),
      rate: z.union([z.string(), z.number()]).optional(),
      corruption: z.union([z.string(), z.number()]).optional(),
    }),
  },
);

export const clabImpairmentShowTool = tool(
  async ({ name, node }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.showImpairments(actor, name, node ?? null);
    return json({ success: true, entries: resultado });
  },
  {
    name: "clab_impairment_show",
    description:
      "Shows the active netem impairments of one node or of every running node in the lab.",
    schema: z.object({ name: nameSchema, node: nodeSchema.optional() }),
  },
);

export const clabImpairmentResetTool = tool(
  async ({ name, node, interface: iface }) => {
    const actor = actorContainerlab();
    const resultado = await containerlabService.resetImpairment(actor, name, {
      node,
      interface: iface,
    });
    return json({
      success: true,
      node: resultado.node,
      interface: iface,
      output: resultado.output,
      message: "Emulación de red restablecida.",
    });
  },
  {
    name: "clab_impairment_reset",
    description: "Removes the netem impairment from a Containerlab node interface. Reversible.",
    schema: z.object({
      name: nameSchema,
      node: nodeSchema,
      interface: z.string().min(1),
    }),
  },
);

export const clabLinkStateTool = tool(
  async ({ name, endpoints, up }) => {
    const actor = actorContainerlab();
    const resultados = await containerlabService.setLinkState(actor, name, endpoints, up);
    return json({
      success: resultados.every((resultado) => resultado.ok),
      up,
      results: resultados,
      message: `Enlaces ${up ? "levantados" : "caídos"}. Las interfaces se resolvieron por nombre o alias.`,
    });
  },
  {
    name: "clab_link_state",
    description:
      "Brings one or more Containerlab endpoints up or down (ip link set). Endpoints are resolved to real interface names through 'containerlab inspect interfaces'. Reversible.",
    schema: z.object({
      name: nameSchema,
      endpoints: z
        .array(z.object({ node: z.string().min(1), interface: z.string().min(1) }))
        .min(1)
        .max(64),
      up: z.boolean(),
    }),
  },
);

export const clabInventorySyncTool = tool(
  async ({ name }) => {
    const actor = actorContainerlab();
    const devices = await containerlabService.syncInventory(actor, name);
    return json({
      success: true,
      devices,
      message:
        "Inventario temporal sincronizado: los nodos en ejecución con IPv4 quedan como conexiones SSH en el módulo de Conexiones. Nunca se devuelven contraseñas.",
    });
  },
  {
    name: "clab_inventory_sync",
    description:
      "Creates or updates temporary SSH connections (DeviceProviders) for the running nodes of a lab that have an IPv4 address. Passwords are never returned.",
    schema: z.object({ name: nameSchema }),
  },
);

export const CONTAINERLAB_TOOLS = [
  clabCapabilitiesTool,
  clabListTool,
  clabGetTool,
  clabGetTopologyTool,
  clabValidateTool,
  clabTemplatesTool,
  clabGenerateTopologyTool,
  clabLayoutTool,
  clabDesignTopologyTool,
  clabEditTopologyTool,
  clabSaveTopologyTool,
  clabDeployTool,
  clabDestroyTool,
  clabStartTool,
  clabStopTool,
  clabRestartTool,
  clabNodeActionTool,
  clabNodeLogsTool,
  clabExecTool,
  clabSaveConfigTool,
  clabImpairmentSetTool,
  clabImpairmentShowTool,
  clabImpairmentResetTool,
  clabLinkStateTool,
  clabInventorySyncTool,
];
