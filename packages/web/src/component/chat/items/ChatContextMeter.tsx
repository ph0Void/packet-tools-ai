"use client";

import { Gauge } from "lucide-react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import type { ChatUsage } from "@/hooks/useCiscoChat";
import { useT } from "@/hooks/useT";
import { interp } from "@/i18n/interp";
import { cn } from "@/lib/utils";

export function formatTokens(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(safe >= 10_000_000 ? 0 : 1)}M`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(safe >= 100_000 ? 0 : 1)}K`;
  }
  return String(Math.round(safe));
}

function imageLabels(count: number): string[] {
  return Array.from({ length: Math.min(count, 2) }, (_, index) => `[Image ${index + 1}]`);
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="font-mono text-[11.5px] font-semibold text-foreground">
        {value}
      </span>
    </div>
  );
}

export default function ChatContextMeter({
  usage,
  images = 0,
  isStreaming = false,
  compact = false,
  className,
}: {
  usage: ChatUsage | null;
  images?: number;
  isStreaming?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const t = useT().chat.context.usage;

  if (!usage || (usage.totalTokens <= 0 && usage.contextTokens <= 0)) {
    return null;
  }

  const total = usage.totalTokens || usage.contextTokens;
  const percent = usage.contextWindow
    ? Math.min(100, Math.round((usage.contextTokens / usage.contextWindow) * 100))
    : null;
  const labels = imageLabels(images);

  return (
    <TooltipPrimitive.Root delayDuration={150}>
      <TooltipPrimitive.Trigger asChild>
        <div
          className={cn(
            "flex h-[26px] shrink-0 cursor-default items-center gap-1.5 rounded-full border border-border bg-muted/50 font-mono text-[10.5px] text-muted-foreground",
            compact ? "px-2" : "px-2.5",
            className,
          )}
          aria-label={t.label}
        >
          <Gauge className="size-3 shrink-0" />
          {isStreaming && (
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success/70" />
              <span className="relative inline-flex size-2 rounded-full bg-success" />
            </span>
          )}
          <span className="font-semibold text-foreground">
            {formatTokens(total)}
          </span>
          {!compact && (
            <span className="hidden text-[10px] sm:inline">{t.short}</span>
          )}
          {!compact &&
            labels.map((label) => (
              <span
                key={label}
                className="hidden text-[10px] text-foreground/70 lg:inline"
              >
                {label}
              </span>
            ))}
          {!compact && images > labels.length && (
            <span className="hidden text-[10px] text-foreground/70 lg:inline">
              +{images - labels.length}
            </span>
          )}
        </div>
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side="bottom"
          align="end"
          sideOffset={6}
          className="z-50 w-[250px] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
        >
          <div className="mb-2">
            <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              {t.chatTotal}
            </p>
            <p className="mt-0.5 flex items-baseline gap-1.5">
              <span className="font-mono text-[22px] font-semibold leading-none text-foreground">
                {formatTokens(total)}
              </span>
              <span className="text-[11px] text-muted-foreground">{t.short}</span>
            </p>
          </div>

          <div className="space-y-1.5 border-t border-border pt-2">
            <StatRow label={t.input} value={formatTokens(usage.totalInputTokens)} />
            <StatRow label={t.output} value={formatTokens(usage.totalOutputTokens)} />
            {usage.totalCachedInputTokens > 0 && (
              <StatRow
                label={t.cached}
                value={formatTokens(usage.totalCachedInputTokens)}
              />
            )}
            <StatRow
              label={t.context}
              value={
                usage.contextWindow
                  ? `${formatTokens(usage.contextTokens)} / ${formatTokens(usage.contextWindow)}`
                  : formatTokens(usage.contextTokens)
              }
            />
          </div>

          {usage.contextWindow && percent !== null && (
            <p className="mt-2 text-[10.5px] text-muted-foreground">
              {interp(t.percent, { percent: String(percent) })} · {t.window}:{" "}
              {formatTokens(usage.contextWindow)}
            </p>
          )}

          {images > 0 && (
            <p className="mt-2 border-t border-border pt-2 text-[10.5px] text-muted-foreground">
              {t.images}:{" "}
              {Array.from({ length: images }, (_, index) => `[Image ${index + 1}]`).join(" ")}
            </p>
          )}

          <TooltipPrimitive.Arrow className="fill-popover" />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
