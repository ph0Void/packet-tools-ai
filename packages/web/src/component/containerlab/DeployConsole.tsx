"use client";

import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Copy,
  Eraser,
  Loader2,
  PanelBottomOpen,
  ScrollText,
  TerminalSquare,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { useContainerlabStore } from "@/store/containerlabStore";
import { useContainerlabLayoutStore } from "@/store/containerlabLayoutStore";
import { operacionTerminada } from "./contract";
import { closeTerminal } from "@/hooks/useContainerlabSocket";
import ContainerlabTerminal from "./ContainerlabTerminal";
import PaneSplitter from "./PaneSplitter";
import {
  ALTO_REFERENCIA,
  CONSOLE_COLLAPSED_HEIGHT,
  CONSOLE_MAX_HEIGHT,
  CONSOLE_MAX_VH,
  CONSOLE_MIN_HEIGHT,
  clampConsoleHeight,
  resetConsoleHeight,
} from "./layout";

interface DeployConsoleProps {
  canManage: boolean;
  pestanaInicial?: "salida" | "consola";
}

function colorStream(stream: string): string {
  const valor = stream.toLowerCase();
  if (/err|fail|critical/.test(valor)) return "text-red-400";
  if (/warn|stderr/.test(valor)) return "text-amber-400";
  if (/info|debug/.test(valor)) return "text-sky-400";
  return "text-foreground/80";
}

export default function DeployConsole({ canManage, pestanaInicial = "salida" }: DeployConsoleProps) {
  const t = useT();
  const [pestana, setPestana] = useState<"salida" | "consola">(pestanaInicial);
  const [activa, setActiva] = useState<string | null>(null);
  const [altoViewport, setAltoViewport] = useState(0);
  const [arrastrando, setArrastrando] = useState(false);
  const salidaRef = useRef<HTMLDivElement | null>(null);
  const cercaAbajoRef = useRef(true);
  const logs = useContainerlabStore((s) => s.logs);
  const clearLogs = useContainerlabStore((s) => s.clearLogs);
  const operation = useContainerlabStore((s) => s.operation);
  const sesiones = useContainerlabStore((s) => s.terminalSessions);
  const consoleHeight = useContainerlabLayoutStore((s) => s.consoleHeight);
  const consoleCollapsed = useContainerlabLayoutStore((s) => s.consoleCollapsed);
  const setConsoleHeight = useContainerlabLayoutStore((s) => s.setConsoleHeight);
  const toggleConsole = useContainerlabLayoutStore((s) => s.toggleConsole);
  const setConsoleCollapsed = useContainerlabLayoutStore((s) => s.setConsoleCollapsed);

  useEffect(() => {
    const medir = () => setAltoViewport(window.innerHeight);
    medir();
    window.addEventListener("resize", medir);
    return () => window.removeEventListener("resize", medir);
  }, []);

  useEffect(() => {
    if (pestana !== "salida" || consoleCollapsed) return;
    const elemento = salidaRef.current;
    if (elemento && cercaAbajoRef.current) elemento.scrollTop = elemento.scrollHeight;
  }, [logs, pestana, consoleCollapsed]);

  const referenciaAlto = altoViewport > 0 ? altoViewport : ALTO_REFERENCIA;
  const alturaMaxima = Math.max(
    CONSOLE_MIN_HEIGHT,
    Math.min(CONSOLE_MAX_HEIGHT, Math.round(referenciaAlto * CONSOLE_MAX_VH)),
  );
  const altura = consoleCollapsed
    ? CONSOLE_COLLAPSED_HEIGHT
    : clampConsoleHeight(consoleHeight, referenciaAlto);

  const sesionActiva = sesiones.find((s) => s.sessionId === activa) ?? sesiones[sesiones.length - 1] ?? null;
  const estados = t.containerlab.operationStatus as unknown as Record<string, string>;
  const etiquetaOperacion = operation
    ? `${operation.action === "deploy" ? t.containerlab.toolbar.deploy : operation.action === "destroy" ? t.containerlab.toolbar.destroy : operation.action ?? operation.type ?? t.containerlab.consolePanel.operation}${operation.status ? ` · ${estados[String(operation.status).toUpperCase()] ?? operation.status}` : ""}`
    : null;
  const operacionEnCurso = operation !== null && !operacionTerminada(operation);

  const copiar = () => {
    const texto = logs.map((linea) => `${linea.at} [${linea.stream}] ${linea.text}`).join("\n");
    if (!texto) return;
    void navigator.clipboard
      .writeText(texto)
      .then(() => toast.success(t.terminal.console.toasts.copied))
      .catch(() => toast.error(t.terminal.console.toasts.copyError));
  };

  return (
    <section
      style={{ height: altura }}
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-t border-border bg-card/60 transition-all duration-200",
        arrastrando && "transition-none select-none",
      )}
    >
      {!consoleCollapsed && (
        <PaneSplitter
          orientation="horizontal"
          label={t.containerlab.layout.resizeConsole}
          value={altura}
          min={CONSOLE_MIN_HEIGHT}
          max={alturaMaxima}
          onValueChange={setConsoleHeight}
          onReset={() => setConsoleHeight(resetConsoleHeight())}
          onDragChange={setArrastrando}
        />
      )}
      <div
        onClick={() => {
          if (consoleCollapsed) setConsoleCollapsed(false);
        }}
        className={cn(
          "flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2 sm:px-3",
          consoleCollapsed && "cursor-pointer",
        )}
      >
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setPestana("salida");
              cercaAbajoRef.current = true;
            }}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
              pestana === "salida" ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <ScrollText className="size-3.5" />
            {t.containerlab.consolePanel.output}
          </button>
          <button
            type="button"
            onClick={() => setPestana("consola")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
              pestana === "consola" ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <TerminalSquare className="size-3.5" />
            {t.containerlab.consolePanel.terminal}
            {sesiones.length > 0 && (
              <span className="rounded-full bg-primary/15 px-1.5 text-[10px] text-primary">{sesiones.length}</span>
            )}
          </button>
          {etiquetaOperacion && (
            <span className="ml-1 hidden items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary sm:inline-flex">
              {operacionEnCurso && <Loader2 className="size-3 animate-spin" />}
              {etiquetaOperacion}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {pestana === "salida" && (
            <>
              <button
                type="button"
                onClick={(evento) => {
                  evento.stopPropagation();
                  copiar();
                }}
                title={t.containerlab.consolePanel.copy}
                aria-label={t.containerlab.consolePanel.copy}
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Copy className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={(evento) => {
                  evento.stopPropagation();
                  clearLogs();
                }}
                title={t.containerlab.consolePanel.clear}
                aria-label={t.containerlab.consolePanel.clear}
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Eraser className="size-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={(evento) => {
              evento.stopPropagation();
              toggleConsole();
            }}
            title={consoleCollapsed ? t.containerlab.layout.expandConsole : t.containerlab.layout.collapseConsole}
            aria-label={consoleCollapsed ? t.containerlab.layout.expandConsole : t.containerlab.layout.collapseConsole}
            aria-expanded={!consoleCollapsed}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              consoleCollapsed && "hover:text-primary",
            )}
          >
            {consoleCollapsed ? (
              <>
                <PanelBottomOpen className="size-3.5" />
                <span className="hidden text-[10px] font-medium sm:inline">
                  {t.containerlab.layout.expandConsole}
                </span>
              </>
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </button>
        </div>
      </div>

      {!consoleCollapsed && (
        <div className="min-h-0 flex-1">
          {pestana === "salida" ? (
            <div
              ref={salidaRef}
              onScroll={(evento) => {
                const elemento = evento.currentTarget;
                cercaAbajoRef.current =
                  elemento.scrollHeight - elemento.scrollTop - elemento.clientHeight < 48;
              }}
              className="custom-scrollbar size-full overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed"
            >
              {logs.length === 0 ? (
                <p className="text-muted-foreground">{t.containerlab.consolePanel.empty}</p>
              ) : (
                logs.map((linea) => (
                  <div key={linea.id} className="flex gap-2">
                    <span className="shrink-0 text-muted-foreground/60">{linea.at}</span>
                    <span className={cn("shrink-0 font-semibold", colorStream(linea.stream))}>[{linea.stream}]</span>
                    <span className="min-w-0 whitespace-pre-wrap break-words text-foreground/80">{linea.text}</span>
                  </div>
                ))
              )}
            </div>
          ) : !canManage ? (
            <div className="flex size-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
              {t.containerlab.editor.readOnly}
            </div>
          ) : sesiones.length === 0 ? (
            <div className="flex size-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
              {t.containerlab.consolePanel.noSessions}
            </div>
          ) : (
            <div className="flex size-full min-h-0">
              <div className="custom-scrollbar flex w-32 shrink-0 flex-col overflow-y-auto border-r border-border/60 bg-background/40 py-1">
                {sesiones.map((sesion) => (
                  <div
                    key={sesion.sessionId}
                    className={cn(
                      "group flex items-center justify-between gap-1 px-2 py-1.5 text-[10px]",
                      sesion.sessionId === sesionActiva?.sessionId ? "bg-muted text-foreground" : "text-muted-foreground",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setActiva(sesion.sessionId)}
                      className="min-w-0 flex-1 cursor-pointer truncate text-left"
                    >
                      {sesion.node}
                    </button>
                    <button
                      type="button"
                      onClick={() => closeTerminal(sesion.sessionId)}
                      title={t.containerlab.consolePanel.closeSession}
                      aria-label={t.containerlab.consolePanel.closeSession}
                      className="cursor-pointer rounded p-0.5 opacity-50 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
              {sesionActiva && (
                <div className="min-w-0 flex-1 p-1">
                  <ContainerlabTerminal key={sesionActiva.sessionId} session={sesionActiva} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
