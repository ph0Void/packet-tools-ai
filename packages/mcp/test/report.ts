
import fs from "node:fs/promises";
import path from "node:path";
import { isMcpBinaryResult, toMcpResponse, toolRegistry } from "../src/core/ToolRegistry";
import { registerDomains } from "../src/domains/registry";
import { envConfig, clampReportInlineLimit } from "../src/config/EnvConfig";
import { McpToolError } from "../src/core/errors";


let failures = 0;


function check(description: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  OK   ${description}`);
  } else {
    failures++;
    console.log(`  FALLO ${description}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
  }
}


async function callTool(name: string, input: Record<string, unknown> = {}): Promise<unknown> {
  const tool = toolRegistry.getTools().find((t) => t.name === name);
  if (!tool) throw new Error(`Tool '${name}' does not exist.`);
  return tool.handler(input as never);
}


async function rejects(promise: Promise<unknown>): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch {
    return true;
  }
}


function setInlineLimitBytes(value: number): void {
  (envConfig as unknown as { MCP_REPORT_INLINE_MAX_BYTES: number }).MCP_REPORT_INLINE_MAX_BYTES = value;
}


function firstContent(response: unknown): { type?: string; text?: string; blob?: string } {
  const content = (response as { content?: Array<Record<string, unknown>> }).content ?? [];
  return (content[0] ?? {}) as { type?: string; text?: string; blob?: string };
}


function resourceBlob(response: unknown): string {
  const content =
    (response as { content?: Array<{ blob?: string; resource?: { blob?: string; uri?: string } }> }).content ?? [];
  const first = content[0] ?? {};
  return first.resource?.blob ?? first.blob ?? "";
}


function resourceUri(response: unknown): string {
  const content =
    (response as { content?: Array<{ resource?: { uri?: string } }> }).content ?? [];
  return content[0]?.resource?.uri ?? "";
}


async function rejectionCode(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof McpToolError ? error.code : "RAW";
  }
}


const MARKDOWN = [
  "# Informe de prueba",
  "",
  "## Topología",
  "",
  "| Equipo | Modelo | IP |",
  "| --- | --- | --- |",
  "| R1 | 2911 | 10.0.0.1 |",
  "| SW1 | 2960 | 10.0.0.2 |",
  "",
  "- Routers: R1",
  "- Switches: SW1",
  "",
  "Texto de cierre del informe.",
].join("\n");


const folder = `mcp-report-test-${Date.now()}`;
const createdPaths: string[] = [];


async function main(): Promise<void> {
  console.log("\n=== 1. Registro del dominio report ===");
  registerDomains();

  const modules = toolRegistry.getModules();
  const reportModule = modules.find((module) => module.id === "report");
  check("The report domain is registered", Boolean(reportModule), modules.map((m) => m.id));
  check(
    "report_create_document is exposed with the right prefix",
    Boolean(reportModule?.tools.some((tool) => tool.name === "report_create_document")),
    reportModule?.tools.map((tool) => tool.name),
  );

  console.log("\n=== 2. Modo base64: PDF ===");
  const pdfBinary = await callTool("report_create_document", {
    title: "Informe de prueba",
    format: "pdf",
    markdown: MARKDOWN,
    returnMode: "base64",
  });

  check("El handler devuelve un resultado binario", isMcpBinaryResult(pdfBinary));
  check(
    "El MIME es application/pdf",
    isMcpBinaryResult(pdfBinary) && pdfBinary.mimeType === "application/pdf",
    isMcpBinaryResult(pdfBinary) ? pdfBinary.mimeType : pdfBinary,
  );

  const pdfResponse = toMcpResponse(pdfBinary);
  const pdfContent = firstContent(pdfResponse);
  check("La respuesta MCP usa el tipo 'resource'", pdfContent.type === "resource", pdfContent.type);
  check(
    "El recurso incrustado trae blob en base64 del PDF",
    Buffer.from(resourceBlob(pdfResponse), "base64").subarray(0, 4).toString() === "%PDF",
  );
  check(
    "El recurso declara una URI urn con sha256",
    /^urn:packet-tools:report:[0-9a-f]{64}$/.test(resourceUri(pdfResponse)),
    resourceUri(pdfResponse),
  );
  check(
    "La respuesta no rompe el modo texto de las demás tools",
    firstContent(toMcpResponse({ success: true })).type === "text",
  );

  console.log("\n=== 3. Modo base64: DOCX ===");
  const docxBinary = await callTool("report_create_document", {
    title: "Informe de prueba",
    format: "docx",
    markdown: MARKDOWN,
    returnMode: "base64",
  });

  const docxResponse = toMcpResponse(docxBinary);
  const docxContent = firstContent(docxResponse);
  const docxBytes = Buffer.from(resourceBlob(docxResponse), "base64");
  check("La respuesta MCP usa el tipo 'resource' para DOCX", docxContent.type === "resource");
  check("El DOCX es un ZIP (firma PK)", docxBytes.subarray(0, 2).toString() === "PK", docxBytes.subarray(0, 4).toString("hex"));
  check(
    "El MIME es el de DOCX",
    isMcpBinaryResult(docxBinary) &&
      docxBinary.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );

  console.log("\n=== 4. Modo path: escritura en disco ===");
  const written = (await callTool("report_create_document", {
    title: "Informe en disco",
    format: "pdf",
    markdown: MARKDOWN,
    returnMode: "path",
    outputPath: `${folder}/informe-red.pdf`,
  })) as { mode: string; filePath: string; sizeBytes: number; format: string; mimeType: string };

  if (written.filePath) createdPaths.push(written.filePath);

  check("El modo devuelto es 'path'", written.mode === "path", written.mode);
  check(
    "El archivo queda dentro de MCP_REPORTS_DIR",
    written.filePath?.startsWith(path.resolve(envConfig.MCP_REPORTS_DIR) + path.sep),
    written.filePath,
  );

  const stat = await fs.stat(written.filePath).catch(() => null);
  check("El archivo existe en disco", stat !== null);
  check("El tamaño coincide con sizeBytes", stat?.size === written.sizeBytes, {
    disk: stat?.size,
    reported: written.sizeBytes,
  });

  const onDisk = await fs.readFile(written.filePath);
  check("El PDF escrito es válido", onDisk.subarray(0, 4).toString() === "%PDF");
  check("Los metadatos del informe son correctos", written.format === "pdf" && written.mimeType === "application/pdf");

  const second = (await callTool("report_create_document", {
    title: "Informe en disco",
    format: "pdf",
    markdown: MARKDOWN,
    returnMode: "path",
    outputPath: `${folder}/informe-red.pdf`,
  })) as { filePath: string };

  if (second.filePath) createdPaths.push(second.filePath);

  check(
    "Un nombre repetido no sobrescribe: sufija -1",
    second.filePath !== written.filePath && second.filePath.endsWith("-1.pdf"),
    second.filePath,
  );

  console.log("\n=== 5. Modo path: DOCX y extensión forzada ===");
  const docxWritten = (await callTool("report_create_document", {
    title: "Informe DOCX en disco",
    format: "docx",
    markdown: MARKDOWN,
    returnMode: "path",
    outputPath: `${folder}/informe-docx.docx`,
  })) as { filePath: string; format: string; sizeBytes: number };

  if (docxWritten.filePath) createdPaths.push(docxWritten.filePath);

  const docxStat = await fs.stat(docxWritten.filePath).catch(() => null);
  check("El DOCX en modo path existe en disco", docxStat !== null, docxWritten.filePath);
  check(
    "El DOCX escrito es un ZIP (firma PK)",
    docxStat !== null && (await fs.readFile(docxWritten.filePath)).subarray(0, 2).toString() === "PK",
  );
  check("El formato declarado es docx", docxWritten.format === "docx", docxWritten.format);

  const renamed = (await callTool("report_create_document", {
    title: "Informe con extensión ajena",
    format: "pdf",
    markdown: MARKDOWN,
    returnMode: "path",
    outputPath: `${folder}/con-extension.html`,
  })) as { filePath: string };

  if (renamed.filePath) createdPaths.push(renamed.filePath);

  check(
    "Una extensión ajena se reemplaza por la del format",
    renamed.filePath.endsWith(".pdf") && !renamed.filePath.includes(".html"),
    renamed.filePath,
  );

  const dotted = (await callTool("report_create_document", {
    title: "Informe con punto final",
    format: "docx",
    markdown: MARKDOWN,
    returnMode: "path",
    outputPath: `${folder}/termina-en-punto.`,
  })) as { filePath: string };

  if (dotted.filePath) createdPaths.push(dotted.filePath);

  check(
    "Una ruta terminada en punto recibe la extensión del format",
    dotted.filePath.endsWith(".docx") && !dotted.filePath.endsWith("."),
    dotted.filePath,
  );

  console.log("\n=== 6. Modo auto según MCP_REPORT_INLINE_MAX_BYTES ===");
  const originalLimit = envConfig.MCP_REPORT_INLINE_MAX_BYTES;

  try {
    setInlineLimitBytes(100);
    const small = (await callTool("report_create_document", {
      title: "Auto con límite bajo",
      format: "pdf",
      markdown: MARKDOWN,
    })) as { mode?: string; filePath?: string };

    if (small.filePath) createdPaths.push(small.filePath);
    check("Con límite bajo devuelve la ruta", small.mode === "path", small.mode);

    setInlineLimitBytes(originalLimit);
    const wide = await callTool("report_create_document", {
      title: "Auto con límite alto",
      format: "pdf",
      markdown: MARKDOWN,
    });

    check("Con límite alto devuelve base64", isMcpBinaryResult(wide));
  } finally {
    setInlineLimitBytes(originalLimit);
  }

  console.log("\n=== 7. Rechazos de validación ===");
  const base = { title: "Rechazo", format: "pdf", markdown: MARKDOWN, returnMode: "path" };

  check(
    "Rechaza outputPath con '..'",
    await rejects(callTool("report_create_document", { ...base, outputPath: "../fuera.pdf" })),
  );
  check(
    "Rechaza outputPath con '..' anidado en Windows",
    await rejects(callTool("report_create_document", { ...base, outputPath: `${folder}\\..\\..\\fuera.pdf` })),
  );
  check(
    "Rechaza outputPath absoluto",
    await rejects(callTool("report_create_document", { ...base, outputPath: path.join(path.resolve("."), "fuera.pdf") })),
  );
  check(
    "Rechaza outputPath con unidad de Windows",
    await rejects(callTool("report_create_document", { ...base, outputPath: "C:\\Windows\\fuera.pdf" })),
  );
  check(
    "Rechaza outputPath UNC con barras normales",
    await rejects(callTool("report_create_document", { ...base, outputPath: "//server/share/x.pdf" })),
  );
  check(
    "Rechaza outputPath UNC con barras invertidas",
    await rejects(callTool("report_create_document", { ...base, outputPath: "\\\\server\\share\\x.pdf" })),
  );
  check(
    "Rechaza markdown vacío",
    await rejects(callTool("report_create_document", { ...base, outputPath: `${folder}/vacio.pdf`, markdown: "   " })),
  );
  check(
    "Rechaza format inválido",
    await rejects(callTool("report_create_document", { ...base, format: "exe", outputPath: `${folder}/malo.pdf` })),
  );
  check(
    "Rechaza markdown sin contenido utilizable",
    await rejects(callTool("report_create_document", { ...base, outputPath: `${folder}/sin-bloques.pdf`, markdown: "---" })),
  );

  console.log("\n=== 8. Límites del motor de informes ===");
  const manyBlocks = Array.from({ length: 600 }, (_, index) => `## Sección ${index}`).join("\n\n");
  check(
    "Más de 500 bloques se rechaza con código VALIDATION",
    (await rejectionCode(
      callTool("report_create_document", {
        title: "Demasiados bloques",
        format: "pdf",
        markdown: manyBlocks,
        returnMode: "base64",
      }),
    )) === "VALIDATION",
  );

  const hugeParagraph = "# Título\n\n" + "palabra ".repeat(120_000);
  const truncated = await callTool("report_create_document", {
    title: "Párrafo enorme",
    format: "pdf",
    markdown: hugeParagraph,
    returnMode: "base64",
  });
  check(
    "Un párrafo gigantesco se trunca y queda por debajo del tope de 50 MB",
    isMcpBinaryResult(truncated) && truncated.data.length <= 50 * 1024 * 1024,
    isMcpBinaryResult(truncated) ? truncated.data.length : typeof truncated,
  );

  console.log("\n=== 9. Clamp de MCP_REPORT_INLINE_MAX_BYTES ===");
  check(
    "El valor efectivo exportado está dentro del rango seguro",
    envConfig.MCP_REPORT_INLINE_MAX_BYTES >= 10 * 1024 && envConfig.MCP_REPORT_INLINE_MAX_BYTES <= 50 * 1024 * 1024,
    envConfig.MCP_REPORT_INLINE_MAX_BYTES,
  );
  check(
    "Un valor de 1 byte se eleva al mínimo de 10 KB",
    clampReportInlineLimit(1) === 10 * 1024,
    clampReportInlineLimit(1),
  );
  check(
    "Un valor gigante se recorta al máximo de 50 MB",
    clampReportInlineLimit(Number.MAX_SAFE_INTEGER) === 50 * 1024 * 1024,
    clampReportInlineLimit(Number.MAX_SAFE_INTEGER),
  );
  check(
    "Un valor dentro del rango se respeta tal cual",
    clampReportInlineLimit(5 * 1024 * 1024) === 5 * 1024 * 1024,
    clampReportInlineLimit(5 * 1024 * 1024),
  );

  const probe = await callTool("report_create_document", {
    title: "Sonda de tamaño",
    format: "pdf",
    markdown: MARKDOWN,
    returnMode: "base64",
  });
  const probeSize = isMcpBinaryResult(probe) ? probe.data.length : 0;

  const clampLimit = envConfig.MCP_REPORT_INLINE_MAX_BYTES;
  try {
    setInlineLimitBytes(Math.max(probeSize - 1, 1));
    const below = (await callTool("report_create_document", {
      title: "Bajo el límite",
      format: "pdf",
      markdown: MARKDOWN,
    })) as { mode?: string; filePath?: string };

    if (below.filePath) createdPaths.push(below.filePath);
    check("Con el límite justo por debajo el informe va a disco", below.mode === "path", below.mode);

    setInlineLimitBytes(probeSize);
    const atLimit = await callTool("report_create_document", {
      title: "En el límite",
      format: "pdf",
      markdown: MARKDOWN,
    });

    check("Con el límite justo el informe va incrustado", isMcpBinaryResult(atLimit));
  } finally {
    setInlineLimitBytes(clampLimit);
  }

  console.log("\n=== 10. Modo base64: no escribe archivos ===");
  const base64Folder = `${folder}-base64`;
  const inlineOnly = await callTool("report_create_document", {
    title: "Solo incrustado",
    format: "pdf",
    markdown: MARKDOWN,
    returnMode: "base64",
    outputPath: `${base64Folder}/solo-memoria.pdf`,
  });

  check("El modo base64 devuelve un resultado binario", isMcpBinaryResult(inlineOnly));
  check(
    "El modo base64 no crea la carpeta de destino",
    await fs
      .access(path.join(path.resolve(envConfig.MCP_REPORTS_DIR), base64Folder))
      .then(() => false)
      .catch(() => true),
  );

  const inlineLeftovers = await fs
    .readdir(path.resolve(envConfig.MCP_REPORTS_DIR))
    .then((entries) => entries.filter((entry) => entry.startsWith(base64Folder)))
    .catch(() => [] as string[]);
  check("El modo base64 no deja archivos en la carpeta de informes", inlineLeftovers.length === 0, inlineLeftovers);

  console.log("\n=== 11. Limpieza ===");
  await fs
    .rm(path.join(path.resolve(envConfig.MCP_REPORTS_DIR), folder), { recursive: true, force: true })
    .catch(() => undefined);

  for (const createdPath of createdPaths) {
    await fs.unlink(createdPath).catch(() => undefined);
  }

  const leftovers = await fs
    .readdir(path.resolve(envConfig.MCP_REPORTS_DIR))
    .then((entries) => entries.filter((entry) => entry.startsWith(folder)))
    .catch(() => [] as string[]);
  check("No quedan archivos de la prueba", leftovers.length === 0, leftovers);

  console.log(
    failures === 0
      ? "\n✅ Todas las comprobaciones de informes pasaron.\n"
      : `\n❌ ${failures} comprobación(es) fallaron.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}


main().catch(async (error) => {
  console.error("\n❌ La prueba de informes falló con una excepción:", error);
  await fs
    .rm(path.join(path.resolve(envConfig.MCP_REPORTS_DIR), folder), { recursive: true, force: true })
    .catch(() => undefined);
  process.exit(1);
});
