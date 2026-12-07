import { describe, expect, it } from "vitest";
import {
  MAX_TEXT_CHARS,
  ReportImageError,
  ReportLimitError,
  ReportRenderError,
  ReportValidationError,
  createPdfRenderer,
  listRenderers,
  registerRenderer,
  renderReport,
  type ReportRenderer,
} from "@/report";

const validSpec = {
  specVersion: "1",
  meta: { title: "Informe de red", author: "NOC" },
  footer: "Packet Tools",
  blocks: [
    { type: "heading", level: 1, text: "Resumen" },
    { type: "paragraph", text: "Todo operativo." },
  ],
};

function oversizedSpec(): unknown {
  return {
    specVersion: "1",
    meta: { title: "Enorme" },
    blocks: Array.from({ length: 60 }, () => ({ type: "paragraph", text: "x".repeat(MAX_TEXT_CHARS) })),
  };
}

function specWithImage(src: string): unknown {
  return {
    specVersion: "1",
    meta: { title: "Imagen" },
    blocks: [{ type: "image", src }],
  };
}

describe("renderReport", () => {
  it("registers the pdf and docx formats", () => {
    expect(listRenderers().sort()).toEqual(["docx", "pdf"]);
  });

  it("renders pdf buffers", async () => {
    const result = await renderReport(validSpec, { format: "pdf" });

    expect(Buffer.isBuffer(result.buffer)).toBe(true);
    expect(result.mimeType).toBe("application/pdf");
    expect(result.sizeBytes).toBe(result.buffer.length);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("renders docx buffers", async () => {
    const result = await renderReport(validSpec, { format: "docx" });

    expect(Buffer.isBuffer(result.buffer)).toBe(true);
    expect(result.mimeType).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(result.sizeBytes).toBe(result.buffer.length);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect([...result.buffer.subarray(0, 2)]).toEqual([0x50, 0x4b]);
  });

  it("produces different digests for different specs", async () => {
    const first = await renderReport(validSpec, { format: "docx" });
    const second = await renderReport(
      { ...validSpec, meta: { title: "Otro informe" } },
      { format: "docx" },
    );

    expect(first.sha256).not.toBe(second.sha256);
  });

  it("rejects an image from a remote url", async () => {
    await expect(renderReport(specWithImage("https://example.com/foto.png"), { format: "pdf" })).rejects.toBeInstanceOf(
      ReportImageError,
    );
  });

  it("rejects an invalid spec", async () => {
    const invalid = { specVersion: "1", meta: { title: "" }, blocks: [] };
    await expect(renderReport(invalid, { format: "pdf" })).rejects.toBeInstanceOf(ReportValidationError);
  });

  it("rejects a spec over the serialized byte limit", async () => {
    await expect(renderReport(oversizedSpec(), { format: "pdf" })).rejects.toBeInstanceOf(ReportLimitError);
  });

  it("rejects an unknown format", async () => {
    await expect(renderReport(validSpec, { format: "xlsx" as unknown as "pdf" })).rejects.toMatchObject({
      code: "UNSUPPORTED_FORMAT",
    });
  });

  it("reports a registered-format renderer that is missing", async () => {
    await expect(renderReport(validSpec, { format: undefined as unknown as "pdf" })).rejects.toBeInstanceOf(
      ReportRenderError,
    );
  });

  it("wraps renderer failures as RENDER_FAILED and keeps the cause", async () => {
    const original = new Error("boom");
    const failing: ReportRenderer = {
      format: "pdf",
      mimeType: "application/pdf",
      async render() {
        throw original;
      },
    };

    registerRenderer(failing);

    try {
      const error = await renderReport(validSpec, { format: "pdf" }).then(
        () => null,
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(ReportRenderError);
      expect(error).toMatchObject({ code: "RENDER_FAILED", details: { cause: "boom" } });
      expect((error as Error).cause).toBe(original);
    } finally {
      registerRenderer(createPdfRenderer());
    }

    await expect(renderReport(validSpec, { format: "pdf" })).resolves.toMatchObject({
      mimeType: "application/pdf",
    });
  });

  it("does not wrap typed report errors", async () => {
    await expect(renderReport(specWithImage("https://example.com/foto.png"), { format: "pdf" })).rejects.not.toMatchObject({
      code: "RENDER_FAILED",
    });
  });
});
