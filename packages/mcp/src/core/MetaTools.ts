import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { AnyToolDefinition, DomainModule, ToolDefinition } from "@/core/ToolRegistry";
import { buildToolJsonSchema, getToolSchemaCache } from "@/core/ToolSchema";
import { passThroughResult, readOutputArtifact } from "@/core/OutputLimit";
import { validationError } from "@/core/errors";


export const META_TOOL_NAMES = [
  "execute_tool",
  "get_tool_schema",
  "list_tools",
  "read_output",
] as const;


export interface MetaToolContext {
  getModules(): readonly DomainModule[];
  findTool(name: string): AnyToolDefinition | undefined;
  findDomain(input: string): DomainModule | undefined;
  getToolsForDomain(input: string): AnyToolDefinition[];
  getValidDomainNames(): string[];
  runTool(tool: AnyToolDefinition, args: Record<string, unknown>): Promise<CallToolResult>;
}


function define<Schema extends z.ZodRawShape>(
  tool: ToolDefinition<Schema>,
): ToolDefinition<Schema> {
  return tool;
}


function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}


function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}


function oneLineDescription(value: string): string {
  const collapsed = collapseWhitespace(value);
  const firstSentence = /^(.+?[.!?])(?:\s|$)/.exec(collapsed)?.[1] ?? collapsed;
  return firstSentence.length > 180
    ? `${firstSentence.slice(0, 177).trimEnd()}...`
    : firstSentence;
}


function domainName(module: DomainModule): string {
  return module.prefix.endsWith("_") ? module.prefix.slice(0, -1) : module.prefix;
}


function validDomainsText(context: MetaToolContext): string {
  return context.getValidDomainNames().join(", ");
}


function formatToolLines(tools: readonly AnyToolDefinition[]): string[] {
  return tools
    .slice()
    .sort((a, b) => compareText(a.name, b.name))
    .map((tool) => `${tool.name} — ${oneLineDescription(tool.description)}`);
}


function requireDomain(context: MetaToolContext, input: string): DomainModule {
  const module = context.findDomain(input);
  if (module) return module;
  throw validationError(
    `Unknown domain '${input}'. Valid domains: ${validDomainsText(context)}.`,
    "Call list_tools without arguments to see the domain index.",
  );
}


export function createMetaTools(context: MetaToolContext): AnyToolDefinition[] {
  const listTools = define({
    name: "list_tools",
    description:
      "Lists the available tools in compact text. Without arguments returns the domain index (domain names, tool counts and descriptions). With domain returns that domain's tools. With query filters by case-insensitive substring over tool name and description (capped at 60 results).",
    inputSchema: {
      domain: z
        .string()
        .optional()
        .describe("Domain name, prefix or module id (for example packet_tracer or gns3)"),
      query: z
        .string()
        .optional()
        .describe("Case-insensitive substring to match against tool names and descriptions"),
    },
    handler: async ({ domain, query }) => {
      const modules = context
        .getModules()
        .slice()
        .sort((a, b) => compareText(domainName(a), domainName(b)));
      const domainInput = (domain ?? "").trim();
      const queryInput = (query ?? "").trim();

      if (!domainInput && !queryInput) {
        const lines = [
          "Available domains (call list_tools({ domain }) or list_tools({ query }) for tools; get_tool_schema({ name }) for parameters; execute_tool({ name, args }) to run a tool):",
        ];
        for (const module of modules) {
          lines.push(
            `- ${domainName(module)} (${module.tools.length} tools) — ${collapseWhitespace(module.description)}`,
          );
        }
        return lines.join("\n");
      }

      let candidateTools: readonly AnyToolDefinition[];
      let domainLabel = "";
      if (domainInput) {
        const module = requireDomain(context, domainInput);
        candidateTools = module.tools;
        domainLabel = ` in domain ${domainName(module)}`;
      } else {
        candidateTools = context.getModules().flatMap((module) => module.tools);
      }

      if (queryInput) {
        const needle = queryInput.toLowerCase();
        const matches = candidateTools
          .filter((tool) =>
            `${tool.name} ${tool.description}`.toLowerCase().includes(needle),
          )
          .slice()
          .sort((a, b) => compareText(a.name, b.name));
        if (matches.length === 0) {
          return `No tools matched "${queryInput}"${domainLabel}.`;
        }
        const shown = matches.slice(0, 60);
        const lines = [
          `Matched ${matches.length} tool(s) for "${queryInput}"${domainLabel}${matches.length > shown.length ? ` (showing first ${shown.length})` : ""}:`,
          ...formatToolLines(shown),
        ];
        return lines.join("\n");
      }

      const tools = candidateTools.slice().sort((a, b) => compareText(a.name, b.name));
      return formatToolLines(tools).join("\n");
    },
  });

  const getToolSchema = define({
    name: "get_tool_schema",
    description:
      "Returns the compact JSON input schema of one tool (name) or up to 5 tools at once (names). Use it before calling execute_tool so the arguments match the tool's parameters.",
    inputSchema: {
      name: z.string().optional().describe("Single tool name"),
      names: z
        .array(z.string())
        .max(5)
        .optional()
        .describe("Up to 5 tool names (combined with name, at most 5 unique names)"),
    },
    handler: async ({ name, names }) => {
      const requested = [
        ...(name !== undefined ? [name] : []),
        ...(names ?? []),
      ]
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      const unique = [...new Set(requested)];

      if (unique.length === 0) {
        throw validationError(
          "Provide 'name' or 'names' with at least one tool name.",
          "Call list_tools to discover the available tool names.",
        );
      }
      if (unique.length > 5) {
        throw validationError(
          `At most 5 tool names can be requested at once (received ${unique.length}).`,
          "Split the request into batches of up to 5 names.",
        );
      }

      const resolved: Array<{ name: string; tool: AnyToolDefinition }> = [];
      for (const toolName of unique) {
        if ((META_TOOL_NAMES as readonly string[]).includes(toolName)) {
          throw validationError(
            `'${toolName}' is a meta-tool and has no domain schema entry.`,
            "Call list_tools to see the domain tool names.",
          );
        }
        const tool = context.findTool(toolName);
        if (!tool) {
          throw validationError(
            `Unknown tool '${toolName}'.`,
            "Call list_tools to see the available tool names.",
          );
        }
        resolved.push({ name: toolName, tool });
      }

      if (resolved.length === 1) {
        return getToolSchemaCache(resolved[0].tool).jsonText;
      }

      const mapping: Record<string, unknown> = {};
      for (const entry of resolved) {
        mapping[entry.name] = buildToolJsonSchema(entry.tool);
      }
      return JSON.stringify(mapping);
    },
  });

  const executeTool = define({
    name: "execute_tool",
    description:
      "Executes a domain tool by name with its arguments object. The arguments are validated against the tool's input schema and errors include the exact issue paths. Use get_tool_schema first to learn the parameters.",
    inputSchema: {
      name: z.string().min(1).describe("Tool name from list_tools (for example packet_tracer_devices_list)"),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Arguments object matching get_tool_schema for this tool"),
    },
    handler: async ({ name, args }) => {
      if ((META_TOOL_NAMES as readonly string[]).includes(name)) {
        throw validationError(
          `'${name}' is a meta-tool and cannot be executed through execute_tool.`,
          "Call list_tools to see the domain tool names.",
        );
      }
      const tool = context.findTool(name);
      if (!tool) {
        throw validationError(
          `Unknown tool '${name}'.`,
          "Call list_tools to see the available tool names.",
        );
      }

      const parsed = getToolSchemaCache(tool).zodObject.safeParse(args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => {
            const pathText =
              issue.path.length > 0
                ? `${issue.path.map((part) => String(part)).join(".")}: `
                : "";
            return `${pathText}${issue.message}`;
          })
          .join("; ");
        throw validationError(
          `Invalid arguments for '${name}': ${issues}`,
          `Call get_tool_schema({ name: "${name}" }) to see the valid parameters.`,
        );
      }

      const result = await context.runTool(
        tool,
        parsed.data as Record<string, unknown>,
      );
      return passThroughResult(result);
    },
  });

  const readOutput = define({
    name: "read_output",
    description:
      "Reads a truncated tool output artifact by id with safe bounded pagination. Without grep, startLine is an original line number and lineCount (default 100, max 500) pages over file lines. With grep, selected entries are the matching lines numbered by original line number and startLine/lineCount page over those matches. startChar (default 0) is a 0-based character offset within the first selected line at/after startLine, so long single-line outputs can be read in chunks. When content does not fit, output ends with a `More:` hint containing the exact read_output arguments (including startChar when a line is only partially shown); call read_output with those arguments until no `More:` hint remains to get the complete artifact.",
    inputSchema: {
      id: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/)
        .describe("Artifact id from the truncation header of a tool result"),
      startLine: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Original line number to start from (default 1)"),
      startChar: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("0-based character offset within the first selected line (default 0); use the value from the `More:` hint"),
      lineCount: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Number of selected lines to return (1-500, default 100)"),
      grep: z
        .string()
        .max(200)
        .optional()
        .describe("Filter lines by text or regular expression"),
      regex: z
        .boolean()
        .optional()
        .describe("Treat grep as a JavaScript regular expression (default false: literal text)"),
      caseSensitive: z
        .boolean()
        .optional()
        .describe("Make grep case sensitive (default false)"),
    },
    handler: async ({ id, startLine, startChar, lineCount, grep, regex, caseSensitive }) => {
      const text = readOutputArtifact({
        id,
        startLine,
        startChar,
        lineCount,
        grep,
        regex,
        caseSensitive,
      });
      return passThroughResult({
        content: [{ type: "text" as const, text }],
      });
    },
  });

  return [listTools, getToolSchema, executeTool, readOutput];
}
