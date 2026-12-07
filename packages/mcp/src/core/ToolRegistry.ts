import { createHash } from "node:crypto";
import { z } from "zod";
import type { McpServer, CallToolResult } from "@modelcontextprotocol/server";
import { Logger } from "@/utils/Logger";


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


export interface McpBinaryResult {
  __mcpBinary: true;
  data: Buffer;
  mimeType: string;
  filename: string;
  uri?: string;
}


export function isMcpBinaryResult(value: unknown): value is McpBinaryResult {
  if (typeof value !== "object" || value === null) return false;

  const candidate = value as {
    __mcpBinary?: unknown;
    data?: unknown;
    mimeType?: unknown;
    filename?: unknown;
  };

  return (
    candidate.__mcpBinary === true &&
    Buffer.isBuffer(candidate.data) &&
    typeof candidate.mimeType === "string" &&
    typeof candidate.filename === "string"
  );
}


class ToolRegistry {
  private readonly modules: DomainModule[] = [];
  private readonly registeredNames = new Set<string>();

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
    }

    this.modules.push(module);
    Logger.debug(
      `Domain registered: ${module.id} (${module.tools.length} tools)`,
    );
  }

  getModules(): readonly DomainModule[] {
    return this.modules;
  }

  getTools(): AnyToolDefinition[] {
    return this.modules.flatMap((module) => module.tools);
  }

  countTools(): number {
    return this.registeredNames.size;
  }

  connectToServer(server: McpServer): void {
    for (const tool of this.getTools()) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: z.object(tool.inputSchema),
        },
        async (args) => {
          const startTime = Date.now();
          Logger.trace(`→ ${tool.name}`, redactArgs(args));

          try {
            const result = await tool.handler(args);
            Logger.trace(`← ${tool.name} OK (${Date.now() - startTime} ms)`);
            return toMcpResponse(result);
          } catch (error) {
            const message = redactText(
              error instanceof Error ? error.message : String(error),
            );
            Logger.warning(`← ${tool.name} FAILED (${Date.now() - startTime} ms): ${message}`);
            const modelMessage =
              error && typeof error === "object" && "toModelMessage" in error
                ? (error as { toModelMessage(): string }).toModelMessage()
                : `Unexpected error in '${tool.name}': ${message}`;
            return toMcpResponse(redactText(modelMessage), true);
          }
        },
      );
    }
  }
}


export function toMcpResponse(value: unknown, isError = false): CallToolResult {
  if (!isError && isMcpBinaryResult(value)) {
    return {
      content: [
        {
          type: "resource",
          resource: {
            uri: value.uri ?? `urn:packet-tools:report:${createHash("sha256").update(value.data).digest("hex")}`,
            mimeType: value.mimeType,
            blob: value.data.toString("base64"),
          },
        },
      ],
    };
  }

  const text =
    typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);

  return {
    content: [{ type: "text" as const, text }],
    ...(isError ? { isError: true } : {}),
  };
}


export const toolRegistry = new ToolRegistry();
