"use client";

import {
  Boxes,
  Cable,
  SquarePlus,
  DatabaseZap,
  FilePlus2,
  FolderOpen,
  Loader2,
  RefreshCw,
  Save,
  Settings2,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useContainerlabStore } from "@/store/containerlabStore";
import type { LabStatus } from "@/service/client/ContainerlabService";
import { estadoDesdeDatos, normalizarCapabilities } from "./contract";

const COLOR_ESTADO: Record<LabStatus, string> = {
  UNDEFINED: "border-muted-foreground/30 bg-muted/40 text-muted-foreground",
  DEPLOYING: "border-warning/40 bg-warning/15 text-warning",
  RUNNING: "border-success/40 bg-success/15 text-success",
  PARTIAL: "border-warning/40 bg-warning/15 text-warning",
  STOPPED: "border-border bg-muted/30 text-muted-foreground",
  DESTROYING: "border-destructive/40 bg-destructive/15 text-destructive",
  ERROR: "border-destructive/40 bg-destructive/15 text-destructive",
};

interface ContainerlabToolbarProps {
  canManage: boolean;
  onNew: () => void;
  onOpenLabs: () => void;
  onDestroy: () => void;
  onSettings: () => void;
  onSave: () => void;
  onAddNode: () => void;
  onAddLink: () => void;
}

export default function ContainerlabToolbar({
  canManage,
  onNew,
  onOpenLabs,
  onDestroy,
  onSettings,
  onSave,
  onAddNode,
  onAddLink,
}: ContainerlabToolbarProps) {
  const t = useT();
  const labs = useContainerlabStore((s) => s.labs);
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const capabilities = useContainerlabStore((s) => s.capabilities);
  const capabilitiesLoading = useContainerlabStore((s) => s.capabilitiesLoading);
  const issues = useContainerlabStore((s) => s.issues);
  const runtime = useContainerlabStore((s) => s.runtime);
  const openLab = useContainerlabStore((s) => s.openLab);
  const deploy = useContainerlabStore((s) => s.deploy);
  const sync = useContainerlabStore((s) => s.syncInventory);
  const refreshStatus = useContainerlabStore((s) => s.refreshStatus);
  const busy = useContainerlabStore((s) => s.busy);
  const isDirty = useContainerlabStore((s) => s.isDirty);
  const needsRedeploy = useContainerlabStore((s) => s.needsRedeploy);
  const socketStatus = useContainerlabStore((s) => s.socketStatus);
  const lab = labs.find((l) => l.name === activeLab);
  const caps = normalizarCapabilities(capabilities);
  const estado = (socketStatus as LabStatus) ?? estadoDesdeDatos(lab, runtime);
  const ocupado = busy !== null;
  const puedeEditar = canManage && !ocupado && Boolean(activeLab);
  const puedeOperar = puedeEditar && caps.disponible;
  const sinErrores = !issues.some((i) => i.severity === "error");
  const enMarcha = estado === "RUNNING" || estado === "PARTIAL";
  const desplegado = enMarcha || estado !== "UNDEFINED" || runtime?.deployed === true;
  const motivoDestruir = !caps.disponible
    ? caps.errors.length > 0
      ? caps.errors.join(" · ")
      : t.containerlab.toolbar.noCapabilities
    : !desplegado
      ? t.containerlab.toolbar.notDeployed
      : "";
  const motivo =
    !caps.disponible
      ? caps.errors.length > 0
        ? caps.errors.join(" · ")
        : t.containerlab.toolbar.noCapabilities
      : isDirty
        ? t.containerlab.toolbar.blockedDirty
        : !sinErrores
          ? t.containerlab.toolbar.blockedIssues
          : "";

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2 md:px-4">
      <Select
        value={activeLab ?? ""}
        onValueChange={(valor) => void openLab(valor)}
        disabled={labs.length === 0 || ocupado}
      >
        <SelectTrigger size="sm" className="w-40 sm:w-52" aria-label={t.containerlab.toolbar.selectLab}>
          <SelectValue placeholder={t.containerlab.toolbar.selectLab} />
        </SelectTrigger>
        <SelectContent>
          {labs.map((item) => (
            <SelectItem key={item.name} value={item.name}>
              {item.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Badge variant="outline" className={cn("h-6 gap-1.5", COLOR_ESTADO[estado] ?? COLOR_ESTADO.UNDEFINED)}>
        <span className={cn("size-1.5 rounded-full bg-current", estado === "DEPLOYING" && "animate-pulse")} />
        {t.containerlab.status[estado] ?? t.containerlab.status.UNDEFINED}
      </Badge>

      {(isDirty || needsRedeploy) && (
        <Badge variant="outline" className="h-6 gap-1.5 border-warning/40 bg-warning/10 text-warning">
          <TriangleAlert className="size-3" />
          {t.containerlab.toolbar.pending}
        </Badge>
      )}

      {!canManage && (
        <Badge variant="outline" className="h-6 text-muted-foreground">
          {t.containerlab.toolbar.readOnly}
        </Badge>
      )}
      {!caps.disponible && !capabilitiesLoading && (
        <Badge variant="destructive" className="h-6 max-w-52 truncate" title={motivo}>
          {t.containerlab.toolbar.noCapabilities}
        </Badge>
      )}

      <div className="ml-auto flex items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          disabled={!activeLab || ocupado}
          onClick={() => void refreshStatus()}
          title={t.containerlab.toolbar.sync}
        >
          <RefreshCw className={cn("size-3.5", ocupado && "animate-spin")} />
          <span className="hidden lg:inline">{t.containerlab.toolbar.sync}</span>
        </Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={onOpenLabs}>
          <FolderOpen className="size-3.5" />
          <span className="hidden md:inline">{t.containerlab.toolbar.openLabs}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          onClick={onAddNode}
          disabled={!activeLab || !canManage || ocupado}
          title={t.containerlab.toolbar.addNode}
          aria-label={t.containerlab.toolbar.addNode}
        >
          <SquarePlus className="size-3.5" />
          <span className="hidden md:inline">{t.containerlab.toolbar.addNode}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          onClick={onAddLink}
          disabled={!activeLab || !canManage || ocupado}
          title={t.containerlab.toolbar.addLink}
          aria-label={t.containerlab.toolbar.addLink}
        >
          <Cable className="size-3.5" />
          <span className="hidden md:inline">{t.containerlab.toolbar.addLink}</span>
        </Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={onNew} disabled={!canManage || ocupado}>
          <FilePlus2 className="size-3.5" />
          <span className="hidden md:inline">{t.containerlab.toolbar.newLab}</span>
        </Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={onSettings}>
          <Settings2 className="size-3.5" />
          <span className="hidden lg:inline">{t.containerlab.toolbar.settings}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          disabled={!puedeOperar}
          onClick={() => void sync(t.containerlab.toasts.inventorySynced)}
          title={t.containerlab.toolbar.syncInventory}
        >
          <DatabaseZap className="size-3.5" />
          <span className="hidden xl:inline">{t.containerlab.toolbar.syncInventory}</span>
        </Button>
        <Button size="sm" variant="outline" className="h-8" onClick={onSave} disabled={!puedeEditar || !isDirty}>
          {busy === "save" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Save className="mr-1.5 size-3.5" />}
          {t.containerlab.toolbar.save}
        </Button>
        <Button
          size="sm"
          className="h-8"
          onClick={() => void deploy(undefined, t.containerlab.toasts.deployed)}
          disabled={!puedeOperar || isDirty || !sinErrores}
          title={motivo || undefined}
        >
          {busy === "deploy" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Boxes className="mr-1.5 size-3.5" />}
          {enMarcha ? t.containerlab.toolbar.redeploy : t.containerlab.toolbar.deploy}
        </Button>
        <Button
          size="sm"
          variant="destructive"
          className="h-8"
          onClick={onDestroy}
          disabled={!puedeOperar || !desplegado}
          title={motivoDestruir || undefined}
        >
          <Trash2 className="mr-1.5 size-3.5" />
          {t.containerlab.toolbar.destroy}
        </Button>
      </div>
    </div>
  );
}
