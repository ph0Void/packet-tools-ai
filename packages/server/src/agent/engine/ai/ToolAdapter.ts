import { tool as aiTool, type Tool } from "ai";

export interface StructuredToolLike {
  name: string;
  description?: string;
  schema?: unknown;
  invoke(input: unknown, config?: unknown): Promise<unknown>;
}

export interface ToolAdapterOptions {
  signal?: AbortSignal;
}

const EMPTY_SCHEMA = { type: "object", properties: {}, additionalProperties: false };

export function normalizeToolResult(result: unknown): string {
  if (result === null || result === undefined) return "";
  if (typeof result === "string") return result;
  if (typeof result === "number" || typeof result === "boolean") return String(result);
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(result)) {
    return result.toString("utf8");
  }
  if (typeof result === "object") {
    const content = (result as { content?: unknown }).content;
    if (typeof content === "string") return content;
    try {
      return JSON.stringify(result);
    } catch {
      return String(result);
    }
  }
  return String(result);
}

export function toAiSdkTool(
  adapterTool: StructuredToolLike,
  options: ToolAdapterOptions = {},
): Tool<unknown, string> {
  return aiTool({
    description: adapterTool.description ?? adapterTool.name,
    inputSchema: (adapterTool.schema ?? EMPTY_SCHEMA) as never,
    execute: async (input: unknown, executionOptions?: { abortSignal?: AbortSignal }) => {
      const signal = executionOptions?.abortSignal ?? options.signal;
      const result = await adapterTool.invoke(input, signal ? { signal } : undefined);
      return normalizeToolResult(result);
    },
  }) as Tool<unknown, string>;
}

export function toAiSdkTools(
  adapterTools: StructuredToolLike[],
  options: ToolAdapterOptions = {},
): Record<string, Tool<unknown, string>> {
  const tools: Record<string, Tool<unknown, string>> = {};
  for (const adapterTool of adapterTools) {
    tools[adapterTool.name] = toAiSdkTool(adapterTool, options);
  }
  return tools;
}
