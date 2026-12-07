import { createHash } from "node:crypto";
import { ReportImageError } from "./images";
import { assertReportLimits, ReportLimitError } from "./limits";
import { parseReportSpec, ReportValidationError, type ReportSpec } from "./spec";

export type ReportFormat = "pdf" | "docx";

export type ReportRenderCode = "FORMAT_NOT_IMPLEMENTED" | "UNSUPPORTED_FORMAT" | "RENDER_FAILED";

export class ReportRenderError extends Error {
  readonly code: ReportRenderCode;
  readonly details: Record<string, unknown>;

  constructor(code: ReportRenderCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ReportRenderError";
    this.code = code;
    this.details = details;
  }
}

export const REPORT_MIME_TYPES: Record<ReportFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export interface ReportRenderContext {
  format: ReportFormat;
  readLocalImage?: (relativePath: string) => Promise<Buffer> | Buffer;
}

export interface RenderedReport {
  buffer: Buffer;
  mimeType: string;
}

export interface ReportRenderer {
  readonly format: ReportFormat;
  readonly mimeType: string;
  render(spec: ReportSpec, context: ReportRenderContext): Promise<RenderedReport>;
}

export interface RenderReportOptions {
  format: ReportFormat;
  readLocalImage?: (relativePath: string) => Promise<Buffer> | Buffer;
}

export interface RenderResult {
  buffer: Buffer;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

const renderers = new Map<ReportFormat, ReportRenderer>();

export function registerRenderer(renderer: ReportRenderer): void {
  renderers.set(renderer.format, renderer);
}

export function listRenderers(): ReportFormat[] {
  return Array.from(renderers.keys());
}

export function getRenderer(format: ReportFormat): ReportRenderer {
  const renderer = renderers.get(format);
  if (renderer) return renderer;

  if (format === "pdf" || format === "docx") {
    throw new ReportRenderError(
      "FORMAT_NOT_IMPLEMENTED",
      `The ${format} renderer is not registered`,
      { format },
    );
  }

  throw new ReportRenderError("UNSUPPORTED_FORMAT", `Unsupported report format "${String(format)}"`, { format });
}

export function serializeReportSpec(spec: ReportSpec): number {
  return Buffer.byteLength(JSON.stringify(spec), "utf8");
}

function isReportError(error: unknown): error is Error {
  return (
    error instanceof ReportRenderError ||
    error instanceof ReportLimitError ||
    error instanceof ReportValidationError ||
    error instanceof ReportImageError
  );
}

export async function renderReport(spec: unknown, options: RenderReportOptions): Promise<RenderResult> {
  if (!options || typeof options !== "object" || typeof options.format !== "string") {
    throw new ReportRenderError("UNSUPPORTED_FORMAT", "A report format is required");
  }

  const parsed = parseReportSpec(spec);
  assertReportLimits(parsed, { serializedBytes: serializeReportSpec(parsed) });

  const renderer = getRenderer(options.format);

  let rendered: RenderedReport;
  try {
    rendered = await renderer.render(parsed, {
      format: options.format,
      readLocalImage: options.readLocalImage,
    });
  } catch (error) {
    if (isReportError(error)) throw error;

    const wrapped = new ReportRenderError("RENDER_FAILED", `The ${options.format} renderer failed`, {
      format: options.format,
      cause: error instanceof Error ? error.message : String(error),
    });
    wrapped.cause = error;
    throw wrapped;
  }

  return {
    buffer: rendered.buffer,
    mimeType: rendered.mimeType,
    sizeBytes: rendered.buffer.length,
    sha256: createHash("sha256").update(rendered.buffer).digest("hex"),
  };
}
