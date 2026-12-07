import type { ReportBlock, ReportSpec } from "./spec";

export const MAX_SPEC_BYTES = 1_048_576;
export const MAX_BLOCKS = 500;
export const MAX_TABLE_ROWS_TOTAL = 5000;
export const MAX_IMAGES = 20;
export const MAX_IMAGE_BYTES = 5_242_880;
export const MAX_LIST_ITEMS_TOTAL = 2000;
export const MAX_TEXT_CHARS = 20_000;

export type ReportLimitCode =
  | "SPEC_BYTES"
  | "BLOCKS"
  | "TABLE_ROWS"
  | "IMAGES"
  | "LIST_ITEMS"
  | "TEXT_CHARS";

export interface ReportLimitDetails {
  code: ReportLimitCode;
  limit: number;
  actual: number;
  blockIndex?: number;
}

export class ReportLimitError extends Error {
  readonly code: ReportLimitCode;
  readonly details: ReportLimitDetails;

  constructor(details: ReportLimitDetails) {
    super(`Report exceeds ${details.code} limit: ${details.actual} > ${details.limit}`);
    this.name = "ReportLimitError";
    this.code = details.code;
    this.details = details;
  }
}

export interface ReportLimitOptions {
  serializedBytes: number;
}

function blockTextChars(block: ReportBlock): number {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
      return block.text.length;
    case "list":
      return block.items.reduce((total, item) => total + item.length, 0);
    case "table":
      return block.rows.reduce(
        (total, row) => total + row.reduce((cells, cell) => cells + cell.length, 0),
        block.caption?.length ?? 0,
      );
    case "chart":
      return block.chart.kind === "pie"
        ? (block.chart.title?.length ?? 0) +
            block.chart.slices.reduce((total, slice) => total + slice.label.length, 0)
        : (block.chart.title?.length ?? 0) +
            block.chart.labels.reduce((total, label) => total + label.length, 0) +
            block.chart.series.reduce(
              (total, series) => total + series.name.length + series.values.length * 8,
              0,
            );
    case "image":
      return block.alt?.length ?? 0;
    case "code":
      return block.code.length + (block.note?.length ?? 0);
    default:
      return 0;
  }
}

export function assertReportLimits(spec: ReportSpec, options: ReportLimitOptions): void {
  if (options.serializedBytes > MAX_SPEC_BYTES) {
    throw new ReportLimitError({ code: "SPEC_BYTES", limit: MAX_SPEC_BYTES, actual: options.serializedBytes });
  }

  if (spec.blocks.length > MAX_BLOCKS) {
    throw new ReportLimitError({ code: "BLOCKS", limit: MAX_BLOCKS, actual: spec.blocks.length });
  }

  let tableRows = 0;
  let images = 0;
  let listItems = 0;

  spec.blocks.forEach((block, index) => {
    const chars = blockTextChars(block);
    if (chars > MAX_TEXT_CHARS) {
      throw new ReportLimitError({
        code: "TEXT_CHARS",
        limit: MAX_TEXT_CHARS,
        actual: chars,
        blockIndex: index,
      });
    }

    if (block.type === "table") tableRows += block.rows.length;
    if (block.type === "image") images += 1;
    if (block.type === "list") listItems += block.items.length;
  });

  if (tableRows > MAX_TABLE_ROWS_TOTAL) {
    throw new ReportLimitError({ code: "TABLE_ROWS", limit: MAX_TABLE_ROWS_TOTAL, actual: tableRows });
  }

  if (images > MAX_IMAGES) {
    throw new ReportLimitError({ code: "IMAGES", limit: MAX_IMAGES, actual: images });
  }

  if (listItems > MAX_LIST_ITEMS_TOTAL) {
    throw new ReportLimitError({ code: "LIST_ITEMS", limit: MAX_LIST_ITEMS_TOTAL, actual: listItems });
  }
}
