"use client";

import { useId, useState, type KeyboardEvent } from "react";
import {
  Check,
  ChevronDown,
  ListChecks,
  Send,
  Sparkles,
} from "lucide-react";
import type { OpcionesPlan, OpcionPlan } from "@/hooks/useCiscoChat";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/useT";

/**
 * Tarjeta de opciones del modo planificación (@plan).
 *
 * Como opencode: el usuario elige una opción clicando (o con su número) o escribe
 * su propia respuesta en el campo permanente de la tarjeta. La elección viaja como
 * un mensaje normal del chat; no POSTea un endpoint, a diferencia de las tarjetas
 * HITL. El marcador `[plan:<id>]` en la primera línea permite derivar las opciones
 * respondidas del array de mensajes, sin estado nuevo: por eso el componente
 * recibe `respondidas` como prop (regla de las tarjetas: nunca `useChatContext()`).
 */

const CLASE_RIESGO: Record<OpcionPlan["risk"], string> = {
  safe: "text-success",
  config: "text-warning",
  danger: "text-destructive",
};

interface PlanOpcionesProps {
  opciones: OpcionesPlan;
  respondidas?: Set<string>;
  disabled?: boolean;
  onElegir: (opcionId: string, titulo: string) => void;
  /** Envía el texto como `[plan:custom]`; devuelve si el mensaje se envió. */
  onEscribirPropia: (texto: string) => Promise<boolean>;
  className?: string;
}

export function PlanOpciones({
  opciones,
  respondidas,
  disabled = false,
  onElegir,
  onEscribirPropia,
  className,
}: PlanOpcionesProps) {
  const t = useT();
  const idTexto = useId();
  const idError = `${idTexto}-error`;
  const etiquetaRiesgo: Record<OpcionPlan["risk"], string> = {
    safe: t.chat.plan.risk.safe,
    config: t.chat.plan.risk.config,
    danger: t.chat.plan.risk.danger,
  };
  const [abierto, setAbierto] = useState(true);
  const [textoPropio, setTextoPropio] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [errorEnvio, setErrorEnvio] = useState(false);

  if (opciones.options.length === 0) return null;

  // El envío mantiene la tarjeta abierta hasta que termina y el historial la cierra.
  const respondida = (respondidas?.size ?? 0) > 0 && !enviando;
  const bloqueado = disabled || respondida || enviando;

  const enviar = async () => {
    const texto = textoPropio.trim();
    if (!texto || bloqueado) return;
    setEnviando(true);
    setErrorEnvio(false);
    try {
      const enviado = await onEscribirPropia(texto);
      if (enviado) {
        setTextoPropio("");
      } else {
        setErrorEnvio(true);
      }
    } catch {
      setErrorEnvio(true);
    } finally {
      setEnviando(false);
    }
  };

  const elegirConNumero = (event: KeyboardEvent<HTMLUListElement>) => {
    if (bloqueado || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const indice = Number(event.key) - 1;
    if (!Number.isInteger(indice) || indice < 0 || indice >= opciones.options.length) {
      return;
    }
    event.preventDefault();
    const opcion = opciones.options[indice];
    if (opcion) onElegir(opcion.id, opcion.title);
  };

  return (
    <div
      className={cn(
        "w-full max-w-full overflow-hidden rounded-[10px] border border-border bg-card",
        bloqueado && "opacity-70",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        className="flex min-h-9 w-full cursor-pointer items-center gap-3 px-4 py-2 text-left"
        aria-expanded={abierto}
      >
        <ListChecks className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.105em] text-muted-foreground">
          {t.chat.plan.title}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">
          {opciones.planTitle}
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
            abierto && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {abierto && (
        <div className="border-t border-border px-0 pb-3">
          {opciones.planSummary && (
            <p className="px-4 pt-2 text-[12px] leading-relaxed text-muted-foreground">
              {opciones.planSummary}
            </p>
          )}

          <ul className="space-y-2 px-4 pt-2" onKeyDown={elegirConNumero}>
            {opciones.options.map((opcion, indice) => {
              const recomendada = opcion.id === opciones.recommendedId;
              const elegida = respondidas?.has(opcion.id) ?? false;

              return (
                <li key={opcion.id}>
                  <button
                    type="button"
                    disabled={bloqueado}
                    onClick={() => onElegir(opcion.id, opcion.title)}
                    className={cn(
                      "flex min-h-9 w-full cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                      recomendada
                        ? "border-primary/40 bg-primary/10"
                        : "border-border/60 bg-muted/20",
                      elegida && "opacity-60",
                      !bloqueado && "hover:border-primary/40",
                      bloqueado && !elegida && "opacity-50",
                      bloqueado && "cursor-not-allowed",
                    )}
                  >
                    <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
                      <span
                        className="flex size-5 shrink-0 items-center justify-center rounded border border-border/70 bg-background/70 font-mono text-[10px] font-semibold text-muted-foreground"
                        aria-hidden="true"
                      >
                        {indice + 1}
                      </span>
                      {recomendada && (
                        <Sparkles
                          className="size-3 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      )}
                      <span className="min-w-0 text-[13px] font-medium">{opcion.title}</span>
                      {recomendada && (
                        <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-px font-mono text-[9.5px] font-semibold uppercase tracking-wide text-primary">
                          {t.chat.plan.recommended}
                        </span>
                      )}
                      {elegida && (
                        <Check className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                      )}
                      <span
                        className={cn(
                          "ml-auto font-mono text-[9.5px] uppercase tracking-wide",
                          CLASE_RIESGO[opcion.risk],
                        )}
                      >
                        {etiquetaRiesgo[opcion.risk]}
                      </span>
                    </div>

                    <p className="text-[12px] leading-relaxed text-muted-foreground">
                      {opcion.description}
                    </p>

                    {opcion.tradeoff && (
                      <p className="text-[11px] leading-relaxed text-muted-foreground/80">
                        {opcion.tradeoff}
                      </p>
                    )}

                    {opcion.commands && opcion.commands.length > 0 && (
                      <div className="mt-1 w-full min-w-0 rounded-md border border-border/40 bg-background/60 p-2">
                        <p className="font-mono text-[9.5px] uppercase tracking-wide text-muted-foreground">
                          {t.chat.plan.commands}
                        </p>
                        <ul className="mt-1 space-y-0.5">
                          {opcion.commands.map((comando, i) => (
                            <li
                              key={`${opcion.id}-cmd-${i}`}
                              className="break-words font-mono text-[11px] text-foreground"
                            >
                              {comando}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          {!respondida && (
            <form
              className="mt-3 flex flex-col gap-2 border-t border-border px-4 pt-3 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                void enviar();
              }}
            >
              <div className="min-w-0 flex-1">
                <label
                  htmlFor={idTexto}
                  className="mb-1 block text-[11px] font-medium text-foreground"
                >
                  {t.chat.plan.customLabel}
                </label>
                <textarea
                  id={idTexto}
                  rows={2}
                  value={textoPropio}
                  onChange={(event) => {
                    setTextoPropio(event.target.value);
                    if (errorEnvio) setErrorEnvio(false);
                  }}
                  aria-invalid={errorEnvio}
                  aria-describedby={errorEnvio ? idError : undefined}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void enviar();
                    }
                  }}
                  placeholder={t.chat.plan.customPlaceholder}
                  disabled={bloqueado}
                  className="block w-full min-w-0 resize-none rounded-md border border-border bg-background px-2.5 py-2 text-[12px] leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-primary/40 disabled:opacity-60"
                />
                {errorEnvio && (
                  <p
                    id={idError}
                    role="alert"
                    className="mt-1 text-[11px] leading-relaxed text-destructive"
                  >
                    {t.chat.plan.customSendError}
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={!textoPropio.trim() || bloqueado}
                className="flex min-h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-md bg-primary px-4 text-[12px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto"
              >
                <Send className="size-3.5 shrink-0" aria-hidden="true" />
                {t.chat.plan.send}
              </button>
            </form>
          )}

          {!respondida && (
            <p className="px-4 pt-2 text-[10.5px] leading-relaxed text-muted-foreground/70">
              {t.chat.plan.customHint}
            </p>
          )}

          {respondida && (
            <p className="px-4 pt-2 text-[11px] text-muted-foreground/70">
              {t.chat.plan.closed}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default PlanOpciones;
