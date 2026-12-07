"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  FileText,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { notifyError } from "@/lib/notify";
import { useContainerlabStore } from "@/store/containerlabStore";
import { getNodeLogs, type NodeLifecycleAction, type TopologyNode } from "@/service/client/ContainerlabService";
import { kindStyle } from "./kindStyles";
import type { NodeActions } from "./topology";

interface NodeInspectorProps {
  nodo: TopologyNode;
  actions: NodeActions;
  onClose: () => void;
  abrirLogs?: boolean;
}

export default function NodeInspector({ nodo, actions, onClose, abrirLogs = false }: NodeInspectorProps) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [logsAbiertos, setLogsAbiertos] = useState(abrirLogs);
  const [logs, setLogs] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const cargandoLogsRef = useRef(false);
  const canvasNode = useContainerlabStore((s) => s.nodes.find((n) => n.id === nodo.id) ?? null);
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const nodeActionStore = useContainerlabStore((s) => s.nodeAction);
  const saveConfigStore = useContainerlabStore((s) => s.saveConfig);

  const runtime = canvasNode?.data.runtime ?? null;
  const led = canvasNode?.data.led ?? "undeployed";
  const estilo = kindStyle(nodo.kind);
  const etiquetas = t.containerlab.kinds as unknown as Record<string, string>;
  const nombreKind =
    estilo.labelKey === "unknown" ? nodo.kind || etiquetas.unknown : (etiquetas[estilo.labelKey] ?? nodo.kind);

  const cargarLogs = useCallback(
    async (forzar = false) => {
      if (!activeLab || (!forzar && logs !== null) || cargandoLogsRef.current) return;
      cargandoLogsRef.current = true;
      setLogsError(null);
      try {
        const respuesta = await getNodeLogs(activeLab, nodo.name, 200);
        setLogs(typeof respuesta?.logs === "string" ? respuesta.logs : "");
      } catch (error) {
        const mensaje = error instanceof Error ? error.message : t.containerlab.inspector.loading;
        setLogsError(mensaje);
        setLogs("");
        notifyError(mensaje);
      } finally {
        cargandoLogsRef.current = false;
      }
    },
    [activeLab, logs, nodo.name, t.containerlab.inspector.loading],
  );

  useEffect(() => {
    if (!logsAbiertos || logs !== null) return;
    queueMicrotask(() => {
      void cargarLogs();
    });
  }, [logsAbiertos, logs, cargarLogs]);

  const ejecutar = async (accion: NodeLifecycleAction, mensaje: string) => {
    setBusy(accion);
    await nodeActionStore(nodo.name, accion, mensaje);
    setBusy(null);
  };

  const campos: Array<{ etiqueta: string; valor: string | null | undefined; mono?: boolean }> = [
    { etiqueta: t.containerlab.inspector.kind, valor: nombreKind },
    { etiqueta: t.containerlab.inspector.image, valor: nodo.image, mono: true },
    { etiqueta: t.containerlab.inspector.management, valor: nodo.mgmtIpv4 ?? runtime?.ipv4, mono: true },
    { etiqueta: t.containerlab.inspector.container, valor: runtime?.containerName, mono: true },
    { etiqueta: t.containerlab.inspector.health, valor: runtime?.health },
  ];

  const botones: Array<{
    clave: string;
    icono: typeof Play;
    etiqueta: string;
    accion: () => void;
  }> = [
    { clave: "start", icono: Play, etiqueta: t.containerlab.inspector.start, accion: () => void ejecutar("start", t.containerlab.toasts.started) },
    { clave: "stop", icono: Square, etiqueta: t.containerlab.inspector.stop, accion: () => void ejecutar("stop", t.containerlab.toasts.stopped) },
    { clave: "restart", icono: RotateCcw, etiqueta: t.containerlab.inspector.restart, accion: () => void ejecutar("restart", t.containerlab.toasts.restarted) },
    { clave: "pause", icono: Pause, etiqueta: t.containerlab.inspector.pause, accion: () => void ejecutar("pause", t.containerlab.toasts.started) },
    { clave: "unpause", icono: Activity, etiqueta: t.containerlab.inspector.unpause, accion: () => void ejecutar("unpause", t.containerlab.toasts.started) },
  ];

  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[380px] flex-col border-l border-border bg-card/97 shadow-2xl backdrop-blur-md">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            {t.containerlab.inspector.title}
          </p>
          <div className="flex items-center gap-2">
            <h3 className="truncate text-base font-semibold text-foreground">{nodo.name}</h3>
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                led === "running" && "bg-emerald-500",
                led === "deploying" && "animate-pulse bg-amber-400",
                led === "error" && "bg-red-500",
                led === "paused" && "bg-amber-500",
                led === "stopped" && "bg-rose-500/80",
                led === "undeployed" && "border border-dashed border-muted-foreground/70 bg-muted-foreground/40",
              )}
              title={t.containerlab.nodeStatus[led]}
            />
          </div>
          <p className="text-[11px] text-muted-foreground">{t.containerlab.nodeStatus[led]}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.containerlab.inspector.close}
          title={t.containerlab.inspector.close}
          className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs">
          {campos.map((campo) => (
            <div key={campo.etiqueta} className="col-span-2 flex min-w-0 items-start justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">{campo.etiqueta}</dt>
              <dd className={cn("min-w-0 break-all text-right text-foreground", campo.mono && "font-mono text-[11px]")}>
                {campo.valor || "—"}
              </dd>
            </div>
          ))}
        </dl>

        {!runtime?.present && (
          <p className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
            {t.containerlab.inspector.noRuntime}
          </p>
        )}

        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t.containerlab.inspector.interfaces}
          </p>
          <div className="overflow-hidden rounded-md border border-border">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 font-medium">{t.containerlab.inspector.state}</th>
                  <th className="px-2 py-1.5 font-medium">{t.containerlab.inspector.alias}</th>
                  <th className="px-2 py-1.5 font-medium">MAC</th>
                  <th className="px-2 py-1.5 font-medium">MTU</th>
                </tr>
              </thead>
              <tbody>
                {(runtime?.interfaces ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-2 py-3 text-center text-muted-foreground">—</td>
                  </tr>
                ) : (
                  runtime?.interfaces.map((interfaz) => (
                    <tr key={interfaz.name} className="border-t border-border/60">
                      <td className="px-2 py-1.5">
                        <span className={cn("font-mono font-semibold", /up|true/i.test(interfaz.state) ? "text-emerald-500" : "text-rose-500")}>
                          {/up|true/i.test(interfaz.state) ? t.containerlab.inspector.up : t.containerlab.inspector.down}
                        </span>
                        <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">{interfaz.name}</span>
                      </td>
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">{interfaz.alias || "—"}</td>
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">{interfaz.mac || "—"}</td>
                      <td className="px-2 py-1.5 font-mono text-muted-foreground">{interfaz.mtu ?? "—"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t.containerlab.inspector.actions}
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {botones.map((boton) => {
              const Icono = boton.icono;
              return (
                <button
                  key={boton.clave}
                  type="button"
                  disabled={!actions.canOperate || busy !== null}
                  onClick={boton.accion}
                  className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1.5 text-[11px] font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy === boton.clave ? <Loader2 className="size-3.5 animate-spin" /> : <Icono className="size-3.5" />}
                  {boton.etiqueta}
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={!actions.canOperate || busy !== null}
              onClick={async () => {
                setBusy("save");
                await saveConfigStore(nodo.name, t.containerlab.toasts.configSaved);
                setBusy(null);
              }}
              className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1.5 text-[11px] font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy === "save" ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              {t.containerlab.inspector.saveConfig}
            </button>
            <button
              type="button"
              disabled={!actions.canOperate}
              onClick={() => actions.onConsole(nodo)}
              className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1.5 text-[11px] font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
            >
              <TerminalSquare className="size-3.5" />
              {t.containerlab.inspector.console}
            </button>
            <button
              type="button"
              onClick={() => actions.onAskAi(nodo)}
              className="col-span-2 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2 py-1.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
            >
              <Sparkles className="size-3.5" />
              {t.containerlab.inspector.askAi}
            </button>
          </div>
        </div>

        <div className="rounded-md border border-border/70">
          <button
            type="button"
            onClick={() => {
              setLogsAbiertos(!logsAbiertos);
              void cargarLogs();
            }}
            className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/50"
          >
            <span className="flex items-center gap-1.5">
              <FileText className="size-3.5 text-muted-foreground" />
              {t.containerlab.inspector.logs}
            </span>
            <span className="text-muted-foreground">{logsAbiertos ? "−" : "+"}</span>
          </button>
          {logsAbiertos &&
            (logsError ? (
              <div className="space-y-2 border-t border-destructive/30 bg-destructive/10 px-3 py-2 text-[11px]">
                <p className="font-semibold text-destructive">
                  {t.containerlab.inspector.logsError}
                </p>
                <p className="break-words font-mono text-destructive/90">{logsError}</p>
                <button
                  type="button"
                  onClick={() => void cargarLogs(true)}
                  className="cursor-pointer rounded-md border border-destructive/40 px-2 py-1 font-medium text-destructive hover:bg-destructive/15"
                >
                  {t.common.retry}
                </button>
              </div>
            ) : (
              <pre className="custom-scrollbar max-h-48 overflow-auto border-t border-border/60 bg-background/60 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
                {logs?.trim() || "—"}
              </pre>
            ))}
        </div>

        <details className="rounded-md border border-border/70 px-3 py-2 text-[11px]">
          <summary className="cursor-pointer text-muted-foreground">{t.containerlab.inspector.details}</summary>
          <pre className="custom-scrollbar mt-2 max-h-40 overflow-auto font-mono text-[10px] text-muted-foreground">
            {JSON.stringify({ node: nodo, runtime }, null, 2)}
          </pre>
        </details>
      </div>
    </aside>
  );
}
