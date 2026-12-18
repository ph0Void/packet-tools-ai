"use client";

import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { Waves } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TopologyLink } from "@/service/client/ContainerlabService";

interface DatosEnlace {
  link: TopologyLink;
  down: boolean;
  deploying: boolean;
  netem: boolean;
}

interface Punto {
  x: number;
  y: number;
}

function puntoCurva(t: number, inicio: Punto, c1: Punto, c2: Punto, fin: Punto): Punto {
  const u = 1 - t;
  return {
    x: u * u * u * inicio.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * fin.x,
    y: u * u * u * inicio.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * fin.y,
  };
}

export default function ContainerlabEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  selected,
  data,
}: EdgeProps) {
  const [ruta, centroX, centroY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  const { link, down, deploying, netem } = (data ?? {}) as unknown as DatosEnlace;
  const color = down
    ? "var(--destructive)"
    : deploying
      ? "var(--warning)"
      : "var(--primary)";

  const sentido = targetX >= sourceX ? 1 : -1;
  const control = Math.max(40, Math.abs(targetX - sourceX) * 0.25) * sentido;
  const inicio = { x: sourceX, y: sourceY };
  const c1 = { x: sourceX + control, y: sourceY };
  const c2 = { x: targetX - control, y: targetY };
  const fin = { x: targetX, y: targetY };
  const etiquetaOrigen = puntoCurva(0.18, inicio, c1, c2, fin);
  const etiquetaDestino = puntoCurva(0.82, inicio, c1, c2, fin);

  return (
    <>
      <BaseEdge
        id={id}
        path={ruta}
        markerEnd={markerEnd}
        interactionWidth={24}
        className={cn(deploying && "animate-pulse")}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 2,
          strokeDasharray: down ? "6 4" : deploying ? "4 4" : undefined,
        }}
      />
      <EdgeLabelRenderer>
        <div
          className="clab-edge-chip pointer-events-none absolute rounded-md border border-border/80 bg-background/90 px-1.5 py-0.5 font-mono text-[8.5px] font-medium text-foreground/85 nodrag nopan"
          style={{
            transform: `translate(-50%, -50%) translate(${etiquetaOrigen.x}px, ${etiquetaOrigen.y - 11}px)`,
          }}
        >
          {link?.endpoints?.[0]?.iface ?? "eth1"}
        </div>
        <div
          className="clab-edge-chip pointer-events-none absolute rounded-md border border-border/80 bg-background/90 px-1.5 py-0.5 font-mono text-[8.5px] font-medium text-foreground/85 nodrag nopan"
          style={{
            transform: `translate(-50%, -50%) translate(${etiquetaDestino.x}px, ${etiquetaDestino.y - 11}px)`,
          }}
        >
          {link?.endpoints?.[1]?.iface ?? "eth1"}
        </div>
        {netem && (
          <div
            className="clab-edge-chip pointer-events-none absolute inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-px text-[9px] font-semibold text-warning nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${centroX}px, ${centroY}px)` }}
          >
            <Waves className="size-2.5" />
            netem
          </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
}
