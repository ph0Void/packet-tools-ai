import {
  ACCEPT_ADJUNTOS,
  adjuntoParaEnvio,
  esAdjuntoAvif,
  esImagenServible,
  esMimeAdmitido,
  mimeEfectivo,
  mimePorExtension,
  normalizarMime,
  tieneContenidoServible,
  tipoDeMime,
  urlDeAdjunto,
} from "../src/component/chat/adjuntos";

let failures = 0;
let total = 0;

function check(name: string, condition: boolean, detail?: string): void {
  total += 1;
  if (condition) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${name}${detail ? ` -> ${detail}` : ""}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

section("urlDeAdjunto (única vía de lectura del contenido)");

check(
  "ruta relativa del endpoint de descarga",
  urlDeAdjunto("abc123") === "/api/chats/attachments/abc123",
  urlDeAdjunto("abc123"),
);
check(
  "no usa el backend absoluto (el rewrite de Next + cookie de sesión)",
  !urlDeAdjunto("abc123").includes("http"),
);
check(
  "el id va escapado (un id no puede inyectar segmentos de ruta)",
  urlDeAdjunto("a/b?c=1") === "/api/chats/attachments/a%2Fb%3Fc%3D1",
  urlDeAdjunto("a/b?c=1"),
);

section("tieneContenidoServible");

check(
  "con id hay contenido que pedir",
  tieneContenidoServible({ id: "a1", fileName: "topo.png" }),
);
check(
  "sin id no se puede pedir nada (fila sin adjunto persistido)",
  !tieneContenidoServible({ fileName: "captura.png" }),
);
check(
  "un id vacío tampoco",
  !tieneContenidoServible({ id: "", fileName: "captura.png" }),
);
check(
  "un id null tampoco",
  !tieneContenidoServible({ id: null, fileName: "captura.png" }),
);
check(
  "`fileUrl` con contenido NO habilita la vista histórica (D6 lo dejó en NULL)",
  !tieneContenidoServible({
    fileUrl: "data:image/png;base64,AAAA",
    fileName: "captura.png",
  }),
);

section("esImagenServible (miniatura o ficha)");

check(
  "fileType IMAGE es miniatura",
  esImagenServible({ id: "a1", fileType: "IMAGE", fileName: "topo.png" }),
);
check(
  "fileType DOCUMENT es ficha, aunque el mime diga image/*",
  !esImagenServible({
    id: "a1",
    fileType: "DOCUMENT",
    mimeType: "image/png",
    fileName: "notas.pdf",
  }),
);
check(
  "sin fileType, un mime de imagen decide",
  esImagenServible({
    id: "a1",
    mimeType: "image/webp",
    fileName: "captura.webp",
  }),
);
check(
  "sin fileType, un mime de texto es ficha",
  !esImagenServible({
    id: "a1",
    mimeType: "application/pdf",
    fileName: "manual.pdf",
  }),
);
check(
  "el mime se compara sin distinguir mayúsculas ni espacios",
  esImagenServible({ id: "a1", mimeType: " IMAGE/PNG ", fileName: "x" }),
);
check(
  "sin fileType ni mime no se inventa una miniatura",
  !esImagenServible({ id: "a1", fileName: "sin-tipo" }),
);

section("adjuntoParaEnvio (payload de envío / reintento)");

const persistido = adjuntoParaEnvio({
  id: "att1",
  fileName: "image.png",
  fileType: "IMAGE",
  mimeType: "image/png",
  fileUrl: null,
});
check(
  "adjunto persistido: viaja por attachmentId, sin fileUrl",
  JSON.stringify(persistido) ===
    JSON.stringify({
      fileName: "image.png",
      fileType: "IMAGE",
      mimeType: "image/png",
      attachmentId: "att1",
    }) && !("fileUrl" in persistido),
  JSON.stringify(persistido),
);

const nuevo = adjuntoParaEnvio({
  fileName: "foto.png",
  fileType: "IMAGE",
  mimeType: "image/png",
  fileUrl: "data:image/png;base64,AAA",
});
check(
  "adjunto nuevo: conserva fileUrl y no lleva attachmentId",
  JSON.stringify(nuevo) ===
    JSON.stringify({
      fileName: "foto.png",
      fileType: "IMAGE",
      mimeType: "image/png",
      fileUrl: "data:image/png;base64,AAA",
    }) && !("attachmentId" in nuevo),
  JSON.stringify(nuevo),
);

const minimo = adjuntoParaEnvio({
  fileName: "notas.pdf",
  fileType: "DOCUMENT",
});
check(
  "sin mimeType/fileUrl/id no inventa claves vacías",
  JSON.stringify(minimo) ===
    JSON.stringify({ fileName: "notas.pdf", fileType: "DOCUMENT" }) &&
    Object.keys(minimo).length === 2,
  JSON.stringify(minimo),
);

const documento = adjuntoParaEnvio({
  id: "doc1",
  fileName: "manual.pdf",
  fileType: "DOCUMENT",
  mimeType: "application/pdf",
  fileUrl: null,
});
check(
  "documento persistido conserva fileType DOCUMENT y attachmentId",
  documento.fileType === "DOCUMENT" &&
    documento.attachmentId === "doc1" &&
    !("fileUrl" in documento),
  JSON.stringify(documento),
);

section("MIMES_ADMITIDOS (espejo de la lista cerrada del servidor)");

const MIMES_ESPERADOS = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
] as const;

for (const mime of MIMES_ESPERADOS) {
  check(`admite ${mime}`, esMimeAdmitido(mime));
}
check(
  "el mime se normaliza (mayúsculas, espacios y parámetros)",
  normalizarMime(" Text/Plain; charset=utf-8 ") === "text/plain" &&
    esMimeAdmitido(" IMAGE/PNG;foo=bar "),
  normalizarMime(" Text/Plain; charset=utf-8 "),
);
for (const mime of [
  "image/avif",
  "image/heic",
  "image/svg+xml",
  "application/msword",
]) {
  check(`rechaza ${mime}`, !esMimeAdmitido(mime));
}
check("tipoDeMime: imagen admitida es IMAGE", tipoDeMime("image/png") === "IMAGE");
check(
  "tipoDeMime: documento admitido es DOCUMENT",
  tipoDeMime("application/pdf") === "DOCUMENT",
);
check("tipoDeMime: AVIF no admitido es null", tipoDeMime("image/avif") === null);
check(
  "tipoDeMime: sin mime es null",
  tipoDeMime(undefined) === null && tipoDeMime("") === null,
);

section("ACCEPT_ADJUNTOS (atributo accept del selector)");

check("sin comodín image/* (dejaría pasar AVIF/HEIC/SVG)", !ACCEPT_ADJUNTOS.includes("image/*"));
check("sin .doc/.docx (el servidor no los admite)", !ACCEPT_ADJUNTOS.includes(".doc"));
check("sin .xls/.xlsx (el servidor no los admite)", !ACCEPT_ADJUNTOS.includes(".xls"));
check(
  "sin avif/heic como token seleccionable",
  !/avif|heic/i.test(ACCEPT_ADJUNTOS),
  ACCEPT_ADJUNTOS,
);
check(
  "incluye las extensiones amigables de los 9 mimes",
  [".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".txt", ".md", ".csv", ".json"].every(
    (ext) => ACCEPT_ADJUNTOS.includes(ext),
  ),
  ACCEPT_ADJUNTOS,
);
check(
  "incluye los 9 mimes admitidos",
  MIMES_ESPERADOS.every((mime) => ACCEPT_ADJUNTOS.includes(mime)),
  ACCEPT_ADJUNTOS,
);

section("esAdjuntoAvif (conversión AVIF a WebP en el navegador)");

check(
  "por mime, aunque el nombre no termine en .avif",
  esAdjuntoAvif({ name: "foto.png", type: "IMAGE/AVIF" }),
);
check(
  "por extensión cuando el navegador no informa mime",
  esAdjuntoAvif({ name: "foto.avif", type: "" }),
);
check(
  "por extensión (mayúsculas) con mime genérico image/*",
  esAdjuntoAvif({ name: "FOTO.AVIF", type: "image/*" }),
);
check(
  "la extensión .avif con un mime informativo distinto no se convierte",
  !esAdjuntoAvif({ name: "foto.avif", type: "image/png" }),
);
check("una imagen PNG normal no se convierte", !esAdjuntoAvif({ name: "foto.png", type: "image/png" }));
check("HEIC no se convierte (solo AVIF)", !esAdjuntoAvif({ name: "foto.heic", type: "image/heic" }));

section("mimePorExtension / mimeEfectivo (File.type vacío o genérico)");

const MIME_POR_EXTENSION_ESPERADO: Array<[string, string]> = [
  ["foto.png", "image/png"],
  ["foto.jpg", "image/jpeg"],
  ["foto.JPEG", "image/jpeg"],
  ["foto.gif", "image/gif"],
  ["foto.webp", "image/webp"],
  ["manual.pdf", "application/pdf"],
  ["notas.txt", "text/plain"],
  ["notas.md", "text/markdown"],
  ["datos.csv", "text/csv"],
  ["datos.json", "application/json"],
];
for (const [nombre, mime] of MIME_POR_EXTENSION_ESPERADO) {
  check(`mimePorExtension: ${nombre} es ${mime}`, mimePorExtension(nombre) === mime);
}
check(
  "mimePorExtension: una extensión no admitida es null",
  mimePorExtension("foto.avif") === null && mimePorExtension("foto.heic") === null,
);
check(
  "mimeEfectivo: sin type declarado manda la extensión (mayúsculas incluidas)",
  mimeEfectivo({ name: "notas.MD", type: "" }) === "text/markdown",
);
check(
  "mimeEfectivo: application/octet-stream se completa desde la extensión",
  mimeEfectivo({ name: "foto.png", type: "application/octet-stream" }) ===
    "image/png",
);
check(
  "mimeEfectivo: un mime presente no admitido NO se pisa con la extensión",
  mimeEfectivo({ name: "foto.png", type: "image/svg+xml" }) ===
    "image/svg+xml" &&
    !esMimeAdmitido(mimeEfectivo({ name: "foto.png", type: "image/svg+xml" })),
);
check(
  "mimeEfectivo: un mime admitido se conserva aunque la extensión difiera",
  mimeEfectivo({ name: "foto.avif", type: "image/png" }) === "image/png",
);
check(
  "mimeEfectivo: sin type ni extensión conocida queda vacío (lo rechaza el accept)",
  mimeEfectivo({ name: "foto.xyz", type: "" }) === "",
);

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} · ${total - failures}/${total} checks en verde`,
);
process.exit(failures === 0 ? 0 : 1);
