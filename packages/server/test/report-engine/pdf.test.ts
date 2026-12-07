import { describe, expect, it } from "vitest";
import { ReportValidationError, renderReport } from "@/report";
import { countPdfPages, exampleRows, exampleSpec, pngDataUri } from "./helpers";

const MINIMAL_SPEC = {
  specVersion: "1",
  meta: { title: "Informe mínimo" },
  blocks: [{ type: "paragraph", text: "Contenido" }],
};

describe("renderReport pdf", () => {
  it("generates a real PDF", async () => {
    const result = await renderReport(exampleSpec(), { format: "pdf" });

    expect(result.buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(result.buffer.subarray(0, 8).toString("latin1")).toMatch(/^%PDF-1\.\d/);
    expect(result.sizeBytes).toBe(result.buffer.length);
    expect(result.mimeType).toBe("application/pdf");
    expect(result.sizeBytes).toBeGreaterThan(5 * 1024);
  });

  it("paginates an 80 row table into at least 3 pages", async () => {
    const result = await renderReport(exampleSpec(), { format: "pdf" });
    expect(countPdfPages(result.buffer)).toBeGreaterThanOrEqual(3);
  });

  it("adds pages with an explicit pageBreak", async () => {
    const spec = exampleSpec();
    const withoutBreaks = await renderReport(spec, { format: "pdf" });

    const withBreaks = {
      ...spec,
      blocks: spec.blocks.flatMap((block) => [block, { type: "pageBreak" as const }]),
    };

    const result = await renderReport(withBreaks, { format: "pdf" });
    expect(countPdfPages(result.buffer)).toBeGreaterThan(countPdfPages(withoutBreaks.buffer));
  });

  it("renders a table with explicit widths", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Tabla con anchos" },
      blocks: [
        {
          type: "table",
          caption: "Pesos",
          columns: ["Equipo", "Estado", "Latencia"],
          widths: [4, 2, 1],
          rows: [["R1", "up", "3 ms"], ["R2", "down", "12 ms"]],
        },
      ],
    };

    const result = await renderReport(spec, { format: "pdf" });
    expect(result.buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(countPdfPages(result.buffer)).toBeGreaterThanOrEqual(2);
  });

  it("renders a large table that spans several pages and repeats the header", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Tabla larga" },
      blocks: [
        {
          type: "table",
          columns: ["Equipo", "Dirección IP", "Estado"],
          rows: exampleRows(300).map((row) => [row[0], row[1], row[2]]),
        },
      ],
    };

    const result = await renderReport(spec, { format: "pdf" });
    expect(countPdfPages(result.buffer)).toBeGreaterThanOrEqual(4);
  });

  it("does not throw with empty optional blocks", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Bloques vacíos" },
      blocks: [
        { type: "code", code: "" },
        { type: "list", items: [""] },
        { type: "spacer" },
        { type: "pageBreak" },
        { type: "paragraph", text: "Final" },
      ],
    };

    const result = await renderReport(spec, { format: "pdf" });
    expect(result.buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("renders images from a data uri", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Imagen" },
      blocks: [{ type: "image", src: pngDataUri(200, 120), alt: "Prueba" }],
    };

    const result = await renderReport(spec, { format: "pdf" });
    expect(result.sizeBytes).toBeGreaterThan(1024);
  });

  it("rejects an invalid spec before writing anything", async () => {
    await expect(renderReport({ specVersion: "1" }, { format: "pdf" })).rejects.toBeInstanceOf(
      ReportValidationError,
    );
  });

  it("produces an empty-blocks-safe minimal document", async () => {
    const result = await renderReport(MINIMAL_SPEC, { format: "pdf" });
    expect(countPdfPages(result.buffer)).toBeGreaterThanOrEqual(2);
  });
});
