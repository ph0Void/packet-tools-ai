"use client";

import { useEffect, useState } from "react";
import { Loader2, Network, RotateCcw, ShieldAlert, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import { useContainerlabStore } from "@/store/containerlabStore";
import {
  applyImpairment,
  deleteImpairment,
  getImpairment,
  setLinkState,
  type TopologyLink,
} from "@/service/client/ContainerlabService";
import { normalizarImpairments, type ImpairmentView } from "./contract";
import { mensajeResultadoEdicion } from "./edicion";

interface Valores {
  delay: string;
  jitter: string;
  loss: string;
  rate: string;
  corruption: string;
}

const VACIO: Valores = { delay: "0", jitter: "0", loss: "0", rate: "0", corruption: "0" };

function valoresDe(item: ImpairmentView): Valores {
  return {
    delay: String(item.delay),
    jitter: String(item.jitter),
    loss: String(item.loss),
    rate: String(item.rate),
    corruption: String(item.corruption),
  };
}

interface LinkInspectorProps {
  enlace: TopologyLink;
  canOperate: boolean;
  canEdit?: boolean;
  motivo?: string;
  onClose: () => void;
}

export default function LinkInspector({
  enlace,
  canOperate,
  canEdit = false,
  motivo,
  onClose,
}: LinkInspectorProps) {
  const t = useT();
  const activeLab = useContainerlabStore((s) => s.activeLab);
  const refreshStatus = useContainerlabStore((s) => s.refreshStatus);
  const removeLink = useContainerlabStore((s) => s.removeLink);
  const ocupadoGlobal = useContainerlabStore((s) => s.busy);
  const runtime = useContainerlabStore((s) => s.runtime);
  const down = useContainerlabStore((s) => s.edges.find((e) => e.id === enlace.id)?.data.down ?? false);
  const [valores, setValores] = useState<Valores>(VACIO);
  const [activo, setActivo] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmacion, setConfirmacion] = useState<"down" | "up" | "reset" | null>(null);

  const endpoint = enlace.endpoints[0] ?? null;
  const interfaz = endpoint?.iface ?? "";
  const nodoRuntime = endpoint ? runtime?.nodes.find((n) => n.name === endpoint.node) : null;
  const nodoActivo = nodoRuntime ? /running|up/i.test(`${nodoRuntime.state} ${nodoRuntime.status}`) : false;
  const motivoReal =
    motivo || (endpoint && !nodoActivo ? t.containerlab.linkInspector.nodeNotRunning : "");
  const claveCarga = activeLab && endpoint ? `${activeLab}:${endpoint.node}:${interfaz}` : null;
  const [cargandoClave, setCargandoClave] = useState<string | null>(claveCarga);
  const cargando = claveCarga !== null && cargandoClave === claveCarga;

  useEffect(() => {
    if (!claveCarga || !activeLab || !endpoint) return;
    let vigente = true;
    queueMicrotask(() => {
      if (vigente) setCargandoClave(claveCarga);
    });
    getImpairment(activeLab, endpoint.node)
      .then((respuesta) => {
        if (!vigente) return;
        const encontrado = normalizarImpairments(respuesta).find(
          (item) => item.interface === interfaz || item.alias === interfaz,
        );
        if (encontrado) {
          setActivo(true);
          setValores(valoresDe(encontrado));
        } else {
          setActivo(false);
          setValores(VACIO);
        }
      })
      .catch(() => {
        if (vigente) setActivo(false);
      })
      .finally(() => {
        if (vigente) setCargandoClave(null);
      });
    return () => {
      vigente = false;
    };
  }, [activeLab, endpoint, interfaz, claveCarga]);

  const cambiar = (clave: keyof Valores, valor: string) =>
    setValores((anterior) => ({ ...anterior, [clave]: valor }));

  const numero = (valor: string) => {
    const convertido = Number(valor);
    return Number.isFinite(convertido) && convertido > 0 ? convertido : undefined;
  };

  const aplicar = async () => {
    if (!activeLab || !endpoint) return;
    setBusy("apply");
    try {
      await applyImpairment(activeLab, {
        node: endpoint.node,
        interface: interfaz,
        delay: numero(valores.delay),
        jitter: numero(valores.jitter),
        loss: numero(valores.loss),
        rate: numero(valores.rate),
        corruption: numero(valores.corruption),
      });
      setActivo(true);
      toast.success(t.containerlab.toasts.impairmentApplied);
      await refreshStatus();
    } catch (error) {
      notifyError(error instanceof Error ? error.message : t.containerlab.linkInspector.title);
    } finally {
      setBusy(null);
    }
  };

  const restablecer = async () => {
    if (!activeLab || !endpoint) return;
    setBusy("reset");
    try {
      await deleteImpairment(activeLab, { node: endpoint.node, interface: interfaz });
      setActivo(false);
      setValores(VACIO);
      toast.success(t.containerlab.toasts.impairmentReset);
      await refreshStatus();
    } catch (error) {
      notifyError(error instanceof Error ? error.message : t.containerlab.linkInspector.title);
    } finally {
      setBusy(null);
      setConfirmacion(null);
    }
  };

  const cambiarEstado = async (up: boolean) => {
    if (!activeLab || enlace.endpoints.length === 0) return;
    setBusy(up ? "up" : "down");
    try {
      await setLinkState(
        activeLab,
        enlace.endpoints.map((e) => ({ node: e.node, interface: e.iface })),
        up,
      );
      toast.success(t.containerlab.toasts.linkChanged);
      await refreshStatus();
    } catch (error) {
      notifyError(error instanceof Error ? error.message : t.containerlab.linkInspector.title);
    } finally {
      setBusy(null);
      setConfirmacion(null);
    }
  };

  const campos: Array<{ clave: keyof Valores; etiqueta: string; maximo: number }> = [
    { clave: "delay", etiqueta: t.containerlab.linkInspector.delay, maximo: 10000 },
    { clave: "jitter", etiqueta: t.containerlab.linkInspector.jitter, maximo: 5000 },
    { clave: "loss", etiqueta: t.containerlab.linkInspector.loss, maximo: 100 },
    { clave: "rate", etiqueta: t.containerlab.linkInspector.rate, maximo: 1000000 },
    { clave: "corruption", etiqueta: t.containerlab.linkInspector.corruption, maximo: 100 },
  ];

  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[380px] flex-col border-l border-border bg-card/97 shadow-2xl backdrop-blur-md">
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            {t.containerlab.linkInspector.title}
          </p>
          <h3 className="truncate text-base font-semibold text-foreground">{enlace.id}</h3>
          {endpoint && (
            <p className={cn("text-[11px] font-medium", down ? "text-destructive" : "text-success")}>
              {down ? t.containerlab.inspector.down : t.containerlab.inspector.up}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.containerlab.inspector.close}
          className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {motivoReal && (
          <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            {motivoReal}
          </p>
        )}
        {enlace.endpoints.length === 0 ? (
          <p className="rounded-md border border-border/70 bg-muted/30 px-3 py-4 text-center text-xs text-muted-foreground">
            {t.containerlab.linkInspector.noEndpoints}
          </p>
        ) : (
          <>
            <div className="rounded-md border border-border/70 bg-background/40 p-3">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t.containerlab.linkInspector.endpoints}
              </p>
              <ul className="space-y-2">
                {enlace.endpoints.map((e, indice) => (
                  <li key={`${e.node}-${e.iface}-${indice}`} className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Network className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium text-foreground">{e.node}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {e.iface}{e.ipv4 ? ` · ${e.ipv4}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <p className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t.containerlab.linkInspector.active}
                <span className={cn("rounded px-1.5 py-0.5 text-[10px]", activo ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground")}>
                  {cargando
                    ? t.containerlab.inspector.loading
                    : activo
                      ? t.containerlab.linkInspector.activeLabel
                      : t.containerlab.linkInspector.none}
                </span>
              </p>
              <div className="space-y-3 rounded-md border border-border/70 bg-background/40 p-3">
                {campos.map((campo) => (
                  <label key={campo.clave} className="block">
                    <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                      {campo.etiqueta}
                      <input
                        type="number"
                        min={0}
                        max={campo.maximo}
                        value={valores[campo.clave]}
                        disabled={!canOperate || !nodoActivo || cargando}
                        onChange={(evento) => cambiar(campo.clave, evento.currentTarget.value)}
                        className="w-20 rounded border border-border bg-background px-1.5 py-0.5 text-right font-mono text-[11px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                      />
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={campo.maximo}
                      value={Math.min(Number(valores[campo.clave]) || 0, campo.maximo)}
                      disabled={!canOperate || !nodoActivo || cargando}
                      onChange={(evento) => cambiar(campo.clave, evento.currentTarget.value)}
                      className="mt-1 h-1 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
                    />
                  </label>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={!canOperate || !nodoActivo || busy !== null || cargando}
                title={motivoReal || (cargando ? t.containerlab.inspector.loading : undefined)}
                onClick={() => void aplicar()}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2 py-2 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy === "apply" ? <Loader2 className="size-3.5 animate-spin" /> : <ShieldAlert className="size-3.5" />}
                {t.containerlab.linkInspector.apply}
              </button>
              <button
                type="button"
                disabled={!canOperate || !nodoActivo || busy !== null || !activo}
                title={motivoReal || (activo ? undefined : t.containerlab.linkInspector.none)}
                onClick={() => setConfirmacion("reset")}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border px-2 py-2 text-[11px] font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RotateCcw className="size-3.5" />
                {t.containerlab.linkInspector.reset}
              </button>
              <button
                type="button"
                disabled={!canOperate || !nodoActivo || busy !== null || down}
                title={motivoReal || (down ? t.containerlab.linkInspector.simulateDown : undefined)}
                onClick={() => setConfirmacion("down")}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-2 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t.containerlab.linkInspector.simulateDown}
              </button>
              <button
                type="button"
                disabled={!canOperate || !nodoActivo || busy !== null || !down}
                title={motivoReal || (down ? undefined : t.containerlab.linkInspector.simulateUp)}
                onClick={() => setConfirmacion("up")}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-success/40 bg-success/10 px-2 py-2 text-[11px] font-medium text-success transition-colors hover:bg-success/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t.containerlab.linkInspector.simulateUp}
              </button>
            </div>
          </>
        )}

        {canEdit && (
          <button
            type="button"
            disabled={ocupadoGlobal !== null}
            onClick={() => {
              if (!window.confirm(t.containerlab.linkInspector.confirmRemoveLink))
                return;
              const resultado = removeLink(
                enlace.index,
                t.containerlab.toasts.linkRemoved,
              );
              if (!resultado.ok) {
                notifyError(
                  mensajeResultadoEdicion(
                    resultado,
                    t.containerlab.errors as unknown as Record<string, string | undefined>,
                    t.containerlab.toasts.editError,
                  ),
                );
                return;
              }
              onClose();
            }}
            className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-2 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="size-3.5" />
            {t.containerlab.linkInspector.removeLink}
          </button>
        )}
      </div>

      {confirmacion && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm">
          <div className="w-full rounded-lg border border-border bg-card p-4 shadow-xl">
            <p className="text-sm text-foreground">
              {confirmacion === "down"
                ? t.containerlab.linkInspector.confirmDown
                : confirmacion === "up"
                  ? t.containerlab.linkInspector.confirmUp
                  : t.containerlab.linkInspector.confirmReset}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmacion(null)}
                className="rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:bg-muted"
              >
                {t.containerlab.inspector.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmacion === "reset") void restablecer();
                  else void cambiarEstado(confirmacion === "up");
                }}
                className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                {t.common.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
