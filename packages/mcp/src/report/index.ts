import { createDocxRenderer } from "./docx";
import { createPdfRenderer } from "./pdf";
import { registerRenderer } from "./render";

export {
  REPORT_SPEC_VERSION,
  ReportMetaSchema,
  ReportHeaderSchema,
  ReportFooterSchema,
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
  ReportBlockSchema,
  ReportSpecSchema,
  ReportValidationError,
  parseReportSpec,
} from "./spec";
export type {
  ReportSpec,
  ReportBlock,
  ReportMeta,
  ReportHeader,
  HeadingLevel,
  HeadingBlock,
  ParagraphBlock,
  ListBlock,
  TableBlock,
  ChartBlock,
  ImageBlock,
  CodeBlock,
  QuoteBlock,
  PageBreakBlock,
  SpacerBlock,
  ReportValidationCode,
} from "./spec";

export {
  ChartSpecSchema,
  BarChartSpecSchema,
  LineChartSpecSchema,
  PieChartSpecSchema,
  CHART_PALETTE,
  CHART_WIDTH,
  CHART_HEIGHT,
  buildChartSvg,
  renderChartPng,
  escapeXml,
  colorAt,
} from "./charts";
export type {
  ChartSpec,
  BarChartSpec,
  LineChartSpec,
  PieChartSpec,
  CartesianChartSpec,
  ChartSeries,
  RenderChartPngOptions,
} from "./charts";

export {
  MAX_SPEC_BYTES,
  MAX_BLOCKS,
  MAX_TABLE_ROWS_TOTAL,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_LIST_ITEMS_TOTAL,
  MAX_TEXT_CHARS,
  ReportLimitError,
  assertReportLimits,
} from "./limits";
export type { ReportLimitCode, ReportLimitDetails, ReportLimitOptions } from "./limits";

export { sanitizeText, markdownToBlocks } from "./sanitize";

export { resolveImageSource, imageDimensions, ReportImageError } from "./images";
export type {
  ResolveImageOptions,
  ResolvedImage,
  ImageDimensions,
  ImageMimeType,
  ReportImageCode,
} from "./images";

export {
  REPORT_MIME_TYPES,
  ReportRenderError,
  registerRenderer,
  listRenderers,
  getRenderer,
  serializeReportSpec,
  renderReport,
} from "./render";
export type {
  ReportFormat,
  ReportRenderCode,
  ReportRenderContext,
  RenderedReport,
  ReportRenderer,
  RenderReportOptions,
  RenderResult,
} from "./render";

export { createPdfRenderer } from "./pdf";
export { createDocxRenderer } from "./docx";

registerRenderer(createPdfRenderer());
registerRenderer(createDocxRenderer());
