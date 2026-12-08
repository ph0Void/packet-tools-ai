"use client";

import Link from "next/link";
import { Check, ClipboardCopy, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useContainerlabStore } from "@/store/containerlabStore";
import { normalizarCapabilities } from "./contract";

interface CapabilitiesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function CapabilitiesDialog({ open, onOpenChange }: CapabilitiesDialogProps) {
  const t = useT();
  const capabilities = useContainerlabStore((s) => s.capabilities);
  const loading = useContainerlabStore((s) => s.capabilitiesLoading);
  const refresh = useContainerlabStore((s) => s.refreshCapabilities);
  const cap = normalizarCapabilities(capabilities);
  const faltan: string[] = [];
  if (!cap.enabled) faltan.push("enabled");
  if (!cap.containerlabAvailable) faltan.push("containerlab");
  if (!cap.dockerAvailable) faltan.push("docker");
  if (!cap.labsRootOk) faltan.push("labsRoot");
  const distro = cap.wslSelected !== "—" ? cap.wslSelected : (cap.wslDistros[0] ?? "");
  const mostrarConexion =
    cap.requirements.some((r) => /docker|containerlab|clab/i.test(r.name)) ||
    /docker-desktop/i.test(distro);

  const copiar = (comando: string) => {
    void navigator.clipboard
      .writeText(comando)
      .then(() => toast.success(t.terminal.console.toasts.copied))
      .catch(() => toast.error(t.terminal.console.toasts.copyError));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.containerlab.capabilities.title}</DialogTitle>
          <DialogDescription>
            {!cap.disponible
              ? interp(t.containerlab.capabilities.reason, { items: faltan.join(", ") || "—" })
              : t.containerlab.subtitle}
          </DialogDescription>
        </DialogHeader>

        {!capabilities && !loading && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t.containerlab.toasts.loadError}
          </p>
        )}
        {loading && (
          <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t.containerlab.inspector.loading}
          </div>
        )}

        {capabilities && !loading && (
          <div className="space-y-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs">
              <dt className="text-muted-foreground">{t.containerlab.capabilities.mode}</dt>
              <dd className="font-mono text-foreground">
                {cap.mode} · {cap.platform}
              </dd>
              <dt className="text-muted-foreground">WSL</dt>
              <dd className="break-all font-mono text-foreground">
                {cap.wslDistros.length > 0 ? cap.wslDistros.join(", ") : "—"}
                {cap.wslSelected !== "—" ? ` · ${cap.wslSelected}` : ""}
              </dd>
              <dt className="text-muted-foreground">{t.containerlab.capabilities.versions}</dt>
              <dd className="break-all font-mono text-foreground">
                clab {cap.containerlabVersion} · docker {cap.dockerVersion}
              </dd>
              <dt className="text-muted-foreground">path</dt>
              <dd className="break-all font-mono text-foreground">{cap.containerlabPath}</dd>
              <dt className="text-muted-foreground">{t.containerlab.capabilities.labsRoot}</dt>
              <dd className={cn("break-all font-mono", cap.labsRootOk ? "text-foreground" : "text-destructive")}>
                {cap.labsRoot}
              </dd>
            </dl>

            {mostrarConexion && (
              <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2.5 text-xs">
                <p className="font-medium text-foreground">
                  {interp(t.containerlab.capabilities.wslSelected, {
                    distro: distro || "—",
                  })}
                  {cap.mode !== "—" ? ` · ${cap.mode}` : ""}
                </p>
                <p className="mt-1 text-muted-foreground">
                  {t.containerlab.capabilities.connectionHint}
                </p>
                <Button asChild variant="outline" size="sm" className="mt-2">
                  <Link href="/dashboard/connection">
                    {t.containerlab.capabilities.configureConnection}
                  </Link>
                </Button>
              </div>
            )}

            {cap.errors.length > 0 && (
              <ul className="space-y-1 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
                {cap.errors.map((error, indice) => (
                  <li key={indice}>{error}</li>
                ))}
              </ul>
            )}

            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t.containerlab.capabilities.requirements}
              </p>
              <ul className="space-y-1.5">
                {cap.requirements.length === 0 && (
                  <li className="text-xs text-muted-foreground">—</li>
                )}
                {cap.requirements.map((requisito, indice) => (
                  <li
                    key={`${requisito.name}-${indice}`}
                    className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-background/40 px-2.5 py-2 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {requisito.available ? (
                        <Check className="size-3.5 shrink-0 text-success" />
                      ) : (
                        <X className="size-3.5 shrink-0 text-destructive" />
                      )}
                      <span className="min-w-0 break-all text-foreground">{requisito.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className={cn("text-[10px]", requisito.available ? "text-success" : "text-destructive")}>
                        {requisito.available
                          ? t.containerlab.capabilities.available
                          : t.containerlab.capabilities.missing}
                      </span>
                      {requisito.command && (
                        <button
                          type="button"
                          onClick={() => copiar(requisito.command)}
                          title={t.containerlab.capabilities.copy}
                          aria-label={t.containerlab.capabilities.copy}
                          className="cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <ClipboardCopy className="size-3.5" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button asChild variant="ghost" size="sm" className="mr-auto text-muted-foreground hover:text-foreground">
            <Link href="/dashboard/connection">
              {cap.disponible
                ? t.containerlab.capabilities.editConnection
                : t.containerlab.capabilities.configureConnection}
            </Link>
          </Button>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t.containerlab.capabilities.close}
          </Button>
          <Button variant="outline" disabled={loading} onClick={() => void refresh()}>
            {loading && <Loader2 className="mr-2 size-3.5 animate-spin" />}
            {t.containerlab.capabilities.refresh}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
