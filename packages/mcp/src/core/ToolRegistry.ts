import { z } from "zod";
import type { McpServer, CallToolResult } from "@modelcontextprotocol/server";
import { Logger } from "@/utils/Logger";
import { envConfig } from "@/config/EnvConfig";
import {
  formatCallToolResult,
  isMcpBinaryResult,
  type McpBinaryResult,
} from "@/core/OutputLimit";
import { getToolStandardSchema } from "@/core/ToolSchema";
import { createMetaTools, type MetaToolContext } from "@/core/MetaTools";


export { isMcpBinaryResult };
export type { McpBinaryResult };


export interface ToolDefinition<Schema extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: Schema;
  handler: (args: z.infer<z.ZodObject<Schema>>) => Promise<unknown>;
}


export type AnyToolDefinition = ToolDefinition<any>;


const SENSITIVE_ARG_KEYS = new Set([
  "password",
  "privatekey",
  "private_key",
  "enablepassword",
  "enable_password",
  "extensionsecret",
  "extension_secret",
  "secret",
  "token",
  "apikey",
  "api_key",
  "authorization",
]);


const REDACTABLE_TEXT_VALUE =
  /("?(?:password|privateKey|private_key|enablePassword|enable_password|extensionSecret|extension_secret|secret|token|apiKey|api_key|authorization)"?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,}\s]+)/gi;


function redactText(value: string): string {
  return value.replace(REDACTABLE_TEXT_VALUE, '$1"***"');
}


function redactArgs(value: unknown, seen = new WeakSet<object>()): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactArgs(item, seen));
  }
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[Circular]";

  seen.add(value);
  const redacted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    redacted[key] = SENSITIVE_ARG_KEYS.has(key.toLowerCase())
      ? "***"
      : redactArgs(item, seen);
  }
  return redacted;
}


export function defineTool<Schema extends z.ZodRawShape>(
  tool: ToolDefinition<Schema>,
): ToolDefinition<Schema> {
  return tool;
}


export interface DomainModule {
  id: string;
  prefix: string;
  description: string;
  tools: AnyToolDefinition[];
}


function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}


export function normalizeDomainKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[*_\s]+$/g, "")
    .replace(/[-_\s]+/g, "_");
}


function compactDomainKey(value: string): string {
  return normalizeDomainKey(value).replace(/_/g, "");
}


export function moduleDomainName(module: DomainModule): string {
  return module.prefix.endsWith("_")
    ? module.prefix.slice(0, -1)
    : module.prefix;
}


export class ToolRegistry {
  private readonly modules: DomainModule[] = [];
  private readonly registeredNames = new Set<string>();
  private readonly toolsByName = new Map<string, AnyToolDefinition>();
  private metaTools: AnyToolDefinition[] | null = null;

  register(module: DomainModule): void {
    if (module.tools.length === 0) {
      throw new Error(
        `The domain '${module.id}' exposes no tools: check that the module is declaring them.`,
      );
    }

    for (const tool of module.tools) {
      if (!tool.name.startsWith(module.prefix)) {
        throw new Error(
          `Tool '${tool.name}' of domain '${module.id}' does not start with its prefix '${module.prefix}'. ` +
            `The prefix is not decorative: it is what lets the model know which domain the tool belongs to.`,
        );
      }
      if (this.registeredNames.has(tool.name)) {
        throw new Error(
          `Tool '${tool.name}' is already registered by another domain. Names must be unique across the whole server.`,
        );
      }
      this.registeredNames.add(tool.name);
      this.toolsByName.set(tool.name, tool);
    }

    this.modules.push(module);
    Logger.debug(
      `Domain registered: ${module.id} (${module.tools.length} tools)`,
    );
  }

  getModules(): readonly DomainModule[] {
    return this.modules;
  }

  getDomains(): DomainModule[] {
    return this.modules
      .slice()
      .sort((a, b) => compareText(moduleDomainName(a), moduleDomainName(b)));
  }

  getTools(): AnyToolDefinition[] {
    return this.modules
      .flatMap((module) => module.tools)
      .slice()
      .sort((a, b) => compareText(a.name, b.name));
  }

  findTool(name: string): AnyToolDefinition | undefined {
    return this.toolsByName.get(name);
  }

  findDomain(input: string): DomainModule | undefined {
    const key = compactDomainKey(input);
    if (key.length === 0) return undefined;
    return this.modules.find(
      (module) =>
        compactDomainKey(module.id) === key ||
        compactDomainKey(module.prefix) === key,
    );
  }

  getToolsForDomain(input: string): AnyToolDefinition[] {
    const module = this.findDomain(input);
    if (!module) return [];
    return module.tools.slice().sort((a, b) => compareText(a.name, b.name));
  }

  getValidDomainNames(): string[] {
    return this.modules
      .map((module) => moduleDomainName(module))
      .sort(compareText);
  }

  countTools(): number {
    return this.registeredNames.size;
  }

  private getMetaTools(): AnyToolDefinition[] {
    if (this.metaTools) return this.metaTools;
    const context: MetaToolContext = {
      getModules: () => this.getModules(),
      findTool: (name) => this.findTool(name),
      findDomain: (input) => this.findDomain(input),
      getToolsForDomain: (input) => this.getToolsForDomain(input),
      getValidDomainNames: () => this.getValidDomainNames(),
      runTool: (tool, args) => this.runTool(tool, args),
    };
    this.metaTools = createMetaTools(context);
    return this.metaTools;
  }

  private registerToolOnServer(server: McpServer, tool: AnyToolDefinition): void {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: getToolStandardSchema(tool),
      },
      async (args) => this.runTool(tool, args as Record<string, unknown>),
    );
  }

  connectToServer(server: McpServer): void {
    const metaTools = this.getMetaTools();
    if (envConfig.MCP_MODE === "compact") {
      const sorted = metaTools.slice().sort((a, b) => compareText(a.name, b.name));
      for (const tool of sorted) {
        this.registerToolOnServer(server, tool);
      }
      return;
    }

    const readOutput = metaTools.find((tool) => tool.name === "read_output");
    const registered = [
      ...this.getTools(),
      ...(readOutput ? [readOutput] : []),
    ].sort((a, b) => compareText(a.name, b.name));
    for (const tool of registered) {
      this.registerToolOnServer(server, tool);
    }
  }

  async runTool(
    tool: AnyToolDefinition,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const startTime = Date.now();
    Logger.trace(`→ ${tool.name}`, redactArgs(args));

    try {
      const result = await tool.handler(args);
      Logger.trace(`← ${tool.name} OK (${Date.now() - startTime} ms)`);
      return formatCallToolResult(result);
    } catch (error) {
      const message = redactText(
        error instanceof Error ? error.message : String(error),
      );
      Logger.warning(`← ${tool.name} FAILED (${Date.now() - startTime} ms): ${message}`);
      const modelMessage =
        error && typeof error === "object" && "toModelMessage" in error
          ? (error as { toModelMessage(): string }).toModelMessage()
          : `Unexpected error in '${tool.name}': ${message}`;
      return formatCallToolResult(redactText(modelMessage), true);
    }
  }
}


export function toMcpResponse(value: unknown, isError = false): CallToolResult {
  return formatCallToolResult(value, isError);
}


export const toolRegistry = new ToolRegistry();
