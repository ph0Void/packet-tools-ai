import { inflateRawSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";
import { parseReportSpec, type ReportSpec } from "@/report";

export function makePng(width = 160, height = 100): Buffer {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
    '<rect width="100%" height="100%" fill="#2563eb" />',
    `<circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 3}" fill="#ffffff" />`,
    "</svg>",
  ].join("");

  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
}

export function pngDataUri(width = 160, height = 100): string {
  return `data:image/png;base64,${makePng(width, height).toString("base64")}`;
}

export function exampleRows(count = 80): string[][] {
  return Array.from({ length: count }, (_, index) => [
    `R${index + 1}`,
    `10.0.${Math.floor(index / 254)}.${(index % 254) + 1}`,
    index % 3 === 0 ? "down" : "up",
    `${(index % 12) + 1} ms`,
  ]);
}

export function exampleSpec(): ReportSpec {
  return parseReportSpec({
    specVersion: "1",
    meta: {
      title: "Informe de red",
      subtitle: "Estado de la infraestructura",
      author: "Equipo NOC",
      organization: "Packet Tools",
      date: "2026-11-11",
      keywords: ["red", "informe", "packet-tools"],
    },
    header: { left: "Packet Tools - Informe", right: "NOC" },
    footer: "Documento generado automáticamente",
    blocks: [
      { type: "heading", level: 1, text: "Resumen ejecutivo" },
      {
        type: "paragraph",
        text: "La red del laboratorio se encuentra operativa. Se revisaron 80 dispositivos y no se detectaron incidencias críticas.",
        align: "justify",
      },
      { type: "heading", level: 2, text: "Hallazgos" },
      { type: "list", ordered: true, items: ["Sin caídas en el core", "Dos accesos con latencia alta", "Backups al día"] },
      {
        type: "table",
        caption: "Dispositivos monitoreados",
        columns: ["Equipo", "Dirección IP", "Estado", "Latencia"],
        rows: exampleRows(80),
        widths: [2, 3, 2, 1],
      },
      {
        type: "chart",
        caption: "Latencia por equipo",
        chart: {
          kind: "bar",
          title: "Latencia (ms)",
          yLabel: "ms",
          labels: ["R1", "R2", "R3", "R4", "R5"],
          series: [
            { name: "Ping", values: [3, 7, 12, 5, 9] },
            { name: "Jitter", values: [1, 2, 4, 1, 3] },
          ],
        },
      },
      {
        type: "code",
        language: "mermaid",
        code: ["graph TD;", "  Core-->Acceso1;", "  Core-->Acceso2;"].join("\n"),
      },
      { type: "quote", text: "La documentación se genera automáticamente en cada corte." },
      { type: "image", src: pngDataUri(240, 140), alt: "Topología de referencia" },
    ],
  });
}

export function countPdfPages(pdf: Buffer): number {
  const matches = pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  return matches ? matches.length : 0;
}

export function readZipEntry(zip: Buffer, name: string): Buffer | null {
  const target = Buffer.from(name, "utf8");
  const signature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  let offset = zip.indexOf(signature);

  while (offset !== -1) {
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const entryName = zip.subarray(offset + 30, offset + 30 + nameLength);
    const dataStart = offset + 30 + nameLength + extraLength;

    if (entryName.equals(target)) {
      const data = zip.subarray(dataStart, dataStart + compressedSize);
      return method === 0 ? Buffer.from(data) : inflateRawSync(data);
    }

    offset = compressedSize > 0 ? zip.indexOf(signature, dataStart + compressedSize) : zip.indexOf(signature, dataStart);
  }

  return null;
}

export function zipEntryNames(zip: Buffer): string[] {
  const names: string[] = [];
  const signature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  let offset = zip.indexOf(signature);

  while (offset !== -1) {
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    names.push(zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8"));
    const dataStart = offset + 30 + nameLength + extraLength;
    offset = zip.indexOf(signature, dataStart + compressedSize);
  }

  return names;
}
