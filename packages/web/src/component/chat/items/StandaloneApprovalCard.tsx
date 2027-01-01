"use client";

import {
  AlertTriangle,
  Clock,
  LoaderCircle,
  Rocket,
  ShieldAlert,
  X,
} from "lucide-react";
import type { ApprovalRequest } from "@/hooks/useCiscoChat";
import { useCaducidadAprobacion } from "@/hooks/useCaducidadAprobacion";
import { CommandList } from "../card/toolOutputViews";
import "../card/toolCard.css";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/useT";
import { cn } from "@/lib/utils";

interface StandaloneApprovalCardProps {
  approval: ApprovalRequest;
  canApprove: boolean;
  resolving: boolean;
  onApprove: () => void;
  onReject: () => void;
  className?: string;
}

/**
 * Aprobación superviviente: la pidió un turno que ya terminó (o se recargó la
 * página) y no hay ToolCard en el hilo donde pintarla. Comparte el estilo y el
 * hook de caducidad de TarjetaConfirmacion, sin duplicar esa tarjeta.
 */
export function StandaloneApprovalCard({
  approval,
  canApprove,
  resolving,
  onApprove,
  onReject,
  className,
}: StandaloneApprovalCardProps) {
  const t = useT();
  const caducidad = useCaducidadAprobacion(approval.expiresAt);
  const expirada = caducidad?.expirada === true;
  const peligroso = approval.risk === "dangerous";
  const bloqueado = !canApprove || resolving || expirada;

  return (
    <div
      className={cn(
        "w-full max-w-full overflow-hidden rounded-[10px] border bg-card",
        peligroso
          ? "border-destructive/40 bg-destructive/5"
          : "border-warning/40 bg-warning/5",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        {peligroso ? (
          <ShieldAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        ) : (
          <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
          {approval.toolLabel || approval.name}
        </span>
        <span
          className={cn(
            "rounded-full border px-2 py-px font-mono text-[9.5px] font-semibold uppercase tracking-wide",
            peligroso
              ? "border-destructive/40 text-destructive"
              : "border-warning/40 text-warning",
          )}
        >
          {peligroso
            ? t.chat.standaloneApprovals.riskDangerous
            : t.chat.standaloneApprovals.riskConfig}
        </span>
        {approval.deviceName && (
          <span className="rounded-full border border-border/60 px-2 py-px font-mono text-[9.5px] text-muted-foreground">
            {approval.deviceName}
          </span>
        )}
        {caducidad && (
          <span
            className={cn(
              "inline-flex items-center gap-1 font-mono text-[9.5px]",
              expirada ? "text-destructive" : "text-muted-foreground",
            )}
          >
            <Clock className="size-3" aria-hidden="true" />
            {caducidad.texto}
          </span>
        )}
      </div>

      <div className="space-y-2 border-t border-border/60 px-3 py-2.5">
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          {approval.summary || t.chat.tool.approval.planOnly}
        </p>

        <CommandList
          comandos={approval.commands}
          etiqueta={t.chat.tool.approval.commands}
        />

        {expirada && (
          <p className="text-[11px] text-destructive">
            {t.chat.tool.approval.expired}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="default"
            variant={peligroso ? "destructive" : "default"}
            onClick={onApprove}
            disabled={bloqueado}
            className="min-h-9 w-full cursor-pointer gap-2.5 px-4 text-[12.5px] sm:w-auto"
          >
            {resolving ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Rocket className="size-4" />
            )}
            {t.chat.tool.approval.confirm}
          </Button>
          <Button
            type="button"
            size="default"
            variant="outline"
            onClick={onReject}
            disabled={resolving || expirada}
            className="min-h-9 w-full cursor-pointer gap-2.5 px-4 text-[12.5px] sm:w-auto"
          >
            <X className="size-4" />
            {t.common.cancel}
          </Button>
          {!canApprove && (
            <span className="text-[10px] text-muted-foreground">
              {t.chat.tool.approval.roleRequired}
            </span>
          )}
          {resolving && (
            <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
              <LoaderCircle className="size-3 animate-spin" />
              {t.chat.tool.approval.registering}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export default StandaloneApprovalCard;
