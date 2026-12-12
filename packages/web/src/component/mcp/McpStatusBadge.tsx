"use client";

import { Badge } from "@/components/ui/badge";
import { useT } from "@/hooks/useT";
import { cn } from "@/lib/utils";
import type { McpStatus } from "@/service/McpService";

/** Misma rampa de tonos que `severity.ts` / `ItemCard` (success/warning/critical/idle). */
const TONO_ESTADO: Record<string, string> = {
  ONLINE: "border-success/30 bg-success/12 text-success",
  OFFLINE: "border-warning/35 bg-warning/15 text-warning",
  ERROR: "border-critical/30 bg-critical/12 text-critical",
  UNKNOWN: "border-border bg-muted text-muted-foreground",
};

export default function McpStatusBadge({ status }: { status: McpStatus | string }) {
  const t = useT();
  const clave = (status ?? "UNKNOWN").toUpperCase();
  const etiqueta =
    clave in t.mcp.status
      ? t.mcp.status[clave as keyof typeof t.mcp.status]
      : status;

  return (
    <Badge variant="outline" className={cn("font-mono text-[10px] uppercase", TONO_ESTADO[clave] ?? TONO_ESTADO.UNKNOWN)}>
      {etiqueta}
    </Badge>
  );
}
