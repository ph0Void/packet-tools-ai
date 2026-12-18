"use client";

import { useRef, useState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { useT } from "@/hooks/useT";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { interp } from "@/i18n/interp";
import { useContainerlabStore } from "@/store/containerlabStore";

interface DestroyLabDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function DestroyLabDialog({ open, onOpenChange }: DestroyLabDialogProps) {
  const t = useT();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [cleanup, setCleanup] = useState(true);
  const [deleteFile, setDeleteFile] = useState(false);
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const nodos = useContainerlabStore((s) => s.nodes);
  const destroy = useContainerlabStore((s) => s.destroy);
  const busy = useContainerlabStore((s) => s.busy) === "destroy";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <TriangleAlert className="size-4" />
            {t.containerlab.destroyDialog.title}
          </DialogTitle>
          <DialogDescription>
            {interp(t.containerlab.destroyDialog.description, { name: activeLab ?? "" })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {nodos.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t.containerlab.destroyDialog.nodes}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {nodos.map((nodo) => (
                  <span
                    key={nodo.id}
                    className="rounded border border-border bg-muted/30 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                  >
                    {nodo.data.info.name}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <label className="flex items-center justify-between gap-3 text-xs text-foreground">
              {t.containerlab.destroyDialog.cleanup}
              <Switch checked={cleanup} onCheckedChange={setCleanup} />
            </label>
            <label className="flex items-center justify-between gap-3 text-xs text-foreground">
              {t.containerlab.destroyDialog.deleteFile}
              <Switch checked={deleteFile} onCheckedChange={setDeleteFile} />
            </label>
          </div>
        </div>

        <DialogFooter>
          <Button ref={cancelRef} variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {t.containerlab.inspector.cancel}
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              await destroy({ cleanup, deleteFile }, t.containerlab.toasts.destroyed);
              onOpenChange(false);
            }}
          >
            {busy && <Loader2 className="mr-2 size-3.5 animate-spin" />}
            {t.containerlab.destroyDialog.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
