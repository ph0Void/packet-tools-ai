import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
const MARKER = "REPORT_SMOKE_OK";
const SCRIPT_PREFIX = ".report-smoke-";
const SPEC = {
  specVersion: "1",
  meta: { title: "Verificación de empaquetado" },
  blocks: [
    { type: "heading", level: 1, text: "Resumen" },
    { type: "paragraph", text: "Informe generado con el Node empaquetado." },
    {
      type: "table",
      columns: ["Equipo", "Estado"],
      rows: [
        ["R1", "activo"],
        ["R2", "inactivo"],
      ],
    },
    {
      type: "chart",
      chart: {
        kind: "bar",
        title: "Latencia",
        labels: ["R1", "R2"],
        series: [{ name: "Ping", values: [3, 7] }],
      },
    },
  ],
};
function buildScriptSource() {
  return `"use strict";
const { renderReport } = require("./dist/report/index.js");
const spec = ${JSON.stringify(SPEC)};
const expected = { pdf: "%PDF", docx: "PK" };
async function main() {
  const sizes = {};
  for (const format of Object.keys(expected)) {
    const rendered = await renderReport(spec, { format });
    const signature = rendered.buffer.subarray(0, expected[format].length).toString("latin1");
    if (signature !== expected[format]) {
      throw new Error("Firma " + format + " inesperada: " + JSON.stringify(signature));
    }
    sizes[format] = rendered.buffer.length;
  }
  process.stdout.write(${JSON.stringify(MARKER)} + " " + JSON.stringify(sizes) + "\\n");
}
main().catch(function (error) {
  process.stderr.write("[report-smoke] " + (error && error.stack ? error.stack : error) + "\\n");
  process.exitCode = 1;
});
`;
}
export function runReportSmoke(nodeBinary, serverDir) {
  const baseDir = path.resolve(serverDir);
  const scriptPath = path.join(baseDir, `${SCRIPT_PREFIX}${process.pid}.cjs`);
  try {
    fs.writeFileSync(scriptPath, buildScriptSource(), "utf8");
    const result = spawnSync(nodeBinary, [scriptPath], {
      cwd: baseDir,
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) {
      throw new Error(`No se pudo ejecutar la prueba de informes: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(
        `La prueba de informes falló (código ${result.status}).\n` +
          `${String(result.stderr ?? "").trim() || String(result.stdout ?? "").trim() || "(sin salida)"}`,
      );
    }
    const line = String(result.stdout ?? "")
      .split(/\r?\n/)
      .reverse()
      .find((entry) => entry.startsWith(MARKER));
    if (!line) {
      throw new Error(
        "La prueba de informes no devolvió el marcador esperado.\n" +
          `stdout: ${String(result.stdout ?? "").trim()}`,
      );
    }
    let sizes;
    try {
      sizes = JSON.parse(line.slice(MARKER.length).trim());
    } catch {
      throw new Error(`El marcador de la prueba de informes no es JSON válido: ${line}`);
    }
    const pdf = Number(sizes?.pdf);
    const docx = Number(sizes?.docx);
    if (!Number.isFinite(pdf) || !Number.isFinite(docx) || pdf <= 0 || docx <= 0) {
      throw new Error(`Tamaños inválidos en la prueba de informes: ${line}`);
    }
    return { pdf, docx };
  } finally {
    fs.rmSync(scriptPath, { force: true });
  }
}
