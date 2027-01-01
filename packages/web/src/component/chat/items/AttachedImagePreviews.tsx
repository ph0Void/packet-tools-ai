"use client";

import type { ChatAttachment } from "@/hooks/useCiscoChat";
import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input";
import {
  esImagenServible,
  tieneContenidoServible,
  urlDeAdjunto,
} from "@/component/chat/adjuntos";
import { Download, FileText, Maximize2, X } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { interp } from "@/i18n/interp";
import { useT } from "@/hooks/useT";
import VisorImagen from "./VisorImagen";

interface StaticPreviewProps {
  attachments: ChatAttachment[];
  align?: "start" | "end";
  className?: string;
}

function extension(fileName?: string): string {
  return (fileName?.split(".").pop() ?? "doc").slice(0, 5);
}

function MiniaturaAdjunto({
  att,
  onVerImagen,
}: {
  att: ChatAttachment;
  onVerImagen?: (url: string, nombre: string) => void;
}) {
  const t = useT();
  const [fallo, setFallo] = useState(false);
  const url = tieneContenidoServible(att) ? urlDeAdjunto(att.id as string) : null;

  if (!url || fallo || !esImagenServible(att)) {
    const ficha = (
      <>
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block truncate text-xs text-muted-foreground">
            {att.fileName}
          </span>
          <span className="block truncate text-[10px] uppercase font-mono text-muted-foreground/70">
            {url ? extension(att.fileName) : t.chat.attachments.unavailable}
          </span>
        </span>
        {url && (
          <Download className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
        )}
      </>
    );
    const clases =
      "flex items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 max-w-[220px] transition-colors";
    return url ? (

      <a
        href={url}
        download={att.fileName}
        title={interp(t.chat.attachments.download, { name: att.fileName })}
        className={cn(clases, "hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring")}
      >
        {ficha}
      </a>
    ) : (
      <div
        className={clases}
        title={t.chat.attachments.unavailableTitle}
      >
        {ficha}
      </div>
    );
  }

  const etiquetaVer = interp(t.chat.attachments.viewImage, {
    name: att.fileName,
  });

  return (
    <button
      type="button"
      onClick={() => onVerImagen?.(url, att.fileName)}
      aria-label={etiquetaVer}
      title={etiquetaVer}
      className="group/img relative block cursor-zoom-in overflow-hidden rounded-lg border border-border shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={att.fileName}
        loading="lazy"
        onError={() => setFallo(true)}
        className="max-h-44 max-w-[220px] object-cover transition-transform duration-200 group-hover/img:scale-[1.02]"
      />
      <span className="pointer-events-none absolute bottom-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/60 text-white opacity-0 transition-opacity group-hover/img:opacity-100 group-focus-visible/img:opacity-100">
        <Maximize2 className="size-3" />
      </span>
    </button>
  );
}

function StaticPreviews({ attachments, align = "start", className }: StaticPreviewProps) {
  const [visor, setVisor] = useState<{
    url: string;
    nombre: string;
  } | null>(null);

  if (attachments.length === 0) return null;

  return (
    <>
      <div
        className={cn(
          "flex flex-wrap gap-2",
          align === "end" ? "justify-end" : "justify-start",
          className,
        )}
      >
        {attachments.map((att, idx) => (
          <MiniaturaAdjunto
            key={att.id ?? `${att.fileName}-${idx}`}
            att={att}
            onVerImagen={(url, nombre) => setVisor({ url, nombre })}
          />
        ))}
      </div>
      <VisorImagen
        abierto={visor !== null}
        onClose={() => setVisor(null)}
        url={visor?.url}
        nombre={visor?.nombre}
      />
    </>
  );
}

function ContextPreviews() {
  const t = useT();
  const attachments = usePromptInputAttachments();
  const [visor, setVisor] = useState<{
    url: string;
    nombre: string;
  } | null>(null);

  if (attachments.files.length === 0) return null;

  return (
    <>
      <div className="flex flex-wrap gap-2 px-2 pt-2">
        {attachments.files.map((file) => {
          const isImage = file.mediaType?.startsWith("image/");
          const fileName = file.filename ?? "archivo";
          const etiquetaVer = interp(t.chat.attachments.viewImage, {
            name: fileName,
          });
          return (
            <div key={file.id} className="relative group/img">
              {isImage ? (
                <button
                  type="button"
                  onClick={() =>
                    setVisor({ url: file.url, nombre: fileName })
                  }
                  aria-label={etiquetaVer}
                  title={etiquetaVer}
                  className="block cursor-zoom-in overflow-hidden rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={file.url}
                    alt={fileName}
                    className="size-14 rounded-lg object-cover border border-border ring-1 ring-border/50"
                  />
                </button>
              ) : (
                <div className="size-14 rounded-lg border border-border bg-muted/60 flex flex-col items-center justify-center gap-1 px-1">
                  <FileText className="size-4 text-muted-foreground" />
                  <span className="text-[9px] uppercase font-mono text-muted-foreground truncate w-full text-center">
                    {(fileName.split(".").pop() ?? "doc").slice(0, 5)}
                  </span>
                </div>
              )}
              <button
                id={`btn-remove-attachment-${file.id}`}
                type="button"
                onClick={() => attachments.remove(file.id)}
                aria-label={interp(t.chat.attachments.remove, {
                  name: fileName,
                })}
                className="absolute cursor-pointer -top-1.5 -right-1.5 size-4 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center opacity-0 group-hover/img:opacity-100 transition-opacity shadow-sm"
              >
                <X size={9} />
              </button>
              <div className="absolute bottom-0 left-0 right-0 rounded-b-lg bg-black/60 px-1 py-0.5 opacity-0 group-hover/img:opacity-100 transition-opacity pointer-events-none">
                <p className="truncate text-[10px] text-white">{fileName}</p>
              </div>
            </div>
          );
        })}
      </div>
      <VisorImagen
        abierto={visor !== null}
        onClose={() => setVisor(null)}
        url={visor?.url}
        nombre={visor?.nombre}
      />
    </>
  );
}

interface AttachedImagePreviewsProps {
  attachments?: ChatAttachment[];
  align?: "start" | "end";
  className?: string;
}

export default function AttachedImagePreviews(props: AttachedImagePreviewsProps) {
  if (props.attachments) {
    return (
      <StaticPreviews
        attachments={props.attachments}
        align={props.align}
        className={props.className}
      />
    );
  }
  return <ContextPreviews />;
}
