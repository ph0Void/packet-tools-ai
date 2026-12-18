"use client";

import type { NodeProps } from "@xyflow/react";
import { useT } from "@/hooks/useT";
import type { Banda } from "./bandasTopologia";

export default function ContainerlabBand({ data }: NodeProps) {
  const t = useT();
  const banda = (data as unknown as { banda: Banda }).banda;
  if (!banda) return null;

  const roles = t.containerlab.roles as unknown as Record<string, string>;
  const etiqueta = roles[banda.rol] ?? banda.rol;

  return (
    <div
      aria-hidden="true"
      className="clab-band pointer-events-none select-none rounded-2xl border border-dashed"
      style={{
        width: banda.width,
        height: banda.height,
        borderColor: `color-mix(in oklch, var(--${banda.tono}) 32%, var(--border))`,
        background: `color-mix(in oklch, var(--${banda.tono}) 7%, transparent)`,
      }}
    >
      <span
        className="absolute -top-px left-3 inline-flex items-center gap-1.5 rounded-b-md border border-t-0 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
        style={{
          color: `var(--${banda.tono})`,
          borderColor: `color-mix(in oklch, var(--${banda.tono}) 32%, var(--border))`,
          background: "color-mix(in oklch, var(--card) 92%, transparent)",
        }}
      >
        {etiqueta}
        <span className="font-mono text-[9px] opacity-70">{banda.count}</span>
      </span>
    </div>
  );
}
