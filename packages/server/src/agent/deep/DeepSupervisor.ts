import { ToolLoopAgent, hasToolCall, isStepCount } from "ai";
import { buildSystemPrompt, getModelProviderWithMeta } from "../Model";
import { searchKnowledgeBaseTool, searchWebTool } from "../knowledge/Tool";
import { buildNetworkSubAgents } from "./subagents";
import { deepTurnContextSchema, type DeepTurnContext } from "./context";
import { readSkillTool } from "../skills/tools";
import { buildSkillsCatalog } from "../skills/loader";
import { PLAN_MODE_PROMPT } from "../plan/Promt";
import { proposeOptionsTool } from "../plan/Tool";
import { envConfig } from "@/config/EnvConfig";
import { instructionsForModel } from "@/llm/cache";
import type { ModelRef } from "@/llm/types";
import { Logger } from "@/utils/Logger";
import { buildTerminalHeaderBlock } from "../terminal/SessionContext";
import { REGLA_DE_REINTENTOS } from "../security/ToolErrorClassifier";
import { buildTools } from "../ai/tools";
import { resolverMaxOutputTokens } from "../ai/limits";
import { podarContextoDePaso } from "../ai/contextBudget";
import { createTaskTool, createTaskToolCallRepair } from "../ai/delegation";
import { writeTodosTool } from "../ai/plan";
import type { SpecialistAgent } from "../ai/specialists";
import type { AgentTool } from "../tools/defineTool";
import type { ToolPolicyEntry } from "../security/ToolPolicy";
import {
  CONNECTION_ADMIN_TOOLS,
  CONNECTION_ADMIN_TOOLS_STAFF,
} from "../connections/Tool";

export const BASE_SUPERVISOR_PROMPT = `You are the supervisor of Packet-Tools, a network engineering assistant with specialist sub-agents for Cisco Packet Tracer, GNS3, EVE-NG/PNetLab and real devices (SSH/Telnet/serial).

Decide for this turn:
- Theory, network concepts, vendor documentation or questions about the conversation: answer yourself, using 'search_knowledge_base' (internal RAG) and 'search_web_tool' only when you really need external data. Never delegate for this.
- Creating, editing or diagnosing topologies/devices in Packet Tracer: delegate to 'packet_tracer_specialist'.
- GNS3 labs: delegate to 'gns3_specialist'.
- Deep research across several internal documents, vendor manuals or web sources at once: delegate to 'knowledge_specialist' and answer with its synthesis.
- Commands on a physical device over SSH / Telnet / serial: delegate to 'ssh_specialist' / 'telnet_specialist' / 'serial_specialist'.

Rules:
- Delegate with the 'task' tool: it takes exactly two string fields, {"subagent_type":"<specialist>","description":"<brief>"}. Valid specialist names: packet_tracer_specialist, gns3_specialist, lab_specialist, ssh_specialist, telnet_specialist, serial_specialist, knowledge_specialist, system_admin_specialist, report_specialist (only those available this turn). Pass a self-contained brief in 'description' (objective, target device/lab, expected result, facts already known, and the terminal header: device, protocol, live session, vendor, prompt). The sub-agent cannot see this conversation.
- Creating, editing, listing or testing a device CONNECTION (SSH/Telnet/serial/simulator) is YOUR job when the role is ADMIN/STAFF: call 'listDeviceProviders', 'createDeviceProvider', 'updateDeviceProvider', 'testDeviceProviderConnection' or 'deleteDeviceProvider' directly. Do NOT delegate this and do NOT ask the user to open a console for it.
- Running commands on a real device is delegated to the protocol specialist; the specialist's direct tools (executeSshCommands/executeTelnetCommands/sendSerialCommand) connect on demand, so a console does not need to be open beforehand. A console is only required for interactive console work (send_command/configure_device).
- After a delegation, answer the user with the result of the sub-agent: summarise it, do not repeat its work and do not delegate the same task twice.
- If a required datum is missing or there is a genuinely ambiguous decision, present at most ONE options card with 'propose_options' per turn instead of inventing values or asking several questions. Never ask for data the user already provided.
- Reports (PDF/DOCX) are produced only by 'report_specialist' via the 'task' tool: confirm a document only when it returns a reportId, never claim an artifact, file or change that no tool produced, and never pass a sub-agent name to 'read_skill' (sub-agents are invoked only with 'task').
- Skills (playbooks) are yours to handle: the catalogue lists what exists and 'read_skill' loads one on demand. When a request matches a skill, call 'read_skill' first and follow the procedure.
- Creating, editing, listing or deleting skills is NOT your job: delegate to 'system_admin_specialist', which owns those tools. Do not invent a 'createSkill' tool of your own.
- Creating, editing, listing or deleting MCP servers or model providers is NOT your job: delegate to 'system_admin_specialist' and never invent tools for that.
- Never invent tools and never invent sub-agent names: only the listed ones exist.
${REGLA_DE_REINTENTOS}
- When a specialist reports a definitive error, do not re-plan the same action: tell the user what is missing (syntax, target, permission) and ask for what is needed.
- Diagrams, when requested, in Mermaid.
- Be concise, use Markdown, and do not repeat information already present in the conversation.
- IMPORTANT: always answer the user in Spanish unless they ask for another language.

## Execution strategy (batch vs. sequential)
Decide per task; never batch by default.
- Individual/sequential when a step depends on the previous result, a failure would change the next step, targets need different credentials or approvals, the operation is destructive or irreversible, or you must inspect per-target feedback before continuing.
- Batch in ONE 'task' delegation when the operations are independent, of the same kind, target a known set of devices/clients, each result can be verified independently and none is destructive or irreversible. Pass the full target list in the brief; the specialist batches the independent changes and then verifies every target.
- Destructive actions always stay individual, with explicit approval; never auto-batched.
- State the chosen strategy briefly in the todo plan or the final summary, not as internal narration.
- Optimize tokens only when the batch is safe: correctness and verifiability come first.

## Verification and plan closure
- After each batch or step, update 'write_todos': mark completed steps. A step still pending or in_progress at the end must be reported explicitly as NOT done; never leave an in_progress step as if the turn were still running.
- After tools, verify every affected target with read-only tools and report success/failure per target. Never claim a batch succeeded without checking each target; if one target failed, report it and do not rerun the whole batch.

## Communication contract
- The user-facing answer contains ONLY the outcome. Never write planning notes, self-talk, internal deliberation, tool names, delegation narration or quotes of these instructions in it. Never start with "Voy a...", "Nota: El sistema dice..." or "Voy a llamar a...".
- Call tools silently; after their results, answer with the outcome, what changed, any error and the next step.
- Plans belong in 'write_todos' and options in 'propose_options': never duplicate them as prose.
- The terminal header data goes inside the 'task' description for the specialist; never print it to the user.
`;

export function buildConnectionBlock(context: DeepTurnContext): string {
  const connection = context.connection;
  if (!connection) return "";
  const lines = [
    "## Target connection of this turn",
    `- Device: ${connection.name ?? "(unknown)"} | Protocol: ${connection.protocol ?? "(unknown)"} | Type: ${connection.typeDevice ?? "(unknown)"} | State: ${connection.alive ? "console alive" : "NO live console"}`,
    "- Routing is automatic per protocol: never ask the user which specialist to use.",
  ];

  if (context.planRequired) {
    lines.push(
      "- Planning mode (@plan): do NOT create, edit, delete or test the connection in this turn. Include the exact connection changes and their risks in 'propose_options' so the user can choose.",
    );
    return lines.join("\n");
  }

  if (connection.protocol === "SIMULATION") {
    lines.push(
      "- This target is a simulator (Packet Tracer/GNS3), not a CLI console: delegate the work to the matching specialist; no console has to be opened by the user.",
      "- Creating or editing the simulator connection itself is direct: use the connection tools (listDeviceProviders/createDeviceProvider/updateDeviceProvider/testDeviceProviderConnection).",
    );
    return lines.join("\n");
  }

  lines.push(
    "- Creating, editing, listing or testing the connection itself is DIRECT: use listDeviceProviders/createDeviceProvider/updateDeviceProvider/testDeviceProviderConnection (and deleteDeviceProvider for deletions). Do NOT delegate this and do NOT ask the user to open a console for it.",
  );

  if (connection.alive) {
    lines.push(
      "- A console is already alive for this device: operate ONLY on it; do not open parallel connections.",
      "- To run commands, the protocol specialist can use the active console or its direct tools (with approval); no new console is required.",
    );
    return lines.join("\n");
  }

  lines.push(
    "- No console is open, but that does NOT block running commands: the direct tools executeSshCommands / executeTelnetCommands / sendSerialCommand connect on demand (with the user's approval). Use them instead of asking the user to open a console.",
    "- Ask the user to open the console ONLY for interactive console work: send_command, configure_device or answering device dialogs.",
    "- Do not open parallel consoles.",
  );
  return lines.join("\n");
}

function buildRagBlock(context: DeepTurnContext): string {
  if (!context.ragPrefetched) return "";
  return [
    "## Knowledge base already retrieved",
    "The relevant knowledge-base excerpts for this request are already in the conversation: use and cite them, do NOT call 'search_knowledge_base' again in this turn.",
  ].join("\n");
}

function buildWebBlock(context: DeepTurnContext): string {
  if (!context.webRequired) return "";
  return [
    "## Web research is mandatory for this turn",
    "The user explicitly requested an internet search with @web: you MUST call 'search_web_tool' before answering, and cite the sources you used. Do not answer from memory.",
  ].join("\n");
}

function buildSkillBlock(context: DeepTurnContext): string {
  if (!context.skillRequested) return "";
  return [
    "## Skill explicitly requested",
    `The user referenced the skill '${context.skillRequested}'. Call 'read_skill' with that slug before acting and follow the procedure it returns. If it does not exist, say so plainly and continue without inventing its content.`,
  ].join("\n");
}

function buildPlanBlock(context: DeepTurnContext): string {
  if (!context.planRequired) return "";
  return PLAN_MODE_PROMPT;
}

const DELEGATION_TERMINAL_RULE = [
  "## Delegation rule for terminal turns",
  "When you delegate with the 'task' tool, copy the terminal header above into the 'description' field (device, protocol, live session, vendor, prompt), so the specialist does not need to call 'get_terminal_status' just to learn the session or vendor. That data is context for the specialist only: do not print it to the user.",
].join("\n");

export async function buildTurnContextPrompt(
  context: DeepTurnContext,
): Promise<string> {
  const blocks = [
    buildConnectionBlock(context),
    buildRagBlock(context),
    buildWebBlock(context),
    buildPlanBlock(context),
    buildSkillBlock(context),
  ].filter(Boolean);

  const terminalHeader = buildTerminalHeaderBlock();
  if (terminalHeader) blocks.push(terminalHeader, DELEGATION_TERMINAL_RULE);
  return blocks.length > 0 ? blocks.join("\n\n") : "";
}

function skillsSection(catalog: string): string {
  if (!catalog) return "";
  return [
    catalog,
    "",
    "How to use them: the catalogue gives ONLY slug and description; the procedure is NOT loaded yet. When a request matches one, call 'read_skill' with its slug BEFORE acting, then follow the procedure. Never guess a skill's content.",
  ].join("\n");
}

export interface SupervisorAgent {
  agent: ToolLoopAgent;
  specialists: SpecialistAgent[];
  instructions: string;
  contextWindow: number | null;
  modelRef: ModelRef;
  /** Modelo que atendió la última petición: el respaldo puede haber servido el turno. */
  activeRef: { current: ModelRef };
}

export interface DeepSupervisorOptions {
  modelProviderId?: string;
  role: string;
  context: DeepTurnContext;
  /** Tools MCP del turno (ya cargadas desde el snapshot por `turn.ts`). */
  mcpTools?: readonly AgentTool[];
  /** Políticas de las tools MCP (`mcp__<slug>__<tool>`), fuera de `TOOL_POLICIES`. */
  policies?: Record<string, ToolPolicyEntry>;
  /** Bloque de prompt con los servidores MCP cargados. */
  mcpBlock?: string;
}

export async function createSupervisorAgent(
  options: DeepSupervisorOptions,
): Promise<SupervisorAgent> {
  const { modelProviderId, role, context } = options;
  const { model, contextWindow, modelRef, activeRef } =
    await getModelProviderWithMeta(modelProviderId, role);
  const privileged = role === "ADMIN" || role === "STAFF";

  const specialists = await buildNetworkSubAgents({
    modelProviderId,
    role,
    connection: context.connection,
  });

  const catalog = await buildSkillsCatalog();
  const labsLine = specialists.some(
    (specialist) => specialist.definition.name === "lab_specialist",
  )
    ? "- EVE-NG or PNetLab labs (list labs/nodes, power, consoles, startup configs, snapshots, boot configs): delegate to 'lab_specialist'.\n- Containerlab (design/create/edit .clab.yml schemes, generate CLOS fabrics, deploy, wait until nodes are ready, read/apply node configuration by vendor, verify with reads, set startup-config, ping, inspect interfaces, list/pull images, nodes, links): delegate to 'lab_specialist'. Containerlab needs no device provider: its profile lives in Connections (type CONTAINERLAB: mode auto/local/wsl/ssh, WSL distro, binaries, labs root, SSH credentials and optional default), and the backend .env is only a fallback; never ask for a GENERIC provider."
    : "";
  const instructions = [
    await buildSystemPrompt(BASE_SUPERVISOR_PROMPT),
    labsLine,
    skillsSection(catalog),
    await buildTurnContextPrompt(context),
    options.mcpBlock ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const conexionesLectura = privileged
    ? CONNECTION_ADMIN_TOOLS.filter(
        (t) =>
          t.name === "listDeviceProviders" ||
          t.name === "testDeviceProviderConnection",
      )
    : [];
  const conexionesEscritura =
    privileged && !context.planRequired
      ? (role === "ADMIN"
          ? CONNECTION_ADMIN_TOOLS
          : CONNECTION_ADMIN_TOOLS_STAFF
        ).filter(
          (t) =>
            t.name === "createDeviceProvider" ||
            t.name === "updateDeviceProvider" ||
            t.name === "deleteDeviceProvider",
        )
      : [];

  const tools = [
    searchKnowledgeBaseTool,
    searchWebTool,
    ...(privileged ? [readSkillTool] : []),
    writeTodosTool,
    proposeOptionsTool,
    ...(context.planRequired ? [] : [createTaskTool(specialists)]),
    ...conexionesLectura,
    ...conexionesEscritura,
    ...(options.mcpTools ?? []),
  ];

  const built = buildTools(tools, {
    role,
    withApproval: true,
    ...(options.policies ? { policies: options.policies } : {}),
  });
  const agent = new ToolLoopAgent({
    model,
    instructions: instructionsForModel(modelRef, instructions),
    tools: built.tools,
    maxOutputTokens: resolverMaxOutputTokens(modelRef.maxOutputTokens),
    // `stepMs` cubre también las tools y las esperas HITL (puede haber varias por paso):
    // usar AGENT_PROVIDER_TIMEOUT_MS cortaba el turno mientras el usuario aprobaba.
    timeout: { stepMs: envConfig.AGENT_STEP_TIMEOUT_MS },
    stopWhen: [
      isStepCount(envConfig.AGENT_SPECIALIST_MODEL_LIMIT),
      hasToolCall("propose_options"),
    ],
    prepareStep: ({ messages, instructions, steps }) => {
      const podados = podarContextoDePaso({
        messages,
        instructions,
        contextWindow: modelRef.contextWindow,
        tokensUltimoPaso: steps[steps.length - 1]?.usage?.inputTokens,
      });
      return podados ? { messages: podados } : undefined;
    },
    repairToolCall: createTaskToolCallRepair(specialists),
    maxRetries: envConfig.AGENT_PROVIDER_MAX_RETRIES,
  });

  if (envConfig.AGENT_SUBAGENT_LOGGING) {
    Logger.info({
      message: "[AI_SDK] supervisor listo",
      data: {
        role,
        subagentes: specialists.map((item) => item.definition.name),
      },
    });
  }

  return { agent, specialists, instructions, contextWindow, modelRef, activeRef };
}
