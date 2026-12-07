import { describe, expect, it } from "vitest";
import { renderReport } from "@/report";
import { exampleSpec, pngDataUri, readZipEntry, zipEntryNames } from "./helpers";

function xmlOf(docx: Buffer, name: string): string {
  const entry = readZipEntry(docx, name);
  if (!entry) throw new Error(`Missing zip entry ${name}`);
  return entry.toString("utf8");
}

describe("renderReport docx", () => {
  it("produces a zip package with the expected parts", async () => {
    const result = await renderReport(exampleSpec(), { format: "docx" });
    const names = zipEntryNames(result.buffer);

    expect([...result.buffer.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(result.mimeType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(result.sizeBytes).toBeGreaterThan(5 * 1024);
    expect(names).toContain("word/document.xml");
    expect(names).toContain("word/header1.xml");
    expect(names).toContain("word/footer1.xml");
    expect(names.some((name) => name.startsWith("word/media/"))).toBe(true);
  });

  it("includes the document text and a repeating table header", async () => {
    const result = await renderReport(exampleSpec(), { format: "docx" });
    const documentXml = xmlOf(result.buffer, "word/document.xml");

    expect(documentXml).toContain("Informe de red");
    expect(documentXml).toContain("Dispositivos monitoreados");
    expect(documentXml).toContain("<w:tblHeader");
    expect(documentXml).toContain("R80");
  });

  it("writes the header and a PAGE/NUMPAGES footer field", async () => {
    const result = await renderReport(exampleSpec(), { format: "docx" });
    const headerXml = xmlOf(result.buffer, "word/header1.xml");
    const footerXml = xmlOf(result.buffer, "word/footer1.xml");

    expect(headerXml).toContain("Packet Tools - Informe");
    expect(headerXml).toContain("NOC");
    expect(footerXml).toContain("Documento generado automáticamente");
    expect(footerXml).toContain("PAGE");
    expect(footerXml).toContain("NUMPAGES");
  });

  it("embeds the chart as a media image", async () => {
    const result = await renderReport(exampleSpec(), { format: "docx" });
    const media = zipEntryNames(result.buffer).filter((name) => name.startsWith("word/media/"));

    expect(media.length).toBeGreaterThanOrEqual(2);
    const png = readZipEntry(result.buffer, media[0]);
    expect(png ? [...png.subarray(0, 4)] : []).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("keeps the mermaid source with a visible note", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Mermaid" },
      blocks: [{ type: "code", language: "mermaid", code: "graph TD;\nA-->B;" }],
    };

    const result = await renderReport(spec, { format: "docx" });
    const documentXml = xmlOf(result.buffer, "word/document.xml");

    expect(documentXml).toContain("graph TD;");
    expect(documentXml).toContain("Diagrama Mermaid");
  });

  it("clamps an oversized image instead of throwing", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Imagen enorme" },
      blocks: [{ type: "image", src: pngDataUri(240, 140), height: 2_000_000_000 }],
    };

    const result = await renderReport(spec, { format: "docx" });
    expect(result.sizeBytes).toBeGreaterThan(1024);
    expect(zipEntryNames(result.buffer).some((name) => name.startsWith("word/media/"))).toBe(true);
  });

  it("does not throw with empty optional blocks", async () => {
    const spec = {
      specVersion: "1",
      meta: { title: "Vacío" },
      blocks: [
        { type: "code", code: "" },
        { type: "list", items: [""] },
        { type: "spacer" },
        { type: "pageBreak" },
        { type: "quote", text: "Cita" },
      ],
    };

    const result = await renderReport(spec, { format: "docx" });
    expect(result.sizeBytes).toBeGreaterThan(1024);
  });
});
