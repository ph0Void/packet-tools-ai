import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Resvg } from "@resvg/resvg-js";
import {
  MAX_SPEC_BYTES,
  MAX_TEXT_CHARS,
  REPORT_MIME_TYPES,
  ReportLimitError,
  ReportValidationError,
  assertReportLimits,
  buildChartSvg,
  markdownToBlocks,
  parseReportSpec,
  renderChartPng,
  renderReport,
  sanitizeText,
  type ReportSpec,
} from "@/report";

interface Case {
  name: string;
  run: () => void | Promise<void>;
}

const cases: Case[] = [];

function check(name: string, run: () => void | Promise<void>): void {
  cases.push({ name, run });
}

const validSpec = {
  specVersion: "1",
  meta: { title: "Informe de verificación" },
  blocks: [
    { type: "heading", level: 1, text: "Resumen" },
    { type: "paragraph", text: "Todo operativo." },
    { type: "list", items: ["uno", "dos"] },
  ],
};

function makePng(width: number, height: number): Buffer {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
    '<rect width="100%" height="100%" fill="#2563eb" />',
    `<circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 3}" fill="#ffffff" />`,
    "</svg>",
  ].join("");
  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
}

function fullSpec(): ReportSpec {
  const rows = Array.from({ length: 80 }, (_, index) => [
    `R${index + 1}`,
    `10.0.${Math.floor(index / 254)}.${(index % 254) + 1}`,
    index % 3 === 0 ? "down" : "up",
    `${(index % 12) + 1} ms`,
  ]);

  return parseReportSpec({
    specVersion: "1",
    meta: {
      title: "Informe de ejemplo",
      subtitle: "Verificación del motor de informes",
      author: "Equipo NOC",
      organization: "Packet Tools",
      date: "2026-11-11",
      keywords: ["red", "verificación"],
    },
    header: { left: "Packet Tools - Informe", right: "NOC" },
    footer: "Documento generado automáticamente",
    blocks: [
      { type: "heading", level: 1, text: "Resumen ejecutivo" },
      { type: "paragraph", text: "Se revisaron 80 dispositivos del laboratorio.", align: "justify" },
      {
        type: "table",
        caption: "Dispositivos monitoreados",
        columns: ["Equipo", "Dirección IP", "Estado", "Latencia"],
        rows,
        widths: [2, 3, 2, 1],
      },
      {
        type: "chart",
        caption: "Latencia por equipo",
        chart: {
          kind: "bar",
          title: "Latencia (ms)",
          labels: ["R1", "R2", "R3", "R4", "R5"],
          series: [{ name: "Ping", values: [3, 7, 12, 5, 9] }],
        },
      },
      { type: "code", language: "mermaid", code: "graph TD;\n  Core-->Acceso1;" },
      { type: "image", src: `data:image/png;base64,${makePng(240, 140).toString("base64")}`, alt: "Topología" },
    ],
  });
}

function countPdfPages(pdf: Buffer): number {
  const matches = pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  return matches ? matches.length : 0;
}

check("spec valida", () => {
  const spec = parseReportSpec(validSpec);
  assert.equal(spec.blocks.length, 3);
});

check("spec invalida: tabla desalineada", () => {
  assert.throws(
    () =>
      parseReportSpec({
        ...validSpec,
        blocks: [{ type: "table", columns: ["A", "B"], rows: [["solo"]] }],
      }),
    ReportValidationError,
  );
});

check("spec invalida: version desconocida", () => {
  assert.throws(() => parseReportSpec({ ...validSpec, specVersion: "2" }), ReportValidationError);
});

check("limites: demasiadas imagenes", () => {
  const spec = parseReportSpec({
    ...validSpec,
    blocks: Array.from({ length: 21 }, (_, index) => ({ type: "image", src: `img/${index}.png` })),
  });
  assert.throws(() => assertReportLimits(spec, { serializedBytes: 4096 }), ReportLimitError);
});

check("limites: tamano serializado", () => {
  const spec = parseReportSpec(validSpec);
  assert.throws(
    () => assertReportLimits(spec, { serializedBytes: MAX_SPEC_BYTES + 1 }),
    (error: unknown) => error instanceof ReportLimitError && error.code === "SPEC_BYTES",
  );
});

check("limites: texto por bloque", () => {
  const spec = parseReportSpec({
    ...validSpec,
    blocks: [{ type: "paragraph", text: "x".repeat(MAX_TEXT_CHARS + 1) }],
  });
  assert.throws(() => assertReportLimits(spec, { serializedBytes: 4096 }), ReportLimitError);
});

check("sanitize: elimina HTML y scripts", () => {
  assert.equal(sanitizeText("<script>alert(1)</script>"), "");
  assert.equal(sanitizeText("<b>x</b>"), "x");
  assert.equal(sanitizeText('<img src=x onerror="alert(1)">Hola'), "Hola");
});

check("markdown: heading, lista, tabla, cita y code", () => {
  const blocks = markdownToBlocks(
    ["# Titulo", "", "- uno", "- dos", "", "| A | B |", "| --- | --- |", "| 1 | 2 |", "", "> cita", "", "```bash", "show run", "```"].join(
      "\n",
    ),
  );
  const types = blocks.map((block) => block.type);
  assert.deepEqual(types, ["heading", "list", "table", "quote", "code"]);
  assert.equal(blocks[2].type === "table" && blocks[2].rows[0][1], "2");
});

check("markdown: mermaid conservado como code", () => {
  const blocks = markdownToBlocks(["```mermaid", "graph TD;", "```"].join("\n"));
  assert.ok(blocks[0].type === "code");
  assert.equal(blocks[0].type === "code" && blocks[0].language, "mermaid");
});

check("charts: SVG con etiquetas y sin script", () => {
  const svg = buildChartSvg({
    kind: "bar",
    title: "Trafico",
    labels: ["Gi0/1", "Gi0/2"],
    series: [
      { name: "Entrada", values: [1, 2] },
      { name: "Salida", values: [2, 3] },
    ],
  });
  assert.ok(svg.includes("Gi0/1"));
  assert.ok(svg.includes("Entrada"));
  assert.ok(!svg.includes("<script"));
});

check("charts: escapa el titulo", () => {
  const svg = buildChartSvg({
    kind: "pie",
    title: "<script>alert(1)</script>",
    slices: [
      { label: "A", value: 1 },
      { label: "B", value: 1 },
    ],
  });
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("&lt;script&gt;"));
});

check("charts: PNG generado", async () => {
  const png = await renderChartPng({
    kind: "line",
    labels: ["Ene", "Feb"],
    series: [{ name: "RTT", values: [10, 12] }],
  });
  assert.ok(png.length > 1024);
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

check("render: pdf real en tmpdir", async () => {
  const result = await renderReport(fullSpec(), { format: "pdf" });
  const path = join(tmpdir(), "packet-tools-report.pdf");
  writeFileSync(path, result.buffer);

  assert.equal(result.buffer.subarray(0, 4).toString("latin1"), "%PDF");
  assert.ok(result.buffer.subarray(0, 8).toString("latin1").startsWith("%PDF-1."), "missing %PDF-1.x signature");
  assert.equal(result.mimeType, REPORT_MIME_TYPES.pdf);
  assert.equal(result.sizeBytes, result.buffer.length);
  assert.ok(result.sizeBytes > 5 * 1024, `pdf is too small: ${result.sizeBytes} bytes`);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.ok(countPdfPages(result.buffer) > 1, "the pdf must have more than one page");
  console.log(`      (${path}, ${countPdfPages(result.buffer)} páginas)`);
});

check("render: docx real en tmpdir", async () => {
  const result = await renderReport(fullSpec(), { format: "docx" });
  const path = join(tmpdir(), "packet-tools-report.docx");
  writeFileSync(path, result.buffer);

  assert.deepEqual([...result.buffer.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], "missing zip signature");
  assert.equal(result.mimeType, REPORT_MIME_TYPES.docx);
  assert.equal(result.sizeBytes, result.buffer.length);
  assert.ok(result.sizeBytes > 5 * 1024, `docx is too small: ${result.sizeBytes} bytes`);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.ok(result.buffer.includes("word/document.xml"), "missing word/document.xml");
  assert.ok(result.buffer.includes("word/header1.xml"), "missing header part");
  assert.ok(result.buffer.includes("word/media/"), "missing embedded media");
  console.log(`      (${path})`);
});

check("render: spec invalida", async () => {
  await assert.rejects(renderReport({ specVersion: "1", meta: {}, blocks: [] }, { format: "pdf" }), ReportValidationError);
});

async function main(): Promise<void> {
  let failures = 0;

  for (const testCase of cases) {
    try {
      await testCase.run();
      console.log(`PASS  ${testCase.name}`);
    } catch (error) {
      failures += 1;
      const message = error instanceof Error ? error.message : String(error);
      console.log(`FAIL  ${testCase.name}\n      ${message.split("\n")[0]}`);
    }
  }

  console.log(`\n${cases.length - failures}/${cases.length} checks passed`);

  if (failures > 0) process.exit(1);
}

void main();
