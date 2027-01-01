"use client";

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { cn } from "@/lib/utils";
import { LAYOUT_STEP, LAYOUT_STEP_LARGE } from "./layout";

interface PaneSplitterProps {
  orientation: "vertical" | "horizontal";
  label: string;
  value: number;
  min: number;
  max: number;
  onValueChange: (valor: number) => void;
  onReset: () => void;
  onDragChange?: (arrastrando: boolean) => void;
  className?: string;
}

export default function PaneSplitter({
  orientation,
  label,
  value,
  min,
  max,
  onValueChange,
  onReset,
  onDragChange,
  className,
}: PaneSplitterProps) {
  const arrastrandoRef = useRef(false);
  const inicioRef = useRef({ puntero: 0, valor: 0 });
  const [arrastrando, setArrastrando] = useState(false);

  useEffect(() => {
    if (!arrastrando) return;
    const limite = (valor: number) => Math.min(max, Math.max(min, Math.round(valor)));
    const alMover = (evento: PointerEvent) => {
      if (!arrastrandoRef.current) return;
      const inicio = inicioRef.current;
      const desplazamiento =
        orientation === "vertical"
          ? evento.clientX - inicio.puntero
          : inicio.puntero - evento.clientY;
      onValueChange(limite(inicio.valor + desplazamiento));
    };
    const soltar = () => {
      if (!arrastrandoRef.current) return;
      arrastrandoRef.current = false;
      setArrastrando(false);
      onDragChange?.(false);
    };
    window.addEventListener("pointermove", alMover);
    window.addEventListener("pointerup", soltar);
    window.addEventListener("pointercancel", soltar);
    return () => {
      window.removeEventListener("pointermove", alMover);
      window.removeEventListener("pointerup", soltar);
      window.removeEventListener("pointercancel", soltar);
      if (arrastrandoRef.current) {
        arrastrandoRef.current = false;
        onDragChange?.(false);
      }
    };
  }, [arrastrando, max, min, onDragChange, onValueChange, orientation]);

  const alPresionar = (evento: ReactPointerEvent<HTMLDivElement>) => {
    if (evento.button !== 0) return;
    evento.preventDefault();
    arrastrandoRef.current = true;
    inicioRef.current = {
      puntero: orientation === "vertical" ? evento.clientX : evento.clientY,
      valor: value,
    };
    setArrastrando(true);
    onDragChange?.(true);
    evento.currentTarget.setPointerCapture?.(evento.pointerId);
  };

  const alTeclear = (evento: KeyboardEvent<HTMLDivElement>) => {
    const paso = evento.shiftKey ? LAYOUT_STEP_LARGE : LAYOUT_STEP;
    const teclas =
      orientation === "vertical" ? ["ArrowLeft", "ArrowRight"] : ["ArrowDown", "ArrowUp"];
    const indice = teclas.indexOf(evento.key);
    if (indice < 0) return;
    evento.preventDefault();
    const incremento = indice === 0 ? -paso : paso;
    onValueChange(Math.min(max, Math.max(min, value + incremento)));
  };

  const vertical = orientation === "vertical";

  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={Math.round(max)}
      tabIndex={0}
      onPointerDown={alPresionar}
      onKeyDown={alTeclear}
      onDoubleClick={onReset}
      className={cn(
        "group relative z-10 shrink-0 touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0",
        vertical ? "w-1.5 cursor-col-resize" : "h-1.5 w-full cursor-row-resize",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute bg-border transition-colors duration-150",
          "group-hover:bg-primary/70 group-focus-visible:bg-primary",
          arrastrando && "bg-primary",
          vertical
            ? "inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2"
            : "inset-x-0 top-1/2 h-[1.5px] -translate-y-1/2",
        )}
      />
    </div>
  );
}
