import { z } from "zod";
import { tool } from "@/agent/tools/defineTool";
import type { SpecialistAgent } from "./specialists";

/**
 * La transparencia de `subagent_started`/`subagent_completed` ya la emite
 * `deep/transparency.ts` al observar la tool call. No se emite aquí para no duplicarla.
 */
export function createTaskTool(specialists: readonly SpecialistAgent[]) {
  const names = specialists.map((item) => item.definition.name);
  const catalog = specialists
    .map(
      (item) =>
        `- ${item.definition.name}: ${item.definition.description}`,
    )
    .join("\n");

  return tool(
    async ({ subagent_type, description }, options) => {
      const specialist = specialists.find(
        (item) => item.definition.name === subagent_type,
      );
      if (!specialist) {
        return `Specialist '${subagent_type}' does not exist. Available:\n${catalog}`;
      }

      try {
        const result = await specialist.agent.generate({
          prompt: description,
          abortSignal: options?.abortSignal,
        });
        return result.text?.trim() || "El especialista no devolvió texto.";
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return `[SUBAGENTE_FALLIDO] ${subagent_type}: ${detail}\nNo es un error del turno: informa del resultado obtenido y de este fallo concreto.`;
      }
    },
    {
      name: "task",
      description: [
        "Delegate a self-contained task to a specialist. The specialist cannot see this conversation: include the objective, target device/lab, expected result and known facts in 'description'.",
        names.length > 0 ? `Specialists: ${names.join(", ")}.` : "",
        "Use one of the specialists listed in the system prompt (subagent_type enum); never invent a name.",
      ]
        .filter(Boolean)
        .join("\n"),
      schema: z.object({
        subagent_type: z.enum(names as [string, ...string[]]),
        description: z
          .string()
          .min(10)
          .describe(
            "Self-contained brief: objective, target device/lab, expected result, facts already known and terminal header if applicable.",
          ),
      }),
    },
  );
}
