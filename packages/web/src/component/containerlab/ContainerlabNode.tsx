"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Boxes, Cloud, Monitor, Network, Router, Server, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { familiaColor, kindStyle, type IconName } from "./kindStyles";
import type { NodeLed, RuntimeNodeView } from "./topology";
import type { TopologyNode } from "@/service/client/ContainerlabService";

const ICONOS: Record<IconName, LucideIcon> = {
  router: Router,
  server: Server,
  network: Network,
  monitor: Monitor,
  boxes: Boxes,
  cloud: Cloud,
};

const LED: Record<NodeLed, string> = {
  undeployed: "bg-muted-foreground/50 border border-dashed border-muted-foreground/70",
  deploying: "bg-warning animate-pulse",
  running: "bg-success shadow-[0_0_9px_color-mix(in_oklch,var(--success)_65%,transparent)]",
  stopped: "bg-destructive/80",
  paused: "bg-warning",
  error: "bg-destructive shadow-[0_0_9px_color-mix(in_oklch,var(--destructive)_60%,transparent)]",
};

interface DatosNodo {
  info: TopologyNode;
  runtime: RuntimeNodeView | null;
  led: NodeLed;
}

export default function ContainerlabNode({ data, selected }: NodeProps) {
  const t = useT();
  const { info, runtime, led } = data as unknown as DatosNodo;

  const estilo = kindStyle(info.kind);
  const Icono = ICONOS[estilo.icon];
  const colorFamilia = familiaColor(estilo.family);
  const ip = info.mgmtIpv4 ?? runtime?.ipv4 ?? "—";
  const etiquetas = t.containerlab.kinds as unknown as Record<string, string>;
  const nombreKind =
    estilo.labelKey === "unknown"
      ? info.kind || etiquetas.unknown
      : (etiquetas[estilo.labelKey] ?? info.kind);
  const familias = t.containerlab.families as unknown as Record<string, string>;
  const etiquetaEstado = t.containerlab.nodeStatus[led];

  return (
    <div
      style={{ width: 200, minHeight: 96 }}
      className={cn(
        "clab-node-card group relative flex flex-col justify-between gap-1.5 overflow-hidden rounded-xl border bg-gradient-to-br from-card via-card to-muted/35 px-3 py-2.5 shadow-md transition-all duration-150",
        "hover:-translate-y-px hover:shadow-lg",
        selected
          ? "border-primary ring-2 ring-primary/45"
          : "border-border/80 hover:border-primary/50",
      )}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-1"
        style={{ background: colorFamilia }}
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!size-2.5 !border-2 !border-card !bg-muted-foreground/60"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!size-2.5 !border-2 !border-card !bg-primary/70"
      />

      <div className="flex min-w-0 items-center gap-2 pl-1">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted/60 shadow-inner",
            estilo.color,
          )}
        >
          <Icono className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight text-foreground">
            {info.name}
          </p>
          <span className="inline-flex max-w-full truncate rounded bg-muted/70 px-1 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
            {nombreKind}
          </span>
        </div>
        <span
          className={cn("size-2 shrink-0 rounded-full", LED[led])}
          title={etiquetaEstado}
          aria-label={etiquetaEstado}
        />
      </div>

      <div className="flex items-center justify-between gap-2 pl-1">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className={cn("size-1.5 shrink-0 rounded-full", LED[led])} aria-hidden="true" />
          <span className="truncate text-[9.5px] font-medium text-muted-foreground">
            {etiquetaEstado}
          </span>
        </span>
        <span className="shrink-0 rounded-md border border-border/60 bg-background/70 px-1.5 py-px font-mono text-[10px] text-foreground/75">
          {ip}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/60 pl-1 pt-1">
        <span className="truncate text-[9px] uppercase tracking-wide text-muted-foreground/80">
          {info.group ?? info.type ?? "—"}
        </span>
        <span className="shrink-0 text-[9px] font-medium" style={{ color: colorFamilia }}>
          {familias[estilo.family] ?? nombreKind}
        </span>
      </div>
    </div>
  );
}
