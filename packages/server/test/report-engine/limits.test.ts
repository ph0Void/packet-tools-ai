import { describe, expect, it } from "vitest";
import {
  MAX_BLOCKS,
  MAX_IMAGES,
  MAX_LIST_ITEMS_TOTAL,
  MAX_SPEC_BYTES,
  MAX_TABLE_ROWS_TOTAL,
  MAX_TEXT_CHARS,
  ReportLimitError,
  assertReportLimits,
  parseReportSpec,
  serializeReportSpec,
  type ReportBlock,
  type ReportSpec,
} from "@/report";

function buildSpec(blocks: ReportBlock[]): ReportSpec {
  return parseReportSpec({ specVersion: "1", meta: { title: "Limites" }, blocks });
}

function withLimits(spec: ReportSpec, serializedBytes = 1024): void {
  assertReportLimits(spec, { serializedBytes });
}

function paragraph(text = "ok"): ReportBlock {
  return { type: "paragraph", text };
}

function table(rowCount: number): ReportBlock {
  return {
    type: "table",
    columns: ["A"],
    rows: Array.from({ length: rowCount }, (_, index) => [`fila ${index}`]),
  };
}

function image(index = 0): ReportBlock {
  return { type: "image", src: `images/foto-${index}.png` };
}

describe("assertReportLimits", () => {
  it("rejects too many table rows in total", () => {
    const spec = buildSpec([table(2000), table(2000), table(MAX_TABLE_ROWS_TOTAL - 4000 + 1)]);
    expect(() => withLimits(spec)).toThrow(ReportLimitError);
    try {
      withLimits(spec);
    } catch (error) {
      expect((error as ReportLimitError).code).toBe("TABLE_ROWS");
    }
  });

  it("rejects too many images", () => {
    const spec = buildSpec(Array.from({ length: MAX_IMAGES + 1 }, (_, index) => image(index)));
    expect(() => withLimits(spec)).toThrow(ReportLimitError);
  });

  it("rejects too many blocks", () => {
    const spec = buildSpec(Array.from({ length: MAX_BLOCKS + 1 }, () => paragraph()));
    expect(() => withLimits(spec)).toThrow(ReportLimitError);
  });

  it("rejects a serialized spec over the byte limit", () => {
    const spec = buildSpec([paragraph()]);
    expect(() => withLimits(spec, MAX_SPEC_BYTES + 1)).toThrow(ReportLimitError);
  });

  it("rejects a block with too much text", () => {
    const spec = buildSpec([paragraph("x".repeat(MAX_TEXT_CHARS + 1))]);
    expect(() => withLimits(spec)).toThrow(ReportLimitError);
  });

  it("rejects too many list items in total", () => {
    const lists: ReportBlock[] = [];
    const perList = 200;
    const needed = Math.ceil((MAX_LIST_ITEMS_TOTAL + 1) / perList);
    for (let index = 0; index < needed; index += 1) {
      lists.push({ type: "list", items: Array.from({ length: perList }, () => "item") });
    }
    expect(() => withLimits(buildSpec(lists))).toThrow(ReportLimitError);
  });

  it("accepts a spec exactly at every limit", () => {
    const blocks: ReportBlock[] = [];
    blocks.push(paragraph("x".repeat(MAX_TEXT_CHARS)));
    for (let index = 0; index < MAX_IMAGES; index += 1) blocks.push(image(index));
    blocks.push(table(2000), table(2000), table(1000));
    for (let index = 0; index < MAX_LIST_ITEMS_TOTAL / 200; index += 1) {
      blocks.push({ type: "list", items: Array.from({ length: 200 }, () => "item") });
    }
    while (blocks.length < MAX_BLOCKS) blocks.push(paragraph());

    const spec = buildSpec(blocks);
    expect(spec.blocks.length).toBe(MAX_BLOCKS);

    const serializedBytes = serializeReportSpec(spec);
    expect(serializedBytes).toBeLessThanOrEqual(MAX_SPEC_BYTES);
    expect(() => withLimits(spec, serializedBytes)).not.toThrow();
  });
});
