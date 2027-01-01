"use client";

import { useSyncExternalStore } from "react";
import { Type } from "lucide-react";
import { useT } from "@/hooks/useT";
import { cn } from "@/lib/utils";
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZES,
  esFontSizeValido,
} from "@/lib/fontSize";
import { useUiStore } from "@/store/uiStore";

const emptySubscribe = () => () => {};

export default function FontSizeCard() {
  const t = useT();
  const fontSize = useUiStore((s) => s.fontSize);
  const setFontSize = useUiStore((s) => s.setFontSize);
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const currentKey =
    mounted && esFontSizeValido(fontSize) ? fontSize : DEFAULT_FONT_SIZE;

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm md:p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="rounded-lg bg-primary/10 p-2.5 text-primary">
          <Type className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="text-lg font-bold tracking-tight">
            {t.configuration.fontSize.title}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t.configuration.fontSize.subtitle}
          </p>
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label={t.configuration.fontSize.ariaLabel}
        className="flex items-center gap-3"
      >
        <span
          aria-hidden="true"
          className="hidden text-sm font-semibold text-muted-foreground sm:inline"
        >
          A
        </span>

        <div className="relative grid flex-1 grid-cols-5">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-3 right-[10%] left-[10%] h-1 -translate-y-1/2 rounded-full bg-muted"
          />
          {FONT_SIZES.map((key) => {
            const isActive = key === currentKey;
            return (
              <label
                key={key}
                className="group relative flex cursor-pointer flex-col items-center gap-1.5 text-center"
              >
                <input
                  type="radio"
                  name="app-font-size"
                  value={key}
                  checked={isActive}
                  onChange={() => setFontSize(key)}
                  className="peer sr-only"
                />
                <span className="relative z-10 flex h-6 w-full items-center justify-center rounded-full peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-card">
                  <span
                    className={cn(
                      "rounded-full transition-all",
                      isActive
                        ? "h-4 w-4 bg-primary ring-4 ring-primary/20"
                        : "size-2.5 bg-muted-foreground/45 group-hover:bg-muted-foreground/70",
                    )}
                  />
                </span>
                <span className="text-xs leading-tight text-muted-foreground transition-colors group-hover:text-foreground peer-checked:font-semibold peer-checked:text-foreground">
                  {t.configuration.fontSize.options[key]}
                </span>
              </label>
            );
          })}
        </div>

        <span
          aria-hidden="true"
          className="hidden text-2xl font-semibold text-muted-foreground sm:inline"
        >
          A
        </span>
      </div>
    </section>
  );
}
