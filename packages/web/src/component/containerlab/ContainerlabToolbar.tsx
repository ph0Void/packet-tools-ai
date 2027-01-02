"use client";

import {
  Boxes,
  Cable,
  DatabaseZap,
  Ellipsis,
  FileCode2,
  FilePlus2,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Save,
  Settings2,
  SquarePlus,
  TerminalSquare,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  onCapabilities: () => void;
  onSave: () => void;
  onAddNode: () => void;
  onAddLink: () => void;
  editorOpen: boolean;
  consoleOpen: boolean;
  focusActive: boolean;
  focusDisponible: boolean;
  onToggleYaml: () => void;
  onToggleConsole: () => void;
  onFocusCanvas: () => void;
}

export default function ContainerlabToolbar({
  canManage,
  onNew,
  onOpenLabs,
  onDestroy,
  onSettings,
  onCapabilities,
  onSave,
  onAddNode,
  onAddLink,
  editorOpen,
  consoleOpen,
  focusActive,
  focusDisponible,
  onToggleYaml,
  onToggleConsole,
  onFocusCanvas,
}: ContainerlabToolbarProps) {
  const t = useT();
  const toolbar = t.containerlab.toolbar;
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
  const motivoNoCaps = caps.errors.length > 0 ? caps.errors.join(" · ") : toolbar.noCapabilities;
  const motivoDestruir = !caps.disponible ? motivoNoCaps : !desplegado ? toolbar.notDeployed : "";
  const motivo =
    !caps.disponible
      ? motivoNoCaps
      : isDirty
        ? toolbar.blockedDirty
        : !sinErrores
          ? toolbar.blockedIssues
          : "";

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2 md:px-4">
      <Select
        value={activeLab ?? ""}
        onValueChange={(valor) => void openLab(valor)}
        disabled={labs.length === 0 || ocupado}
      >
        <SelectTrigger size="sm" className="w-40 sm:w-52" aria-label={toolbar.selectLab}>
          <SelectValue placeholder={toolbar.selectLab} />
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
          {toolbar.pending}
        </Badge>
      )}

      {!canManage && (
        <Badge variant="outline" className="h-6 text-muted-foreground">
          {toolbar.readOnly}
        </Badge>
      )}
      {!caps.disponible && !capabilitiesLoading && (
        <button
          type="button"
          onClick={onCapabilities}
          title={motivoNoCaps}
          aria-label={toolbar.noCapabilities}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-warning/40 bg-warning/10 text-warning transition-colors hover:bg-warning/20"
        >
          <TriangleAlert className="size-3.5" />
        </button>
      )}

      <div className="ml-auto flex items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          disabled={!activeLab || ocupado}
          onClick={() => void refreshStatus()}
          title={toolbar.sync}
          aria-label={toolbar.sync}
        >
          <RefreshCw className={cn("size-3.5", ocupado && "animate-spin")} />
          <span className="hidden lg:inline">{toolbar.sync}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          onClick={onAddNode}
          disabled={!activeLab || !canManage || ocupado}
          title={toolbar.addNode}
          aria-label={toolbar.addNode}
        >
          <SquarePlus className="size-3.5" />
          <span className="hidden md:inline">{toolbar.addNode}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          onClick={onAddLink}
          disabled={!activeLab || !canManage || ocupado}
          title={toolbar.addLink}
          aria-label={toolbar.addLink}
        >
          <Cable className="size-3.5" />
          <span className="hidden md:inline">{toolbar.addLink}</span>
        </Button>
        <Button
          size="sm"
          variant={editorOpen ? "secondary" : "ghost"}
          className="h-8"
          onClick={onToggleYaml}
          title={toolbar.yaml}
          aria-label={toolbar.yaml}
          aria-pressed={editorOpen}
        >
          <FileCode2 className="size-3.5" />
          <span className="hidden lg:inline">{toolbar.yaml}</span>
        </Button>
        <Button
          size="sm"
          variant={consoleOpen ? "secondary" : "ghost"}
          className="h-8"
          onClick={onToggleConsole}
          title={toolbar.console}
          aria-label={toolbar.console}
          aria-pressed={consoleOpen}
        >
          <TerminalSquare className="size-3.5" />
          <span className="hidden lg:inline">{toolbar.console}</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8"
          onClick={onFocusCanvas}
          disabled={!focusDisponible}
          title={focusActive ? toolbar.restoreLayout : toolbar.focusCanvas}
          aria-label={focusActive ? toolbar.restoreLayout : toolbar.focusCanvas}
        >
          {focusActive ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
        <Button size="sm" variant="outline" className="h-8" onClick={onSave} disabled={!puedeEditar || !isDirty}>
          {busy === "save" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Save className="mr-1.5 size-3.5" />}
          {toolbar.save}
        </Button>
        <Button
          size="sm"
          className="h-8"
          onClick={() =>
            void deploy(enMarcha ? { reconfigure: true } : undefined, t.containerlab.toasts.deployed)
          }
          disabled={!puedeOperar || isDirty || !sinErrores}
          title={motivo || undefined}
        >
          {busy === "deploy" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Boxes className="mr-1.5 size-3.5" />}
          {enMarcha ? toolbar.redeploy : toolbar.deploy}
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
          {toolbar.destroy}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className="h-8" title={toolbar.more} aria-label={toolbar.more}>
              <Ellipsis className="size-3.5" />
              <span className="hidden lg:inline">{toolbar.more}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onOpenLabs()}>
              <FolderOpen className="size-3.5" />
              {toolbar.openLabs}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onNew()} disabled={!canManage || ocupado}>
              <FilePlus2 className="size-3.5" />
              {toolbar.newLab}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onSettings()}>
              <Settings2 className="size-3.5" />
              {toolbar.settings}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => void sync(t.containerlab.toasts.inventorySynced)}
              disabled={!puedeOperar}
            >
              <DatabaseZap className="size-3.5" />
              {toolbar.syncInventory}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
