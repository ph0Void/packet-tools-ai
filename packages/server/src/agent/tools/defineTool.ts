import { tool as aiTool, type Schema, type Tool, type ToolExecutionOptions } from "ai";
import type { z } from "zod";

/**
 * Las tools nativas declaran zod; las de MCP, un `Schema` del SDK construido con
 * `jsonSchema()` (el JSON Schema que publicó el servidor externo, ya envuelto). El contrato
 * es que quien construye un `AgentTool` entrega algo convertible: `buildTools` lo pasa tal
 * cual a `aiTool` y `asSchema` ejecuta `schema()` si recibe un objeto que no lo es.
 */
export type AgentToolSchema = z.ZodTypeAny | Schema;

export interface AgentTool<I = unknown> {
  name: string;
  description: string;
  schema: AgentToolSchema;
  execute: (input: I, options?: ToolExecutionOptions<Record<string, unknown>>) => Promise<unknown>;
  invoke: (input: I, options?: ToolExecutionOptions<Record<string, unknown>>) => Promise<unknown>;
  toAiSdk: () => Tool;
}

export function tool<Schema extends z.ZodTypeAny>(
  execute: (
    input: z.infer<Schema>,
    options?: ToolExecutionOptions<Record<string, unknown>>,
  ) => unknown | Promise<unknown>,
  config: {
    name: string;
    description: string;
    schema: Schema;
  },
): AgentTool<z.infer<Schema>> {
  const run = async (input: z.infer<Schema>, options?: ToolExecutionOptions<Record<string, unknown>>) => {
    const result = await execute(input, options);
    return result === undefined ? null : result;
  };

  return {
    name: config.name,
    description: config.description,
    schema: config.schema,
    execute: run,
    invoke: run,
    toAiSdk: () =>
      aiTool({
        description: config.description,
        inputSchema: config.schema,
        execute: run,
      }),
  };
}

export function toAiSdkTools(tools: readonly AgentTool[]): Record<string, Tool> {
  const result: Record<string, Tool> = {};
  for (const item of tools) {
    result[item.name] = item.toAiSdk();
  }
  return result;
}
