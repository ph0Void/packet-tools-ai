"use client";

import { X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/hooks/useT";

interface VisorImagenProps {
  abierto: boolean;
  onClose: () => void;
  url?: string | null;
  nombre?: string;
}

export function VisorImagen({ abierto, onClose, url, nombre }: VisorImagenProps) {
  const t = useT();

  return (
    <Dialog
      open={abierto}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        overlayClassName="bg-black/85 backdrop-blur-sm"
        className="w-auto max-w-[94vw] border-0 bg-transparent p-0 ring-0 shadow-none sm:max-w-[94vw]"
      >
        <DialogTitle className="sr-only">
          {t.chat.attachments.imagePreview}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {nombre ?? t.chat.attachments.imagePreview}
        </DialogDescription>
        {url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt={nombre ?? t.chat.attachments.imagePreview}
            className="max-h-[86dvh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
          />
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={t.chat.attachments.closeViewer}
          className="absolute top-3 right-3 z-10 flex size-9 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 cursor-pointer"
        >
          <X className="size-4" />
        </button>
      </DialogContent>
    </Dialog>
  );
}

export default VisorImagen;
