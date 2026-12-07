"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ReportValidationError = exports.ReportSpecSchema = exports.ReportBlockSchema = exports.SpacerBlockSchema = exports.PageBreakBlockSchema = exports.QuoteBlockSchema = exports.CodeBlockSchema = exports.ImageBlockSchema = exports.ChartBlockSchema = exports.TableBlockSchema = exports.ListBlockSchema = exports.ParagraphBlockSchema = exports.HeadingBlockSchema = exports.ReportFooterSchema = exports.ReportHeaderSchema = exports.ReportMetaSchema = exports.REPORT_SPEC_VERSION = void 0;
exports.parseReportSpec = parseReportSpec;
const zod_1 = require("zod");
const charts_1 = require("./charts.js");
exports.REPORT_SPEC_VERSION = "1";
const shortText = zod_1.z.string().max(500);
exports.ReportMetaSchema = zod_1.z.object({
    title: zod_1.z.string().min(1).max(500),
    subtitle: shortText.optional(),
    author: shortText.optional(),
    organization: shortText.optional(),
    date: zod_1.z.string().max(100).optional(),
    keywords: zod_1.z.array(zod_1.z.string().max(100)).max(50).optional(),
});
exports.ReportHeaderSchema = zod_1.z.object({
    left: shortText.optional(),
    right: shortText.optional(),
});
exports.ReportFooterSchema = zod_1.z.string().max(1000);
exports.HeadingBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("heading"),
    level: zod_1.z.union([zod_1.z.literal(1), zod_1.z.literal(2), zod_1.z.literal(3)]),
    text: zod_1.z.string().min(1),
});
exports.ParagraphBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("paragraph"),
    text: zod_1.z.string().min(1),
    align: zod_1.z.enum(["left", "center", "right", "justify"]).optional(),
});
exports.ListBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("list"),
    ordered: zod_1.z.boolean().optional(),
    items: zod_1.z.array(zod_1.z.string()).min(1).max(200),
});
exports.TableBlockSchema = zod_1.z
    .object({
    type: zod_1.z.literal("table"),
    caption: zod_1.z.string().max(500).optional(),
    columns: zod_1.z.array(zod_1.z.string().max(500)).min(1).max(12),
    rows: zod_1.z.array(zod_1.z.array(zod_1.z.string())).max(2000),
    widths: zod_1.z.array(zod_1.z.number().positive()).max(12).optional(),
})
    .superRefine((table, ctx) => {
    table.rows.forEach((row, index) => {
        if (row.length !== table.columns.length) {
            ctx.addIssue({
                code: "custom",
                message: `Row ${index + 1} has ${row.length} cells but the table has ${table.columns.length} columns`,
                path: ["rows", index],
            });
        }
    });
});
exports.ChartBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("chart"),
    chart: charts_1.ChartSpecSchema,
    caption: zod_1.z.string().max(500).optional(),
});
exports.ImageBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("image"),
    src: zod_1.z.string().min(1),
    alt: zod_1.z.string().max(500).optional(),
    width: zod_1.z.number().positive().optional(),
    height: zod_1.z.number().positive().optional(),
});
exports.CodeBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("code"),
    language: zod_1.z.string().max(40).optional(),
    code: zod_1.z.string(),
    note: zod_1.z.string().max(500).optional(),
});
exports.QuoteBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("quote"),
    text: zod_1.z.string().min(1).max(20_000),
});
exports.PageBreakBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("pageBreak"),
});
exports.SpacerBlockSchema = zod_1.z.object({
    type: zod_1.z.literal("spacer"),
    size: zod_1.z.number().min(0).max(500).optional(),
});
exports.ReportBlockSchema = zod_1.z.discriminatedUnion("type", [
    exports.HeadingBlockSchema,
    exports.ParagraphBlockSchema,
    exports.ListBlockSchema,
    exports.TableBlockSchema,
    exports.ChartBlockSchema,
    exports.ImageBlockSchema,
    exports.CodeBlockSchema,
    exports.QuoteBlockSchema,
    exports.PageBreakBlockSchema,
    exports.SpacerBlockSchema,
]);
exports.ReportSpecSchema = zod_1.z.object({
    specVersion: zod_1.z.literal(exports.REPORT_SPEC_VERSION),
    meta: exports.ReportMetaSchema,
    header: exports.ReportHeaderSchema.optional(),
    footer: exports.ReportFooterSchema.optional(),
    blocks: zod_1.z.array(exports.ReportBlockSchema).min(1),
});
class ReportValidationError extends Error {
    code = "INVALID_SPEC";
    issues;
    constructor(error) {
        const summary = error.issues
            .slice(0, 5)
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("; ");
        super(`Invalid report spec: ${summary}${error.issues.length > 5 ? "; ..." : ""}`);
        this.name = "ReportValidationError";
        this.issues = error.issues;
    }
}
exports.ReportValidationError = ReportValidationError;
function parseReportSpec(input) {
    const result = exports.ReportSpecSchema.safeParse(input);
    if (!result.success)
        throw new ReportValidationError(result.error);
    return result.data;
}
//# sourceMappingURL=spec.js.map