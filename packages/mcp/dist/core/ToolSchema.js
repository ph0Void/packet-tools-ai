"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getToolSchemaCache = getToolSchemaCache;
exports.buildToolJsonSchema = buildToolJsonSchema;
exports.getToolStandardSchema = getToolStandardSchema;
const zod_1 = require("zod");
function compareText(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}
function sortJsonValue(value, parentKey) {
    if (Array.isArray(value)) {
        if (parentKey === "required") {
            return value
                .filter((item) => typeof item === "string")
                .slice()
                .sort(compareText);
        }
        return value.map((item) => sortJsonValue(item));
    }
    if (typeof value === "object" && value !== null) {
        const record = value;
        const sorted = {};
        for (const key of Object.keys(record).sort(compareText)) {
            sorted[key] = sortJsonValue(record[key], key);
        }
        return sorted;
    }
    return value;
}
const schemaCache = new WeakMap();
function getToolSchemaCache(tool) {
    const cached = schemaCache.get(tool);
    if (cached)
        return cached;
    const zodObject = zod_1.z.object(tool.inputSchema);
    const raw = zod_1.z.toJSONSchema(zodObject, {
        target: "draft-2020-12",
        io: "input",
    });
    const rooted = raw.type === undefined ? { type: "object", ...raw } : raw;
    const jsonSchema = sortJsonValue(rooted);
    const jsonText = JSON.stringify(jsonSchema);
    const standardSchema = {
        "~standard": {
            version: 1,
            vendor: "packet-tools-mcp",
            validate: (value, options) => zodObject["~standard"].validate(value, options),
            jsonSchema: {
                input: () => jsonSchema,
                output: () => jsonSchema,
            },
        },
    };
    const entry = {
        zodObject,
        jsonSchema,
        jsonText,
        standardSchema,
    };
    schemaCache.set(tool, entry);
    return entry;
}
function buildToolJsonSchema(tool) {
    return getToolSchemaCache(tool).jsonSchema;
}
function getToolStandardSchema(tool) {
    return getToolSchemaCache(tool).standardSchema;
}
//# sourceMappingURL=ToolSchema.js.map