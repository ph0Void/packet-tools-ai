import { describe, expect, it } from "vitest";
import { ReportSpecSchema, ReportValidationError, parseReportSpec } from "@/report";

const minimalSpec = {
  specVersion: "1",
  meta: { title: "Informe minimal" },
  blocks: [{ type: "paragraph", text: "Contenido" }],
};

describe("ReportSpecSchema", () => {
  it("accepts a minimal spec", () => {
    const parsed = ReportSpecSchema.safeParse(minimalSpec);
    expect(parsed.success).toBe(true);
  });

  it("requires at least one block", () => {
    expect(ReportSpecSchema.safeParse({ ...minimalSpec, blocks: [] }).success).toBe(false);
  });

  it("rejects specVersion different from 1", () => {
    expect(ReportSpecSchema.safeParse({ ...minimalSpec, specVersion: "2" }).success).toBe(false);
  });

  it("rejects a table row with extra cells", () => {
    const spec = {
      ...minimalSpec,
      blocks: [
        {
          type: "table",
          columns: ["Equipo", "Estado"],
          rows: [["R1", "up", "extra"]],
        },
      ],
    };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(false);
  });

  it("rejects a table row with missing cells", () => {
    const spec = {
      ...minimalSpec,
      blocks: [{ type: "table", columns: ["Equipo", "Estado"], rows: [["R1"]] }],
    };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(false);
  });

  it("accepts a table whose rows match the column count", () => {
    const spec = {
      ...minimalSpec,
      blocks: [{ type: "table", columns: ["Equipo", "Estado"], rows: [["R1", "up"], ["R2", "down"]] }],
    };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(true);
  });

  it("rejects an invalid heading level", () => {
    const spec = { ...minimalSpec, blocks: [{ type: "heading", level: 4, text: "Titulo" }] };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(false);
  });

  it("rejects chart series with a length different from the labels", () => {
    const spec = {
      ...minimalSpec,
      blocks: [
        {
          type: "chart",
          chart: {
            kind: "bar",
            labels: ["Ene", "Feb", "Mar"],
            series: [{ name: "Trafico", values: [1, 2] }],
          },
        },
      ],
    };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(false);
  });

  it("rejects a pie chart whose slices sum 0", () => {
    const spec = {
      ...minimalSpec,
      blocks: [
        {
          type: "chart",
          chart: { kind: "pie", slices: [{ label: "A", value: 0 }, { label: "B", value: 0 }] },
        },
      ],
    };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(false);
  });

  it("accepts a chart with matching series and labels", () => {
    const spec = {
      ...minimalSpec,
      blocks: [
        {
          type: "chart",
          chart: {
            kind: "line",
            labels: ["Ene", "Feb"],
            series: [{ name: "Trafico", values: [1, 2] }, { name: "Errores", values: [0, 3] }],
          },
        },
      ],
    };
    expect(ReportSpecSchema.safeParse(spec).success).toBe(true);
  });

  it("throws ReportValidationError from parseReportSpec", () => {
    expect(() => parseReportSpec({ specVersion: "1", meta: {}, blocks: [] })).toThrow(ReportValidationError);
    expect(() => parseReportSpec(minimalSpec)).not.toThrow();
  });
});
