"use client";

import { Check, LoaderCircle, Plug, XCircle } from "lucide-react";
import type {
  ChatMessageRecord,
  McpServerTurno,
  ToolExecution,
} from "@/hooks/useCiscoChat";
import { derivarServidoresMcp } from "@/component/chat/card/toolOutput";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * Servidores MCP que un mensaje persistido realmente usó, derivados de sus
 * tools con la misma función que el turno vivo (`derivarServidoresMcp`): la
 * referencia `tool.mcp` del segmento es la preferente y el alias `mcp__…` el
 * fallback, y una tool en error marca el chip aunque hubiera cargado bien.
 * Lo que no se ejecutó (p. ej. un error de límite sin tools) no queda
 * persistido y aquí no puede reconstruirse.
 */
export function servidoresMcpDeMensaje(
  message: ChatMessageRecord,
): McpServerTurno[] {
  const tools: ToolExecution[] = [];
  for (const segment of message.segments ?? []) {
    if (segment.kind === "tool" && segment.tool) tools.push(segment.tool);
  }
  for (const tool of message.toolCalls ?? []) tools.push(tool);
  return derivarServidoresMcp([], tools);
}

function tonoChip(estado: McpServerTurno["estado"]): string {
  switch (estado) {
    case "cargando":
      return "border-primary/30 bg-primary/5 text-primary";
    case "error":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    default:
      return "border-success/40 bg-success/10 text-success";
  }
}

export function McpBadge({
  servers,
  className,
}: {
  servers: McpServerTurno[];
  className?: string;
}) {
  const t = useT();
  if (servers.length === 0) return null;

  return (
    <TooltipProvider>
      <div
        className={cn("flex w-full max-w-full flex-wrap items-center gap-1.5", className)}
        aria-label={t.chat.mcp.selectorTitle}
      >
        {servers.map((server) => {
          const etiquetaEstado =
            server.estado === "cargando"
              ? t.chat.mcp.loading
              : server.estado === "error"
                ? t.chat.mcp.error
                : t.chat.mcp.loaded;
          const detalleError = [server.code, server.message]
            .filter(Boolean)
            .join(": ");
          const chip = (
            <span
              key={server.slug}
              className={cn(
                "inline-flex h-[22px] items-center gap-1.5 rounded-full border px-2 text-[11px]",
                tonoChip(server.estado),
              )}
            >
              <Plug className="size-3 shrink-0" aria-hidden="true" />
              <span className="font-medium">{server.name}</span>
              {server.estado === "cargando" && (
                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              )}
              {server.estado === "listo" && (
                <Check className="size-3 shrink-0" aria-hidden="true" />
              )}
              {server.estado === "error" && (
                <XCircle className="size-3 shrink-0" aria-hidden="true" />
              )}
              <span className="opacity-80">{etiquetaEstado}</span>
              {server.estado === "listo" && typeof server.tools === "number" && (
                <span className="opacity-70">
                  · {interp(t.chat.mcp.tools, { count: server.tools })}
                </span>
              )}
            </span>
          );

          if (server.estado !== "error" || !detalleError) return chip;
          return (
            <Tooltip key={server.slug}>
              <TooltipTrigger asChild>{chip}</TooltipTrigger>
              <TooltipContent side="top" className="max-w-64 text-xs">
                {detalleError}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
}

export default McpBadge;
