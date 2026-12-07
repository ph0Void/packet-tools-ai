"use client";

import { useState } from "react";
import {
  FileUp,
  FolderOpen,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { notifyError } from "@/lib/notify";
import { interp } from "@/i18n/interp";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useContainerlabStore } from "@/store/containerlabStore";
import { createLab, deleteLab } from "@/service/client/ContainerlabService";
import { parseTopology } from "./topology";
import { PLANTILLAS, type Plantilla } from "./templates";

interface LabsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canManage: boolean;
  tabInicial?: "open" | "new" | "import";
}

export default function LabsDialog({ open, onOpenChange, canManage, tabInicial = "open" }: LabsDialogProps) {
  const t = useT();
  const plantillas = t.containerlab.templates;
  const [pestana, setPestana] = useState<"open" | "new" | "import">(tabInicial);
  const [nombre, setNombre] = useState("");
  const [plantilla, setPlantilla] = useState<Plantilla>(PLANTILLAS[1]);
  const [yamlImport, setYamlImport] = useState("");
  const [error, setError] = useState("");
  const [confirmar, setConfirmar] = useState<string | null>(null);
  const [borrando, setBorrando] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const labs = useContainerlabStore((s) => s.labs);
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const openLab = useContainerlabStore((s) => s.openLab);
  const refreshLabs = useContainerlabStore((s) => s.refreshLabs);
  const closeLab = useContainerlabStore((s) => s.closeLab);

  const crear = async (contenido: string, sugerido?: string, sobreescribir = false) => {
    setError("");
    const analizado = parseTopology(contenido);
    if (analizado.issues.some((i) => i.severity === "error")) {
      setError(t.containerlab.labsDialog.invalidYaml);
      return;
    }
    const nombreFinal = (nombre.trim() || sugerido || analizado.name || "").trim();
    if (!nombreFinal) {
      setError(t.containerlab.labsDialog.name);
      return;
    }
    const existe = labs.some((l) => l.name === nombreFinal);
    if (existe && !sobreescribir) {
      setConfirmar(nombreFinal);
      return;
    }
    setBusy(true);
    try {
      await createLab({ name: nombreFinal, yaml: contenido, overwrite: existe || sobreescribir });
      await refreshLabs();
      await openLab(nombreFinal);
      setConfirmar(null);
      onOpenChange(false);
    } catch (fallo) {
      setError(fallo instanceof Error ? fallo.message : t.containerlab.labsDialog.invalidYaml);
    } finally {
      setBusy(false);
    }
  };

  const eliminar = async (lab: string) => {
    setBusy(true);
    try {
      await deleteLab(lab);
      if (activeLab === lab) await closeLab();
      await refreshLabs();
      setBorrando(null);
    } catch (fallo) {
      notifyError(fallo instanceof Error ? fallo.message : t.containerlab.toasts.loadError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t.containerlab.labsDialog.title}</DialogTitle>
          <DialogDescription>{t.containerlab.subtitle}</DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 border-b border-border">
          {([
            ["open", FolderOpen, t.containerlab.labsDialog.openTab],
            ["new", Plus, t.containerlab.labsDialog.newTab],
            ["import", FileUp, t.containerlab.labsDialog.importTab],
          ] as const).map(([clave, Icono, etiqueta]) => (
            <button
              key={clave}
              type="button"
              onClick={() => {
                setPestana(clave);
                setError("");
                setConfirmar(null);
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors",
                pestana === clave
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icono className="size-3.5" />
              {etiqueta}
            </button>
          ))}
        </div>

        <div className="custom-scrollbar max-h-[55vh] min-h-40 overflow-y-auto py-2">
          {pestana === "open" && (
            <div className="space-y-1.5">
              {labs.length === 0 && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  {t.containerlab.labsDialog.empty}
                </p>
              )}
              {labs.map((lab) => (
                <div
                  key={lab.name}
                  className={cn(
                    "flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5",
                    lab.name === activeLab ? "border-primary/40 bg-primary/5" : "border-border bg-background/40",
                  )}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">{lab.name}</p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {interp(t.containerlab.labsDialog.nodeCount, { count: lab.nodeCount })} ·{" "}
                      {interp(t.containerlab.labsDialog.linkCount, { count: lab.linkCount })} ·{" "}
                      {t.containerlab.status[lab.status] ?? lab.status}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {borrando === lab.name ? (
                      <>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={() => void eliminar(lab.name)}
                        >
                          {t.containerlab.labsDialog.delete}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setBorrando(null)}>
                          {t.containerlab.inspector.cancel}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!canManage}
                          onClick={() => setBorrando(lab.name)}
                          aria-label={t.containerlab.labsDialog.delete}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={async () => {
                            await openLab(lab.name);
                            onOpenChange(false);
                          }}
                        >
                          {t.containerlab.labsDialog.open}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {pestana === "new" && (
            <div className="space-y-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {t.containerlab.labsDialog.name}
                </span>
                <Input
                  value={nombre}
                  onChange={(evento) => setNombre(evento.currentTarget.value)}
                  placeholder={t.containerlab.labsDialog.namePlaceholder}
                />
              </label>
              <div>
                <p className="mb-2 text-xs font-medium text-muted-foreground">
                  {t.containerlab.labsDialog.chooseTemplate}
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {PLANTILLAS.map((opcion) => {
                    const analizado = parseTopology(opcion.yaml);
                    return (
                      <button
                        key={opcion.id}
                        type="button"
                        onClick={() => setPlantilla(opcion)}
                        className={cn(
                          "flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                          plantilla.id === opcion.id
                            ? "border-primary bg-primary/10"
                            : "border-border bg-background/40 hover:border-primary/40",
                        )}
                      >
                        <span className="text-xs font-semibold text-foreground">{plantillas[opcion.id].title}</span>
                        <span className="text-[10px] leading-snug text-muted-foreground">{plantillas[opcion.id].description}</span>
                        <span className="mt-1 font-mono text-[10px] text-muted-foreground">
                          {analizado.nodes.length} · {analizado.links.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <pre className="custom-scrollbar max-h-40 overflow-auto rounded-md border border-border bg-background/60 p-2 font-mono text-[10px] text-muted-foreground">
                {plantilla.yaml}
              </pre>
            </div>
          )}

          {pestana === "import" && (
            <div className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {t.containerlab.labsDialog.name}
                </span>
                <Input
                  value={nombre}
                  onChange={(evento) => setNombre(evento.currentTarget.value)}
                  placeholder={t.containerlab.labsDialog.namePlaceholder}
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {t.containerlab.labsDialog.paste}
                </span>
                <Textarea
                  rows={10}
                  value={yamlImport}
                  onChange={(evento) => setYamlImport(evento.currentTarget.value)}
                  className="font-mono text-[11px]"
                />
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/50">
                <FileUp className="size-3.5" />
                {t.containerlab.labsDialog.upload}
                <input
                  type="file"
                  accept=".yml,.yaml,.clab.yml"
                  className="sr-only"
                  onChange={async (evento) => {
                    const archivo = evento.currentTarget.files?.[0];
                    if (!archivo) return;
                    setYamlImport(await archivo.text());
                    if (!nombre) setNombre(archivo.name.replace(/\.(clab\.)?ya?ml$/, ""));
                  }}
                />
              </label>
            </div>
          )}

          {error && <p className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
          {confirmar && (
            <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              <span>{t.containerlab.labsDialog.overwriteConfirm}</span>
              <span className="flex shrink-0 gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setConfirmar(null)}>
                  {t.containerlab.inspector.cancel}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const contenido = pestana === "import" ? yamlImport : plantilla.yaml;
                    void crear(contenido, confirmar, true);
                  }}
                >
                  {t.containerlab.labsDialog.overwrite}
                </Button>
              </span>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t.containerlab.inspector.cancel}
          </Button>
          {pestana !== "open" && (
            <Button
              disabled={busy || !canManage}
              onClick={() => {
                if (pestana === "new") void crear(plantilla.yaml, nombre || plantilla.yaml.match(/^name:\s*(.+)$/m)?.[1]);
                else void crear(yamlImport);
              }}
            >
              {busy && <Loader2 className="mr-2 size-3.5 animate-spin" />}
              {pestana === "new" ? t.containerlab.labsDialog.create : t.containerlab.labsDialog.importing}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
