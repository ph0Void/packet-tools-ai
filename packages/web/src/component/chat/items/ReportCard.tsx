"use client";

import { Download, FileText } from "lucide-react";
import type { Reporte } from "@/hooks/useCiscoChat";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";

/**
 * Tarjeta del informe generado por el agente: se descarga por la ruta relativa del
 * backend (rewrite de Next + cookie de sesión), nunca por `NEXT_PUBLIC_BACKEND_URL`.
 */
export function urlDescargaReporte(reportId: string): string {
  return `/api/reports/${encodeURIComponent(reportId)}/download`;
}

export function formatearTamano(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

interface ReportCardProps {
  report: Reporte;
  className?: string;
}

export function ReportCard({ report, className }: ReportCardProps) {
  const t = useT();

  const titulo = typeof report?.title === "string" ? report.title.trim() : "";
  const reportId =
    typeof report?.reportId === "string" ? report.reportId.trim() : "";
  const format =
    report?.format === "PDF" || report?.format === "DOCX" ? report.format : "";
  const tamano =
    typeof report?.sizeBytes === "number" ? formatearTamano(report.sizeBytes) : "";
  const descargable = Boolean(reportId && titulo && format);

  return (
    <div
      className={cn(
        "flex w-full max-w-full items-center gap-3 rounded-[10px] border border-border bg-card px-4 py-2.5",
        !descargable && "opacity-70",
        className,
      )}
    >
      <FileText
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />

      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-foreground">
          {titulo || t.chat.informe.noData}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {format && (
            <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-px font-mono text-[9.5px] font-semibold uppercase tracking-wide text-primary">
              {format}
            </span>
          )}
          {tamano && (
            <span className="font-mono text-[10px] uppercase tracking-[0.105em] text-muted-foreground">
              {tamano}
            </span>
          )}
        </div>
      </div>

      {descargable ? (
        <a
          href={urlDescargaReporte(reportId)}
          download
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:border-primary/60 hover:bg-primary/15"
        >
          <Download className="size-3" aria-hidden="true" />
          {t.chat.informe.save}
        </a>
      ) : (
        <span
          aria-disabled="true"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] font-medium text-muted-foreground opacity-50"
        >
          <Download className="size-3" aria-hidden="true" />
          {t.chat.informe.save}
        </span>
      )}
    </div>
  );
}

export default ReportCard;
