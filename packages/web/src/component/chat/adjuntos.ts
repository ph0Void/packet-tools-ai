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
