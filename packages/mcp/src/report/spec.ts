import { z, type ZodError } from "zod";
import { ChartSpecSchema } from "./charts";

export const REPORT_SPEC_VERSION = "1";

const shortText = z.string().max(500);

export const ReportMetaSchema = z.object({
  title: z.string().min(1).max(500),
  subtitle: shortText.optional(),
  author: shortText.optional(),
  organization: shortText.optional(),
  date: z.string().max(100).optional(),
  keywords: z.array(z.string().max(100)).max(50).optional(),
});

export const ReportHeaderSchema = z.object({
  left: shortText.optional(),
  right: shortText.optional(),
});

export const ReportFooterSchema = z.string().max(1000);

export const HeadingBlockSchema = z.object({
  type: z.literal("heading"),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text: z.string().min(1),
});

export const ParagraphBlockSchema = z.object({
  type: z.literal("paragraph"),
  text: z.string().min(1),
  align: z.enum(["left", "center", "right", "justify"]).optional(),
});

export const ListBlockSchema = z.object({
  type: z.literal("list"),
  ordered: z.boolean().optional(),
  items: z.array(z.string()).min(1).max(200),
});

export const TableBlockSchema = z
  .object({
    type: z.literal("table"),
    caption: z.string().max(500).optional(),
    columns: z.array(z.string().max(500)).min(1).max(12),
    rows: z.array(z.array(z.string())).max(2000),
    widths: z.array(z.number().positive()).max(12).optional(),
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

export const ChartBlockSchema = z.object({
  type: z.literal("chart"),
  chart: ChartSpecSchema,
  caption: z.string().max(500).optional(),
});

export const ImageBlockSchema = z.object({
  type: z.literal("image"),
  src: z.string().min(1),
  alt: z.string().max(500).optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
});

export const CodeBlockSchema = z.object({
  type: z.literal("code"),
  language: z.string().max(40).optional(),
  code: z.string(),
  note: z.string().max(500).optional(),
});

export const QuoteBlockSchema = z.object({
  type: z.literal("quote"),
  text: z.string().min(1).max(20_000),
});

export const PageBreakBlockSchema = z.object({
  type: z.literal("pageBreak"),
});

export const SpacerBlockSchema = z.object({
  type: z.literal("spacer"),
  size: z.number().min(0).max(500).optional(),
});

export const ReportBlockSchema = z.discriminatedUnion("type", [
  HeadingBlockSchema,
  ParagraphBlockSchema,
  ListBlockSchema,
  TableBlockSchema,
  ChartBlockSchema,
  ImageBlockSchema,
  CodeBlockSchema,
  QuoteBlockSchema,
  PageBreakBlockSchema,
  SpacerBlockSchema,
]);

export const ReportSpecSchema = z.object({
  specVersion: z.literal(REPORT_SPEC_VERSION),
  meta: ReportMetaSchema,
  header: ReportHeaderSchema.optional(),
  footer: ReportFooterSchema.optional(),
  blocks: z.array(ReportBlockSchema).min(1),
});

export type ReportMeta = z.infer<typeof ReportMetaSchema>;
export type ReportHeader = z.infer<typeof ReportHeaderSchema>;
export type HeadingLevel = z.infer<typeof HeadingBlockSchema>["level"];
export type HeadingBlock = z.infer<typeof HeadingBlockSchema>;
export type ParagraphBlock = z.infer<typeof ParagraphBlockSchema>;
export type ListBlock = z.infer<typeof ListBlockSchema>;
export type TableBlock = z.infer<typeof TableBlockSchema>;
export type ChartBlock = z.infer<typeof ChartBlockSchema>;
export type ImageBlock = z.infer<typeof ImageBlockSchema>;
export type CodeBlock = z.infer<typeof CodeBlockSchema>;
export type QuoteBlock = z.infer<typeof QuoteBlockSchema>;
export type PageBreakBlock = z.infer<typeof PageBreakBlockSchema>;
export type SpacerBlock = z.infer<typeof SpacerBlockSchema>;
export type ReportBlock = z.infer<typeof ReportBlockSchema>;
export type ReportSpec = z.infer<typeof ReportSpecSchema>;

export type ReportValidationCode = "INVALID_SPEC";

export class ReportValidationError extends Error {
  readonly code: ReportValidationCode = "INVALID_SPEC";
  readonly issues: ZodError["issues"];

  constructor(error: ZodError) {
    const summary = error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    super(`Invalid report spec: ${summary}${error.issues.length > 5 ? "; ..." : ""}`);
    this.name = "ReportValidationError";
    this.issues = error.issues;
  }
}

export function parseReportSpec(input: unknown): ReportSpec {
  const result = ReportSpecSchema.safeParse(input);
  if (!result.success) throw new ReportValidationError(result.error);
  return result.data;
}
