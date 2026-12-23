import { ToolLoopAgent, isStepCount } from "ai";
import type { AgentTool } from "@/agent/tools/defineTool";
import { getModelProviderWithMeta } from "../Model";
import { envConfig } from "@/config/EnvConfig";
import { instructionsForModel } from "@/llm/cache";
import { buildTools, type ToolRuntime } from "./tools";
import { resolverMaxOutputTokens } from "./limits";
import { podarContextoDePaso } from "./contextBudget";

export interface SpecialistDefinition {
  name: string;
  description: string;
  instructions: string;
  tools: readonly AgentTool<any>[];
  withApproval?: boolean;
  readCache?: boolean;
  modelLimit?: number;
  lazy?: {
    eager: ReadonlySet<string>;
    deferred: ReadonlySet<string>;
  };
}

export interface SpecialistAgent {
  definition: SpecialistDefinition;
  agent: ToolLoopAgent;
  runtime: ToolRuntime;
}

// Contrato corto de salida del especialista: su texto lo lee el supervisor, no el usuario.
const CONTRATO_SALIDA_ESPECIALISTA =
  "Your text returns to the supervisor: choose batch or sequential per the task (batch only independent, non-destructive changes over a known target set; destructive or dependent steps stay sequential), verify each target with read-only tools, update the todo plan when you own one, and return only the final outcome per target (no planning or tool narration).";

export async function createSpecialistAgent(
  definition: SpecialistDefinition,
  modelProviderId?: string,
  role: string = "ADMIN",
): Promise<SpecialistAgent> {
  const { model, modelRef } = await getModelProviderWithMeta(modelProviderId, role);
  const built = buildTools(definition.tools, {
    role,
    withApproval: definition.withApproval !== false,
    readCache: definition.readCache,
    ...(definition.lazy
      ? {
          lazy: {
            eager: definition.lazy.eager,
            deferred: definition.lazy.deferred,
            activated: new Set(definition.lazy.eager),
          },
        }
      : {}),
  });

  const agent = new ToolLoopAgent({
    model,
    instructions: instructionsForModel(
      modelRef,
      `${definition.instructions}\n\n${CONTRATO_SALIDA_ESPECIALISTA}`,
    ),
    tools: built.tools,
    maxOutputTokens: resolverMaxOutputTokens(modelRef.maxOutputTokens),
    // `stepMs` cubre también las tools y las esperas HITL: usar el plazo del proveedor
    // cortaría el turno mientras el usuario decide.
    timeout: { stepMs: envConfig.AGENT_STEP_TIMEOUT_MS },
    stopWhen: isStepCount(
      definition.modelLimit ?? envConfig.AGENT_SPECIALIST_MODEL_LIMIT,
    ),
    prepareStep: ({ messages, instructions, steps }) => {
      const podados = podarContextoDePaso({
        messages,
        instructions,
        contextWindow: modelRef.contextWindow,
        tokensUltimoPaso: steps[steps.length - 1]?.usage?.inputTokens,
      });
      return podados ? { messages: podados } : undefined;
    },
    maxRetries: envConfig.AGENT_PROVIDER_MAX_RETRIES,
  });

  return { definition, agent, runtime: built.runtime };
}
