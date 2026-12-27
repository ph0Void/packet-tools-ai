// Espejo de la lista cerrada del servidor
// (`packages/server/src/api/router/adjuntos.ts`): un mime que el servidor no
// admite se rechaza en el cliente antes de llegar al modelo.
export const MIMES_ADMITIDOS = {
  "image/png": "IMAGE",
  "image/jpeg": "IMAGE",
  "image/gif": "IMAGE",
  "image/webp": "IMAGE",
  "application/pdf": "DOCUMENT",
  "text/plain": "DOCUMENT",
  "text/markdown": "DOCUMENT",
  "text/csv": "DOCUMENT",
  "application/json": "DOCUMENT",
} as const;

export type MimeAdmitido = keyof typeof MIMES_ADMITIDOS;

export type TipoAdjunto = (typeof MIMES_ADMITIDOS)[MimeAdmitido];

export function normalizarMime(mime: string | undefined | null): string {
  return (mime ?? "").split(";")[0].trim().toLowerCase();
}

export function esMimeAdmitido(
  mime: string | undefined | null,
): mime is MimeAdmitido {
  return Object.prototype.hasOwnProperty.call(
    MIMES_ADMITIDOS,
    normalizarMime(mime),
  );
}

export function tipoDeMime(
  mime: string | undefined | null,
): TipoAdjunto | null {
  const clave = normalizarMime(mime);
  if (!esMimeAdmitido(clave)) return null;
  return MIMES_ADMITIDOS[clave];
}

const EXTENSIONES_ADMITIDAS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".pdf",
  ".txt",
  ".md",
  ".csv",
  ".json",
] as const;

// Atributo `accept` del selector nativo: solo mimes admitidos y sus
// extensiones habituales (sin `image/*`, que dejaría pasar AVIF/HEIC/SVG).
export const ACCEPT_ADJUNTOS = [
  ...Object.keys(MIMES_ADMITIDOS),
  ...EXTENSIONES_ADMITIDAS,
].join(",");

// Detecta un AVIF para convertirlo a WebP antes de adjuntar: por su mime o,
// cuando el navegador no informa un mime útil (vacío o genérico `image/*`),
// por la extensión `.avif`.
export function esAdjuntoAvif(archivo: {
  name?: string | null;
  type?: string | null;
}): boolean {
  const mime = normalizarMime(archivo.type);
  if (mime === "image/avif") return true;
  if (mime !== "" && mime !== "*/*" && !mime.endsWith("/*")) return false;
  return (archivo.name ?? "").trim().toLowerCase().endsWith(".avif");
}

const MIME_POR_EXTENSION: Readonly<Record<string, MimeAdmitido>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
};

export function mimePorExtension(
  nombre: string | undefined | null,
): MimeAdmitido | null {
  const limpio = (nombre ?? "").trim().toLowerCase();
  for (const [extension, mime] of Object.entries(MIME_POR_EXTENSION)) {
    if (limpio.endsWith(extension)) return mime;
  }
  return null;
}

// Mime real de un archivo: el declarado manda; solo cuando el navegador no
// informa uno útil (vacío, genérico `application/octet-stream` o `image/*`)
// se completa desde la extensión admitida. Así un `.png` que en realidad es
// SVG (`image/svg+xml`) no se "corrige" por el nombre y el accept lo rechaza.
export function mimeEfectivo(archivo: {
  name?: string | null;
  type?: string | null;
}): string {
  const mime = normalizarMime(archivo.type);
  const generico =
    mime === "" ||
    mime === "*/*" ||
    mime === "application/octet-stream" ||
    mime.endsWith("/*");
  if (!generico) return mime;
  return mimePorExtension(archivo.name) ?? mime;
}

export interface AdjuntoLegible {
  id?: string | null;
  fileName?: string;
  fileType?: string | null;
  mimeType?: string | null;

  fileUrl?: string | null;
}

export function urlDeAdjunto(id: string): string {
  return `/api/chats/attachments/${encodeURIComponent(id)}`;
}

export function tieneContenidoServible(att: AdjuntoLegible): boolean {
  return typeof att.id === "string" && att.id.length > 0;
}

export interface AdjuntoParaEnvioEntrada {
  id?: string;
  fileName: string;
  fileType: "IMAGE" | "DOCUMENT";
  mimeType?: string | null;
  fileUrl?: string | null;
}

export interface AdjuntoParaEnvio {
  fileName: string;
  fileType: "IMAGE" | "DOCUMENT";
  mimeType?: string;
  fileUrl?: string;
  attachmentId?: string;
}

// Los adjuntos persistidos no tienen `fileUrl`: su contenido vive en el backend
// y al reenviarlos (p. ej. al reintentar) se reutilizan por `attachmentId`.
export function adjuntoParaEnvio(att: AdjuntoParaEnvioEntrada): AdjuntoParaEnvio {
  return {
    fileName: att.fileName,
    fileType: att.fileType,
    ...(att.mimeType ? { mimeType: att.mimeType } : {}),
    ...(att.fileUrl ? { fileUrl: att.fileUrl } : {}),
    ...(att.id ? { attachmentId: att.id } : {}),
  };
}

export function esImagenServible(att: AdjuntoLegible): boolean {
  if (att.fileType === "IMAGE") return true;
  if (att.fileType === "DOCUMENT") return false;
  return (att.mimeType ?? "").trim().toLowerCase().startsWith("image/");
}
