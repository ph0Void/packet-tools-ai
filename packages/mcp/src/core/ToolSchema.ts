import { z } from "zod";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";


export interface ToolSchemaSource {
  inputSchema: z.ZodRawShape;
}


export interface ToolSchemaCache {
  zodObject: z.ZodObject<z.ZodRawShape>;
  jsonSchema: Record<string, unknown>;
  jsonText: string;
  standardSchema: StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>>;
}


function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}


function sortJsonValue(value: unknown, parentKey?: string): unknown {
  if (Array.isArray(value)) {
    if (parentKey === "required") {
      return value
        .filter((item): item is string => typeof item === "string")
        .slice()
        .sort(compareText);
    }
    return value.map((item) => sortJsonValue(item));
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareText)) {
      sorted[key] = sortJsonValue(record[key], key);
    }
    return sorted;
  }
  return value;
}


const schemaCache = new WeakMap<ToolSchemaSource, ToolSchemaCache>();


export function getToolSchemaCache(tool: ToolSchemaSource): ToolSchemaCache {
  const cached = schemaCache.get(tool);
  if (cached) return cached;

  const zodObject = z.object(tool.inputSchema);
  const raw = z.toJSONSchema(zodObject, {
    target: "draft-2020-12",
    io: "input",
  }) as Record<string, unknown>;
  const rooted = raw.type === undefined ? { type: "object", ...raw } : raw;
  const jsonSchema = sortJsonValue(rooted) as Record<string, unknown>;
  const jsonText = JSON.stringify(jsonSchema);

  const standardSchema = {
    "~standard": {
      version: 1,
      vendor: "packet-tools-mcp",
      validate: (value: unknown, options?: { libraryOptions?: Record<string, unknown> }) =>
        zodObject["~standard"].validate(value, options),
      jsonSchema: {
        input: () => jsonSchema,
        output: () => jsonSchema,
      },
    },
  } as unknown as StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>>;

  const entry: ToolSchemaCache = {
    zodObject,
    jsonSchema,
    jsonText,
    standardSchema,
  };
  schemaCache.set(tool, entry);
  return entry;
}


export function buildToolJsonSchema(tool: ToolSchemaSource): Record<string, unknown> {
  return getToolSchemaCache(tool).jsonSchema;
}


export function getToolStandardSchema(
  tool: ToolSchemaSource,
): StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>> {
  return getToolSchemaCache(tool).standardSchema;
}
