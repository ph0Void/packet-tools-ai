import { normalizarReporte, normalizarSegmentos } from "../src/hooks/useCiscoChat";

let failures = 0;
let total = 0;

function check(name: string, condition: boolean, detail?: unknown): void {
  total += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  const extra =
    detail === undefined
      ? ""
      : ` -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.error(`  FAIL ${name}${extra}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const valido = {
  reportId: "rep-1",
  title: "Auditoría de la red",
  format: "PDF",
  sizeBytes: 204800,
};

section("normalizarReporte (payload completo)");

const base = normalizarReporte(valido);
check("acepta un payload válido", base !== null);
check("conserva reportId", base?.reportId === "rep-1");
check("conserva title", base?.title === "Auditoría de la red");
check("conserva format", base?.format === "PDF");
check("conserva sizeBytes", base?.sizeBytes === 204800);

check(
  "acepta DOCX",
  normalizarReporte({ ...valido, format: "DOCX" })?.format === "DOCX",
);
check(
  "normaliza el formato en minúsculas",
  normalizarReporte({ ...valido, format: " docx " })?.format === "DOCX",
);
check(
  "recorta espacios del title",
  normalizarReporte({ ...valido, title: "  Informe  " })?.title === "Informe",
);
check(
  "sizeBytes 0 es válido",
  normalizarReporte({ ...valido, sizeBytes: 0 })?.sizeBytes === 0,
);

section("normalizarReporte (rechazos)");

check("no objeto", normalizarReporte(null) === null);
check("array", normalizarReporte([]) === null);
check("string", normalizarReporte("rep-1") === null);
check(
  "format inválido",
  normalizarReporte({ ...valido, format: "TXT" }) === null,
);
check(
  "format ausente",
  normalizarReporte({ ...valido, format: undefined }) === null,
);
check(
  "sizeBytes negativo",
  normalizarReporte({ ...valido, sizeBytes: -1 }) === null,
);
check(
  "sizeBytes no numérico",
  normalizarReporte({ ...valido, sizeBytes: "2048" }) === null,
);
check(
  "sizeBytes NaN",
  normalizarReporte({ ...valido, sizeBytes: Number.NaN }) === null,
);
check(
  "reportId vacío",
  normalizarReporte({ ...valido, reportId: "   " }) === null,
);
check(
  "reportId no string",
  normalizarReporte({ ...valido, reportId: 42 }) === null,
);
check(
  "title no string",
  normalizarReporte({ ...valido, title: null }) === null,
);
check(
  "title vacío",
  normalizarReporte({ ...valido, title: "   " }) === null,
);

section("normalizarReporte (título largo)");

const largo = normalizarReporte({ ...valido, title: "x".repeat(300) });
check("un título largo no rechaza el informe", largo !== null);
check(
  "recorta el título a 120 caracteres",
  (largo?.title.length ?? 0) <= 120,
  largo?.title.length,
);
check("el recorte se nota", largo?.title.endsWith("…") === true);

section("normalizarSegmentos (kind report)");

const anidado = normalizarSegmentos([
  { kind: "report", report: { ...valido } },
]);
check(
  "lee el payload anidado en `report`",
  anidado?.length === 1 && anidado[0].kind === "report",
  anidado,
);
const anidadoSeg = anidado?.[0];
check(
  "el segmento lleva el reporte normalizado",
  anidadoSeg?.kind === "report" && anidadoSeg.report.reportId === "rep-1",
  anidadoSeg,
);

const planoSeg = normalizarSegmentos([{ kind: "report", ...valido }])?.[0];
check(
  "lee los campos planos del segmento",
  planoSeg?.kind === "report" && planoSeg.report.reportId === "rep-1",
  planoSeg,
);

const mixto = normalizarSegmentos([
  { kind: "text", text: "Listo." },
  { kind: "report", ...valido },
  { kind: "kind-desconocido" },
]);
check("conserva los kinds existentes", mixto?.[0]?.kind === "text");
check("el reporte sobrevive junto al texto", mixto?.[1]?.kind === "report");
check("sigue descartando kinds desconocidos", mixto?.length === 2, mixto);

check(
  "un reporte inválido se descarta",
  normalizarSegmentos([{ kind: "report", ...valido, sizeBytes: -5 }]) ===
    undefined,
);
check(
  "un kind report sin datos no inventa una tarjeta",
  normalizarSegmentos([{ kind: "report" }]) === undefined,
);
check(
  "`report` inválido cae a los campos planos",
  normalizarSegmentos([
    { kind: "report", report: { reportId: "" }, ...valido },
  ])?.[0]?.kind === "report",
);

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
process.exit(failures === 0 ? 0 : 1);
