"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  Boxes,
  Cloud,
  Monitor,
  Network,
  Router,
  Server,
  Shield,
  Terminal,
  type LucideIcon,
} from "lucide-react";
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
  firewall: Shield,
  terminal: Terminal,
};

const LED: Record<NodeLed, string> = {
  undeployed: "border border-dashed border-muted-foreground/80 bg-muted-foreground/40",
  deploying: "bg-warning animate-pulse",
  running: "bg-success shadow-[0_0_8px_color-mix(in_oklch,var(--success)_65%,transparent)]",
  stopped: "bg-destructive/80",
  paused: "bg-warning",
  error: "bg-destructive shadow-[0_0_8px_color-mix(in_oklch,var(--destructive)_60%,transparent)]",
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
  const etiquetaEstado = t.containerlab.nodeStatus[led];
  const tooltip = [info.name, `${nombreKind} · ${etiquetaEstado}`, `IP ${ip}`, info.group ?? info.type ?? ""]
    .filter(Boolean)
    .join("\n");

  return (
    <div
      style={{ width: 150, height: 68 }}
      className={cn(
        "clab-node-card group relative flex items-center gap-2 overflow-hidden rounded-xl border bg-card px-2.5 transition-all duration-150",
        "hover:-translate-y-px",
        selected
          ? "border-primary ring-2 ring-primary/45"
          : "border-border/80 hover:border-primary/50",
      )}
      title={tooltip}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-2 !border-2 !border-card !bg-muted-foreground/70"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!size-2 !border-2 !border-card !bg-primary/80"
      />

      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-lg border"
        style={{
          color: colorFamilia,
          borderColor: `color-mix(in oklch, ${colorFamilia} 28%, var(--border))`,
          background: `color-mix(in oklch, ${colorFamilia} 16%, var(--card))`,
        }}
      >
        <Icono className="size-[18px]" strokeWidth={1.9} />
      </span>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-[12px] font-semibold leading-tight text-foreground">
          {info.name}
        </p>
        <span className="truncate text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
          {nombreKind}
        </span>
      </div>

      <span
        className={cn("absolute right-2.5 top-2.5 size-2 rounded-full", LED[led])}
        title={etiquetaEstado}
        aria-label={etiquetaEstado}
      />
    </div>
  );
}
