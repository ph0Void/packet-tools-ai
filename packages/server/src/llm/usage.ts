import type { ModelRef } from "./types";

export interface UsageLike {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  reasoningTokens?: number | null;
  cachedInputTokens?: number | null;
}

export interface NormalizedUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
}

function toNumber(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : 0;
}

export function normalizeUsage(usage: UsageLike | null | undefined): NormalizedUsage {
  const inputTokens = toNumber(usage?.inputTokens);
  const outputTokens = toNumber(usage?.outputTokens);
  const totalTokens = toNumber(usage?.totalTokens) || inputTokens + outputTokens;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: toNumber(usage?.reasoningTokens),
    cachedInputTokens: toNumber(usage?.cachedInputTokens),
    totalTokens,
  };
}

export function estimateCostUsd(
  usage: NormalizedUsage,
  model: Pick<
    ModelRef,
    "inputPricePerMillion" | "outputPricePerMillion" | "cachedInputPricePerMillion"
  >,
): number | null {
  const input = model.inputPricePerMillion;
  const output = model.outputPricePerMillion;
  if (typeof input !== "number" || typeof output !== "number") return null;
  const cached = typeof model.cachedInputPricePerMillion === "number"
    ? model.cachedInputPricePerMillion
    : input;
  const uncachedInput = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const cost =
    (uncachedInput * input) / 1_000_000 +
    (usage.cachedInputTokens * cached) / 1_000_000 +
    (usage.outputTokens * output) / 1_000_000;
  return Number.isFinite(cost) ? cost : null;
}
